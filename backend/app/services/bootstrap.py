"""Idempotent startup seeding: agent catalogue, default agent configs, default provider rows."""
from sqlalchemy import select

from ..agents.catalog import ROLES
from ..core.db import session_scope
from ..models import Agent, AgentConfig, ProviderConfig


async def seed() -> None:
    async with session_scope() as db:
        existing = {a.role: a for a in (await db.execute(select(Agent))).scalars()}
        for role, r in ROLES.items():
            agent = existing.get(role)
            if agent is None:
                agent = Agent(role=role, name=r.name, description=r.description)
                db.add(agent)
                await db.flush()
            else:
                agent.name, agent.description = r.name, r.description
            has_cfg = (await db.execute(select(AgentConfig).where(AgentConfig.agent_id == agent.id,
                                                                   AgentConfig.project_id.is_(None)))
                       ).scalar_one_or_none()
            if has_cfg is None:
                db.add(AgentConfig(agent_id=agent.id))
        if not (await db.execute(select(ProviderConfig))).scalars().first():
            db.add(ProviderConfig(name="Anthropic", kind="anthropic", is_default=True))
            db.add(ProviderConfig(name="OpenAI", kind="openai"))
