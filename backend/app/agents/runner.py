"""The agent loop: real model calls, real tool executions, persisted history and usage."""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import update

from ..core.db import session_scope
from ..core.events import emit
from ..core.logging import get_logger
from ..core.redis import get_redis
from ..core.security import redact
from ..models import AgentMessage, AgentRun, ApiUsage
from ..providers import pricing
from ..providers.base import LLMProvider, LLMRequest, LLMResponse, ProviderError, Usage
from ..providers.registry import default_model, resolve
from ..services.budget import BudgetExceeded, check_budgets, check_round_budget, effective_agent_config
from ..tools.base import ToolContext, execute_tool, specs_for
from .catalog import ROLES
from .prompts import system_prompt
from .results import ResultTool

log = get_logger("agent")
STOP_KEY = "devfactory:wf:stop:{project_id}"
# The person stopping one task ("hold" or "skip"), and messages for an agent while it works.
TASK_STOP_KEY = "devfactory:task:stop:{task_id}"
INBOX_KEY = "devfactory:run:inbox:{run_id}"
REVIEW_PURPOSES = {"review", "plan", "triage", "delivery", "security", "unblock"}


@dataclass
class AgentOutcome:
    status: str                    # completed | failed | interrupted | budget_exceeded | provider_unavailable
    run_id: uuid.UUID | None = None
    result: dict[str, Any] | None = None
    text: str = ""
    error: str | None = None

    @property
    def ok(self) -> bool:
        return self.status == "completed"


async def _task_stop(task_id: uuid.UUID) -> str | None:
    try:
        return await get_redis().get(TASK_STOP_KEY.format(task_id=task_id))
    except Exception:  # noqa: BLE001 - Redis trouble must not stop work
        return None


async def _drain_inbox(run_id: uuid.UUID) -> list[str]:
    try:
        key = INBOX_KEY.format(run_id=run_id)
        items = await get_redis().lrange(key, 0, -1)
        if items:
            await get_redis().ltrim(key, len(items), -1)
        return [i if isinstance(i, str) else i.decode() for i in items]
    except Exception:  # noqa: BLE001
        return []


async def stop_requested(project_id: str) -> str | None:
    try:
        return await get_redis().get(STOP_KEY.format(project_id=project_id))
    except Exception:
        return None


async def record_usage(*, project_id: str, run_id: uuid.UUID | None, role: str, task_id: uuid.UUID | None,
                       provider: str, model: str, usage: Usage, latency_ms: int, success: bool,
                       error_type: str | None = None) -> float | None:
    cost = pricing.estimate_cost(model, usage) if success else None
    async with session_scope() as db:
        db.add(ApiUsage(project_id=uuid.UUID(project_id), agent_run_id=run_id, agent_role=role, task_id=task_id,
                        provider=provider, model=model, input_tokens=usage.input_tokens,
                        output_tokens=usage.output_tokens, cache_read_tokens=usage.cache_read_tokens,
                        cache_write_tokens=usage.cache_write_tokens, cost_usd=cost, latency_ms=latency_ms,
                        success=success, error_type=error_type))
        if run_id and success:
            values: dict[str, Any] = {
                "input_tokens": AgentRun.input_tokens + usage.input_tokens + usage.cache_read_tokens
                + usage.cache_write_tokens,
                "output_tokens": AgentRun.output_tokens + usage.output_tokens,
                "turns": AgentRun.turns + 1}
            if cost is not None:
                from sqlalchemy import func
                values["cost_usd"] = func.coalesce(AgentRun.cost_usd, 0.0) + cost
            await db.execute(update(AgentRun).where(AgentRun.id == run_id).values(**values))
    return cost


class _Transcript:
    def __init__(self, run_id: uuid.UUID, project_id: str, role: str):
        self.run_id, self.project_id, self.role, self.seq = run_id, uuid.UUID(project_id), role, 0

    async def add(self, role: str, kind: str, content: str, data: dict | None = None,
                  from_role: str | None = None, to_role: str | None = None) -> None:
        self.seq += 1
        async with session_scope() as db:
            db.add(AgentMessage(agent_run_id=self.run_id, project_id=self.project_id, seq=self.seq, role=role,
                                kind=kind, content=content[:12000], data=redact(data or {}),
                                from_role=from_role, to_role=to_role))


