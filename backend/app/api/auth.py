"""Sign-in. There are no passwords: people sign in with Google (OpenID Connect, authorization code flow with
PKCE), and only addresses on the ALLOWED_EMAILS list get in. A successful sign-in opens the same cookie session
and CSRF token the rest of the API already uses.

External accounts are stored in user_identities keyed by (provider, subject), so a second provider (GitHub) can
be linked to the same user later.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import get_db
from ..core.security import encrypt_secret, new_token, token_hash
from ..models import User, UserIdentity, UserSession
from .deps import SESSION_COOKIE, audit, current_user, lookup_session, rate_limit

router = APIRouter(prefix="/auth", tags=["auth"])

GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_ISSUERS = {"https://accounts.google.com", "accounts.google.com"}
GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token"
GITHUB_API = "https://api.github.com"
OAUTH_COOKIE = "df_oauth"
OAUTH_COOKIE_PATH = "/api/auth/google"
OAUTH_TTL_SECONDS = 600
CLOCK_SKEW_SECONDS = 60


class SignInError(Exception):
    """A sign-in failure with a short code the login page turns into a message."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or code)
        self.code = code


def _user_json(user: User) -> dict:
    return {"id": str(user.id), "username": user.username, "email": user.email,
            "name": user.display_name, "avatar_url": user.avatar_url}


def _redirect_uri() -> str:
    return get_settings().frontend_origin.rstrip("/") + "/api/auth/google/callback"


def _github_redirect_uri() -> str:
    return get_settings().frontend_origin.rstrip("/") + "/api/auth/github/callback"


async def _open_session(db: AsyncSession, request: Request, response: Response, user: User) -> UserSession:
    s = get_settings()
    token, csrf = new_token(), new_token()
    sess = UserSession(id=uuid.uuid4(), user_id=user.id, token_hash=token_hash(token), csrf_token=csrf,
                       expires_at=datetime.now(timezone.utc) + timedelta(hours=s.session_hours),
                       ip=request.client.host if request.client else None,
                       user_agent=(request.headers.get("user-agent") or "")[:400] or None)
    db.add(sess)
    response.set_cookie(SESSION_COOKIE, token, httponly=True, samesite="lax", secure=s.cookie_secure,
                        max_age=s.session_hours * 3600, path="/")
    return sess


@router.get("/status")
async def status(request: Request, db: AsyncSession = Depends(get_db)) -> dict:
    s = get_settings()
    found = await lookup_session(db, request.cookies.get(SESSION_COOKIE))
    return {"authenticated": found is not None,
            "providers": {"google": {"configured": s.google_configured,
                                     "allowlist_configured": bool(s.allowed_email_set),
                                     "redirect_uri": _redirect_uri()},
                          "github": {"configured": s.github_configured,
                                     "allowlist_configured": bool(s.allowed_email_set),
                                     "redirect_uri": _github_redirect_uri()}},
            "user": _user_json(found[0]) if found else None,
            "csrf_token": found[1].csrf_token if found else None}


# ---- Google

def _pkce_challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


@router.get("/google/start")
async def google_start(request: Request) -> RedirectResponse:
    """Send the browser to Google. state, nonce and the PKCE verifier ride along in a short-lived httponly
    cookie scoped to the callback path."""
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    s = get_settings()
    if not s.google_configured:
        return _fail_redirect("not_configured")
    state, nonce, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    params = {"client_id": s.google_client_id, "redirect_uri": _redirect_uri(), "response_type": "code",
              "scope": "openid email profile", "state": state, "nonce": nonce,
              "code_challenge": _pkce_challenge(verifier), "code_challenge_method": "S256",
              "prompt": "select_account"}
    resp = RedirectResponse(f"{GOOGLE_AUTHORIZE_URL}?{urlencode(params)}", status_code=302)
    resp.set_cookie(OAUTH_COOKIE, f"{state}.{nonce}.{verifier}", httponly=True, samesite="lax",
                    secure=s.cookie_secure, max_age=OAUTH_TTL_SECONDS, path=OAUTH_COOKIE_PATH)
    return resp


def _pkce_challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


@router.get("/github/start")
async def github_start(request: Request) -> RedirectResponse:
    """Start GitHub sign-in. Linking is a separate authenticated route to prevent email based account takeover."""
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    return _github_authorize(request, "login")


