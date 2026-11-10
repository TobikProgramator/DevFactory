"""Model pricing in USD per million tokens.

Only prices we have a source for are listed (Anthropic first-party list prices, cached
2026-10-06). Anything else is unknown: usage is still tracked in tokens and cost stays NULL
unless the user enters a price under Settings → Pricing. Costs are always estimates.
"""
from __future__ import annotations

from dataclasses import dataclass

from .base import Usage


@dataclass(frozen=True)
class Price:
    input: float
    output: float
    cache_read: float | None = None    # default: 0.1 x input (Anthropic standard multiplier)
    cache_write: float | None = None   # default: 1.25 x input

    def cost(self, usage: Usage) -> float:
        read = self.cache_read if self.cache_read is not None else self.input * 0.1
        write = self.cache_write if self.cache_write is not None else self.input * 1.25
        return (usage.input_tokens * self.input + usage.output_tokens * self.output
                + usage.cache_read_tokens * read + usage.cache_write_tokens * write) / 1_000_000


BUILTIN: dict[str, Price] = {
    "claude-fable-5-1": Price(10.0, 50.0, cache_read=0.25),
    "claude-fable-5": Price(10.0, 50.0),
    "claude-opus-5-5": Price(4.0, 20.0, cache_read=0.20),
    "claude-opus-5": Price(5.0, 25.0),
    "claude-opus-4-8": Price(5.0, 25.0),
    "claude-opus-4-7": Price(5.0, 25.0),
    "claude-opus-4-6": Price(5.0, 25.0),
    "claude-sonnet-5-5": Price(2.0, 10.0, cache_read=0.20),
    "claude-sonnet-5": Price(2.0, 10.0),
    "claude-sonnet-4-6": Price(3.0, 15.0),
    "claude-haiku-5-5": Price(0.10, 0.50),
    "claude-haiku-4-5": Price(1.0, 5.0),
}
_overrides: dict[str, Price] = {}


def set_overrides(raw: dict | None) -> None:
    _overrides.clear()
    for model, p in (raw or {}).items():
        try:
            _overrides[model] = Price(float(p["input"]), float(p["output"]),
                                      float(p["cache_read"]) if p.get("cache_read") is not None else None,
                                      float(p["cache_write"]) if p.get("cache_write") is not None else None)
        except (KeyError, TypeError, ValueError):
            continue


def lookup(model: str) -> Price | None:
    if model in _overrides:
        return _overrides[model]
    if model in BUILTIN:
        return BUILTIN[model]
    # Dated snapshot ids ("claude-x-y-20260101") share the base model's price.
    for known in sorted(BUILTIN, key=len, reverse=True):
        if model.startswith(known + "-"):
            return BUILTIN[known]
    return None


def estimate_cost(model: str, usage: Usage) -> float | None:
    price = lookup(model)
    return round(price.cost(usage), 6) if price else None


def table() -> list[dict]:
    rows = {m: {"model": m, "input": p.input, "output": p.output, "cache_read": p.cache_read,
                "cache_write": p.cache_write, "source": "builtin"} for m, p in BUILTIN.items()}
    for m, p in _overrides.items():
        rows[m] = {"model": m, "input": p.input, "output": p.output, "cache_read": p.cache_read,
                   "cache_write": p.cache_write, "source": "custom"}
    return sorted(rows.values(), key=lambda r: r["model"])