async def _set_activity(run_id: uuid.UUID, project_id: str, role: str, activity: str, detail: str | None) -> None:
    async with session_scope() as db:
        await db.execute(update(AgentRun).where(AgentRun.id == run_id)
                         .values(activity=activity, activity_detail=(detail or "")[:300]))
    await emit("agent_activity", detail or activity, project_id=project_id, agent_role=role,
               payload={"activity": activity, "run_id": str(run_id)}, persist=False)


KEEP_RECENT = 8          # the latest messages stay exactly as they were
COMPACT_AT = 80_000      # characters of history (roughly 20k tokens) before older turns are shortened
BIG_INPUT = 600          # a tool argument longer than this (a whole file being written) is summarised


def _elide_old_tool_output(messages: list[dict[str, Any]], budget_chars: int = COMPACT_AT) -> None:
    """Keep a long run's history small, because every step re-sends all of it.

    Older turns keep what happened (which tool, which file, the start of each result) but lose the bulk: long tool
    output, the full contents of files the agent wrote, and the provider's replayed reasoning, which a model only
    needs for its most recent turn. The task brief and the latest turns are never touched. Not applied to
    Anthropic, whose current models reject edited history that carries thinking blocks.
    """
    size = sum(len(json.dumps(m, default=str)) for m in messages)
    if size <= budget_chars:
        return
    for m in messages[1:-KEEP_RECENT]:
        if m["role"] == "tool":
            for r in m["results"]:
                if len(r["content"]) > 400:
                    r["content"] = r["content"][:200] + "\n[earlier output elided to save context; re-run if needed]"
        elif m["role"] == "assistant":
            m.pop("native", None)  # rebuilt from text and tool calls; older reasoning is not needed again
            for call in m.get("tool_calls") or []:
                for key, value in list((call.get("input") or {}).items()):
                    if isinstance(value, str) and len(value) > BIG_INPUT:
                        call["input"][key] = f"{value[:160]}\n[{len(value):,} characters elided from history; the " \
                                             "file on disk is the current version]"


async def _finish(run_id: uuid.UUID, project_id: str, role: str, status: str, *, result: dict | None = None,
                  error: str | None = None, task_id: uuid.UUID | None = None, purpose: str = "") -> None:
    async with session_scope() as db:
        await db.execute(update(AgentRun).where(AgentRun.id == run_id).values(
            status=status, result=result, error=(error or None), activity="idle", activity_detail=None,
            finished_at=datetime.now(timezone.utc)))
    etype = "agent_completed" if status == "completed" else "agent_failed"
    msg = f"{ROLES[role].name} finished {purpose}" if status == "completed" \
        else f"{ROLES[role].name} {status.replace('_', ' ')}: {(error or '')[:200]}"
    await emit(etype, msg, project_id=project_id, agent_role=role, task_id=task_id,
               payload={"run_id": str(run_id), "status": status, "purpose": purpose})


