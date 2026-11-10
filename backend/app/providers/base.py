"""Provider-neutral LLM interface.

Conversation format understood by every adapter:
  {"role": "user", "content": "<text>"}
  {"role": "assistant", "text": "...", "tool_calls": [{"id","name","input"}], "native": {...}}
  {"role": "tool", "results": [{"tool_call_id","name","content","is_error"}]}

`native` carries the provider's own assistant payload so it can be replayed
unchanged to the same provider (required for e.g. Anthropic thinking blocks).
"""
from __future__ import annotations

import asyncio
import random
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

from ..core.logging import get_logger

log = get_logger("providers")


@dataclass
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass
class ToolCall:
    id: str
    name: str
    input: dict[str, Any]
    parse_error: str | None = None


@dataclass
class Usage:
    input_tokens: int = 0          # uncached prompt tokens
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0

    @property
    def total(self) -> int:
        return self.input_tokens + self.output_tokens + self.cache_read_tokens + self.cache_write_tokens


@dataclass
class LLMResponse:
    text: str
    tool_calls: list[ToolCall]
    stop_reason: str               # end_turn | tool_use | max_tokens | refusal | other
    usage: Usage
    model: str
    native: dict[str, Any] = field(default_factory=dict)
    latency_ms: int = 0

    def as_message(self) -> dict[str, Any]:
        return {"role": "assistant", "text": self.text,
                "tool_calls": [{"id": c.id, "name": c.name, "input": c.input} for c in self.tool_calls],
                "native": self.native}


class ProviderError(Exception):
    """Normalised provider failure. `kind` drives retry and UI messaging."""

    RETRYABLE = {"rate_limit", "unavailable", "timeout", "connection"}

    def __init__(self, kind: str, message: str, *, retry_after: float | None = None, status: int | None = None):
        super().__init__(message)
        self.kind = kind           # not_configured | auth | rate_limit | bad_request | unavailable | timeout | connection | refusal
        self.retry_after = retry_after
        self.status = status

    @property
    def retryable(self) -> bool:
        return self.kind in self.RETRYABLE


@dataclass
class LLMRequest:
    system: str
    messages: list[dict[str, Any]]
    tools: list[ToolSpec]
    model: str
    max_tokens: int = 16000
    temperature: float | None = None
    effort: str | None = None


class LLMProvider(ABC):
    kind: str = "base"

    def __init__(self, name: str, *, api_key: str | None, base_url: str | None, timeout: float, max_retries: int,
                 extra: dict[str, Any] | None = None):
        self.name = name
        self.api_key = api_key
        self.base_url = base_url or None
        self.timeout = timeout
        self.max_retries = max_retries
        self.extra = extra or {}

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    @abstractmethod
    async def _complete(self, req: LLMRequest) -> LLMResponse: ...

    @abstractmethod
    async def list_models(self) -> list[str]: ...

    async def complete(self, req: LLMRequest) -> LLMResponse:
        """One model call with exponential backoff on transient failures."""
        if not self.configured:
            raise ProviderError("not_configured", f"provider '{self.name}' has no API key configured")
        attempt = 0
        while True:
            try:
                return await self._complete(req)
            except ProviderError as exc:
                attempt += 1
                if not exc.retryable or attempt > self.max_retries:
                    raise
                delay = exc.retry_after if exc.retry_after else min(60.0, 2.0 ** attempt)
                delay = min(120.0, delay) + random.uniform(0, 1.0)
                log.warning("provider_retry", provider=self.name, kind=exc.kind, attempt=attempt, delay=round(delay, 1))
                await asyncio.sleep(delay)

    async def health(self) -> dict[str, Any]:
        if not self.configured:
            return {"status": "not_configured", "detail": "No API key configured for this provider."}
        try:
            models = await self.list_models()
            return {"status": "ok", "detail": f"{len(models)} models available", "models": models[:200]}
        except ProviderError as exc:
            return {"status": "error", "kind": exc.kind, "detail": str(exc)[:500]}
        except Exception as exc:
            return {"status": "error", "kind": "unknown", "detail": f"{exc.__class__.__name__}: {exc}"[:500]}
