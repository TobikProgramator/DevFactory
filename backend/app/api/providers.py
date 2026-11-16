"""Provider configuration. API keys are write-only: they are encrypted at rest and never returned."""
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.db import get_db
from ..core.security import encrypt_secret, secret_hint
from ..models import ProviderConfig, User, utcnow
from ..providers import registry
from ..providers.anthropic_provider import FALLBACK_MODELS
from ..providers.openai_provider import SUGGESTED_MODEL
from ..schemas import ProviderIn, ProviderPatch
from .deps import audit, current_user, require_admin

NEEDS_MODEL = ("Choose a default model for this OpenAI provider. OpenAI has no built-in default, and without one "
               "the agents cannot run.")


def _suggested(kind: str, models: list[str]) -> str | None:
    return SUGGESTED_MODEL if kind == "openai" and SUGGESTED_MODEL in models else None


router = APIRouter(prefix="/providers", tags=["providers"])


def provider_out(cfg: ProviderConfig) -> dict:
    source = registry.key_source(cfg)
    needs_key = cfg.kind != "openai_compatible"
    configured = (source != "none") if needs_key else bool(cfg.base_url)
    return {"id": str(cfg.id), "name": cfg.name, "kind": cfg.kind, "base_url": cfg.base_url,
            "default_model": cfg.default_model, "effective_default_model": registry.default_model(cfg),
            "timeout_seconds": cfg.timeout_seconds, "max_retries": cfg.max_retries, "is_default": cfg.is_default,
            "enabled": cfg.enabled, "key_source": source, "has_stored_key": bool(cfg.api_key_encrypted),
            "api_key_hint": cfg.api_key_hint if cfg.api_key_encrypted else None, "configured": configured,
            "last_health": cfg.last_health}


def _check_external(kind: str, base_url: str | None, confirmed: bool) -> None:
    """Sending prompts (which include project content) to a non-default endpoint needs explicit approval."""
    if base_url and kind in ("anthropic", "openai") and not confirmed:
        raise HTTPException(400, "A custom base URL sends your credentials and project content to that host. "
                                 "Confirm explicitly to proceed (confirm_external).")
    if base_url and kind == "openai_compatible" and not confirmed \
            and not base_url.startswith(("http://localhost", "http://127.0.0.1", "http://host.docker.internal")):
        raise HTTPException(400, "This endpoint is not local: project content will be sent to it. "
                                 "Confirm explicitly to proceed (confirm_external).")


@router.get("")
async def list_providers(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> list[dict]:
    rows = (await db.execute(select(ProviderConfig).order_by(ProviderConfig.created_at))).scalars().all()
    return [provider_out(r) for r in rows]


@router.post("", status_code=201)
async def create_provider(body: ProviderIn, request: Request, db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_admin)) -> dict:
    if (await db.execute(select(ProviderConfig).where(ProviderConfig.name == body.name))).scalar_one_or_none():
        raise HTTPException(409, "A provider with this name already exists.")
    if body.kind == "openai_compatible" and not body.base_url:
        raise HTTPException(400, "An OpenAI-compatible provider needs a base URL.")
    _check_external(body.kind, body.base_url, body.confirm_external)
    if body.kind == "openai" and (body.api_key or registry.env_key("openai")) and not (body.default_model or "").strip():
        raise HTTPException(422, NEEDS_MODEL)
    cfg = ProviderConfig(name=body.name, kind=body.kind, base_url=body.base_url, default_model=body.default_model,
                         timeout_seconds=body.timeout_seconds, max_retries=body.max_retries, enabled=body.enabled,
                         is_default=body.is_default)
    if body.api_key:
        cfg.api_key_encrypted, cfg.api_key_hint = encrypt_secret(body.api_key), secret_hint(body.api_key)
    if body.is_default:
        await db.execute(update(ProviderConfig).values(is_default=False))
    db.add(cfg)
    await db.flush()
    await audit(db, request, "provider.create", "provider", str(cfg.id), {"name": body.name, "kind": body.kind})
    return provider_out(cfg)


