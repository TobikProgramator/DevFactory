"""Can a project's workflow actually run? Checked before starting, so a missing key or model is a question
answered up front rather than a run that pauses half a minute in.

The check resolves every agent's provider and model exactly as the agent runner does.
"""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..agents.catalog import ROLES
from ..models import Artifact, GitHubRepoConnection, Project, WorkflowExecution
from ..providers import registry
from ..providers.base import ProviderError
from .budget import effective_agent_config


MIN_BRIEF = 10


def brief_missing(description: str | None) -> bool:
    """True when a project has no real brief: empty, too short, or the placeholder older imports were given.
    Agents handed a non-brief do not stop; they invent work. So this blocks the start."""
    text = " ".join((description or "").split())
    return len(text) < MIN_BRIEF or (text.startswith("Imported from the GitHub repository")
                                     and "Describe the change you want" in text)


async def brief_state(db: AsyncSession, project: Project) -> dict:
    """The brief the agents would work from, and whether the person should be asked to confirm it first.

    It is confirmed on the first start of a project that works on a GitHub repository: there the brief is a
    change to someone's existing code, and a wrong or stale one costs real work. Once the requirements document
    exists the brief has been consumed and can no longer be edited.
    """
    started = (await db.execute(select(WorkflowExecution.id).where(WorkflowExecution.project_id == project.id).limit(1))).first()
    written = (await db.execute(select(Artifact.id).where(Artifact.project_id == project.id, Artifact.kind == "prd").limit(1))).first()
    on_repo = (await db.execute(select(GitHubRepoConnection.owner, GitHubRepoConnection.name).where(
        GitHubRepoConnection.project_id == project.id))).first()
    missing = brief_missing(project.description)
    return {"text": "" if missing else project.description, "missing": missing, "editable": written is None,
            "confirm": written is None and (missing or (on_repo is not None and started is None)),
            "repository": f"{on_repo[0]}/{on_repo[1]}" if on_repo else None}


async def workflow_readiness(db: AsyncSession, project_id: uuid.UUID) -> dict:
    """{"ready", "problems", "brief"}: one problem per provider (or per missing provider), listing the agents
    affected, plus one when there is no brief.

    kind "no_brief": nothing says what to build or change; fixable by writing it.
    kind "no_model": the provider works but neither it nor the agent names a model; fixable by choosing a default.
    kind "no_provider": no usable provider (none added, disabled, or no API key); fixed in Settings.
    """
    problems: dict[str, dict] = {}
    project = await db.get(Project, project_id)
    brief = await brief_state(db, project)
    if brief["missing"] and brief["editable"]:
        problems["no_brief"] = {"kind": "no_brief", "provider_id": None, "provider_name": None, "provider_kind": None,
                                "message": "The project has no brief: nothing says what the agents should do.", "agents": []}
    for role, spec in ROLES.items():
        _, cfg = await effective_agent_config(db, role, project_id)
        try:
            _, pcfg = await registry.resolve(db, cfg.provider_config_id)
        except ProviderError as exc:
            p = problems.setdefault("no_provider", {"kind": "no_provider", "provider_id": None, "provider_name": None,
                                                    "provider_kind": None, "message": str(exc), "agents": []})
            p["agents"].append(spec.name)
            continue
        if not (cfg.model or registry.default_model(pcfg)):
            p = problems.setdefault(str(pcfg.id), {
                "kind": "no_model", "provider_id": str(pcfg.id), "provider_name": pcfg.name, "provider_kind": pcfg.kind,
                "message": f"No model is chosen for {pcfg.name}.", "agents": []})
            p["agents"].append(spec.name)
    return {"ready": not problems, "problems": list(problems.values()), "brief": brief}


def describe(readiness: dict) -> str:
    return " ".join(p["message"] + (f" ({len(p['agents'])} agent{'s' if len(p['agents']) != 1 else ''} affected.)" if p["agents"] else "")
                    for p in readiness["problems"])
