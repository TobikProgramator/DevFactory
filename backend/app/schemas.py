"""Pydantic request/response schemas for the REST API."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---- account
class NotificationPrefs(BaseModel):
    agent_completion: bool = True
    failed_workflows: bool = True
    project_activity: bool = True
    security_alerts: bool = True


class Preferences(BaseModel):
    """Everything a person can set for themselves. Stored per user; unknown keys are dropped."""
    model_config = ConfigDict(extra="ignore")
    time_zone: str = Field("auto", max_length=64)
    date_format: Literal["short", "iso", "eu", "us"] = "short"
    landing_page: Literal["/", "/projects", "/agents", "/orchestration", "/tasks", "/git", "/testing", "/workspace",
                          "/environments", "/usage"] = "/"
    theme: Literal["dark", "light", "system"] = "dark"
    accent: Literal["violet", "coral", "cyan", "mint"] = "violet"
    density: Literal["comfortable", "compact"] = "comfortable"
    reduced_motion: Literal["system", "reduce"] = "system"
    notifications: NotificationPrefs = Field(default_factory=NotificationPrefs)

    @field_validator("time_zone")
    @classmethod
    def _known_zone(cls, v: str) -> str:
        if v == "auto":
            return v
        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError(f"unknown time zone {v!r}")
        return v


class PreferencesPatch(BaseModel):
    """A partial update: only the fields sent change."""
    model_config = ConfigDict(extra="forbid")
    time_zone: str | None = None
    date_format: str | None = None
    landing_page: str | None = None
    theme: str | None = None
    accent: str | None = None
    density: str | None = None
    reduced_motion: str | None = None
    notifications: dict[str, bool] | None = None


class ProfilePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str = Field(min_length=1, max_length=80)

    @field_validator("display_name")
    @classmethod
    def _clean(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("display name cannot be blank")
        if any(ord(c) < 32 or ord(c) == 127 for c in v):
            raise ValueError("display name contains control characters")
        return v


# ---- projects
class ProjectConfigIn(BaseModel):
    network_policy: Literal["off", "installs", "full"] | None = None
    services: list[Literal["postgres"]] | None = None
    max_task_iterations: int | None = Field(None, ge=1, le=10)
    max_repair_iterations: int | None = Field(None, ge=0, le=10)
    max_concurrent_agents: int | None = Field(None, ge=1, le=8)
    max_execution_seconds: int | None = Field(None, ge=30, le=3600)
    budget_usd: float | None = Field(None, ge=0)
    budget_tokens: int | None = Field(None, ge=0)
    cpu_limit: float | None = Field(None, gt=0, le=8)
    memory_mb: int | None = Field(None, ge=512, le=8192)
    ask_policy: Literal["never", "blockers"] | None = None
    approvals: dict[Literal["plan", "merge", "delivery"], bool] | None = None
    round_budget_usd: float | None = Field(None, gt=0)
    round_minutes: int | None = Field(None, ge=5, le=24 * 60)
    clear_budget_usd: bool = False
    clear_budget_tokens: bool = False
    clear_round_budget_usd: bool = False
    clear_round_minutes: bool = False
    confirm_full_network: bool = False


class ProjectConfigOut(ORM):
    network_policy: str
    services: list[str]
    max_task_iterations: int
    max_repair_iterations: int
    max_concurrent_agents: int
    max_execution_seconds: int
    budget_usd: float | None
    budget_tokens: int | None
    cpu_limit: float
    memory_mb: int
    ask_policy: str = "blockers"
    approvals: dict[str, bool] = {}
    round_budget_usd: float | None = None
    round_minutes: int | None = None


class ProjectIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(min_length=10, max_length=20_000)
    requirements: str = Field("", max_length=50_000)
    tech_stack: str = Field("", max_length=5_000)
    design_references: str = Field("", max_length=10_000)
    constraints: str = Field("", max_length=10_000)
    config: ProjectConfigIn = ProjectConfigIn()

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        return " ".join(v.split())


class RequirementOut(ORM):
    id: uuid.UUID
    kind: str
    content: str


class ProjectOut(ORM):
    id: uuid.UUID
    name: str
    slug: str
    description: str
    status: str
    created_at: datetime
    updated_at: datetime | None
    delivered_at: datetime | None


class ArtifactOut(ORM):
    id: uuid.UUID
    kind: str
    title: str
    content: str
    path: str | None
    data: dict[str, Any]
    created_by_role: str | None
    version: int
    created_at: datetime


class EventOut(ORM):
    id: uuid.UUID
    project_id: uuid.UUID | None
    type: str
    agent_role: str | None
    task_id: uuid.UUID | None
    message: str
    payload: dict[str, Any]
    created_at: datetime


# ---- workflow / tasks
class CheckpointOut(ORM):
    seq: int
    phase: str
    note: str
    created_at: datetime


class WorkflowOut(ORM):
    id: uuid.UUID
    project_id: uuid.UUID
    status: str
    phase: str
    state: dict[str, Any]
    repair_iteration: int
    pause_reason: str | None
    error: str | None
    started_at: datetime | None
    updated_at: datetime | None
    finished_at: datetime | None


class TaskOut(ORM):
    id: uuid.UUID
    project_id: uuid.UUID
    key: str
    title: str
    description: str
    agent_role: str
    type: str
    status: str
    complexity: str
    acceptance_criteria: list[Any]
    relevant_files: list[Any]
    branch: str | None
    iterations: int
    result_summary: str | None
    review_feedback: str | None
    error: str | None
    question: str | None = None
    escalations: int = 0
    created_by_role: str | None
    position: int
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    depends_on: list[str] = []


# ---- agents
class AgentConfigIn(BaseModel):
    provider_config_id: uuid.UUID | None = None
    model: str | None = Field(None, max_length=120)
    temperature: float | None = Field(None, ge=0, le=2)
    effort: Literal["low", "medium", "high", "xhigh", "max"] | None = None
    max_tokens: int = Field(16000, ge=256, le=128_000)
    max_turns: int = Field(60, ge=1, le=300)
    budget_usd: float | None = Field(None, ge=0)
    budget_tokens: int | None = Field(None, ge=0)


class AgentConfigOut(ORM):
    provider_config_id: uuid.UUID | None
    model: str | None
    temperature: float | None
    effort: str | None
    max_tokens: int
    max_turns: int
    budget_usd: float | None
    budget_tokens: int | None
    project_id: uuid.UUID | None


class AgentRunOut(ORM):
    id: uuid.UUID
    project_id: uuid.UUID
    agent_role: str
    task_id: uuid.UUID | None
    purpose: str
    status: str
    activity: str
    activity_detail: str | None
    provider: str | None
    model: str | None
    turns: int
    input_tokens: int
    output_tokens: int
    cost_usd: float | None
    error: str | None
    created_at: datetime
    finished_at: datetime | None


class AgentMessageOut(ORM):
    seq: int
    role: str
    kind: str
    from_role: str | None
    to_role: str | None
    content: str
    data: dict[str, Any]
    created_at: datetime


class ToolExecutionOut(ORM):
    id: uuid.UUID
    project_id: uuid.UUID
    agent_run_id: uuid.UUID | None
    agent_role: str
    task_id: uuid.UUID | None
    tool: str
    input: dict[str, Any]
    output_summary: str
    status: str
    duration_ms: int
    created_at: datetime


# ---- providers
class ProviderIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    kind: Literal["anthropic", "openai", "openai_compatible"]
    base_url: str | None = Field(None, max_length=500)
    api_key: str | None = Field(None, max_length=500)
    default_model: str | None = Field(None, max_length=120)
    timeout_seconds: int = Field(600, ge=10, le=3600)
    max_retries: int = Field(4, ge=0, le=10)
    is_default: bool = False
    enabled: bool = True
    confirm_external: bool = False

    @field_validator("base_url")
    @classmethod
    def check_url(cls, v: str | None) -> str | None:
        if v and not v.startswith(("http://", "https://")):
            raise ValueError("base_url must start with http:// or https://")
        return v or None


class ProviderPatch(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=80)
    base_url: str | None = Field(None, max_length=500)
    api_key: str | None = Field(None, max_length=500)
    clear_api_key: bool = False
    default_model: str | None = Field(None, max_length=120)
    timeout_seconds: int | None = Field(None, ge=10, le=3600)
    max_retries: int | None = Field(None, ge=0, le=10)
    is_default: bool | None = None
    enabled: bool | None = None
    confirm_external: bool = False


# ---- workspace
class TerminalIn(BaseModel):
    command: str = Field(min_length=1, max_length=4000)
    worktree: str = Field("main", max_length=64)
    install: bool = False
    timeout_seconds: int = Field(120, ge=1, le=1800)


class SearchIn(BaseModel):
    pattern: str = Field(min_length=1, max_length=500)
    worktree: str = "main"
    glob: str | None = None


class RollbackIn(BaseModel):
    sha: str = Field(min_length=7, max_length=40, pattern=r"^[0-9a-f]+$")
    confirm: str


class SettingsIn(BaseModel):
    max_concurrent_agents: int | None = Field(None, ge=1, le=16)
    pricing: dict[str, dict[str, float | None]] | None = None


class TestExecutionOut(ORM):
    id: uuid.UUID
    project_id: uuid.UUID
    task_id: uuid.UUID | None
    trigger: str
    kind: str
    command: str
    worktree: str
    exit_code: int | None
    passed: bool
    total: int | None
    failed: int | None
    skipped: int | None
    duration_ms: int
    output_tail: str
    data: dict[str, Any]
    created_at: datetime


class TestResultOut(ORM):
    name: str
    classname: str | None
    outcome: str
    duration_ms: int
    message: str | None


class CommitOut(ORM):
    sha: str
    branch: str
    message: str
    author_role: str | None
    task_id: uuid.UUID | None
    files: list[Any]
    is_merge: bool
    created_at: datetime


class MergeReviewOut(ORM):
    id: uuid.UUID
    task_id: uuid.UUID | None
    branch: str
    decision: str | None
    summary: str
    issues: list[Any]
    diff_stat: str
    status: str
    merge_sha: str | None
    conflicts: list[Any]
    created_at: datetime
