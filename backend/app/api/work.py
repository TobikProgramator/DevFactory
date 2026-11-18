"""Workflow control, task board and agent workforce endpoints."""
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..agents.catalog import ROLES
from ..agents.prompts import system_prompt
from ..core.db import get_db
from ..models import (Agent, AgentConfig, AgentMessage, AgentRun, ApiUsage, MergeReview, Project, Task,
                      TaskDependency, ToolExecution, User, WorkflowCheckpoint, WorkflowExecution, utcnow)
from ..orchestrator import manager
from ..schemas import (AgentConfigIn, AgentConfigOut, AgentMessageOut, AgentRunOut, CheckpointOut, MergeReviewOut,
                       TaskOut, ToolExecutionOut, WorkflowOut)
from ..services.budget import effective_agent_config
from ..services.readiness import brief_missing, brief_state, describe, workflow_readiness
from .deps import audit, current_user, get_project

router = APIRouter(tags=["work"])
TOKENS = ApiUsage.input_tokens + ApiUsage.output_tokens + ApiUsage.cache_read_tokens + ApiUsage.cache_write_tokens
LIVE = ("thinking", "executing", "reviewing", "waiting")


# ------------------------------------------------------------------ workflows
@router.get("/projects/{project_id}/workflow")
async def get_workflow(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> dict:
    wf = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == project.id)
                           .order_by(WorkflowExecution.created_at.desc()).limit(1))).scalar_one_or_none()
    if wf is None:
        return {"workflow": None, "checkpoints": [], "is_running": False}
    cps = (await db.execute(select(WorkflowCheckpoint).where(WorkflowCheckpoint.workflow_id == wf.id)
                            .order_by(WorkflowCheckpoint.seq.desc()).limit(100))).scalars().all()
    return {"workflow": WorkflowOut.model_validate(wf).model_dump(mode="json"),
            "checkpoints": [CheckpointOut.model_validate(c).model_dump(mode="json") for c in cps],
            "is_running": manager.is_running(str(project.id))}


@router.get("/projects/{project_id}/workflow/readiness")
async def workflow_ready(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db),
                         user: User = Depends(current_user)) -> dict:
    """Whether every agent has a usable provider and model. `can_fix` says whether the caller may set them."""
    return {**await workflow_readiness(db, project.id), "can_fix": user.is_admin}


class ChangeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request: str = Field(min_length=10, max_length=20_000)
    # auto: the Tech Lead sizes the request and picks the process (small: plan, implement, review, test; large:
    # also requirements, architecture and design documents, a security review and a delivery review).
    # full: skip the sizing and always run the whole process.
    mode: Literal["auto", "full"] = "auto"


@router.post("/projects/{project_id}/changes", status_code=201)
async def request_change(body: ChangeIn, request: Request, project: Project = Depends(get_project),
                         db: AsyncSession = Depends(get_db)):
    """Start a new round of work on a project that has already been built: the whole team, on one change."""
    text = body.request.strip()
    if brief_missing(text):
        raise HTTPException(422, "Describe the change you want, in at least a sentence.")
    ready = await workflow_readiness(db, project.id)
    blockers = [p for p in ready["problems"] if p["kind"] != "no_brief"]  # the request itself is the brief here
    if blockers:
        return JSONResponse({"detail": "The agents cannot run yet. " + describe({"problems": blockers}),
                             "code": "not_ready", "problems": blockers}, status_code=409)
    await audit(db, request, "workflow.change_request", "project", str(project.id), {"length": len(text)})
    await db.commit()
    try:
        wf = await manager.start_change(str(project.id), text, body.mode)
    except manager.WorkflowConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"status": "running", "workflow_id": str(wf.id), "phase": wf.phase, "round": (wf.state or {}).get("round")}


