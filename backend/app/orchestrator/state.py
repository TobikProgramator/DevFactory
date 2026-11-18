"""Shared orchestration primitives: control-flow exceptions, checkpoints, artifacts, contexts."""
from __future__ import annotations

import asyncio
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select

from ..agents.catalog import author_for
from ..agents.runner import AgentOutcome
from ..core.db import session_scope
from ..core.events import emit
from ..execution.client import get_runner
from ..models import Artifact, Project, ProjectConfig, WorkflowCheckpoint, WorkflowExecution
from ..tools.base import ToolContext
from ..tools.git import record_commit

PHASES = ["requirements", "design", "planning", "implementation", "qa", "delivery", "done"]
# Serialises everything that writes to a project's main worktree (merges, platform commits).
main_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)


class WorkflowPause(Exception):
    """Stop cleanly at a safe point; the workflow can be resumed later."""

    def __init__(self, reason: str, status: str = "paused"):
        super().__init__(reason)
        self.reason = reason
        self.status = status


class WorkflowFailure(Exception):
    pass


def now() -> datetime:
    return datetime.now(timezone.utc)


def raise_for_outcome(outcome: AgentOutcome, what: str) -> None:
    """Translate non-success agent outcomes that should stop the whole workflow."""
    if outcome.status == "budget_exceeded":
        raise WorkflowPause(f"Budget exceeded during {what}: {outcome.error}")
    if outcome.status == "provider_unavailable":
        raise WorkflowPause(f"Model provider unavailable during {what}: {outcome.error}")
    if outcome.status == "interrupted":
        raise WorkflowPause(f"Stopped during {what}", status="interrupted")


async def load_project(project_id: str) -> tuple[Project, ProjectConfig]:
    async with session_scope() as db:
        project = await db.get(Project, uuid.UUID(project_id))
        if project is None:
            raise WorkflowFailure("project no longer exists")
        cfg = project.config
        if cfg is None:
            cfg = ProjectConfig(project_id=project.id, services=["postgres"])
            db.add(cfg)
            await db.flush()
        return project, cfg


def make_ctx(project_id: str, cfg: ProjectConfig, role: str, *, worktree: str = "main", branch: str = "main",
             task_id: uuid.UUID | None = None) -> ToolContext:
    return ToolContext(project_id=project_id, agent_role=role, worktree=worktree, branch=branch, task_id=task_id,
                       services=list(cfg.services or []), network_policy=cfg.network_policy, cpus=cfg.cpu_limit,
                       memory_mb=cfg.memory_mb, max_execution_seconds=cfg.max_execution_seconds)


async def checkpoint(workflow_id: uuid.UUID, phase: str, note: str, state_update: dict[str, Any] | None = None) -> None:
    """Atomically advance the workflow to `phase` and record a checkpoint row."""
    async with session_scope() as db:
        wf = await db.get(WorkflowExecution, workflow_id, with_for_update=True)
        if wf is None:
            return
        state = {**(wf.state or {}), **(state_update or {})}
        wf.phase, wf.state, wf.updated_at = phase, state, now()
        seq = (await db.execute(select(func.coalesce(func.max(WorkflowCheckpoint.seq), 0))
                                .where(WorkflowCheckpoint.workflow_id == workflow_id))).scalar_one() + 1
        db.add(WorkflowCheckpoint(workflow_id=workflow_id, seq=seq, phase=phase, note=note, state=state))
        project_id = wf.project_id
    await emit("checkpoint", f"Checkpoint: {note}", project_id=project_id, payload={"phase": phase})


async def get_state(workflow_id: uuid.UUID) -> dict[str, Any]:
    async with session_scope() as db:
        wf = await db.get(WorkflowExecution, workflow_id)
        return dict(wf.state or {}) if wf else {}


