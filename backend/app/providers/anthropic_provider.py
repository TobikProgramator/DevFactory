"""Anthropic adapter built on the official SDK (Messages API, streaming, client-side tools)."""
from __future__ import annotations

import time
from typing import Any

import anthropic

from .base import LLMProvider, LLMRequest, LLMResponse, ProviderError, ToolCall, Usage, log

DEFAULT_MODEL = "claude-opus-5-5"
ANTHROPIC_DEFAULT_BASE_URL = "https://api.anthropic.com"
FALLBACK_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1"]
# Sampling parameters are rejected (HTTP 400) by current models; only these still accept temperature.
TEMPERATURE_MODELS = ("claude-haiku-4-5", "claude-sonnet-4-6", "claude-opus-4-6", "claude-sonnet-4-5", "claude-opus-4-5")
NO_EFFORT_MODELS = ("claude-haiku-4-5", "claude-sonnet-4-5")
# Models whose safety classifiers can decline a request; the server-side fallback re-runs it on another model.
REFUSAL_FALLBACK_MODELS = ("claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5")
FALLBACK_BETA = "server-side-fallback-2026-07-01"


def _translate(exc: Exception) -> ProviderError:
    if isinstance(exc, (anthropic.AuthenticationError, anthropic.PermissionDeniedError)):
        return ProviderError("auth", f"Anthropic rejected the credentials: {exc.message}", status=exc.status_code)
    if isinstance(exc, anthropic.RateLimitError):
        retry_after = None
        try:
            retry_after = float(exc.response.headers.get("retry-after", ""))
        except (TypeError, ValueError):
            pass
        return ProviderError("rate_limit", "Anthropic rate limit reached", retry_after=retry_after, status=429)
    if isinstance(exc, (anthropic.BadRequestError, anthropic.NotFoundError, anthropic.UnprocessableEntityError)):
        return ProviderError("bad_request", f"Anthropic rejected the request: {exc.message}", status=exc.status_code)
    if isinstance(exc, anthropic.APITimeoutError):
        return ProviderError("timeout", "Anthropic request timed out")
    if isinstance(exc, anthropic.APIConnectionError):
        return ProviderError("connection", f"Could not reach Anthropic: {exc}")
    if isinstance(exc, anthropic.APIStatusError):
        kind = "unavailable" if exc.status_code >= 500 else "bad_request"
        return ProviderError(kind, f"Anthropic error {exc.status_code}: {exc.message}", status=exc.status_code)
    return ProviderError("unavailable", f"Anthropic call failed: {exc.__class__.__name__}: {exc}")