@router.patch("/{provider_id}")
async def update_provider(provider_id: uuid.UUID, body: ProviderPatch, request: Request,
                          db: AsyncSession = Depends(get_db), user: User = Depends(require_admin)) -> dict:
    cfg = await db.get(ProviderConfig, provider_id)
    if cfg is None:
        raise HTTPException(404, "Provider not found")
    fields = body.model_fields_set
    if "base_url" in fields and (body.base_url or None) != cfg.base_url:
        _check_external(cfg.kind, body.base_url or None, body.confirm_external)
        cfg.base_url = body.base_url or None
    if "default_model" in fields:
        cfg.default_model = body.default_model or None
    for k in ("name", "timeout_seconds", "max_retries", "enabled"):
        if getattr(body, k) is not None:
            setattr(cfg, k, getattr(body, k))
    if body.api_key:
        cfg.api_key_encrypted, cfg.api_key_hint = encrypt_secret(body.api_key), secret_hint(body.api_key)
        cfg.last_health = None
    elif body.clear_api_key:
        cfg.api_key_encrypted, cfg.api_key_hint, cfg.last_health = None, None, None
    if body.is_default:
        await db.execute(update(ProviderConfig).where(ProviderConfig.id != cfg.id).values(is_default=False))
        cfg.is_default = True
    elif body.is_default is False:
        cfg.is_default = False
    # Saving a key or a model for OpenAI must leave it usable: it has no built-in default model.
    if cfg.kind == "openai" and fields & {"api_key", "default_model"} and registry.build(cfg).configured \
            and not cfg.default_model:
        raise HTTPException(422, NEEDS_MODEL)
    await audit(db, request, "provider.update", "provider", str(cfg.id),
                {"fields": sorted(fields - {"api_key"}), "key_changed": bool(body.api_key or body.clear_api_key)})
    await db.flush()
    return provider_out(cfg)


@router.delete("/{provider_id}")
async def delete_provider(provider_id: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_admin)) -> dict:
    cfg = await db.get(ProviderConfig, provider_id)
    if cfg is None:
        raise HTTPException(404, "Provider not found")
    await audit(db, request, "provider.delete", "provider", str(cfg.id), {"name": cfg.name})
    await db.execute(delete(ProviderConfig).where(ProviderConfig.id == provider_id))
    return {"deleted": True}


@router.post("/{provider_id}/health")
async def check_health(provider_id: uuid.UUID, db: AsyncSession = Depends(get_db),
                       user: User = Depends(current_user)) -> dict:
    """Live check against the provider (lists models; costs nothing). Never reports success without a real call."""
    cfg = await db.get(ProviderConfig, provider_id)
    if cfg is None:
        raise HTTPException(404, "Provider not found")
    health = await registry.build(cfg).health()
    health["checked_at"] = utcnow().isoformat()
    cfg.last_health = {k: v for k, v in health.items() if k != "models"} | {"model_count": len(health.get("models", []))}
    return health


@router.get("/{provider_id}/models")
async def list_models(provider_id: uuid.UUID, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> dict:
    cfg = await db.get(ProviderConfig, provider_id)
    if cfg is None:
        raise HTTPException(404, "Provider not found")
    provider = registry.build(cfg)
    if not provider.configured:
        return {"models": FALLBACK_MODELS if cfg.kind == "anthropic" else [], "live": False,
                "detail": "Provider is not configured; showing known model ids only."}
    try:
        models = await provider.list_models()
        return {"models": models, "live": True, "suggested": _suggested(cfg.kind, models)}
    except Exception as exc:
        return {"models": FALLBACK_MODELS if cfg.kind == "anthropic" else [], "live": False, "detail": str(exc)[:300]}


class ModelsPreview(BaseModel):
    """List models for a provider that is not saved yet, or with a key that is about to replace the stored one."""
    model_config = ConfigDict(extra="forbid")
    kind: Literal["anthropic", "openai", "openai_compatible"]
    api_key: str | None = Field(None, max_length=500)
    base_url: str | None = Field(None, max_length=500)
    confirm_external: bool = False


@router.post("/preview-models")
async def preview_models(body: ModelsPreview, user: User = Depends(require_admin)) -> dict:
    """Ask the provider which models a key can use, without storing anything. The key is used for this one
    request and is not logged or audited. A non-default address needs the same approval as saving it would."""
    _check_external(body.kind, body.base_url or None, body.confirm_external)
    api_key = (body.api_key or "").strip() or registry.env_key(body.kind) or None
    adapter = registry.ADAPTERS[body.kind]("preview", api_key=api_key, base_url=body.base_url or None, timeout=20.0,
                                           max_retries=0)
    if not adapter.configured:
        return {"models": [], "live": False, "detail": "Enter the API key first."}
    try:
        models = await adapter.list_models()
        return {"models": models, "live": True, "suggested": _suggested(body.kind, models)}
    except Exception as exc:
        return {"models": [], "live": False, "detail": str(exc)[:300].replace(api_key or "\0", "[key]")}