@dataclass
class Round:
    """Which round of work a workflow is.

    Round 1 builds the project from its brief. Every later round is a change request: the same team works on
    one requested change to the code that already exists. `since` is when the round began; a phase asks
    "has this round already produced X?" by looking only at what was created from then on.
    """
    number: int = 1
    request: str | None = None
    since: datetime | None = None
    # auto: not sized yet (the Tech Lead decides at the start of the round) | quick | full
    mode: str = "full"
    # The specialists the Tech Lead asked for when sizing the change. None means everyone (no sizing was done).
    team: frozenset[str] | None = None

    @property
    def is_change(self) -> bool:
        return self.number > 1

    @property
    def quick(self) -> bool:
        """A quick round skips everything small work does not need: the requirements, architecture and design
        documents, the security review and the Tech Lead's delivery review. It keeps what protects the code:
        a plan, implementation on a branch, review before merging, and the platform's own test run."""
        return self.mode == "quick"

    @property
    def sized(self) -> bool:
        """Whether the Tech Lead sized this round (and so decided who takes part). Rounds started before
        sizing existed, or explicitly asked to run the whole process, are not sized: everyone takes part."""
        return self.mode == "quick" or self.team is not None

    def needs(self, role: str) -> bool:
        """Whether this round involves a specialist. Work is delegated only to the agents a change needs."""
        if self.quick:
            return False
        return self.team is None or role in self.team

    @property
    def prefix(self) -> str:
        """Prepended to task keys so rounds never collide: T-001 in round 1, C2-T-001 in round 2."""
        return f"C{self.number}-" if self.is_change else ""

    def doc_path(self, path: str) -> str:
        """Round 1 writes the product's documents; a change keeps its own under docs/changes/NN/."""
        return f"docs/changes/{self.number:02d}/{path.rsplit('/', 1)[-1]}" if self.is_change else path


async def round_of(workflow_id: uuid.UUID) -> Round:
    async with session_scope() as db:
        wf = await db.get(WorkflowExecution, workflow_id)
        state = (wf.state or {}) if wf else {}
        number = int(state.get("round") or 1)
        mode = state.get("mode")
        team = state.get("team")
        if number <= 1:
            # The first build: nothing earlier to tell apart from, so no `since`. It is sized like any change.
            return Round(mode=mode if mode in ("auto", "quick") else "full",
                         team=frozenset(team) if isinstance(team, list) else None)
        return Round(number=number, request=str(state.get("request") or ""), since=wf.created_at,
                     mode=mode if mode in ("auto", "quick") else "full",
                     team=frozenset(team) if isinstance(team, list) else None)


async def save_artifact(project_id: str, kind: str, title: str, content: str, role: str | None,
                        path: str | None = None, data: dict | None = None) -> Artifact:
    async with session_scope() as db:
        version = (await db.execute(select(func.coalesce(func.max(Artifact.version), 0))
                                    .where(Artifact.project_id == uuid.UUID(project_id), Artifact.kind == kind)
                                    )).scalar_one() + 1
        art = Artifact(project_id=uuid.UUID(project_id), kind=kind, title=title[:200], content=content, path=path,
                       data=data or {}, created_by_role=role, version=version)
        db.add(art)
        await db.flush()
    await emit("artifact_created", f"{title} (v{version})", project_id=project_id, agent_role=role,
               payload={"kind": kind, "path": path, "version": version})
    return art


async def has_artifact(project_id: str, kind: str, since: datetime | None = None) -> bool:
    """Whether the document exists; with `since`, whether the current round has written it."""
    async with session_scope() as db:
        q = select(func.count()).select_from(Artifact).where(Artifact.project_id == uuid.UUID(project_id),
                                                             Artifact.kind == kind)
        if since is not None:
            q = q.where(Artifact.created_at >= since)
        return (await db.execute(q)).scalar_one() > 0


async def commit_to_main(project_id: str, files: dict[str, str], message: str, role: str | None) -> dict | None:
    """Write files into the main worktree and commit them, attributed to `role` (or the platform)."""
    runner = get_runner()
    async with main_locks[project_id]:
        for path, content in files.items():
            await runner.write_file(project_id, path, content, "main")
        name, email = author_for(role) if role else ("DevFactory", "platform@devfactory.local")
        res = await runner.git(project_id, "commit", worktree="main", message=message, author_name=name,
                               author_email=email)
    commit = res.get("commit")
    if commit:
        await record_commit(project_id, commit, "main", role, None)
        await emit("commit_created", f"{commit['sha'][:9]} {message[:120]}", project_id=project_id, agent_role=role,
                   payload={"sha": commit["sha"], "branch": "main", "files": len(commit["files"])})
    return commit
