"""Controlled tool system: registry, per-role permission check, audit logging.

Every invocation, permitted or not, becomes a ToolExecution row tied to the agent,
project and task, and an activity event derived from what actually happened.
"""
from __future__ import annotations

import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from ..agents.catalog import ROLES, author_for
from ..core.db import session_scope
from ..core.events import emit
from ..core.logging import get_logger
from ..core.security import redact
from ..execution.client import RunnerError, get_runner
from ..models import ToolExecution
from ..providers.base import ToolSpec

log = get_logger("tools")
MAX_RESULT_CHARS = 24_000


@dataclass
class ToolContext:
    project_id: str
    agent_role: str
    worktree: str = "main"
    agent_run_id: uuid.UUID | None = None
    task_id: uuid.UUID | None = None
    branch: str = "main"
    services: list[str] = field(default_factory=list)
    network_policy: str = "installs"
    cpus: float = 2.0
    memory_mb: int = 2048
    max_execution_seconds: int = 600

    @property
    def env_spec(self) -> dict[str, Any]:
        return {"worktree": self.worktree, "services": self.services, "network": self.network_policy,
                "limits": {"cpus": self.cpus, "memory_mb": self.memory_mb}}

    @property
    def author(self) -> tuple[str, str]:
        return author_for(self.agent_role)

    @property
    def runner(self):
        return get_runner()


@dataclass
class ToolOutput:
    content: str
    is_error: bool = False
    event: tuple[str, str] | None = None     # (event type, message)
    payload: dict[str, Any] = field(default_factory=dict)


class ToolError(Exception):
    """Raised by handlers for expected, model-correctable failures."""


Handler = Callable[[ToolContext, dict[str, Any]], Awaitable[ToolOutput | str]]


@dataclass
class Tool:
    name: str
    description: str
    schema: dict[str, Any]
    handler: Handler

    @property
    def spec(self) -> ToolSpec:
        return ToolSpec(self.name, self.description, self.schema)


REGISTRY: dict[str, Tool] = {}


def tool(name: str, description: str, properties: dict[str, Any], required: list[str] | None = None):
    def deco(fn: Handler) -> Handler:
        REGISTRY[name] = Tool(name, description, {"type": "object", "properties": properties,
                                                  "required": required or [], "additionalProperties": False}, fn)
        return fn
    return deco


def specs_for(role: str, only: set[str] | None = None) -> list[ToolSpec]:
    allowed = ROLES[role].tools
    return [t.spec for n, t in sorted(REGISTRY.items()) if n in allowed and (only is None or n in only)]


def clip(text: str, limit: int = MAX_RESULT_CHARS) -> str:
    if len(text) <= limit:
        return text
    half = limit // 2
    return f"{text[:half]}\n\n... [{len(text) - limit} characters omitted] ...\n\n{text[-half:]}"


def _summarise_input(args: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in redact(args).items():
        if isinstance(v, str) and len(v) > 600:
            out[k] = v[:600] + f"… [{len(v)} chars]"
        else:
            out[k] = v
    return out


def _validate(schema: dict[str, Any], args: dict[str, Any]) -> str | None:
    props = schema.get("properties", {})
    for req in schema.get("required", []):
        if req not in args or args[req] is None:
            return f"missing required argument '{req}'"
    types = {"string": str, "integer": int, "boolean": bool, "number": (int, float), "array": list, "object": dict}
    for k, v in args.items():
        if k not in props:
            return f"unknown argument '{k}'"
        want = types.get(props[k].get("type", ""))
        if want and v is not None and not isinstance(v, want):
            return f"argument '{k}' must be of type {props[k]['type']}"
    return None


async def execute_tool(ctx: ToolContext, name: str, args: dict[str, Any]) -> ToolOutput:
    """Permission-check, run and audit one tool call. Never raises for tool-level failures."""
    started = time.monotonic()
    role = ROLES.get(ctx.agent_role)
    status = "ok"
    if role is None or name not in role.tools or name not in REGISTRY:
        status = "denied"
        out = ToolOutput(f"Permission denied: the {ctx.agent_role} role is not allowed to use '{name}'.", True)
    else:
        t = REGISTRY[name]
        problem = _validate(t.schema, args)
        if problem:
            status, out = "error", ToolOutput(f"Invalid arguments for {name}: {problem}", True)
        else:
            try:
                res = await t.handler(ctx, args)
                out = res if isinstance(res, ToolOutput) else ToolOutput(res)
            except ToolError as exc:
                out = ToolOutput(str(exc), True)
            except RunnerError as exc:
                out = ToolOutput(f"{name} failed: {exc.detail}", True)
            except Exception as exc:  # a tool bug must surface to the agent and the log, not kill the run
                log.error("tool_crash", tool=name, error=repr(exc))
                out = ToolOutput(f"{name} crashed: {exc.__class__.__name__}: {exc}", True)
            if out.is_error:
                status = "error"
    out.content = clip(out.content)
    duration = int((time.monotonic() - started) * 1000)
    try:
        async with session_scope() as db:
            db.add(ToolExecution(project_id=uuid.UUID(ctx.project_id), agent_run_id=ctx.agent_run_id,
                                 agent_role=ctx.agent_role, task_id=ctx.task_id, tool=name,
                                 input=_summarise_input(args), output_summary=out.content[:2000], status=status,
                                 duration_ms=duration))
    except Exception as exc:
        log.error("tool_audit_failed", tool=name, error=str(exc))
    if status == "denied":
        await emit("tool_denied", f"{name} denied for {ctx.agent_role}", project_id=ctx.project_id,
                   agent_role=ctx.agent_role, task_id=ctx.task_id, payload={"tool": name})
    elif out.event and not out.is_error:
        await emit(out.event[0], out.event[1], project_id=ctx.project_id, agent_role=ctx.agent_role,
                   task_id=ctx.task_id, payload={"tool": name, **out.payload})
    return out
