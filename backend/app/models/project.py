import uuid
from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base, TimestampMixin, UUIDMixin


class Project(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "projects"
    owner_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    slug: Mapped[str] = mapped_column(String(140), unique=True)
    description: Mapped[str] = mapped_column(Text, default="")
    # draft | running | paused | interrupted | delivered | failed | cancelled
    status: Mapped[str] = mapped_column(String(24), default="draft", index=True)
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    requirements: Mapped[list["ProjectRequirement"]] = relationship(cascade="all, delete-orphan", lazy="selectin")
    config: Mapped["ProjectConfig"] = relationship(cascade="all, delete-orphan", uselist=False, lazy="selectin")


class ProjectRequirement(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "project_requirements"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(32))  # requirements | tech_stack | design_reference | constraints
    content: Mapped[str] = mapped_column(Text)


class ProjectConfig(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "project_configs"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), unique=True)
    network_policy: Mapped[str] = mapped_column(String(16), default="installs")  # off | installs | full
    services: Mapped[list] = mapped_column(JSONB, default=list)
    max_task_iterations: Mapped[int] = mapped_column(Integer, default=3)
    max_repair_iterations: Mapped[int] = mapped_column(Integer, default=3)
    max_concurrent_agents: Mapped[int] = mapped_column(Integer, default=6)
    max_execution_seconds: Mapped[int] = mapped_column(Integer, default=600)
    budget_usd: Mapped[float | None] = mapped_column(Float)
    budget_tokens: Mapped[int | None] = mapped_column(Integer)
    cpu_limit: Mapped[float] = mapped_column(Float, default=2.0)
    memory_mb: Mapped[int] = mapped_column(Integer, default=2048)
    # When agents ask the person instead of deciding themselves: never | blockers.
    ask_policy: Mapped[str] = mapped_column(String(16), default="blockers", server_default="blockers")
    # Where the workflow stops for the person's approval: {"plan": bool, "merge": bool, "delivery": bool}.
    approvals: Mapped[dict] = mapped_column(JSONB, default=dict, server_default="{}")
    # Per round of work: pause and ask once it has cost this much, or run this long.
    round_budget_usd: Mapped[float | None] = mapped_column(Float)
    round_minutes: Mapped[int | None] = mapped_column(Integer)


class Artifact(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "artifacts"
    __table_args__ = (UniqueConstraint("project_id", "kind", "version"),)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(40), index=True)
    title: Mapped[str] = mapped_column(String(200))
    content: Mapped[str] = mapped_column(Text, default="")
    path: Mapped[str | None] = mapped_column(String(400))
    data: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_by_role: Mapped[str | None] = mapped_column(String(40))
    version: Mapped[int] = mapped_column(Integer, default=1)


class Event(Base, UUIDMixin, TimestampMixin):
    """Persistent activity feed. Every row is emitted by real backend activity."""
    __tablename__ = "events"
    project_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    type: Mapped[str] = mapped_column(String(48), index=True)
    agent_role: Mapped[str | None] = mapped_column(String(40))
    task_id: Mapped[uuid.UUID | None] = mapped_column(nullable=True)
    message: Mapped[str] = mapped_column(Text, default="")
    payload: Mapped[dict] = mapped_column(JSONB, default=dict)
