"""OpenAI adapters (official SDK).

OpenAI itself is called through the Responses API: current OpenAI models reason by default, and OpenAI only
allows function tools together with reasoning there (Chat Completions answers 400). OpenAI-compatible servers
(vLLM, Ollama, LM Studio, gateways) are called through Chat Completions, because that is the interface they
implement.

Capabilities differ per model and server, so parameters a model rejects (temperature, reasoning effort) are
detected and dropped, not assumed.
"""
from __future__ import annotations

import json
import time
from typing import Any

import openai

from .base import LLMProvider, LLMRequest, LLMResponse, ProviderError, ToolCall, Usage, log


def _translate(exc: Exception, label: str) -> ProviderError:
    if isinstance(exc, (openai.AuthenticationError, openai.PermissionDeniedError)):
        return ProviderError("auth", f"{label} rejected the credentials: {exc.message}", status=exc.status_code)
    if isinstance(exc, openai.RateLimitError):
        retry_after = None
        try:
            retry_after = float(exc.response.headers.get("retry-after", ""))
        except (TypeError, ValueError):
            pass
        return ProviderError("rate_limit", f"{label} rate limit reached: {exc.message}", retry_after=retry_after,
                             status=429)
    if isinstance(exc, (openai.BadRequestError, openai.NotFoundError, openai.UnprocessableEntityError)):
        return ProviderError("bad_request", f"{label} rejected the request: {exc.message}", status=exc.status_code)
    if isinstance(exc, openai.APITimeoutError):
        return ProviderError("timeout", f"{label} request timed out")
    if isinstance(exc, openai.APIConnectionError):
        return ProviderError("connection", f"Could not reach {label}: {exc}")
    if isinstance(exc, openai.APIStatusError):
        kind = "unavailable" if exc.status_code >= 500 else "bad_request"
        return ProviderError(kind, f"{label} error {exc.status_code}: {exc.message}", status=exc.status_code)
    return ProviderError("unavailable", f"{label} call failed: {exc.__class__.__name__}: {exc}")

OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1"
# Offered first when a default model is chosen for OpenAI. A suggestion the person confirms, never applied
# silently: the choice sets what every agent call costs.
SUGGESTED_MODEL = "gpt-6-luna"


