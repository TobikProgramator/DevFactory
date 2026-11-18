import re
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.db import get_db
from ..core.events import emit
from ..execution.client import RunnerError, get_runner
from ..models import (AgentMessage, AgentRun, ApiUsage, Artifact, Event, Project, ProjectConfig, ProjectRequirement,
                      Task, TaskDependency, User, WorkflowExecution, utcnow)
from ..orchestrator import manager
from ..schemas import (ArtifactOut, EventOut, ProjectConfigIn, ProjectConfigOut, ProjectIn, ProjectOut, RequirementOut,
                       WorkflowOut)
from .deps import audit, current_user, get_project

router = APIRouter(prefix="/projects", tags=["projects"])
TOKENS = ApiUsage.input_tokens + ApiUsage.output_tokens + ApiUsage.cache_read_tokens + ApiUsage.cache_write_tokens


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:100] or "project"


async def project_summaries(db: AsyncSession, projects: list[Project]) -> list[dict]:
    ids = [p.id for p in projects]
    if not ids:
        return []
    counts: dict[uuid.UUID, dict[str, int]] = {}
    for pid, status, n in (await db.execute(select(Task.project_id, Task.status, func.count())
                                            .where(Task.project_id.in_(ids)).group_by(Task.project_id, Task.status))):
        counts.setdefault(pid, {})[status] = n
    usage = {pid: (cost, tokens, calls) for pid, cost, tokens, calls in await db.execute(
        select(ApiUsage.project_id, func.sum(ApiUsage.cost_usd), func.coalesce(func.sum(TOKENS), 0), func.count())
        .where(ApiUsage.project_id.in_(ids)).group_by(ApiUsage.project_id))}
    wfs: dict[uuid.UUID, WorkflowExecution] = {}
    for wf in (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id.in_(ids))
                                .order_by(WorkflowExecution.created_at))).scalars():
        wfs[wf.project_id] = wf
    running = {pid: n for pid, n in await db.execute(
        select(AgentRun.project_id, func.count()).where(AgentRun.project_id.in_(ids), AgentRun.status == "running")
        .group_by(AgentRun.project_id))}
    out = []
    for p in projects:
        c = counts.get(p.id, {})
        total = sum(c.values())
        cost, tokens, calls = usage.get(p.id, (None, 0, 0))
        wf = wfs.get(p.id)
        bad = c.get("failed", 0) + c.get("blocked", 0)
        health = "idle" if not wf else ("failing" if p.status in ("failed", "needs_attention") or bad
                                        else "attention" if p.status in ("paused", "interrupted") else "healthy")
        out.append({**ProjectOut.model_validate(p).model_dump(mode="json"),
                    "tasks": {"total": total, "done": c.get("done", 0), "failed": bad,
                              "active": c.get("in_progress", 0) + c.get("in_review", 0) + c.get("waiting", 0), "by_status": c},
                    "workflow": {"status": wf.status, "phase": wf.phase, "pause_reason": wf.pause_reason,
                                 "error": wf.error} if wf else None,
                    "usage": {"cost_usd": float(cost) if cost is not None else None, "tokens": int(tokens),
                              "requests": calls},
                    "running_agents": running.get(p.id, 0), "health": health,
                    "is_running": manager.is_running(str(p.id))})
    return out


@router.get("")
async def list_projects(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> list[dict]:
    rows = (await db.execute(select(Project).order_by(Project.created_at.desc()))).scalars().all()
    return await project_summaries(db, list(rows))


@router.post("", status_code=201)
async def create_project(body: ProjectIn, request: Request, db: AsyncSession = Depends(get_db),
                         user: User = Depends(current_user)) -> dict:
    if body.config.network_policy == "full" and not body.config.confirm_full_network:
        raise HTTPException(400, "Unrestricted network access for generated code requires explicit confirmation "
                                 "(confirm_full_network).")
    base = slugify(body.name)
    slug, n = base, 1
    while (await db.execute(select(func.count()).select_from(Project).where(Project.slug == slug))).scalar_one():
        n += 1
        slug = f"{base}-{n}"
    project = Project(owner_id=user.id, name=body.name, slug=slug, description=body.description, status="draft")
    db.add(project)
    await db.flush()
    for kind, text in (("requirements", body.requirements), ("tech_stack", body.tech_stack),
                       ("design_reference", body.design_references), ("constraints", body.constraints)):
        if text.strip():
            db.add(ProjectRequirement(project_id=project.id, kind=kind, content=text.strip()))
    cfg = body.config.model_dump(exclude_none=True, exclude={"clear_budget_usd", "clear_budget_tokens",
                                                              "clear_round_budget_usd", "clear_round_minutes",
                                                              "confirm_full_network"})
    cfg.setdefault("services", ["postgres"])
    db.add(ProjectConfig(project_id=project.id, **cfg))
    await audit(db, request, "project.create", "project", str(project.id), {"name": body.name})
    await db.commit()
    repo_ready = True
    try:
        await get_runner().init_project(str(project.id))
    except RunnerError:
        repo_ready = False  # created lazily when the workflow starts
    await emit("project_created", f"Project created: {project.name}", project_id=project.id)
    return {"id": str(project.id), "slug": slug, "repository_ready": repo_ready}


@router.get("/{project_id}")
async def get_project_detail(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> dict:
    summary = (await project_summaries(db, [project]))[0]
    wf = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == project.id)
                           .order_by(WorkflowExecution.created_at.desc()).limit(1))).scalar_one_or_none()
    return {**summary,
            "requirements": [RequirementOut.model_validate(r).model_dump(mode="json") for r in project.requirements],
            "config": ProjectConfigOut.model_validate(project.config).model_dump() if project.config else None,
            "workflow_detail": WorkflowOut.model_validate(wf).model_dump(mode="json") if wf else None}


