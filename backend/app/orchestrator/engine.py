"""Workflow state machine: runs phases in order from the last checkpoint."""
from __future__ import annotations

import asyncio
import uuid

from sqlalchemy import func, select, update

from ..agents.runner import STOP_KEY
from ..core.db import session_scope
from ..core.events import emit
from ..core.logging import get_logger
from ..core.redis import get_redis
from ..execution.client import RunnerError, get_runner
from ..models import AgentRun, Project, ProjectConfig, Task, WorkflowExecution
from .delivery import phase_delivery
from .planning import phase_design, phase_planning, phase_requirements
from .qa import phase_qa
from .state import PHASES, WorkflowFailure, WorkflowPause, checkpoint, now
from .tasks import run_implementation

log = get_logger("orchestrator.engine")
HANDLERS = {"requirements": phase_requirements, "design": phase_design, "planning": phase_planning,
            "implementation": run_implementation, "qa": phase_qa, "delivery": phase_delivery}
IN_FLIGHT = ("in_progress", "in_review", "changes_requested", "waiting")


async def release_in_flight(project_id: uuid.UUID, reason: str) -> None:
    """Return half-done work to a resumable state. Branches and worktrees keep the partial work."""
    async with session_scope() as db:
        # An attempt that was cut off mid-implementation does not count against the retry budget.
        await db.execute(update(Task).where(Task.project_id == project_id, Task.status == "in_progress")
                         .values(iterations=func.greatest(Task.iterations - 1, 0)))
        # Back to pending, not ready: a task that started early must not run again before what it builds on.
        await db.execute(update(Task).where(Task.project_id == project_id, Task.status.in_(IN_FLIGHT))
                         .values(status="pending"))
        await db.execute(update(AgentRun).where(AgentRun.project_id == project_id, AgentRun.status == "running")
                         .values(status="interrupted", error=reason, finished_at=now(), activity="idle"))


async def _finish(wf_id: uuid.UUID, project_id: uuid.UUID, status: str, *, reason: str | None = None,
                  error: str | None = None, project_status: str | None = None) -> None:
    async with session_scope() as db:
        wf = await db.get(WorkflowExecution, wf_id)
        wf.status, wf.pause_reason, wf.error, wf.updated_at = status, reason, error, now()
        if status in ("completed", "failed", "cancelled"):
            wf.finished_at = now()
        if project_status:
            project = await db.get(Project, project_id)
            if project:
                project.status, project.updated_at = project_status, now()


async def run_workflow(project_id: str, wf_id: uuid.UUID) -> None:
    pid = uuid.UUID(project_id)
    redis = get_redis()
    await redis.delete(STOP_KEY.format(project_id=project_id))
    async with session_scope() as db:
        wf = await db.get(WorkflowExecution, wf_id)
        wf.status, wf.pause_reason, wf.error = "running", None, None
        wf.started_at = wf.started_at or now()
        phase = wf.phase
        project = await db.get(Project, pid)
        project.status, project.updated_at = "running", now()
    await emit("workflow_started", f"Workflow running from phase '{phase}'", project_id=project_id,
               payload={"phase": phase, "workflow_id": str(wf_id)})
    try:
        try:
            await get_runner().init_project(project_id)
        except RunnerError as exc:
            raise WorkflowPause(f"Execution service unavailable: {exc.detail}") from exc
        while phase != "done":
            await approval_gate(project_id, wf_id, phase)
            await emit("phase_started", f"Phase: {phase}", project_id=project_id, payload={"phase": phase})
            await HANDLERS[phase](project_id, wf_id)
            nxt = PHASES[PHASES.index(phase) + 1]
            await checkpoint(wf_id, nxt, f"{phase} complete")
            await emit("phase_completed", f"Phase complete: {phase}", project_id=project_id, payload={"phase": phase})
            phase = nxt
        await _finish(wf_id, pid, "completed")
        await emit("workflow_completed", "Workflow completed", project_id=project_id)
    except WorkflowPause as pause:
        mode = await redis.get(STOP_KEY.format(project_id=project_id))
        await release_in_flight(pid, pause.reason)
        if mode == "cancel":
            await _finish(wf_id, pid, "cancelled", reason="Cancelled by user", project_status="cancelled")
            await emit("workflow_cancelled", "Workflow cancelled", project_id=project_id)
        else:
            status = "paused"
            await _finish(wf_id, pid, status, reason=pause.reason, project_status="paused")
            await emit("workflow_paused", f"Workflow paused: {pause.reason}", project_id=project_id,
                       payload={"reason": pause.reason})
    except asyncio.CancelledError:
        # Process shutdown: leave a resumable record. Shielded so the write survives cancellation.
        await asyncio.shield(_interrupted(wf_id, pid))
        raise
    except WorkflowFailure as exc:
        await release_in_flight(pid, str(exc))
        await _finish(wf_id, pid, "failed", error=str(exc), project_status="failed")
        await emit("workflow_failed", f"Workflow failed: {exc}", project_id=project_id)
    except Exception as exc:
        log.exception("workflow_crashed", project_id=project_id)
        await release_in_flight(pid, repr(exc))
        await _finish(wf_id, pid, "failed", error=f"{exc.__class__.__name__}: {exc}", project_status="failed")
        await emit("workflow_failed", f"Workflow crashed: {exc.__class__.__name__}: {exc}"[:500],
                   project_id=project_id)
    finally:
        await redis.delete(STOP_KEY.format(project_id=project_id))


GATES = {"implementation": ("plan", "The plan is ready for your approval. Review, edit or skip tasks, then "
                                    "approve to start building."),
         "delivery": ("delivery", "The work is built and verified. Approve to write the delivery summary.")}


async def approval_gate(project_id: str, wf_id: uuid.UUID, phase: str) -> None:
    """Stop before a phase the person asked to approve, unless they already have."""
    gate = GATES.get(phase)
    if gate is None:
        return
    name, reason = gate
    async with session_scope() as db:
        wf = await db.get(WorkflowExecution, wf_id)
        cfg = (await db.execute(select(ProjectConfig).where(ProjectConfig.project_id == wf.project_id))).scalar_one()
        if not (cfg.approvals or {}).get(name) or (wf.state or {}).get(f"{name}_approved"):
            return
        wf.state = {**(wf.state or {}), "awaiting": name}
    await emit("approval_requested", reason, project_id=project_id, payload={"gate": name})
    raise WorkflowPause(f"Waiting for your approval: {reason}")


async def _interrupted(wf_id: uuid.UUID, pid: uuid.UUID) -> None:
    await release_in_flight(pid, "backend stopped")
    await _finish(wf_id, pid, "interrupted", reason="Backend stopped while the workflow was running",
                  project_status="interrupted")