def parallel_stats(spans: list[tuple[float, float]]) -> dict | None:
    """How much agent work overlapped in a round, from (start, end) times of its agent runs, in seconds.

    `wall_seconds` runs from the first agent starting to the last finishing; `agent_seconds` adds up every run, so
    `avg_parallel` is how many agents were working on average, and `peak_parallel` the most at any one moment.
    """
    spans = [(a, b) for a, b in spans if b >= a]
    if not spans:
        return None
    wall = max(b for _, b in spans) - min(a for a, _ in spans)
    busy = sum(b - a for a, b in spans)
    peak = level = 0
    # Ends sort before starts at the same instant, so back-to-back runs do not count as overlapping.
    for _, delta in sorted([(a, 1) for a, _ in spans] + [(b, -1) for _, b in spans], key=lambda e: (e[0], e[1])):
        level += delta
        peak = max(peak, level)
    return {"runs": len(spans), "wall_seconds": round(wall), "agent_seconds": round(busy),
            "avg_parallel": round(busy / wall, 2) if wall > 0 else 1.0, "peak_parallel": peak}


@router.get("/projects/{project_id}/rounds")
async def list_rounds(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> list[dict]:
    """Every round of work on the project, newest first: the first build, then each change request."""
    rows = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == project.id)
                             .order_by(WorkflowExecution.created_at.desc()))).scalars().all()
    spans: dict[uuid.UUID, list[tuple[float, float]]] = {}
    clock = utcnow()
    for wf_id, start, end in (await db.execute(
            select(AgentRun.workflow_id, AgentRun.created_at, AgentRun.finished_at)
            .where(AgentRun.project_id == project.id, AgentRun.workflow_id.is_not(None)))).all():
        spans.setdefault(wf_id, []).append((start.timestamp(), (end or clock).timestamp()))
    return [{"id": str(w.id), "stats": parallel_stats(spans.get(w.id, [])), "round": int((w.state or {}).get("round") or 1), "mode": (w.state or {}).get("mode") or "full", "sizing": (w.state or {}).get("sizing"), "team": (w.state or {}).get("team"),
             "request": (w.state or {}).get("request") or None, "status": w.status, "phase": w.phase,
             "ready": (w.state or {}).get("ready"), "started_at": w.created_at.isoformat(),
             "finished_at": w.finished_at.isoformat() if w.finished_at else None} for w in rows]


class BriefIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(min_length=10, max_length=20_000)


@router.put("/projects/{project_id}/brief")
async def set_brief(body: BriefIn, request: Request, project: Project = Depends(get_project),
                    db: AsyncSession = Depends(get_db)) -> dict:
    """Say what the agents should do. Possible until the requirements document has been written from it."""
    text = body.description.strip()
    if brief_missing(text):
        raise HTTPException(422, "Describe what the agents should do, in at least a sentence.")
    if not (await brief_state(db, project))["editable"]:
        raise HTTPException(409, "The agents have already written the requirements from the brief, so it can no longer be changed.")
    if manager.is_running(str(project.id)):
        raise HTTPException(409, "Pause the workflow before changing the brief.")
    project.description = text
    await audit(db, request, "project.brief_update", "project", str(project.id), {"length": len(text)})
    return {"description": text}


@router.post("/projects/{project_id}/workflow/{action}")
async def control_workflow(action: str, request: Request, project: Project = Depends(get_project),
                           db: AsyncSession = Depends(get_db)):
    pid = str(project.id)
    if action in ("start", "resume"):
        # Refuse to start a run that would pause on its first model call. The interface checks first and offers
        # the fix; this is the same rule for every other caller.
        ready = await workflow_readiness(db, project.id)
        if not ready["ready"]:
            return JSONResponse({"detail": "The agents cannot run yet. " + describe(ready), "code": "not_ready",
                                 "problems": ready["problems"]}, status_code=409)
    await audit(db, request, f"workflow.{action}", "project", pid)
    await db.commit()
    if action in ("start", "resume"):
        try:
            wf = await manager.start(pid)
        except manager.WorkflowConflict as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"status": "running", "workflow_id": str(wf.id), "phase": wf.phase}
    if action in ("pause", "cancel"):
        if await manager.request_stop(pid, action):
            return {"status": f"{action}_requested"}
        if action == "cancel" and await manager.cancel_idle(pid):
            return {"status": "cancelled"}
        raise HTTPException(409, "No running workflow for this project.")
    raise HTTPException(404, f"Unknown workflow action {action!r}")