@router.patch("/{project_id}/config", response_model=ProjectConfigOut)
async def update_config(body: ProjectConfigIn, request: Request, project: Project = Depends(get_project),
                        db: AsyncSession = Depends(get_db)) -> ProjectConfig:
    cfg = project.config
    if body.network_policy == "full" and cfg.network_policy != "full" and not body.confirm_full_network:
        raise HTTPException(400, "Enabling unrestricted network access requires explicit confirmation.")
    data = body.model_dump(exclude_none=True, exclude={"clear_budget_usd", "clear_budget_tokens", "clear_round_budget_usd",
                                                       "clear_round_minutes", "confirm_full_network"})
    if "approvals" in data:
        data["approvals"] = {**(cfg.approvals or {}), **data["approvals"]}
    for k, v in data.items():
        setattr(cfg, k, v)
    for flag, field in (("clear_budget_usd", "budget_usd"), ("clear_budget_tokens", "budget_tokens"),
                        ("clear_round_budget_usd", "round_budget_usd"), ("clear_round_minutes", "round_minutes")):
        if getattr(body, flag):
            setattr(cfg, field, None)
    project.updated_at = utcnow()
    await audit(db, request, "project.config_update", "project", str(project.id), data)
    return cfg


@router.delete("/{project_id}")
async def delete_project(request: Request, confirm: str = Query(..., description="Must equal the project name"),
                         project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> dict:
    """Destructive: requires the caller to repeat the project name. Removes containers, volumes and files."""
    if confirm != project.name:
        raise HTTPException(400, "Confirmation does not match the project name.")
    if manager.is_running(str(project.id)):
        raise HTTPException(409, "Cancel the running workflow before deleting the project.")
    try:
        await get_runner().destroy_project(str(project.id))
    except RunnerError as exc:
        raise HTTPException(502, f"Could not remove the project's sandbox resources: {exc.detail}") from exc
    await audit(db, request, "project.delete", "project", str(project.id), {"name": project.name})
    await db.execute(delete(Project).where(Project.id == project.id))
    return {"deleted": True}


@router.get("/{project_id}/artifacts", response_model=list[ArtifactOut])
async def list_artifacts(project: Project = Depends(get_project), kind: str | None = None,
                         db: AsyncSession = Depends(get_db)) -> list[Artifact]:
    q = select(Artifact).where(Artifact.project_id == project.id)
    if kind:
        q = q.where(Artifact.kind == kind)
    rows = (await db.execute(q.order_by(Artifact.kind, Artifact.version.desc()))).scalars().all()
    latest: dict[str, Artifact] = {}
    for a in rows:
        latest.setdefault(a.kind, a)
    return list(latest.values()) if not kind else list(rows)


@router.get("/{project_id}/events", response_model=list[EventOut])
async def project_events(project: Project = Depends(get_project), limit: int = Query(200, le=1000),
                         type: str | None = None, db: AsyncSession = Depends(get_db)) -> list[Event]:
    q = select(Event).where(Event.project_id == project.id)
    if type:
        q = q.where(Event.type == type)
    return list((await db.execute(q.order_by(Event.created_at.desc()).limit(limit))).scalars())


@router.get("/{project_id}/graph")
async def orchestration_graph(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> dict:
    """Nodes and edges for the orchestration view: agents, tasks, dependencies and real communications."""
    tasks = (await db.execute(select(Task).where(Task.project_id == project.id).order_by(Task.position))).scalars().all()
    by_id = {t.id: t for t in tasks}
    deps = (await db.execute(select(TaskDependency).where(TaskDependency.task_id.in_(by_id)))).scalars().all() \
        if by_id else []
    runs = (await db.execute(select(AgentRun.agent_role, AgentRun.status, AgentRun.activity, AgentRun.purpose,
                                    AgentRun.task_id).where(AgentRun.project_id == project.id)
                             .order_by(AgentRun.created_at))).all()
    agents: dict[str, dict] = {}
    for role, status, activity, purpose, task_id in runs:
        a = agents.setdefault(role, {"role": role, "runs": 0, "status": "idle", "purpose": None, "task_id": None})
        a["runs"] += 1
        if status == "running":
            a.update(status=activity, purpose=purpose, task_id=str(task_id) if task_id else None)
        elif a["status"] not in ("thinking", "executing", "reviewing", "waiting"):
            a["status"] = "failed" if status == "failed" else "completed"
    comms = (await db.execute(
        select(AgentMessage.from_role, AgentMessage.to_role, func.count(), func.max(AgentMessage.created_at))
        .where(AgentMessage.project_id == project.id, AgentMessage.kind == "consult")
        .group_by(AgentMessage.from_role, AgentMessage.to_role))).all()
    return {
        "tasks": [{"id": str(t.id), "key": t.key, "title": t.title, "status": t.status, "agent_role": t.agent_role,
                   "type": t.type, "iterations": t.iterations} for t in tasks],
        "dependencies": [{"from": str(d.depends_on_id), "to": str(d.task_id)} for d in deps],
        "agents": list(agents.values()),
        "communications": [{"from": f, "to": t, "count": n, "last": last.isoformat() if last else None}
                           for f, t, n, last in comms if f and t],
    }
