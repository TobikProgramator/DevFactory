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
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import get_db
from ..core.security import encrypt_secret, new_token, token_hash
from ..models import User, UserIdentity, UserSession
from ..services import github as gh
from .deps import SESSION_COOKIE, audit, current_user, lookup_session, rate_limit

router = APIRouter(prefix="/auth", tags=["auth"])

GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_ISSUERS = {"https://accounts.google.com", "accounts.google.com"}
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
                                     "redirect_uri": _github_redirect_uri()},
                          "dev": {"configured": s.dev_login}},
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


# ---- Dev sign-in (DEV_LOGIN=true only)

DEV_USERNAME = "dev"
DEV_EMAIL = "dev@devfactory.local"


@router.post("/dev/login")
async def dev_login(request: Request, db: AsyncSession = Depends(get_db)) -> RedirectResponse:
    """Sign in as the local administrator "dev" without OAuth. The route does not exist unless DEV_LOGIN=true."""
    s = get_settings()
    if not s.dev_login:
        raise HTTPException(404, "Not Found")
    await rate_limit(request, "login", s.login_rate_limit_per_minute)
    user = (await db.execute(select(User).where(User.username == DEV_USERNAME))).scalar_one_or_none()
    if user is None:
        user = User(username=DEV_USERNAME, email=DEV_EMAIL, display_name="Dev", is_admin=True)
        db.add(user)
        await db.flush()
        request.state.user = user
        await audit(db, request, "auth.account_created", "user", str(user.id), {"provider": "dev"})
    if not user.is_active:
        raise HTTPException(403, "The dev account has been disabled.")
    # Relative redirect: the browser stays on whatever address it used to reach the frontend.
    resp = RedirectResponse("/", status_code=303)
    await db.execute(delete(UserSession).where(UserSession.expires_at < datetime.now(timezone.utc)))
    sess = await _open_session(db, request, resp, user)
    request.state.user = user
    await audit(db, request, "auth.login", "user", str(user.id), {"provider": "dev", "session": str(sess.id)})
    return resp


# ---- GitHub
#
# Two separate flows share one callback:
#   login  GET  /auth/github/start   anyone; signs in an account that already has this GitHub identity, or creates
#                                    one for an allowlisted, verified email. It never attaches GitHub to an existing
#                                    account because the emails match: that would let whoever controls a GitHub
#                                    address take over the DevFactory account of the same address.
#   link   POST /auth/github/link    a signed-in user, with CSRF; attaches the GitHub identity to *their* account and,
#                                    only if they ask for it, stores a credential for repository features.

GITHUB_COOKIE = "df_github_oauth"
GITHUB_COOKIE_PATH = "/api/auth/github"


def _github_redirect_uri() -> str:
    return get_settings().frontend_origin.rstrip("/") + "/api/auth/github/callback"


def _github_authorize(response: Response, purpose: str, access: str, user_id: str = "") -> str:
    """Set the short-lived flow cookie on `response` and return GitHub's authorization URL."""
    s = get_settings()
    state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    scope = gh.SCOPES_REPOSITORIES if access == "repositories" else gh.SCOPES_IDENTITY
    params = {"client_id": s.github_client_id, "redirect_uri": _github_redirect_uri(), "state": state, "scope": scope,
              "code_challenge": _pkce_challenge(verifier), "code_challenge_method": "S256", "allow_signup": "false"}
    response.set_cookie(GITHUB_COOKIE, ".".join([purpose, access, state, verifier, user_id]), httponly=True,
                        samesite="lax", secure=s.cookie_secure, max_age=OAUTH_TTL_SECONDS, path=GITHUB_COOKIE_PATH)
    return f"{gh.AUTHORIZE_URL}?{urlencode(params)}"


@router.get("/github/start")
async def github_start(request: Request) -> RedirectResponse:
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    s = get_settings()
    if not s.github_configured or not s.allowed_email_set:
        return _fail_redirect("github_not_configured")
    resp = RedirectResponse("/", status_code=302)
    resp.headers["location"] = _github_authorize(resp, "login", "identity")
    return resp


class _LinkIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    access: Literal["identity", "repositories"] = "identity"


@router.post("/github/link")
async def github_link(body: _LinkIn, request: Request, response: Response,
                      user: User = Depends(current_user)) -> dict:
    """Start linking GitHub to the signed-in account. A POST with the CSRF token, so no other site can start it."""
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    if not get_settings().github_configured:
        raise HTTPException(409, "GitHub is not configured on this installation.")
    return {"authorize_url": _github_authorize(response, "link", body.access, str(user.id))}


def _github_done(purpose: str, error: str | None = None) -> RedirectResponse:
    base = get_settings().frontend_origin.rstrip("/")
    if purpose == "link":
        url = f"{base}/settings?section=integrations&" + (f"github_error={error}" if error else "github=linked")
    else:
        url = f"{base}/?auth_error={error}" if error else f"{base}/"
    resp = RedirectResponse(url, status_code=302)
    resp.delete_cookie(GITHUB_COOKIE, path=GITHUB_COOKIE_PATH)
    return resp