async def run_agent(*, project_id: str, role: str, purpose: str, brief: str, ctx: ToolContext,
                    result_tool: ResultTool | None, workflow_id: uuid.UUID | None = None,
                    tool_subset: set[str] | None = None, use_tools: bool = True,
                    counterpart: str | None = None, effort: str | None = None,
                    turn_budget: int | None = None, wrap_up: str | None = None) -> AgentOutcome:
    """Run one agent to completion. Never fabricates output: every failure mode is a distinct status."""
    pid = uuid.UUID(project_id)
    async with session_scope() as db:
        agent, cfg = await effective_agent_config(db, role, pid)
        try:
            provider, pcfg = await resolve(db, cfg.provider_config_id)
        except ProviderError as exc:
            await emit("provider_unavailable", str(exc), project_id=project_id, agent_role=role)
            return AgentOutcome("provider_unavailable", error=str(exc))
        model = cfg.model or default_model(pcfg)
        if not model:
            msg = (f"No model selected for the {ROLES[role].name}. Choose one in Agent Workforce → "
                   f"{ROLES[role].name} → Configuration, or set a default model on provider '{pcfg.name}'.")
            await emit("provider_unavailable", msg, project_id=project_id, agent_role=role)
            return AgentOutcome("provider_unavailable", error=msg)
        run = AgentRun(project_id=pid, agent_id=agent.id, agent_role=role, task_id=ctx.task_id,
                       workflow_id=workflow_id, purpose=purpose, provider=pcfg.name, model=model,
                       activity="reviewing" if purpose in REVIEW_PURPOSES else "thinking")
        db.add(run)
        await db.flush()
        run_id = run.id
        # A caller that works in stretches sets the length of one; otherwise the agent's own setting applies.
        max_turns, max_tokens = (turn_budget or cfg.max_turns), cfg.max_tokens
        # An effort set on the agent is the person's choice and wins; otherwise the caller's suggestion (scaled
        # to how hard the task is) applies.
        temperature, effort = cfg.temperature, cfg.effort or effort
    ctx.agent_run_id = run_id
    await emit("agent_started", f"{ROLES[role].name} started {purpose}", project_id=project_id, agent_role=role,
               task_id=ctx.task_id, payload={"run_id": str(run_id), "model": model, "purpose": purpose})

    tools = specs_for(role, tool_subset) if use_tools else []
    if result_tool:
        tools = tools + [result_tool.spec]
    system = system_prompt(role, result_tool.name if result_tool else "(none — answer in plain text)",
                           services=ctx.services, network_policy=ctx.network_policy)
    messages: list[dict[str, Any]] = [{"role": "user", "content": brief}]
    transcript = _Transcript(run_id, project_id, role)
    await transcript.add("user", "consult" if counterpart else "message", brief,
                         from_role=counterpart or "platform", to_role=role)
    thinking = "reviewing" if purpose in REVIEW_PURPOSES else "thinking"
    nudges = 0

    async def fail(status: str, error: str) -> AgentOutcome:
        await _finish(run_id, project_id, role, status, error=error, task_id=ctx.task_id, purpose=purpose)
        return AgentOutcome(status, run_id=run_id, error=error)

    for turn in range(max_turns):
        stop = await stop_requested(project_id)
        if stop:
            return await fail("interrupted", f"workflow {stop} requested")
        if ctx.task_id and (task_stop := await _task_stop(ctx.task_id)):
            return await fail("stopped", f"stopped by you ({task_stop})")
        try:
            async with session_scope() as db:
                _, cfg_now = await effective_agent_config(db, role, pid)
                await check_budgets(db, pid, role, cfg_now)
                await check_round_budget(db, workflow_id)
        except BudgetExceeded as exc:
            await emit("budget_exceeded", exc.detail, project_id=project_id, agent_role=role,
                       payload={"scope": exc.scope})
            return await fail("budget_exceeded", exc.detail)

        await _set_activity(run_id, project_id, role, thinking, f"model call {turn + 1}")
        if provider.kind != "anthropic":
            _elide_old_tool_output(messages)
        req = LLMRequest(system=system, messages=messages, tools=tools, model=model, max_tokens=max_tokens,
                         temperature=temperature, effort=effort)
        try:
            resp: LLMResponse = await _call(provider, req)
        except ProviderError as exc:
            await record_usage(project_id=project_id, run_id=run_id, role=role, task_id=ctx.task_id,
                               provider=provider.name, model=model, usage=Usage(), latency_ms=0, success=False,
                               error_type=exc.kind)
            fatal = exc.kind in ("not_configured", "auth", "rate_limit", "unavailable", "timeout", "connection")
            if fatal:
                await emit("provider_unavailable", str(exc), project_id=project_id, agent_role=role)
            return await fail("provider_unavailable" if fatal else "failed", f"{exc.kind}: {exc}")
        await record_usage(project_id=project_id, run_id=run_id, role=role, task_id=ctx.task_id,
                           provider=provider.name, model=resp.model or model, usage=resp.usage,
                           latency_ms=resp.latency_ms, success=True)
        messages.append(resp.as_message())
        if resp.text.strip():
            await transcript.add("assistant", "message", resp.text, {"stop_reason": resp.stop_reason},
                                 from_role=role, to_role=counterpart)
        if resp.stop_reason == "refusal":
            return await fail("failed", "The model declined this request (safety refusal).")

        if not resp.tool_calls:
            if result_tool is None:
                await _finish(run_id, project_id, role, "completed", result={"text": resp.text[:4000]},
                              task_id=ctx.task_id, purpose=purpose)
                return AgentOutcome("completed", run_id=run_id, text=resp.text, result={"text": resp.text})
            nudges += 1
            if nudges > 3:
                return await fail("failed", f"Agent stopped without calling {result_tool.name}.")
            reminder = (f"Your previous output was cut off by the token limit. Continue, using smaller steps "
                        f"(write large files in several edits)." if resp.stop_reason == "max_tokens" else
                        f"You have not finished: continue the work with your tools, then call "
                        f"`{result_tool.name}` to submit the result.")
            messages.append({"role": "user", "content": reminder})
            continue

        results: list[dict[str, Any]] = []
        final: dict[str, Any] | None = None
        for call in resp.tool_calls:
            await transcript.add("assistant", "tool_call", call.name, {"tool": call.name, "input": _brief(call.input)},
                                 from_role=role)
            if call.parse_error:
                content, is_error = f"Could not parse arguments: {call.parse_error}", True
            elif result_tool and call.name == result_tool.name:
                problem = result_tool.validate(call.input)
                if problem:
                    content, is_error = f"Result rejected: {problem}. Fix it and call {result_tool.name} again.", True
                else:
                    final, content, is_error = call.input, "Result accepted.", False
            else:
                await _set_activity(run_id, project_id, role, "executing", _describe(call.name, call.input))
                out = await execute_tool(ctx, call.name, call.input)
                content, is_error = out.content, out.is_error
            await transcript.add("tool", "tool_result", content[:3000], {"tool": call.name, "is_error": is_error})
            results.append({"tool_call_id": call.id, "name": call.name, "content": content, "is_error": is_error})
        tool_msg: dict[str, Any] = {"role": "tool", "results": results}
        remaining = max_turns - turn - 1
        notes = []
        for text in await _drain_inbox(run_id):
            notes.append(f"[message from the person you work for] {text}\nTake this into account from now on.")
            await transcript.add("user", "message", text, from_role="user", to_role=role)
        if final is None and remaining in (5, 2) and result_tool:
            notes.append(f"[platform] {wrap_up.format(remaining=remaining)}" if wrap_up else
                         f"[platform] You have {remaining} model turns left in this run. Wrap up and call "
                         f"`{result_tool.name}` with an honest account of what is done and what is not.")
        if notes:
            tool_msg["note"] = "\n\n".join(notes)
        messages.append(tool_msg)
        if final is not None:
            await _finish(run_id, project_id, role, "completed", result=final, task_id=ctx.task_id, purpose=purpose)
            return AgentOutcome("completed", run_id=run_id, result=final, text=resp.text)

    return await fail("failed", f"Turn limit of {max_turns} reached without a result.")


async def _call(provider: LLMProvider, req: LLMRequest) -> LLMResponse:
    return await provider.complete(req)


def _brief(args: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for k, v in args.items():
        out[k] = (v[:400] + f"… [{len(v)} chars]") if isinstance(v, str) and len(v) > 400 else v
    return out


def _describe(tool: str, args: dict[str, Any]) -> str:
    target = args.get("path") or args.get("command") or args.get("pattern") or args.get("name") or ""
    return f"{tool} {str(target).splitlines()[0][:160] if target else ''}".strip()
