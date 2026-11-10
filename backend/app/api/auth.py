from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import get_db
from ..core.security import hash_password, new_token, token_hash, verify_password
from ..models import User, UserSession
from ..schemas import Credentials, LoginIn
from .deps import SESSION_COOKIE, audit, current_user, lookup_session, rate_limit

router = APIRouter(prefix="/auth", tags=["auth"])


async def _open_session(db: AsyncSession, response: Response, user: User) -> str:
    s = get_settings()
    token, csrf = new_token(), new_token()
    db.add(UserSession(user_id=user.id, token_hash=token_hash(token), csrf_token=csrf,
                       expires_at=datetime.now(timezone.utc) + timedelta(hours=s.session_hours)))
    response.set_cookie(SESSION_COOKIE, token, httponly=True, samesite="lax", secure=s.cookie_secure,
                        max_age=s.session_hours * 3600, path="/")
    return csrf


@router.get("/status")
async def status(request: Request, db: AsyncSession = Depends(get_db)) -> dict:
    users = (await db.execute(select(func.count()).select_from(User))).scalar_one()
    found = await lookup_session(db, request.cookies.get(SESSION_COOKIE))
    return {"setup_required": users == 0, "authenticated": found is not None,
            "user": {"id": str(found[0].id), "username": found[0].username} if found else None,
            "csrf_token": found[1].csrf_token if found else None}


@router.post("/setup")
async def setup(body: Credentials, request: Request, response: Response, db: AsyncSession = Depends(get_db)) -> dict:
    """Create the first (admin) account. Only possible while no account exists."""
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    if (await db.execute(select(func.count()).select_from(User))).scalar_one() > 0:
        raise HTTPException(409, "Setup has already been completed.")
    user = User(username=body.username, password_hash=hash_password(body.password))
    db.add(user)
    await db.flush()
    csrf = await _open_session(db, response, user)
    request.state.user = user
    await audit(db, request, "auth.setup", "user", str(user.id))
    return {"user": {"id": str(user.id), "username": user.username}, "csrf_token": csrf}


@router.post("/login")
async def login(body: LoginIn, request: Request, response: Response, db: AsyncSession = Depends(get_db)) -> dict:
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    user = (await db.execute(select(User).where(User.username == body.username))).scalar_one_or_none()
    # Verify against a dummy hash when the user is unknown so timing does not reveal valid usernames.
    ok = verify_password(body.password, user.password_hash if user else
                         "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA$Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4")
    if not user or not ok or not user.is_active:
        await audit(db, request, "auth.login_failed", "user", None, {"username": body.username})
        await db.commit()
        raise HTTPException(401, "Invalid username or password")
    await db.execute(delete(UserSession).where(UserSession.expires_at < datetime.now(timezone.utc)))
    csrf = await _open_session(db, response, user)
    request.state.user = user
    await audit(db, request, "auth.login", "user", str(user.id))
    return {"user": {"id": str(user.id), "username": user.username}, "csrf_token": csrf}


@router.post("/logout")
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db),
                 user: User = Depends(current_user)) -> dict:
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        await db.execute(delete(UserSession).where(UserSession.token_hash == token_hash(token)))
    response.delete_cookie(SESSION_COOKIE, path="/")
    await audit(db, request, "auth.logout", "user", str(user.id))
    return {"ok": True}
