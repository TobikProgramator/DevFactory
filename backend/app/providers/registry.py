"""Builds provider adapters from stored configuration. API keys are decrypted only here."""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.security import decrypt_secret
from ..models import ProviderConfig
from .anthropic_provider import DEFAULT_MODEL as ANTHROPIC_DEFAULT
from .anthropic_provider import AnthropicProvider
from .base import LLMProvider, ProviderError
from .openai_provider import OpenAICompatibleProvider, OpenAIProvider

ADAPTERS: dict[str, type[LLMProvider]] = {
    "anthropic": AnthropicProvider,
    "openai": OpenAIProvider,
    "openai_compatible": OpenAICompatibleProvider,
}
_cache: dict[tuple, LLMProvider] = {}


def env_key(kind: str) -> str:
    s = get_settings()
    return {"anthropic": s.anthropic_api_key, "openai": s.openai_api_key}.get(kind, "")


def key_source(cfg: ProviderConfig) -> str:
    if cfg.api_key_encrypted:
        return "stored"
    if env_key(cfg.kind):
        return "environment"
    return "none"


def build(cfg: ProviderConfig) -> LLMProvider:
    api_key = decrypt_secret(cfg.api_key_encrypted) if cfg.api_key_encrypted else None
    api_key = api_key or env_key(cfg.kind) or None
    base_url = cfg.base_url or (get_settings().openai_base_url if cfg.kind == "openai" else None) or None
    sig = (str(cfg.id), cfg.kind, api_key, base_url, cfg.timeout_seconds, cfg.max_retries, repr(cfg.extra))
    if sig not in _cache:
        for old in [k for k in _cache if k[0] == str(cfg.id)]:
            _cache.pop(old)
        adapter = ADAPTERS.get(cfg.kind)
        if adapter is None:
            raise ProviderError("not_configured", f"unknown provider kind {cfg.kind!r}")
        _cache[sig] = adapter(cfg.name, api_key=api_key, base_url=base_url, timeout=float(cfg.timeout_seconds),
                              max_retries=cfg.max_retries, extra=cfg.extra)
    return _cache[sig]


async def resolve(db: AsyncSession, provider_config_id: uuid.UUID | None) -> tuple[LLMProvider, ProviderConfig]:
    cfg: ProviderConfig | None = None
    if provider_config_id:
        cfg = await db.get(ProviderConfig, provider_config_id)
    if cfg is None:
        rows = (await db.execute(select(ProviderConfig).where(ProviderConfig.enabled.is_(True))
                                 .order_by(ProviderConfig.is_default.desc(), ProviderConfig.created_at))).scalars().all()
        cfg = next((r for r in rows if r.is_default and build(r).configured), None) \
            or next((r for r in rows if build(r).configured), None) or (rows[0] if rows else None)
    if cfg is None:
        raise ProviderError("not_configured", "No model provider is configured. Add one in Settings → Providers.")
    if not cfg.enabled:
        raise ProviderError("not_configured", f"Provider '{cfg.name}' is disabled.")
    provider = build(cfg)
    if not provider.configured:
        raise ProviderError("not_configured",
                            f"Provider '{cfg.name}' has no API key. Add one in Settings → Providers "
                            f"or set the environment variable.")
    return provider, cfg


def default_model(cfg: ProviderConfig) -> str | None:
    return cfg.default_model or (ANTHROPIC_DEFAULT if cfg.kind == "anthropic" else None)