# ---------------------------------------------------------------------- tasks
async def _tasks_out(db: AsyncSession, tasks: list[Task]) -> list[dict]:
    ids = [t.id for t in tasks]
    deps: dict[uuid.UUID, list[str]] = {}
    if ids:
        rows = await db.execute(select(TaskDependency.task_id, Task.key)
                                .join(Task, Task.id == TaskDependency.depends_on_id)
                                .where(TaskDependency.task_id.in_(ids)))
        for tid, key in rows:
            deps.setdefault(tid, []).append(key)
    return [{**TaskOut.model_validate(t).model_dump(mode="json"), "depends_on": sorted(deps.get(t.id, []))}
            for t in tasks]


@router.get("/tasks")
async def list_tasks(project_id: uuid.UUID | None = None, status: str | None = None,
                     limit: int = Query(500, le=2000), db: AsyncSession = Depends(get_db),
                     user: User = Depends(current_user)) -> list[dict]:
    q = select(Task)
    if project_id:
        q = q.where(Task.project_id == project_id)
    if status:
        q = q.where(Task.status == status)
    rows = (await db.execute(q.order_by(Task.project_id, Task.position).limit(limit))).scalars().all()
    return await _tasks_out(db, list(rows))


@router.get("/tasks/{task_id}")
async def get_task(task_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    task = await db.get(Task, task_id)
    if task is None:
        raise HTTPException(404, "Task not found")
    runs = (await db.execute(select(AgentRun).where(AgentRun.task_id == task_id).order_by(AgentRun.created_at.desc())
                             )).scalars().all()
    reviews = (await db.execute(select(MergeReview).where(MergeReview.task_id == task_id)
                                .order_by(MergeReview.created_at.desc()))).scalars().all()
    return {"task": (await _tasks_out(db, [task]))[0],
            "runs": [AgentRunOut.model_validate(r).model_dump(mode="json") for r in runs],
            "reviews": [MergeReviewOut.model_validate(r).model_dump(mode="json") for r in reviews]}


@router.post("/tasks/{task_id}/retry")
async def retry_task(task_id: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db),
                     user: User = Depends(current_user)) -> dict:
    """Human override: give a failed or blocked task a fresh retry budget. Runs when the workflow resumes."""
    task = await db.get(Task, task_id)
    if task is None:
        raise HTTPException(404, "Task not found")
    if task.status not in ("failed", "blocked"):
        raise HTTPException(409, f"Only failed or blocked tasks can be retried (task is {task.status}).")
    task.status, task.iterations, task.error, task.finished_at = "pending", 0, None, None
    # Everything blocked behind it, however far down the chain, waits for it again instead of staying blocked.
    dependents, frontier = [], [task.id]
    while frontier:
        found = (await db.execute(select(Task).join(TaskDependency, TaskDependency.task_id == Task.id)
                                  .where(TaskDependency.depends_on_id.in_(frontier), Task.status == "blocked"))
                 ).scalars().all()
        found = [d for d in found if d not in dependents]
        for d in found:
            d.status, d.error, d.finished_at = "pending", None, None
        dependents += found
        frontier = [d.id for d in found]
    await audit(db, request, "task.retry", "task", str(task.id), {"key": task.key})
    return {"status": "pending", "unblocked": [d.key for d in dependents]}