class AnthropicProvider(LLMProvider):
    kind = "anthropic"

    def __init__(self, *args: Any, **kwargs: Any):
        super().__init__(*args, **kwargs)
        self._client: anthropic.AsyncAnthropic | None = None
        self._fallback_ok = bool(self.extra.get("refusal_fallback", True))

    def _sdk(self) -> anthropic.AsyncAnthropic:
        if self._client is None:
            # Retries are handled by LLMProvider.complete so they are visible and budget-aware.
            # Explicit for the same reason as the OpenAI adapter: an empty ANTHROPIC_BASE_URL in the environment
            # must not replace the real endpoint.
            self._client = anthropic.AsyncAnthropic(api_key=self.api_key, base_url=self.base_url or ANTHROPIC_DEFAULT_BASE_URL,
                                                    timeout=self.timeout, max_retries=0)
        return self._client

    @staticmethod
    def _messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for m in messages:
            if m["role"] == "user":
                out.append({"role": "user", "content": m["content"]})
            elif m["role"] == "assistant":
                native = m.get("native") or {}
                if native.get("kind") == "anthropic" and native.get("content"):
                    content = native["content"]  # replay unchanged (thinking blocks, signatures)
                else:
                    content = [{"type": "text", "text": m["text"]}] if m.get("text") else []
                    content += [{"type": "tool_use", "id": c["id"], "name": c["name"], "input": c["input"]}
                                for c in m.get("tool_calls", [])]
                out.append({"role": "assistant", "content": content})
            elif m["role"] == "tool":
                # All results of one assistant turn go back in a single user message.
                blocks: list[dict[str, Any]] = [
                    {"type": "tool_result", "tool_use_id": r["tool_call_id"], "content": r["content"] or "(no output)",
                     **({"is_error": True} if r.get("is_error") else {})} for r in m["results"]]
                if m.get("note"):
                    blocks.append({"type": "text", "text": m["note"]})
                out.append({"role": "user", "content": blocks})
        return out

    async def _complete(self, req: LLMRequest) -> LLMResponse:
        kwargs: dict[str, Any] = {
            "model": req.model,
            "max_tokens": req.max_tokens,
            "system": req.system,
            "messages": self._messages(req.messages),
            # Automatic prompt caching: the growing tool loop re-reads its prefix at cache price.
            "cache_control": {"type": "ephemeral"},
        }
        if req.tools:
            kwargs["tools"] = [{"name": t.name, "description": t.description, "input_schema": t.input_schema}
                               for t in req.tools]
        if req.temperature is not None and req.model.startswith(TEMPERATURE_MODELS):
            kwargs["temperature"] = req.temperature
        if req.effort and not req.model.startswith(NO_EFFORT_MODELS):
            kwargs["output_config"] = {"effort": req.effort}
        started = time.monotonic()
        use_fallback = self._fallback_ok and req.model.startswith(REFUSAL_FALLBACK_MODELS)
        try:
            msg = await self._send(kwargs, use_fallback)
        except (anthropic.BadRequestError, TypeError) as exc:
            if not use_fallback:
                raise _translate(exc) from exc
            # The fallback beta is optional; if this account/SDK rejects it, continue without it.
            log.warning("anthropic_fallback_disabled", error=str(exc)[:300])
            self._fallback_ok = False
            try:
                msg = await self._send(kwargs, False)
            except Exception as exc2:
                raise _translate(exc2) from exc2
        except Exception as exc:
            raise _translate(exc) from exc

        text_parts: list[str] = []
        calls: list[ToolCall] = []
        for block in msg.content:
            if block.type == "text":
                text_parts.append(block.text)
            elif block.type == "tool_use":
                calls.append(ToolCall(id=block.id, name=block.name, input=dict(block.input or {})))
        u = msg.usage
        usage = Usage(input_tokens=u.input_tokens or 0, output_tokens=u.output_tokens or 0,
                      cache_read_tokens=getattr(u, "cache_read_input_tokens", 0) or 0,
                      cache_write_tokens=getattr(u, "cache_creation_input_tokens", 0) or 0)
        stop = msg.stop_reason or "other"
        if stop not in ("end_turn", "tool_use", "max_tokens", "refusal"):
            stop = "end_turn" if stop == "stop_sequence" else "other"
        native = {"kind": "anthropic",
                  "content": [b.model_dump(mode="json", exclude_none=True) for b in msg.content]}
        return LLMResponse(text="\n".join(text_parts), tool_calls=calls, stop_reason=stop, usage=usage,
                           model=msg.model, native=native, latency_ms=int((time.monotonic() - started) * 1000))

    async def _send(self, kwargs: dict[str, Any], use_fallback: bool):
        client = self._sdk()
        if use_fallback:
            async with client.beta.messages.stream(**kwargs, betas=[FALLBACK_BETA], fallbacks="default") as stream:
                return await stream.get_final_message()
        async with client.messages.stream(**kwargs) as stream:
            return await stream.get_final_message()

    async def list_models(self) -> list[str]:
        try:
            page = await self._sdk().models.list(limit=100)
            ids = [m.id for m in page.data]
        except Exception as exc:
            raise _translate(exc) from exc
        return ids or FALLBACK_MODELS
