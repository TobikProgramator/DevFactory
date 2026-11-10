"""Usage and cost analytics. Costs are estimates; calls with unknown pricing are reported as such."""
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.db import get_db
from ..models import ApiUsage, DockerEnvironment, Project, User
from ..providers import pricing
from .deps import current_user

router = APIRouter(prefix="/usage", tags=["usage"])
TOKENS = ApiUsage.input_tokens + ApiUsage.output_tokens + ApiUsage.cache_read_tokens + ApiUsage.cache_write_tokens
OK = ApiUsage.success.is_(True)


def _agg():
    return [func.count().label("requests"),
            func.coalesce(func.sum(ApiUsage.input_tokens), 0).label("input_tokens"),
            func.coalesce(func.sum(ApiUsage.output_tokens), 0).label("output_tokens"),
            func.coalesce(func.sum(ApiUsage.cache_read_tokens), 0).label("cache_read_tokens"),
            func.coalesce(func.sum(ApiUsage.cache_write_tokens), 0).label("cache_write_tokens"),
            func.sum(ApiUsage.cost_usd).label("cost_usd"),
            func.coalesce(func.sum(case((ApiUsage.success.is_(False), 1), else_=0)), 0).label("failed"),
            func.coalesce(func.sum(case((OK & ApiUsage.cost_usd.is_(None), 1), else_=0)), 0).label("unpriced")]


def _row(r) -> dict:
    d = dict(r._mapping)
    d["cost_usd"] = float(d["cost_usd"]) if d.get("cost_usd") is not None else None
    for k in ("requests", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "failed",
              "unpriced"):
        d[k] = int(d[k] or 0)
    d["total_tokens"] = d["input_tokens"] + d["output_tokens"] + d["cache_read_tokens"] + d["cache_write_tokens"]
    return d


@router.get("/summary")
async def summary(project_id: uuid.UUID | None = None, days: int = Query(30, ge=1, le=365),
                  db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    since = datetime.now(timezone.utc) - timedelta(days=days)
    where = [ApiUsage.created_at >= since]
    if project_id:
        where.append(ApiUsage.project_id == project_id)
    totals = _row((await db.execute(select(*_agg()).where(*where))).one())
    by_agent = [_row(r) for r in await db.execute(select(ApiUsage.agent_role.label("agent_role"), *_agg())
                                                  .where(*where).group_by(ApiUsage.agent_role))]
    by_model = [_row(r) for r in await db.execute(
        select(ApiUsage.model.label("model"), ApiUsage.provider.label("provider"), *_agg()).where(*where)
        .group_by(ApiUsage.model, ApiUsage.provider))]
    for m in by_model:
        m["priced"] = pricing.lookup(m["model"]) is not None
    by_project = [_row(r) for r in await db.execute(
        select(ApiUsage.project_id.label("project_id"), Project.name.label("project_name"), *_agg())
        .join(Project, Project.id == ApiUsage.project_id, isouter=True).where(*where)
        .group_by(ApiUsage.project_id, Project.name))]
    for p in by_project:
        p["project_id"] = str(p["project_id"]) if p["project_id"] else None
    day = func.date_trunc("day", ApiUsage.created_at).label("day")
    series = []
    for r in await db.execute(select(day, *_agg()).where(*where).group_by(day).order_by(day)):
        d = _row(r)
        d["day"] = d["day"].date().isoformat()
        series.append(d)
    q = select(func.coalesce(func.sum(DockerEnvironment.exec_seconds), 0.0),
               func.coalesce(func.sum(DockerEnvironment.exec_count), 0))
    if project_id:
        q = q.where(DockerEnvironment.project_id == project_id)
    exec_seconds, exec_count = (await db.execute(q)).one()
    errors = [{"error_type": e, "count": n} for e, n in await db.execute(
        select(ApiUsage.error_type, func.count()).where(*where, ApiUsage.success.is_(False))
        .group_by(ApiUsage.error_type))]
    return {"days": days, "totals": totals, "by_agent": sorted(by_agent, key=lambda x: -x["total_tokens"]),
            "by_model": sorted(by_model, key=lambda x: -x["total_tokens"]),
            "by_project": sorted(by_project, key=lambda x: -x["total_tokens"]), "timeseries": series,
            "docker": {"exec_seconds": float(exec_seconds), "exec_count": int(exec_count)}, "errors": errors,
            "cost_note": "Costs are estimates from list prices. Calls to models without a known price are counted "
                         "in tokens only and excluded from cost totals."}


@router.get("/pricing")
async def pricing_table(user: User = Depends(current_user)) -> list[dict]:
    return pricing.table()