@router.get("/github/link/start")
async def github_link_start(request: Request, user: User = Depends(current_user)) -> RedirectResponse:
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    return _github_authorize(request, "link")


def _github_authorize(request: Request, purpose: str) -> RedirectResponse:
    s = get_settings()
    if not s.github_configured or (purpose == "login" and not s.allowed_email_set):
        return _fail_redirect("github_not_configured")
    state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    params = {"client_id": s.github_client_id, "redirect_uri": _github_redirect_uri(), "state": state,
              "scope": "repo workflow project read:user user:email", "code_challenge": _pkce_challenge(verifier),
              "code_challenge_method": "S256"}
    resp = RedirectResponse(f"{GITHUB_AUTHORIZE_URL}?{urlencode(params)}", status_code=302)
    resp.set_cookie("df_github_oauth", f"{purpose}.{state}.{verifier}", httponly=True, samesite="lax",
                    secure=s.cookie_secure, max_age=OAUTH_TTL_SECONDS, path="/api/auth/github")
    return resp


async def _github_request(method: str, path: str, token: str, **kwargs) -> httpx.Response:
    async with httpx.AsyncClient(timeout=20, headers={"Authorization": f"Bearer {token}",
              "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}) as client:
        return await client.request(method, f"{GITHUB_API}{path}", **kwargs)


@router.get("/github/callback")
async def github_callback(request: Request, db: AsyncSession = Depends(get_db), code: str | None = None,
                          state: str | None = None, error: str | None = None) -> RedirectResponse:
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    cookie = (request.cookies.get("df_github_oauth") or "").split(".")
    try:
        if error:
            raise SignInError("cancelled" if error == "access_denied" else "github_failed")
        if len(cookie) != 3 or not state or not secrets.compare_digest(cookie[1], state) or not code:
            raise SignInError("state_mismatch")
        purpose, _, verifier = cookie
        if purpose not in {"login", "link"}:
            raise SignInError("state_mismatch")
        s = get_settings()
        async with httpx.AsyncClient(timeout=20, headers={"Accept": "application/json"}) as client:
            token_response = await client.post(GITHUB_TOKEN_URL, data={"client_id": s.github_client_id,
                "client_secret": s.github_client_secret, "code": code, "redirect_uri": _github_redirect_uri(),
                "code_verifier": verifier})
        tokens = token_response.json()
        access_token = str(tokens.get("access_token", "")) if token_response.status_code == 200 else ""
        if not access_token:
            raise SignInError("github_failed", "token exchange failed")
        profile = await _github_request("GET", "/user", access_token)
        emails = await _github_request("GET", "/user/emails", access_token)
        if profile.status_code != 200 or emails.status_code != 200:
            raise SignInError("github_failed", "profile request failed")
        gh_user = profile.json()
        verified = next((x for x in emails.json() if x.get("primary") and x.get("verified")), None)
        email = (verified or {}).get("email")
        subject = str(gh_user.get("id", ""))
        if not subject:
            raise SignInError("github_failed", "missing account id")

        if purpose == "link":
            found = await lookup_session(db, request.cookies.get(SESSION_COOKIE))
            if not found:
                raise SignInError("link_session_expired")
            user = found[0]
            existing = (await db.execute(select(UserIdentity).where(UserIdentity.provider == "github",
                UserIdentity.subject == subject))).scalar_one_or_none()
            if existing and existing.user_id != user.id:
                raise SignInError("github_already_linked")
            identity = existing or UserIdentity(user_id=user.id, provider="github", subject=subject)
            identity.email = email
            identity.access_token_encrypted = encrypt_secret(access_token)
            identity.scopes = tokens.get("scope", "")
            identity.last_login_at = datetime.now(timezone.utc)
            db.add(identity)
            await audit(db, request, "auth.identity_linked", "user", str(user.id), {"provider": "github", "login": gh_user.get("login")})
            await db.commit()
            resp = RedirectResponse(s.frontend_origin.rstrip("/") + "/settings?section=integrations&github=linked", status_code=302)
            resp.delete_cookie("df_github_oauth", path="/api/auth/github")
            return resp

        email = str(email or "").strip().lower()
        if not email or email not in s.allowed_email_set:
            raise SignInError("not_allowed")
        identity = (await db.execute(select(UserIdentity).where(UserIdentity.provider == "github",
            UserIdentity.subject == subject))).scalar_one_or_none()
        user = await db.get(User, identity.user_id) if identity else None
        if user is None:
            collision = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
            if collision:
                raise SignInError("account_link_required")
            any_user = (await db.execute(select(User.id).limit(1))).first()
            user = User(username=await _free_username(db, email), email=email,
                        display_name=gh_user.get("name") or gh_user.get("login"),
                        avatar_url=gh_user.get("avatar_url"), is_admin=any_user is None)
            db.add(user)
            await db.flush()
            identity = UserIdentity(user_id=user.id, provider="github", subject=subject)
            db.add(identity)
        identity.email = email
        identity.access_token_encrypted = encrypt_secret(access_token)
        identity.scopes = tokens.get("scope", "")
        identity.last_login_at = datetime.now(timezone.utc)
        if not user.is_active:
            raise SignInError("disabled")
        resp = RedirectResponse(s.frontend_origin.rstrip("/") + "/", status_code=302)
        resp.delete_cookie("df_github_oauth", path="/api/auth/github")
        sess = await _open_session(db, request, resp, user)
        request.state.user = user
        await audit(db, request, "auth.login", "user", str(user.id), {"provider": "github", "session": str(sess.id)})
        return resp
    except SignInError as exc:
        await audit(db, request, "auth.login_failed", "user", None, {"provider": "github", "reason": exc.code})
        await db.commit()
        resp = _fail_redirect(exc.code)
        resp.delete_cookie("df_github_oauth", path="/api/auth/github")
        return resp
    except (httpx.HTTPError, ValueError, KeyError):
        await db.rollback()
        resp = _fail_redirect("github_failed")
        resp.delete_cookie("df_github_oauth", path="/api/auth/github")
        return resp


async def exchange_code(code: str, verifier: str, redirect_uri: str) -> dict:
    """Trade the authorization code for tokens at Google's token endpoint. Tests replace this function."""
    s = get_settings()
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(GOOGLE_TOKEN_URL, data={
            "grant_type": "authorization_code", "code": code, "code_verifier": verifier,
            "redirect_uri": redirect_uri, "client_id": s.google_client_id, "client_secret": s.google_client_secret})
    if r.status_code != 200:
        raise SignInError("google_failed", f"token endpoint returned {r.status_code}")
    return r.json()


def id_token_claims(id_token: str, nonce: str) -> dict:
    """Validate the ID token's claims.

    The token came straight from Google's token endpoint over TLS in exchange for our code and PKCE verifier,
    so OpenID Connect Core §3.1.3.7 lets the client rely on TLS instead of checking the signature. The claims
    are still checked: issuer, audience, expiry, nonce and a verified email.
    """
    try:
        payload = id_token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        raise SignInError("google_failed", "malformed ID token")
    now = time.time()
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise SignInError("google_failed", "unexpected issuer")
    aud = claims.get("aud")
    if get_settings().google_client_id not in (aud if isinstance(aud, list) else [aud]):
        raise SignInError("google_failed", "token issued for another client")
    if float(claims.get("exp", 0)) < now - CLOCK_SKEW_SECONDS:
        raise SignInError("google_failed", "token expired")
    if not secrets.compare_digest(str(claims.get("nonce", "")), nonce):
        raise SignInError("google_failed", "nonce mismatch")
    if not claims.get("sub"):
        raise SignInError("google_failed", "no subject")
    if not claims.get("email") or claims.get("email_verified") not in (True, "true"):
        raise SignInError("unverified_email")
    return claims


@router.get("/google/callback")
async def google_callback(request: Request, db: AsyncSession = Depends(get_db), code: str | None = None,
                          state: str | None = None, error: str | None = None) -> RedirectResponse:
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    try:
        if error:
            raise SignInError("cancelled" if error == "access_denied" else "google_failed", error)
        stored = (request.cookies.get(OAUTH_COOKIE) or "").split(".")
        if len(stored) != 3 or not state or not secrets.compare_digest(stored[0], state):
            raise SignInError("state_mismatch")
        if not code:
            raise SignInError("google_failed", "no code")
        _, nonce, verifier = stored
        tokens = await exchange_code(code, verifier, _redirect_uri())
        claims = id_token_claims(str(tokens.get("id_token", "")), nonce)
        email = str(claims["email"]).strip().lower()
        if email not in get_settings().allowed_email_set:
            raise SignInError("not_allowed", email)
        user = await _user_for_google(db, request, claims, email)
    except SignInError as e:
        await audit(db, request, "auth.login_failed", "user", None, {"provider": "google", "reason": e.code,
                                                                     "detail": str(e)})
        await db.commit()
        return _fail_redirect(e.code)

    if not user.is_active:
        return _fail_redirect("disabled")
    resp = RedirectResponse(get_settings().frontend_origin.rstrip("/") + "/", status_code=302)
    resp.delete_cookie(OAUTH_COOKIE, path=OAUTH_COOKIE_PATH)
    await db.execute(delete(UserSession).where(UserSession.expires_at < datetime.now(timezone.utc)))
    sess = await _open_session(db, request, resp, user)
    request.state.user = user
    await audit(db, request, "auth.login", "user", str(user.id), {"provider": "google", "session": str(sess.id)})
    return resp


async def _user_for_google(db: AsyncSession, request: Request, claims: dict, email: str) -> User:
    """Find or create the user for a Google account.

    1. A linked identity wins.
    2. Otherwise a user with the same (verified, allowlisted) email gets the identity linked.
    3. Otherwise the oldest account that predates external sign-in (no identity, no email) is claimed, so the
       password-era administrator keeps their projects.
    4. Otherwise a new account is created; it is an administrator only if it is the first account.
    """
    now = datetime.now(timezone.utc)
    sub = str(claims["sub"])
    identity = (await db.execute(select(UserIdentity).where(
        UserIdentity.provider == "google", UserIdentity.subject == sub))).scalar_one_or_none()
    user = await db.get(User, identity.user_id) if identity else None
    action = None
    if user is None:
        user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
        action = "auth.identity_linked"
    if user is None:
        user = (await db.execute(
            select(User).where(User.email.is_(None),
                               ~exists().where(UserIdentity.user_id == User.id))
            .order_by(User.is_admin.desc(), User.created_at).limit(1))).scalar_one_or_none()
        action = "auth.account_claimed"
    if user is None:
        any_user = (await db.execute(select(User.id).limit(1))).first()
        user = User(username=await _free_username(db, email), is_admin=any_user is None)
        db.add(user)
        action = "auth.account_created"

    user.email = email
    # The name is taken from Google once; after that it is the user's to edit in Settings → Profile.
    if not user.display_name:
        user.display_name = claims.get("name") or None
    user.avatar_url = (claims.get("picture") or user.avatar_url or None)
    await db.flush()
    if identity is None:
        identity = UserIdentity(user_id=user.id, provider="google", subject=sub)
        db.add(identity)
    identity.email = email
    identity.last_login_at = now
    if action:
        request.state.user = user
        await audit(db, request, action, "user", str(user.id), {"provider": "google", "email": email})
    return user


async def _free_username(db: AsyncSession, email: str) -> str:
    base = re.sub(r"[^A-Za-z0-9_.-]", "", email.split("@")[0])[:56] or "user"
    if len(base) < 3:
        base = f"{base}-user"
    candidate, n = base, 1
    while (await db.execute(select(User.id).where(User.username == candidate))).first():
        n += 1
        candidate = f"{base}-{n}"
    return candidate


def _fail_redirect(code: str) -> RedirectResponse:
    resp = RedirectResponse(f"{get_settings().frontend_origin.rstrip('/')}/?auth_error={code}", status_code=302)
    resp.delete_cookie(OAUTH_COOKIE, path=OAUTH_COOKIE_PATH)
    return resp


@router.post("/logout")
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db),
                 user: User = Depends(current_user)) -> dict:
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        await db.execute(delete(UserSession).where(UserSession.token_hash == token_hash(token)))
    response.delete_cookie(SESSION_COOKIE, path="/")
    await audit(db, request, "auth.logout", "user", str(user.id))
    return {"ok": True}