# --------------------------------------------------------------------- agents
async def _agent_stats(db: AsyncSession, project_id: uuid.UUID | None) -> dict[str, dict]:
    stats: dict[str, dict] = {r: {"tokens": 0, "cost_usd": None, "requests": 0, "runs": 0, "seconds": 0.0}
                              for r in ROLES}
    q = select(ApiUsage.agent_role, func.coalesce(func.sum(TOKENS), 0), func.sum(ApiUsage.cost_usd), func.count())
    if project_id:
        q = q.where(ApiUsage.project_id == project_id)
    for role, tokens, cost, n in await db.execute(q.group_by(ApiUsage.agent_role)):
        if role in stats:
            stats[role].update(tokens=int(tokens), cost_usd=float(cost) if cost is not None else None, requests=n)
    q = select(AgentRun.agent_role, func.count(),
               func.coalesce(func.sum(func.extract("epoch", func.coalesce(AgentRun.finished_at, func.now())
                                                   - AgentRun.created_at)), 0))
    if project_id:
        q = q.where(AgentRun.project_id == project_id)
    for role, n, seconds in await db.execute(q.group_by(AgentRun.agent_role)):
        if role in stats:
            stats[role].update(runs=n, seconds=float(seconds))
    return stats


@router.get("/agents")
async def list_agents(project_id: uuid.UUID | None = None, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> list[dict]:
    stats = await _agent_stats(db, project_id)
    out = []
    for role, r in ROLES.items():
        _, cfg = await effective_agent_config(db, role, project_id)
        q = select(AgentRun).where(AgentRun.agent_role == role)
        if project_id:
            q = q.where(AgentRun.project_id == project_id)
        live = (await db.execute(q.where(AgentRun.status == "running").order_by(AgentRun.created_at.desc()))
                ).scalars().all()
        last = (await db.execute(q.where(AgentRun.status != "running").order_by(AgentRun.created_at.desc()).limit(1))
                ).scalar_one_or_none()
        current = live[0] if live else None
        status = current.activity if current and current.activity in LIVE else \
            ("thinking" if current else ("idle" if not last else
                                         {"completed": "completed", "failed": "failed"}.get(last.status, "idle")))

        async def task_ref(run: AgentRun | None) -> dict | None:
            if run is None:
                return None
            task = await db.get(Task, run.task_id) if run.task_id else None
            return {"run_id": str(run.id), "project_id": str(run.project_id), "purpose": run.purpose,
                    "task_key": task.key if task else None, "task_title": task.title if task else None,
                    "started_at": run.created_at.isoformat(),
                    "finished_at": run.finished_at.isoformat() if run.finished_at else None, "status": run.status}

        out.append({"role": role, "name": r.name, "description": r.description, "icon": r.icon,
                    "tools": sorted(r.tools), "builder": r.builder, "status": status,
                    "activity_detail": current.activity_detail if current else None,
                    "active_runs": len(live), "current": await task_ref(current),
                    "last_completed": await task_ref(last),
                    "config": AgentConfigOut.model_validate(cfg).model_dump(mode="json"), **stats[role]})
    return out


@router.get("/agents/{role}")
async def get_agent(role: str, project_id: uuid.UUID | None = None, db: AsyncSession = Depends(get_db),
                    user: User = Depends(current_user)) -> dict:
    if role not in ROLES:
        raise HTTPException(404, "Unknown agent role")
    r = ROLES[role]
    _, cfg = await effective_agent_config(db, role, project_id)
    q = select(AgentRun).where(AgentRun.agent_role == role)
    if project_id:
        q = q.where(AgentRun.project_id == project_id)
    runs = (await db.execute(q.order_by(AgentRun.created_at.desc()).limit(50))).scalars().all()
    stats = (await _agent_stats(db, project_id))[role]
    # The stats carry a run *count* under "runs"; expose it as run_count so it cannot overwrite the run list.
    return {**stats, "run_count": stats["runs"],
            "role": role, "name": r.name, "description": r.description, "icon": r.icon, "tools": sorted(r.tools),
            "can_install": r.can_install, "builder": r.builder,
            "system_prompt": system_prompt(role, "<result tool>", services=["postgres"]),
            "config": AgentConfigOut.model_validate(cfg).model_dump(mode="json"),
            "runs": [AgentRunOut.model_validate(x).model_dump(mode="json") for x in runs]}


@router.put("/agents/{role}/config", response_model=AgentConfigOut)
async def set_agent_config(role: str, body: AgentConfigIn, request: Request, project_id: uuid.UUID | None = None,
                           db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> AgentConfig:
    if role not in ROLES:
        raise HTTPException(404, "Unknown agent role")
    if project_id is None and not user.is_admin:
        raise HTTPException(403, "Only an administrator can change platform-wide agent settings.")
    if project_id is not None:
        await get_project(project_id, db, user)  # the caller must be able to see the project
    agent = (await db.execute(select(Agent).where(Agent.role == role))).scalar_one()
    cond = AgentConfig.project_id == project_id if project_id else AgentConfig.project_id.is_(None)
    cfg = (await db.execute(select(AgentConfig).where(AgentConfig.agent_id == agent.id, cond))).scalar_one_or_none()
    if cfg is None:
        cfg = AgentConfig(agent_id=agent.id, project_id=project_id)
        db.add(cfg)
    for k, v in body.model_dump().items():
        setattr(cfg, k, (v or None) if k == "model" else v)
    cfg.created_at = cfg.created_at or utcnow()
    await audit(db, request, "agent.config_update", "agent", role, body.model_dump(mode="json"))
    await db.flush()
    return cfg


@router.get("/agent-runs", response_model=list[AgentRunOut])
async def list_runs(project_id: uuid.UUID | None = None, role: str | None = None, status: str | None = None,
                    limit: int = Query(100, le=500), db: AsyncSession = Depends(get_db),
                    user: User = Depends(current_user)) -> list[AgentRun]:
    q = select(AgentRun)
    if project_id:
        q = q.where(AgentRun.project_id == project_id)
    if role:
        q = q.where(AgentRun.agent_role == role)
    if status:
        q = q.where(AgentRun.status == status)
    return list((await db.execute(q.order_by(AgentRun.created_at.desc()).limit(limit))).scalars())


@router.get("/agent-runs/{run_id}")
async def get_run(run_id: uuid.UUID, db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Sanitised view of one run: the brief, model replies, and every tool call with its result summary."""
    run = await db.get(AgentRun, run_id)
    if run is None:
        raise HTTPException(404, "Run not found")
    msgs = (await db.execute(select(AgentMessage).where(AgentMessage.agent_run_id == run_id)
                             .order_by(AgentMessage.seq).limit(2000))).scalars().all()
    tools = (await db.execute(select(ToolExecution).where(ToolExecution.agent_run_id == run_id)
                              .order_by(ToolExecution.created_at).limit(2000))).scalars().all()
    calls = (await db.execute(select(ApiUsage).where(ApiUsage.agent_run_id == run_id).order_by(ApiUsage.created_at)
                              )).scalars().all()
    task = await db.get(Task, run.task_id) if run.task_id else None
    return {"run": {**AgentRunOut.model_validate(run).model_dump(mode="json"), "result": run.result,
                    "task_key": task.key if task else None, "task_title": task.title if task else None},
            "messages": [AgentMessageOut.model_validate(m).model_dump(mode="json") for m in msgs],
            "tool_executions": [ToolExecutionOut.model_validate(t).model_dump(mode="json") for t in tools],
            "api_calls": [{"model": c.model, "provider": c.provider, "input_tokens": c.input_tokens,
                           "output_tokens": c.output_tokens, "cache_read_tokens": c.cache_read_tokens,
                           "cache_write_tokens": c.cache_write_tokens, "cost_usd": c.cost_usd,
                           "latency_ms": c.latency_ms, "success": c.success, "error_type": c.error_type,
                           "created_at": c.created_at.isoformat()} for c in calls]}


@router.get("/tool-executions", response_model=list[ToolExecutionOut])
async def list_tool_executions(project_id: uuid.UUID | None = None, role: str | None = None,
                               tool: str | None = None, limit: int = Query(200, le=1000),
                               db: AsyncSession = Depends(get_db),
                               user: User = Depends(current_user)) -> list[ToolExecution]:
    q = select(ToolExecution)
    if project_id:
        q = q.where(ToolExecution.project_id == project_id)
    if role:
        q = q.where(ToolExecution.agent_role == role)
    if tool:
        q = q.where(ToolExecution.tool == tool)
    return list((await db.execute(q.order_by(ToolExecution.created_at.desc()).limit(limit))).scalars())
