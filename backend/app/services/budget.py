"""Budget enforcement. Checked before every model call; exceeding a budget pauses the workflow."""
from __future__ import annotations

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from datetime import datetime, timezone

from ..models import Agent, AgentConfig, AgentRun, ApiUsage, ProjectConfig, WorkflowExecution

TOKENS = ApiUsage.input_tokens + ApiUsage.output_tokens + ApiUsage.cache_read_tokens + ApiUsage.cache_write_tokens


class BudgetExceeded(Exception):
    def __init__(self, scope: str, detail: str):
        super().__init__(detail)
        self.scope = scope
        self.detail = detail


async def effective_agent_config(db: AsyncSession, role: str, project_id: uuid.UUID | None) -> tuple[Agent, AgentConfig]:
    agent = (await db.execute(select(Agent).where(Agent.role == role))).scalar_one()
    rows = (await db.execute(select(AgentConfig).where(AgentConfig.agent_id == agent.id))).scalars().all()
    override = next((r for r in rows if project_id and r.project_id == project_id), None)
    base = next((r for r in rows if r.project_id is None), None)
    cfg = override or base
    if cfg is None:
        cfg = AgentConfig(agent_id=agent.id)
        db.add(cfg)
        await db.flush()
    return agent, cfg


async def _spend(db: AsyncSession, project_id: uuid.UUID, role: str | None = None) -> tuple[float, int]:
    q = select(func.coalesce(func.sum(ApiUsage.cost_usd), 0.0), func.coalesce(func.sum(TOKENS), 0)) \
        .where(ApiUsage.project_id == project_id)
    if role:
        q = q.where(ApiUsage.agent_role == role)
    cost, tokens = (await db.execute(q)).one()
    return float(cost or 0), int(tokens or 0)


async def check_budgets(db: AsyncSession, project_id: uuid.UUID, role: str, agent_cfg: AgentConfig) -> None:
    """Raise BudgetExceeded when the project's or the agent's configured budget is used up.

    USD budgets only count calls whose price is known; token budgets always apply.
    """
    pc = (await db.execute(select(ProjectConfig).where(ProjectConfig.project_id == project_id))).scalar_one_or_none()
    if pc and (pc.budget_usd is not None or pc.budget_tokens is not None):
        cost, tokens = await _spend(db, project_id)
        if pc.budget_usd is not None and cost >= pc.budget_usd:
            raise BudgetExceeded("project", f"Project budget of ${pc.budget_usd:.2f} reached (${cost:.2f} spent).")
        if pc.budget_tokens is not None and tokens >= pc.budget_tokens:
            raise BudgetExceeded("project", f"Project token budget of {pc.budget_tokens:,} reached ({tokens:,} used).")
    if agent_cfg.budget_usd is not None or agent_cfg.budget_tokens is not None:
        cost, tokens = await _spend(db, project_id, role)
        if agent_cfg.budget_usd is not None and cost >= agent_cfg.budget_usd:
            raise BudgetExceeded("agent", f"{role} budget of ${agent_cfg.budget_usd:.2f} reached on this project "
                                          f"(${cost:.2f} spent).")
        if agent_cfg.budget_tokens is not None and tokens >= agent_cfg.budget_tokens:
            raise BudgetExceeded("agent", f"{role} token budget of {agent_cfg.budget_tokens:,} reached on this "
                                          f"project ({tokens:,} used).")


ROUND_BUDGET = "Round budget"
ROUND_TIME = "Round time limit"


async def check_round_budget(db: AsyncSession, workflow_id: uuid.UUID | None) -> None:
    """Raise BudgetExceeded when this round of work has cost or run more than the project allows before asking.

    Each resume after such a pause grants the same amount again: the cost limit grows by one more budget, and the
    time limit counts from the moment the round was last started.
    """
    if workflow_id is None:
        return
    wf = await db.get(WorkflowExecution, workflow_id)
    if wf is None:
        return
    pc = (await db.execute(select(ProjectConfig).where(ProjectConfig.project_id == wf.project_id))).scalar_one_or_none()
    if pc is None or (pc.round_budget_usd is None and pc.round_minutes is None):
        return
    state = wf.state or {}
    if pc.round_budget_usd is not None:
        allowed = pc.round_budget_usd * (1 + int(state.get("budget_extensions") or 0))
        spent = (await db.execute(select(func.coalesce(func.sum(ApiUsage.cost_usd), 0.0))
                                  .join(AgentRun, AgentRun.id == ApiUsage.agent_run_id)
                                  .where(AgentRun.workflow_id == wf.id))).scalar_one()
        if float(spent or 0) >= allowed:
            raise BudgetExceeded("round", f"{ROUND_BUDGET} of ${allowed:.2f} reached (${float(spent):.2f} spent). "
                                          "Resume to allow the same amount again.")
    if pc.round_minutes is not None and state.get("run_started_at"):
        since = datetime.fromisoformat(state["run_started_at"])
        minutes = (datetime.now(timezone.utc) - since).total_seconds() / 60
        if minutes >= pc.round_minutes:
            raise BudgetExceeded("round", f"{ROUND_TIME} of {pc.round_minutes} minutes reached. Resume to give it "
                                          f"another {pc.round_minutes} minutes.")
