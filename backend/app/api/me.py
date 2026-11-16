"""The signed-in person's own account: profile, preferences, sessions and security alerts.

Every endpoint here acts on the caller only; there is no user id in any path, so one person can never read or
change another's settings.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.db import get_db
from ..models import AuditEvent, User, UserIdentity, UserSession
from ..schemas import Preferences, PreferencesPatch, ProfilePatch
from .deps import audit, current_user

router = APIRouter(prefix="/me", tags=["account"])

ALERT_WINDOW = timedelta(days=30)
REJECTION_REASONS = {
    "not_allowed": "not on the allowlist", "unverified_email": "unverified email", "state_mismatch":
    "expired or forged sign-in attempt", "google_failed": "Google sign-in failed", "cancelled": "cancelled",
    "disabled": "account disabled",
}


def preferences_of(user: User) -> dict:
    """Stored preferences with defaults filled in. Invalid stored values fall back to defaults field by field."""
    stored = dict(user.preferences or {})
    try:
        return Preferences.model_validate(stored).model_dump()
    except ValidationError as e:
        bad = {err["loc"][0] for err in e.errors() if err["loc"]}
        return Preferences.model_validate({k: v for k, v in stored.items() if k not in bad}).model_dump()


async def me_json(db: AsyncSession, user: User) -> dict:
    identities = (await db.execute(select(UserIdentity).where(UserIdentity.user_id == user.id)
                                   .order_by(UserIdentity.created_at))).scalars().all()
    return {
        "id": str(user.id), "username": user.username, "email": user.email, "name": user.display_name,
        "avatar_url": user.avatar_url, "is_admin": user.is_admin, "created_at": user.created_at.isoformat(),
        # Credentials are described, never returned: whether one is stored, its scopes and when it was granted.
        "identities": [{"provider": i.provider, "email": i.email, "login": i.login,
                        "linked_at": i.created_at.isoformat(),
                        "last_login_at": i.last_login_at.isoformat() if i.last_login_at else None,
                        "has_credential": bool(i.access_token_encrypted),
                        "scopes": (i.scopes or "").split(),
                        "credential_granted_at": i.token_updated_at.isoformat() if i.token_updated_at else None,
                        "credential_checked_at": i.token_checked_at.isoformat() if i.token_checked_at else None,
                        "credential_error": i.token_error}
                       for i in identities],
        "preferences": preferences_of(user),
    }


@router.get("")
async def get_me(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    return await me_json(db, user)


@router.patch("")
async def update_profile(body: ProfilePatch, request: Request, db: AsyncSession = Depends(get_db),
                         user: User = Depends(current_user)) -> dict:
    """The display name is the only editable profile field: email and picture belong to the Google account."""
    before = user.display_name
    user.display_name = body.display_name
    await audit(db, request, "account.profile_update", "user", str(user.id),
                {"display_name": {"from": before, "to": body.display_name}})
    await db.flush()
    return await me_json(db, user)


@router.put("/preferences")
async def update_preferences(body: PreferencesPatch, request: Request, db: AsyncSession = Depends(get_db),
                             user: User = Depends(current_user)) -> dict:
    current = preferences_of(user)
    patch = body.model_dump(exclude_none=True)
    if "notifications" in patch:
        patch["notifications"] = {**current["notifications"], **patch["notifications"]}
    try:
        merged = Preferences.model_validate({**current, **patch}).model_dump()
    except ValidationError as e:
        raise HTTPException(422, "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors()))
    user.preferences = merged
    await audit(db, request, "account.preferences_update", "user", str(user.id), patch)
    await db.flush()
    return merged


# ---- sessions

@router.get("/sessions")
async def list_sessions(request: Request, db: AsyncSession = Depends(get_db),
                        user: User = Depends(current_user)) -> list[dict]:
    now = datetime.now(timezone.utc)
    rows = (await db.execute(select(UserSession).where(UserSession.user_id == user.id, UserSession.expires_at > now)
                             .order_by(UserSession.created_at.desc()))).scalars().all()
    current = request.state.session.id
    return [{"id": str(s.id), "created_at": s.created_at.isoformat(), "expires_at": s.expires_at.isoformat(),
             "ip": s.ip, "user_agent": s.user_agent, "current": s.id == current} for s in rows]


@router.delete("/sessions/{session_id}")
async def revoke_session(session_id: uuid.UUID, request: Request, db: AsyncSession = Depends(get_db),
                         user: User = Depends(current_user)) -> dict:
    if session_id == request.state.session.id:
        raise HTTPException(400, "Use Sign out to end the session you are using.")
    # Scoped to the caller: someone else's session id is simply "not found".
    res = await db.execute(delete(UserSession).where(UserSession.id == session_id, UserSession.user_id == user.id))
    if res.rowcount == 0:
        raise HTTPException(404, "Session not found")
    await audit(db, request, "auth.session_revoked", "session", str(session_id))
    return {"ok": True}


@router.post("/sessions/revoke-others")
async def revoke_other_sessions(request: Request, db: AsyncSession = Depends(get_db),
                                user: User = Depends(current_user)) -> dict:
    res = await db.execute(delete(UserSession).where(UserSession.user_id == user.id,
                                                     UserSession.id != request.state.session.id))
    await audit(db, request, "auth.sessions_revoked", "user", str(user.id), {"count": res.rowcount})
    return {"revoked": res.rowcount}


# ---- security alerts

@router.get("/alerts")
async def security_alerts(request: Request, db: AsyncSession = Depends(get_db),
                          user: User = Depends(current_user)) -> list[dict]:
    """Recent security-relevant events for the bell: sign-ins to your account other than this one, sessions you
    revoked and, for administrators, sign-in attempts that were turned away."""
    since = datetime.now(timezone.utc) - ALERT_WINDOW
    current = str(request.state.session.id)
    actions = ["auth.login", "auth.sessions_revoked", "auth.session_revoked"]
    q = select(AuditEvent).where(AuditEvent.created_at > since)
    if user.is_admin:
        q = q.where(((AuditEvent.user_id == user.id) & AuditEvent.action.in_(actions))
                    | (AuditEvent.action == "auth.login_failed"))
    else:
        q = q.where(AuditEvent.user_id == user.id, AuditEvent.action.in_(actions))
    rows = (await db.execute(q.order_by(AuditEvent.created_at.desc()).limit(50))).scalars().all()
    out = []
    for a in rows:
        if a.action == "auth.login":
            # The sign-in that opened this session is not news to the person using it.
            if (a.detail or {}).get("session") == current:
                continue
            msg = f"New sign-in to your account{f' from {a.ip}' if a.ip else ''}"
        elif a.action == "auth.login_failed":
            reason = str((a.detail or {}).get("reason", ""))
            who = (a.detail or {}).get("detail") if reason == "not_allowed" else None
            msg = f"Rejected sign-in{f' by {who}' if who else ''}: {REJECTION_REASONS.get(reason, reason or 'failed')}"
        elif a.action == "auth.sessions_revoked":
            msg = f"Signed out {(a.detail or {}).get('count', 0)} other session(s)"
        else:
            msg = "A session was signed out"
        out.append({"id": str(a.id), "type": a.action, "message": msg, "created_at": a.created_at.isoformat()})
    return out