@router.get("/github/callback")
async def github_callback(request: Request, db: AsyncSession = Depends(get_db), code: str | None = None,
                          state: str | None = None, error: str | None = None) -> RedirectResponse:
    await rate_limit(request, "login", get_settings().login_rate_limit_per_minute)
    stored = (request.cookies.get(GITHUB_COOKIE) or "").split(".")
    purpose = stored[0] if len(stored) == 5 and stored[0] in ("login", "link") else "login"
    token = None
    try:
        if len(stored) != 5 or stored[0] not in ("login", "link") or not state \
                or not secrets.compare_digest(stored[2], state):
            raise SignInError("state_mismatch")
        if error:
            raise SignInError("cancelled" if error == "access_denied" else "github_failed", error[:60])
        if not code:
            raise SignInError("github_failed", "no code")
        _, access, _, verifier, link_user_id = stored
        try:
            grant = await gh.exchange_code(code, verifier, _github_redirect_uri())
            token = grant["access_token"]
            who = await gh.fetch_identity(token)
        except gh.GitHubError as e:
            raise SignInError("github_failed", e.code)
        identity = (await db.execute(select(UserIdentity).where(
            UserIdentity.provider == "github", UserIdentity.subject == who["id"]))).scalar_one_or_none()

        if purpose == "link":
            user = await _github_link(db, request, identity, who, link_user_id)
            identity = identity or UserIdentity(user_id=user.id, provider="github", subject=who["id"])
            db.add(identity)
            identity.login, identity.email = who["login"], who["email"]
            if access == "repositories":
                identity.access_token_encrypted = encrypt_secret(token)
                identity.scopes = " ".join(grant["scopes"])
                identity.token_updated_at = identity.token_checked_at = datetime.now(timezone.utc)
                identity.token_error = None
                token = None  # kept: do not revoke below
            request.state.user = user
            await audit(db, request, "account.github_linked", "user", str(user.id),
                        {"github_id": who["id"], "login": who["login"], "access": access, "scopes": grant["scopes"]})
            await db.flush()
            return _github_done("link")

        user = await _github_sign_in(db, request, identity, who)
    except SignInError as e:
        await db.rollback()
        await audit(db, request, "auth.login_failed" if purpose == "login" else "account.github_link_failed", "user",
                    None, {"provider": "github", "reason": e.code, "detail": str(e)})
        await db.commit()
        return _github_done(purpose, e.code)
    finally:
        # Sign-in keeps no GitHub credential; neither does an identity-only link. Hand the token back.
        if token:
            await gh.revoke(token)

    resp = _github_done("login")
    await db.execute(delete(UserSession).where(UserSession.expires_at < datetime.now(timezone.utc)))
    sess = await _open_session(db, request, resp, user)
    request.state.user = user
    await audit(db, request, "auth.login", "user", str(user.id), {"provider": "github", "session": str(sess.id)})
    return resp


async def _github_link(db: AsyncSession, request: Request, identity: UserIdentity | None, who: dict,
                       link_user_id: str) -> User:
    """Linking needs the same signed-in person who started it. The allowlist does not apply: they are already in."""
    found = await lookup_session(db, request.cookies.get(SESSION_COOKIE))
    if found is None or str(found[0].id) != link_user_id:
        raise SignInError("link_session_expired")
    user = found[0]
    if identity is not None and identity.user_id != user.id:
        raise SignInError("github_already_linked", who["id"])
    other = (await db.execute(select(UserIdentity).where(
        UserIdentity.user_id == user.id, UserIdentity.provider == "github",
        UserIdentity.subject != who["id"]))).scalar_one_or_none()
    if other is not None:
        raise SignInError("github_other_linked", who["id"])
    return user


async def _github_sign_in(db: AsyncSession, request: Request, identity: UserIdentity | None, who: dict) -> User:
    allowed = get_settings().allowed_email_set
    now = datetime.now(timezone.utc)
    if identity is not None:
        user = await db.get(User, identity.user_id)
        if user is None or not user.is_active:
            raise SignInError("disabled")
        # Removing an address from ALLOWED_EMAILS locks the account out through every provider.
        if (user.email or "") not in allowed:
            raise SignInError("not_allowed", user.email or "")
        identity.login, identity.last_login_at = who["login"], now
        if who["email"]:
            identity.email = who["email"]
        return user
    email = who["email"]
    if not email:
        raise SignInError("github_email_unverified")
    if email not in allowed:
        raise SignInError("not_allowed", email)
    if (await db.execute(select(User.id).where(User.email == email))).first():
        # Same address, but nothing proves the GitHub account's owner owns the DevFactory account.
        raise SignInError("account_link_required", email)
    any_user = (await db.execute(select(User.id).limit(1))).first()
    user = User(username=await _free_username(db, who["login"] or email), email=email, is_admin=any_user is None,
                display_name=who["name"] or who["login"] or None, avatar_url=who["avatar_url"])
    db.add(user)
    await db.flush()
    db.add(UserIdentity(user_id=user.id, provider="github", subject=who["id"], login=who["login"], email=email,
                        last_login_at=now))
    request.state.user = user
    await audit(db, request, "auth.account_created", "user", str(user.id), {"provider": "github", "email": email})
    return user


@router.post("/logout")
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db),
                 user: User = Depends(current_user)) -> dict:
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        await db.execute(delete(UserSession).where(UserSession.token_hash == token_hash(token)))
    response.delete_cookie(SESSION_COOKIE, path="/")
    await audit(db, request, "auth.logout", "user", str(user.id))
    return {"ok": True}
