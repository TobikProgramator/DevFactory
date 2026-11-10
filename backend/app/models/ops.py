import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, TimestampMixin, UUIDMixin


class GitCommit(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "git_commits"
    __table_args__ = (UniqueConstraint("project_id", "sha"),)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    sha: Mapped[str] = mapped_column(String(40))
    branch: Mapped[str] = mapped_column(String(160))
    message: Mapped[str] = mapped_column(Text, default="")
    author_role: Mapped[str | None] = mapped_column(String(40), index=True)
    task_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"))
    files: Mapped[list] = mapped_column(JSONB, default=list)
    is_merge: Mapped[bool] = mapped_column(Boolean, default=False)


class MergeReview(Base, UUIDMixin, TimestampMixin):
    """Internal merge request: a task branch reviewed by the Tech Lead before integration."""
    __tablename__ = "merge_reviews"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    task_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), index=True)
    branch: Mapped[str] = mapped_column(String(160))
    reviewer_run_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("agent_runs.id", ondelete="SET NULL"))
    decision: Mapped[str | None] = mapped_column(String(24))  # approved | changes_requested
    summary: Mapped[str] = mapped_column(Text, default="")
    issues: Mapped[list] = mapped_column(JSONB, default=list)
    diff_stat: Mapped[str] = mapped_column(Text, default="")
    # open | merged | changes_requested | conflict
    status: Mapped[str] = mapped_column(String(24), default="open", index=True)
    merge_sha: Mapped[str | None] = mapped_column(String(40))
    conflicts: Mapped[list] = mapped_column(JSONB, default=list)


class TestExecution(Base, UUIDMixin, TimestampMixin):
    __test__ = False  # not a pytest class
    __tablename__ = "test_executions"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    task_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"))
    agent_run_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("agent_runs.id", ondelete="SET NULL"))
    trigger: Mapped[str] = mapped_column(String(16), default="agent")  # agent | platform | user
    kind: Mapped[str] = mapped_column(String(24), default="tests")  # tests | build | browser | setup
    command: Mapped[str] = mapped_column(Text)
    worktree: Mapped[str] = mapped_column(String(64), default="main")
    exit_code: Mapped[int | None] = mapped_column(Integer)
    passed: Mapped[bool] = mapped_column(Boolean, default=False)
    total: Mapped[int | None] = mapped_column(Integer)
    failed: Mapped[int | None] = mapped_column(Integer)
    skipped: Mapped[int | None] = mapped_column(Integer)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    output_tail: Mapped[str] = mapped_column(Text, default="")
    data: Mapped[dict] = mapped_column(JSONB, default=dict)


class TestResult(Base, UUIDMixin):
    __test__ = False
    __tablename__ = "test_results"
    execution_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("test_executions.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(400))
    classname: Mapped[str | None] = mapped_column(String(400))
    outcome: Mapped[str] = mapped_column(String(16))  # passed | failed | error | skipped
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    message: Mapped[str | None] = mapped_column(Text)


class DockerEnvironment(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "docker_environments"
    __table_args__ = (UniqueConstraint("project_id", "container_name"),)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    worktree: Mapped[str] = mapped_column(String(64))
    container_name: Mapped[str] = mapped_column(String(120))
    kind: Mapped[str] = mapped_column(String(16), default="sandbox")  # sandbox | preview
    status: Mapped[str] = mapped_column(String(24), default="running")
    image: Mapped[str | None] = mapped_column(String(160))
    host_port: Mapped[int | None] = mapped_column(Integer)
    limits: Mapped[dict] = mapped_column(JSONB, default=dict)
    exec_count: Mapped[int] = mapped_column(Integer, default=0)
    exec_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
