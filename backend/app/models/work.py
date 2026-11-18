import uuid
from datetime import datetime

from sqlalchemy import (Boolean, DateTime, Float, ForeignKey, Index, Integer, String, Text,
                        UniqueConstraint, text)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, TimestampMixin, UUIDMixin


class Agent(Base, UUIDMixin, TimestampMixin):
    """Catalogue of the ten specialist roles (seeded from app.agents.catalog)."""
    __tablename__ = "agents"
    role: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    description: Mapped[str] = mapped_column(Text, default="")


class AgentConfig(Base, UUIDMixin, TimestampMixin):
    """Model settings per agent. project_id NULL = global default; a row with a project overrides it."""
    __tablename__ = "agent_configs"
    __table_args__ = (
        Index("uq_agent_config_global", "agent_id", unique=True, postgresql_where=text("project_id IS NULL")),
        UniqueConstraint("agent_id", "project_id"),
    )
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), index=True)
    project_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    provider_config_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("provider_configs.id", ondelete="SET NULL"))
    model: Mapped[str | None] = mapped_column(String(120))
    temperature: Mapped[float | None] = mapped_column(Float)
    effort: Mapped[str | None] = mapped_column(String(16))
    max_tokens: Mapped[int] = mapped_column(Integer, default=16000)
    max_turns: Mapped[int] = mapped_column(Integer, default=60)
    budget_usd: Mapped[float | None] = mapped_column(Float)
    budget_tokens: Mapped[int | None] = mapped_column(Integer)


class WorkflowExecution(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "workflow_executions"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    # pending | running | paused | interrupted | completed | failed | cancelled
    status: Mapped[str] = mapped_column(String(24), default="pending", index=True)
    phase: Mapped[str] = mapped_column(String(32), default="requirements")
    state: Mapped[dict] = mapped_column(JSONB, default=dict)
    repair_iteration: Mapped[int] = mapped_column(Integer, default=0)
    pause_reason: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class WorkflowCheckpoint(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "workflow_checkpoints"
    workflow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workflow_executions.id", ondelete="CASCADE"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    phase: Mapped[str] = mapped_column(String(32))
    note: Mapped[str] = mapped_column(Text, default="")
    state: Mapped[dict] = mapped_column(JSONB, default=dict)


class Task(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "tasks"
    __table_args__ = (UniqueConstraint("project_id", "key"),)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    key: Mapped[str] = mapped_column(String(24))
    title: Mapped[str] = mapped_column(String(240))
    description: Mapped[str] = mapped_column(Text, default="")
    agent_role: Mapped[str] = mapped_column(String(40), index=True)
    type: Mapped[str] = mapped_column(String(24), default="feature")  # feature | bugfix | qa | docs | infra | security
    # pending | ready | in_progress | waiting | in_review | awaiting_merge | changes_requested | done | dropped | held
    # | needs_input | failed | blocked | cancelled
    # dropped: decided it cannot or need not be done (what follows goes ahead); held: stopped by the person;
    # needs_input: waiting for the person's answer to `question`; awaiting_merge: approved, waiting for the person.
    status: Mapped[str] = mapped_column(String(24), default="pending", index=True)
    complexity: Mapped[str] = mapped_column(String(8), default="M")
    acceptance_criteria: Mapped[list] = mapped_column(JSONB, default=list)
    relevant_files: Mapped[list] = mapped_column(JSONB, default=list)
    branch: Mapped[str | None] = mapped_column(String(160))
    worktree: Mapped[str | None] = mapped_column(String(64))
    iterations: Mapped[int] = mapped_column(Integer, default=0)
    # How many times the Tech Lead has stepped in because the task was stuck (bounded, see tasks.MAX_ESCALATIONS).
    escalations: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # A question for the person, while the task is needs_input.
    question: Mapped[str | None] = mapped_column(Text)
    result_summary: Mapped[str | None] = mapped_column(Text)
    review_feedback: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    parent_task_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"))
    created_by_role: Mapped[str | None] = mapped_column(String(40))
    position: Mapped[int] = mapped_column(Integer, default=0)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TaskDependency(Base):
    __tablename__ = "task_dependencies"
    task_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True)
    depends_on_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True,
                                                     index=True)


class AgentRun(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "agent_runs"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    agent_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("agents.id", ondelete="CASCADE"), index=True)
    agent_role: Mapped[str] = mapped_column(String(40), index=True)
    task_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"), index=True)
    workflow_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("workflow_executions.id", ondelete="SET NULL"))
    purpose: Mapped[str] = mapped_column(String(32))
    # running | completed | failed | interrupted | budget_exceeded | cancelled
    status: Mapped[str] = mapped_column(String(24), default="running", index=True)
    activity: Mapped[str] = mapped_column(String(24), default="thinking")  # thinking | executing | waiting | reviewing
    activity_detail: Mapped[str | None] = mapped_column(String(300))
    provider: Mapped[str | None] = mapped_column(String(80))
    model: Mapped[str | None] = mapped_column(String(120))
    turns: Mapped[int] = mapped_column(Integer, default=0)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[float | None] = mapped_column(Float)
    result: Mapped[dict | None] = mapped_column(JSONB)
    error: Mapped[str | None] = mapped_column(Text)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AgentMessage(Base, UUIDMixin, TimestampMixin):
    """Sanitised transcript of an agent run (also carries agent-to-agent consultations)."""
    __tablename__ = "agent_messages"
    agent_run_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("agent_runs.id", ondelete="CASCADE"), index=True)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    role: Mapped[str] = mapped_column(String(16))  # user | assistant | tool
    kind: Mapped[str] = mapped_column(String(24), default="message")  # message | tool_call | tool_result | consult
    from_role: Mapped[str | None] = mapped_column(String(40))
    to_role: Mapped[str | None] = mapped_column(String(40))
    content: Mapped[str] = mapped_column(Text, default="")
    data: Mapped[dict] = mapped_column(JSONB, default=dict)


class ToolExecution(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "tool_executions"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    agent_run_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("agent_runs.id", ondelete="CASCADE"), index=True)
    agent_role: Mapped[str] = mapped_column(String(40), index=True)
    task_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"))
    tool: Mapped[str] = mapped_column(String(48), index=True)
    input: Mapped[dict] = mapped_column(JSONB, default=dict)
    output_summary: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16), default="ok")  # ok | error | denied
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)


class ApiUsage(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "api_usage"
    project_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    agent_run_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("agent_runs.id", ondelete="SET NULL"))
    agent_role: Mapped[str | None] = mapped_column(String(40), index=True)
    task_id: Mapped[uuid.UUID | None] = mapped_column(nullable=True)
    provider: Mapped[str] = mapped_column(String(80))
    model: Mapped[str] = mapped_column(String(120), index=True)
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_read_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_write_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[float | None] = mapped_column(Float)  # NULL when pricing is unknown
    latency_ms: Mapped[int] = mapped_column(Integer, default=0)
    success: Mapped[bool] = mapped_column(Boolean, default=True)
    error_type: Mapped[str | None] = mapped_column(String(80))
