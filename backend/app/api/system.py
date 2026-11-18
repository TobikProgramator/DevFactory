"""System health, overview dashboard, settings, audit log and the global activity feed."""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.db import get_db
from ..core.redis import get_redis
from ..execution.client import RunnerError, get_runner
from ..models import (AgentRun, ApiUsage, AuditEvent, Event, Project, ProviderConfig, SystemSetting, Task, User)
from ..orchestrator.tasks import set_global_concurrency
from ..providers import pricing, registry
from ..schemas import EventOut, SettingsIn
from .deps import audit, current_user, require_admin
from .projects import project_summaries

router = APIRouter(tags=["system"])
TOKENS = ApiUsage.input_tokens + ApiUsage.output_tokens + ApiUsage.cache_read_tokens + ApiUsage.cache_write_tokens
DEFAULT_SETTINGS = {"max_concurrent_agents": 8, "pricing": {}}


async def load_settings(db: AsyncSession) -> dict:
    row = await db.get(SystemSetting, "platform")
    return {**DEFAULT_SETTINGS, **(row.value if row else {})}


async def apply_settings(db: AsyncSession) -> dict:
    s = await load_settings(db)
    set_global_concurrency(s["max_concurrent_agents"])
    pricing.set_overrides(s.get("pricing"))
    return s


@router.get("/health")
async def health(db: AsyncSession = Depends(get_db)) -> dict:
    """Unauthenticated liveness/readiness. Reports component state only; no configuration details."""
    out: dict = {"database": "ok", "redis": "ok", "runner": "ok", "sandbox_image": "unknown"}
    try:
        await db.execute(text("SELECT 1"))
    except Exception:
        out["database"] = "error"
    try:
        await get_redis().ping()
    except Exception:
        out["redis"] = "error"
    try:
        h = await get_runner().health()
        out["sandbox_image"] = h["sandbox_image"]["status"]
    except RunnerError:
        out["runner"] = "error"
    out["status"] = "ok" if all(out[k] == "ok" for k in ("database", "redis", "runner")) else "degraded"
    return out


@router.get("/system/status")
async def system_status(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    base = await health(db)
    detail = ""
    try:
        detail = (await get_runner().health())["sandbox_image"].get("detail", "")
    except RunnerError as exc:
        detail = exc.detail
    providers = (await db.execute(select(ProviderConfig).where(ProviderConfig.enabled.is_(True)))).scalars().all()
    ready = [p.name for p in providers if registry.build(p).configured]
    return {**base, "sandbox_detail": detail, "providers_configured": ready, "llm_ready": bool(ready)}


@router.get("/overview")
async def overview(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    projects = list((await db.execute(select(Project).order_by(Project.created_at.desc()))).scalars())
    summaries = await project_summaries(db, projects)
    task_counts = {s: n for s, n in await db.execute(select(Task.status, func.count()).group_by(Task.status))}
    running = (await db.execute(
        select(AgentRun, Project.name, Task.key, Task.title)
        .join(Project, Project.id == AgentRun.project_id).join(Task, Task.id == AgentRun.task_id, isouter=True)
        .where(AgentRun.status == "running").order_by(AgentRun.created_at.desc()).limit(20))).all()
    day = datetime.now(timezone.utc) - timedelta(hours=24)

    async def usage(since: datetime | None) -> dict:
        q = select(func.count(), func.coalesce(func.sum(TOKENS), 0), func.sum(ApiUsage.cost_usd)) \
            .where(ApiUsage.success.is_(True))
        if since:
            q = q.where(ApiUsage.created_at >= since)
        n, tokens, cost = (await db.execute(q)).one()
        return {"requests": n, "tokens": int(tokens), "cost_usd": float(cost) if cost is not None else None}

    events = (await db.execute(select(Event).order_by(Event.created_at.desc()).limit(40))).scalars().all()
    return {
        "projects": {"total": len(projects),
                     "active": sum(p["is_running"] for p in summaries),
                     "delivered": sum(p["status"] == "delivered" for p in summaries), "items": summaries[:12]},
        "tasks": {"completed": task_counts.get("done", 0),
                  "failed": task_counts.get("failed", 0) + task_counts.get("blocked", 0),
                  "active": task_counts.get("in_progress", 0) + task_counts.get("in_review", 0) + task_counts.get("waiting", 0),
                  "total": sum(task_counts.values())},
        "running_agents": [{"run_id": str(r.id), "role": r.agent_role, "purpose": r.purpose, "activity": r.activity,
                            "detail": r.activity_detail, "project_id": str(r.project_id), "project_name": pname,
                            "task_key": key, "task_title": title, "model": r.model,
                            "started_at": r.created_at.isoformat()} for r, pname, key, title in running],
        "usage": {"all_time": await usage(None), "last_24h": await usage(day)},
        "recent_events": [EventOut.model_validate(e).model_dump(mode="json") for e in events],
    }


@router.get("/events", response_model=list[EventOut])
async def global_events(limit: int = Query(100, le=500), db: AsyncSession = Depends(get_db),
                        user: User = Depends(current_user)) -> list[Event]:
    return list((await db.execute(select(Event).order_by(Event.created_at.desc()).limit(limit))).scalars())


@router.get("/settings")
async def get_settings_api(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    return await load_settings(db)


@router.put("/settings")
async def put_settings(body: SettingsIn, request: Request, db: AsyncSession = Depends(get_db),
                       user: User = Depends(require_admin)) -> dict:
    current = await load_settings(db)
    if body.max_concurrent_agents is not None:
        current["max_concurrent_agents"] = body.max_concurrent_agents
    if body.pricing is not None:
        current["pricing"] = {m: p for m, p in body.pricing.items()
                              if p.get("input") is not None and p.get("output") is not None}
    row = await db.get(SystemSetting, "platform")
    if row is None:
        db.add(SystemSetting(key="platform", value=current))
    else:
        row.value = current
    await audit(db, request, "settings.update", "settings", "platform", body.model_dump(exclude_none=True))
    await db.flush()
    return await apply_settings(db)


@router.get("/audit")
async def audit_log(limit: int = Query(200, le=1000), db: AsyncSession = Depends(get_db),
                    user: User = Depends(require_admin)) -> list[dict]:
    rows = (await db.execute(select(AuditEvent, User.username).join(User, User.id == AuditEvent.user_id, isouter=True)
                             .order_by(AuditEvent.created_at.desc()).limit(limit))).all()
    return [{"id": str(a.id), "action": a.action, "target_type": a.target_type, "target_id": a.target_id,
             "detail": a.detail, "ip": a.ip, "username": name, "created_at": a.created_at.isoformat()}
            for a, name in rows]