class OpenAIProvider(LLMProvider):
    kind = "openai"
    token_param = "max_completion_tokens"

    def __init__(self, *args: Any, **kwargs: Any):
        super().__init__(*args, **kwargs)
        self._client: openai.AsyncOpenAI | None = None
        self._no_temperature: set[str] = set()
        self._no_effort: set[str] = set()
        self._chat_only = False  # set when a custom gateway turns out not to implement the Responses API

    def _sdk(self) -> openai.AsyncOpenAI:
        if self._client is None:
            # The endpoint is always passed explicitly. Given None, the SDK falls back to the OPENAI_BASE_URL
            # environment variable, and an empty value there (which is how Compose passes an unset variable)
            # is used as-is: every request then fails as a "connection error" to a URL with no host.
            self._client = openai.AsyncOpenAI(api_key=self.api_key, base_url=self.base_url or OPENAI_DEFAULT_BASE_URL,
                                              timeout=self.timeout, max_retries=0)
        return self._client

    @staticmethod
    def _messages(system: str, messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = [{"role": "system", "content": system}]
        for m in messages:
            if m["role"] == "user":
                out.append({"role": "user", "content": m["content"]})
            elif m["role"] == "assistant":
                msg: dict[str, Any] = {"role": "assistant", "content": m.get("text") or None}
                if m.get("tool_calls"):
                    msg["tool_calls"] = [{"id": c["id"], "type": "function",
                                          "function": {"name": c["name"], "arguments": json.dumps(c["input"])}}
                                         for c in m["tool_calls"]]
                elif msg["content"] is None:
                    msg["content"] = ""
                out.append(msg)
            elif m["role"] == "tool":
                for r in m["results"]:
                    content = r["content"] or "(no output)"
                    if r.get("is_error"):
                        content = f"ERROR: {content}"
                    out.append({"role": "tool", "tool_call_id": r["tool_call_id"], "content": content})
                if m.get("note"):
                    out.append({"role": "user", "content": m["note"]})
        return out

    # ------------------------------------------------------------ Responses API

    @staticmethod
    def _input(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The conversation as Responses API input items.

        An assistant turn that came from this API is replayed exactly as OpenAI returned it (`native.output`),
        which keeps its reasoning items paired with its function calls: reasoning models expect that. Turns from
        anywhere else are rebuilt as plain message and function_call items.
        """
        out: list[dict[str, Any]] = []
        for m in messages:
            if m["role"] == "user":
                out.append({"role": "user", "content": m["content"]})
            elif m["role"] == "assistant":
                native = m.get("native") or {}
                if native.get("kind") == "openai_responses" and native.get("output"):
                    out.extend(native["output"])
                    continue
                if m.get("text"):
                    out.append({"role": "assistant", "content": m["text"]})
                for c in m.get("tool_calls") or []:
                    out.append({"type": "function_call", "call_id": c["id"], "name": c["name"],
                                "arguments": json.dumps(c["input"])})
            elif m["role"] == "tool":
                for r in m["results"]:
                    content = r["content"] or "(no output)"
                    if r.get("is_error"):
                        content = f"ERROR: {content}"
                    out.append({"type": "function_call_output", "call_id": r["tool_call_id"], "output": content})
                if m.get("note"):
                    out.append({"role": "user", "content": m["note"]})
        return out

    async def _complete(self, req: LLMRequest) -> LLMResponse:
        if self._chat_only:
            return await self._complete_chat(req)
        # store=False keeps the conversation on this installation only; the encrypted reasoning content lets the
        # reasoning items be replayed statelessly on the next turn.
        kwargs: dict[str, Any] = {"model": req.model, "instructions": req.system, "input": self._input(req.messages),
                                  "max_output_tokens": req.max_tokens, "store": False,
                                  "include": ["reasoning.encrypted_content"]}
        if req.tools:
            kwargs["tools"] = [{"type": "function", "name": t.name, "description": t.description,
                                "parameters": t.input_schema, "strict": False} for t in req.tools]
        if req.temperature is not None and req.model not in self._no_temperature:
            kwargs["temperature"] = req.temperature
        if req.effort and req.model not in self._no_effort:
            kwargs["reasoning"] = {"effort": {"max": "xhigh"}.get(req.effort, req.effort)}
        started = time.monotonic()
        try:
            resp = None
            for _ in range(4):  # at most one retry per parameter a model can reject
                try:
                    resp = await self._sdk().responses.create(**kwargs)
                    break
                except openai.BadRequestError as exc:
                    text = str(exc).lower()
                    if "temperature" in kwargs and "temperature" in text:
                        log.info("openai_temperature_unsupported", model=req.model)
                        self._no_temperature.add(req.model)
                        kwargs.pop("temperature")
                    elif "reasoning" in kwargs and ("reasoning" in text or "effort" in text):
                        log.info("openai_effort_unsupported", model=req.model, effort=req.effort)
                        self._no_effort.add(req.model)
                        kwargs.pop("reasoning")
                    elif "include" in kwargs and "encrypted_content" in text:
                        kwargs.pop("include")  # a model without reasoning has nothing to encrypt
                    else:
                        raise
                except openai.NotFoundError:
                    if not self.base_url:
                        raise
                    # A custom base URL that does not serve /responses: a gateway that only speaks Chat Completions.
                    log.info("openai_responses_unavailable", provider=self.name)
                    self._chat_only = True
                    return await self._complete_chat(req)
            if resp is None:
                raise ProviderError("bad_request", f"{self.name} kept rejecting the request parameters for {req.model}")
        except ProviderError:
            raise
        except Exception as exc:
            raise _translate(exc, self.name) from exc

        text_parts: list[str] = []
        calls: list[ToolCall] = []
        refused = False
        for item in resp.output or []:
            kind = getattr(item, "type", None)
            if kind == "message":
                for part in getattr(item, "content", None) or []:
                    if getattr(part, "type", None) == "output_text":
                        text_parts.append(part.text or "")
                    elif getattr(part, "type", None) == "refusal":
                        refused = True
                        text_parts.append(getattr(part, "refusal", "") or "")
            elif kind == "function_call":
                try:
                    args = json.loads(item.arguments or "{}")
                    err = None if isinstance(args, dict) else "tool arguments must be a JSON object"
                    args = args if isinstance(args, dict) else {}
                except json.JSONDecodeError as exc:
                    args, err = {}, f"tool arguments were not valid JSON: {exc}"
                calls.append(ToolCall(id=item.call_id, name=item.name, input=args, parse_error=err))
        u = resp.usage
        cached = (getattr(getattr(u, "input_tokens_details", None), "cached_tokens", 0) or 0) if u else 0
        usage = Usage(input_tokens=max(0, (u.input_tokens if u else 0) - cached),
                      output_tokens=u.output_tokens if u else 0, cache_read_tokens=cached)
        reason = getattr(getattr(resp, "incomplete_details", None), "reason", None)
        if calls and reason != "max_output_tokens":
            stop = "tool_use"
        elif reason == "max_output_tokens":
            stop = "max_tokens"
        elif refused or reason == "content_filter":
            stop = "refusal"
        else:
            stop = "end_turn" if resp.status == "completed" else "other"
        output = [i.model_dump(mode="json", exclude_none=True) for i in resp.output or []]
        return LLMResponse(text="".join(text_parts), tool_calls=calls, stop_reason=stop, usage=usage,
                           model=resp.model or req.model, native={"kind": "openai_responses", "output": output},
                           latency_ms=int((time.monotonic() - started) * 1000))

    # --------------------------------------------------------- Chat Completions

    async def _complete_chat(self, req: LLMRequest) -> LLMResponse:
        kwargs: dict[str, Any] = {"model": req.model, "messages": self._messages(req.system, req.messages),
                                  self.token_param: req.max_tokens}
        if req.tools:
            kwargs["tools"] = [{"type": "function", "function": {"name": t.name, "description": t.description,
                                                                 "parameters": t.input_schema}} for t in req.tools]
        if req.temperature is not None and req.model not in self._no_temperature:
            kwargs["temperature"] = req.temperature
        started = time.monotonic()
        try:
            try:
                resp = await self._sdk().chat.completions.create(**kwargs)
            except openai.BadRequestError as exc:
                if "temperature" in kwargs and "temperature" in str(exc).lower():
                    log.info("openai_temperature_unsupported", model=req.model)
                    self._no_temperature.add(req.model)
                    kwargs.pop("temperature")
                    resp = await self._sdk().chat.completions.create(**kwargs)
                else:
                    raise
        except Exception as exc:
            raise _translate(exc, self.name) from exc
        if not resp.choices:
            raise ProviderError("unavailable", f"{self.name} returned no choices")
        choice = resp.choices[0]
        calls: list[ToolCall] = []
        for tc in choice.message.tool_calls or []:
            fn = getattr(tc, "function", None)
            if fn is None:
                continue
            try:
                args = json.loads(fn.arguments or "{}")
                err = None if isinstance(args, dict) else "tool arguments must be a JSON object"
                args = args if isinstance(args, dict) else {}
            except json.JSONDecodeError as exc:
                args, err = {}, f"tool arguments were not valid JSON: {exc}"
            calls.append(ToolCall(id=tc.id, name=fn.name, input=args, parse_error=err))
        u = resp.usage
        cached = 0
        if u is not None:
            details = getattr(u, "prompt_tokens_details", None)
            cached = getattr(details, "cached_tokens", 0) or 0 if details else 0
        usage = Usage(input_tokens=max(0, (u.prompt_tokens if u else 0) - cached),
                      output_tokens=u.completion_tokens if u else 0, cache_read_tokens=cached)
        stop = {"stop": "end_turn", "tool_calls": "tool_use", "length": "max_tokens",
                "content_filter": "refusal"}.get(choice.finish_reason or "", "other")
        if calls and stop != "max_tokens":
            stop = "tool_use"
        return LLMResponse(text=choice.message.content or "", tool_calls=calls, stop_reason=stop, usage=usage,
                           model=resp.model or req.model, native={"kind": self.kind},
                           latency_ms=int((time.monotonic() - started) * 1000))

    async def list_models(self) -> list[str]:
        try:
            page = await self._sdk().models.list()
            return sorted(m.id for m in page.data)
        except Exception as exc:
            raise _translate(exc, self.name) from exc


class OpenAICompatibleProvider(OpenAIProvider):
    """Any server implementing the OpenAI Chat Completions protocol (vLLM, Ollama, LM Studio, gateways...)."""
    kind = "openai_compatible"
    token_param = "max_tokens"

    @property
    def configured(self) -> bool:
        return bool(self.base_url)

    def _sdk(self) -> openai.AsyncOpenAI:
        if self._client is None:
            # Many local servers need no key, but the SDK requires a non-empty string.
            self._client = openai.AsyncOpenAI(api_key=self.api_key or "not-required", base_url=self.base_url,
                                              timeout=self.timeout, max_retries=0)
        return self._client

    async def _complete(self, req: LLMRequest) -> LLMResponse:
        return await self._complete_chat(req)
