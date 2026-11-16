"""Shared API dependencies: session auth, CSRF, audit logging, rate limiting."""
from __future__ import annotations

import hmac
import time
import uuid
from datetime import datetime, timezone

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import get_db
from ..core.redis import get_redis
from ..core.security import redact, token_hash
from ..models import AuditEvent, Project, User, UserSession

SESSION_COOKIE = "df_session"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


async def lookup_session(db: AsyncSession, token: str | None) -> tuple[User, UserSession] | None:
    if not token:
        return None
    sess = (await db.execute(select(UserSession).where(UserSession.token_hash == token_hash(token)))
            ).scalar_one_or_none()
    if sess is None or sess.expires_at < datetime.now(timezone.utc):
        return None
    user = await db.get(User, sess.user_id)
    if user is None or not user.is_active:
        return None
    return user, sess


async def current_user(request: Request, db: AsyncSession = Depends(get_db)) -> User:
    """Authenticate via the session cookie; state-changing requests must also carry the CSRF token."""
    found = await lookup_session(db, request.cookies.get(SESSION_COOKIE))
    if found is None:
        raise HTTPException(401, "Not authenticated")
    user, sess = found
    if request.method not in SAFE_METHODS:
        sent = request.headers.get("x-csrf-token", "")
        if not hmac.compare_digest(sent, sess.csrf_token):
            raise HTTPException(403, "Missing or invalid CSRF token")
    request.state.user = user
    request.state.session = sess
    return user


async def require_admin(user: User = Depends(current_user)) -> User:
    """Platform-wide settings (providers, limits, pricing, default agent models, the audit log) are for admins."""
    if not user.is_admin:
        raise HTTPException(403, "Only an administrator can change platform settings.")
    return user


async def get_project(project_id: uuid.UUID, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> Project:
    project = await db.get(Project, project_id)
    # Single-user today; the owner check is where multi-user authorisation plugs in.
    if project is None or (project.owner_id is not None and project.owner_id != user.id and not user.is_admin):
        raise HTTPException(404, "Project not found")
    return project


async def audit(db: AsyncSession, request: Request, action: str, target_type: str | None = None,
                target_id: str | None = None, detail: dict | None = None) -> None:
    user = getattr(request.state, "user", None)
    db.add(AuditEvent(user_id=user.id if user else None, action=action, target_type=target_type,
                      target_id=str(target_id) if target_id else None, detail=redact(detail or {}),
                      ip=request.client.host if request.client else None))


async def rate_limit(request: Request, bucket: str, limit: int) -> None:
    """Fixed-window limiter in Redis. Fails open if Redis is down (availability over strictness, local tool)."""
    ip = request.client.host if request.client else "unknown"
    key = f"devfactory:rl:{bucket}:{ip}:{int(time.time() // 60)}"
    try:
        redis = get_redis()
        count = await redis.incr(key)
        if count == 1:
            await redis.expire(key, 70)
    except Exception:
        return
    if count > limit:
        raise HTTPException(429, "Too many requests; slow down.")


async def api_rate_limit(request: Request) -> None:
    await rate_limit(request, "api", get_settings().rate_limit_per_minute)
