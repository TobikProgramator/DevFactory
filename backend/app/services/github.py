"""GitHub REST/GraphQL client and OAuth helpers.

Rules this module enforces for every caller:
  * owner, repository, ref and path values are validated before they are placed in a URL;
  * every request has a bounded timeout and names the API version;
  * failures become a GitHubError with a short, safe message. Response bodies are never passed on, and tokens
    never appear in errors, logs or return values.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable
from urllib.parse import quote

import httpx

from ..core.config import get_settings
from ..core.logging import get_logger

log = get_logger("github")

API = "https://api.github.com"
AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
TOKEN_URL = "https://github.com/login/oauth/access_token"
API_VERSION = "2022-11-28"
TIMEOUT = httpx.Timeout(20, connect=10)
MAX_PER_PAGE = 50

# Sign-in and linking prove who you are and nothing more. Repository features need GitHub's `repo` scope, which
# for an OAuth app is all-or-nothing across every repository the account can reach; it is requested only when
# the user explicitly grants repository access in Settings. `read:project` lets Projects be displayed, and
# `workflow` lets a push include files under .github/workflows (the GitHub Pages workflow DevFactory writes).
SCOPES_IDENTITY = "read:user user:email"
SCOPES_REPOSITORIES = "read:user user:email repo read:project workflow"

OWNER_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
REPO_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$")
SHA_RE = re.compile(r"^[0-9a-f]{7,40}$")

# Tests replace this with an httpx.MockTransport; production leaves it None.
transport: httpx.AsyncBaseTransport | None = None


class GitHubError(Exception):
    """A GitHub failure, already translated: `status` is what our API should answer with."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def check_owner(v: str) -> str:
    if not OWNER_RE.match(v or ""):
        raise GitHubError(422, "invalid_input", "That is not a valid GitHub account name.")
    return v


def check_repo(v: str) -> str:
    if not REPO_RE.match(v or "") or v in (".", "..") or v.endswith(".git"):
        raise GitHubError(422, "invalid_input", "That is not a valid GitHub repository name.")
    return v


def check_ref(v: str) -> str:
    if not REF_RE.match(v or "") or ".." in v or v.endswith("/") or v.endswith(".lock") or "//" in v:
        raise GitHubError(422, "invalid_input", "That is not a valid branch or ref name.")
    return v


def check_sha(v: str) -> str:
    if not SHA_RE.match(v or ""):
        raise GitHubError(422, "invalid_input", "That is not a valid commit id.")
    return v


def check_path(v: str) -> str:
    """A repository-relative path, quoted per segment. Empty means the repository root."""
    v = (v or "").strip("/")
    parts = [p for p in v.split("/") if p]
    if len(v) > 1000 or any(p in (".", "..") or "\x00" in p or "\\" in p for p in parts):
        raise GitHubError(422, "invalid_input", "That is not a valid path.")
    return "/".join(quote(p, safe="") for p in parts)


def _safe_message(resp: httpx.Response) -> str:
    """GitHub's own one-line reason for a rejected request ("Pull Request is not mergeable"), length-capped and
    stripped to plain text. Nothing else from the body is used."""
    try:
        body = resp.json()
        msg = str(body.get("message", "")) if isinstance(body, dict) else ""
        errs = body.get("errors") if isinstance(body, dict) else None
        if isinstance(errs, list) and errs and isinstance(errs[0], dict) and errs[0].get("message"):
            msg = f"{msg}: {errs[0]['message']}"
    except ValueError:
        msg = ""
    return re.sub(r"[^\x20-\x7E]", " ", msg)[:200].strip()


def _translate(resp: httpx.Response) -> GitHubError:
    s = resp.status_code
    if s == 401:
        return GitHubError(409, "credential_invalid",
                           "GitHub no longer accepts the stored credential. Reconnect GitHub in Settings → Integrations.")
    if s in (403, 429) and (resp.headers.get("x-ratelimit-remaining") == "0" or "retry-after" in resp.headers):
        return GitHubError(429, "rate_limited", "GitHub's rate limit was reached. Try again in a few minutes.")
    if s == 403:
        need = resp.headers.get("x-accepted-oauth-scopes", "")
        hint = f" It needs one of these scopes: {need}." if need else ""
        return GitHubError(403, "forbidden", f"GitHub refused this: your account or the granted permissions do not allow it.{hint}")
    if s == 404:
        return GitHubError(404, "not_found", "GitHub has nothing at that address, or your account cannot see it.")
    if s in (405, 409, 422):
        return GitHubError(422, "rejected", _safe_message(resp) or "GitHub rejected the request.")
    if s >= 500:
        return GitHubError(502, "github_unavailable", "GitHub had a problem handling the request. Try again shortly.")
    return GitHubError(502, "github_error", f"GitHub answered with an unexpected status ({s}).")


def _has_next(resp: httpx.Response) -> bool:
    return 'rel="next"' in resp.headers.get("link", "")


class GitHub:
    """Calls GitHub as one user. Holds the token for the lifetime of one request and never exposes it."""

    def __init__(self, token: str, on_invalid: Callable[[], Awaitable[None]] | None = None):
        self._token = token
        self._on_invalid = on_invalid
        self.scopes: set[str] | None = None

    def __repr__(self) -> str:  # never let a token reach a log line through repr()
        return "GitHub(<credential>)"

    async def request(self, method: str, path: str, *, params: dict | None = None, json: Any = None,
                      accept: str = "application/vnd.github+json", follow: bool = False,
                      ok: tuple[int, ...] = ()) -> httpx.Response:
        headers = {"Authorization": f"Bearer {self._token}", "Accept": accept, "X-GitHub-Api-Version": API_VERSION,
                   "User-Agent": "DevFactory"}
        try:
            async with httpx.AsyncClient(base_url=API, timeout=TIMEOUT, headers=headers, transport=transport,
                                         follow_redirects=follow) as client:
                resp = await client.request(method, path, params={k: v for k, v in (params or {}).items() if v is not None},
                                            json=json)
        except httpx.TimeoutException:
            raise GitHubError(504, "github_timeout", "GitHub did not answer in time. Try again.")
        except httpx.HTTPError as exc:
            log.warning("github_unreachable", error=exc.__class__.__name__)
            raise GitHubError(502, "github_unreachable", "GitHub could not be reached from this installation.")
        if "x-oauth-scopes" in resp.headers:
            self.scopes = {s.strip() for s in resp.headers["x-oauth-scopes"].split(",") if s.strip()}
        if resp.status_code == 401 and self._on_invalid:
            await self._on_invalid()
        if resp.status_code >= 400 and resp.status_code not in ok:
            raise _translate(resp)
        return resp

    async def get(self, path: str, **params: Any) -> Any:
        return (await self.request("GET", path, params=params)).json()

    async def get_or_none(self, path: str, **params: Any) -> Any:
        resp = await self.request("GET", path, params=params, ok=(404,))
        return None if resp.status_code == 404 else resp.json()

    async def page(self, path: str, page: int = 1, per_page: int = 30, key: str | None = None, **params: Any) -> dict:
        """One page of a list. `key` names the array inside an object response (Actions endpoints)."""
        per_page = max(1, min(per_page, MAX_PER_PAGE))
        resp = await self.request("GET", path, params={**params, "page": max(1, page), "per_page": per_page})
        data = resp.json()
        items = data.get(key, []) if key and isinstance(data, dict) else data
        return {"items": items if isinstance(items, list) else [], "page": max(1, page), "has_next": _has_next(resp)}

    async def post(self, path: str, json: Any = None) -> Any:
        resp = await self.request("POST", path, json=json)
        return resp.json() if resp.content else {}

    async def graphql(self, query: str, variables: dict) -> dict:
        data = (await self.request("POST", "/graphql", json={"query": query, "variables": variables})).json()
        if data.get("errors"):
            kinds = {str(e.get("type", "")) for e in data["errors"] if isinstance(e, dict)}
            if "INSUFFICIENT_SCOPES" in kinds or "FORBIDDEN" in kinds:
                raise GitHubError(403, "forbidden", "The granted GitHub permissions do not include this (it needs read:project).")
            if "NOT_FOUND" in kinds:
                raise GitHubError(404, "not_found", "GitHub has nothing at that address, or your account cannot see it.")
            raise GitHubError(502, "github_error", "GitHub could not answer that query.")
        return data.get("data") or {}


# ------------------------------------------------------------------ OAuth

async def exchange_code(code: str, verifier: str, redirect_uri: str) -> dict:
    """Trade an authorization code for a token. Returns {"access_token", "scopes"}; raises GitHubError."""
    s = get_settings()
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT, transport=transport) as client:
            resp = await client.post(TOKEN_URL, headers={"Accept": "application/json"}, data={
                "client_id": s.github_client_id, "client_secret": s.github_client_secret, "code": code,
                "redirect_uri": redirect_uri, "code_verifier": verifier})
    except httpx.HTTPError:
        raise GitHubError(502, "github_unreachable", "GitHub could not be reached from this installation.")
    try:
        data = resp.json() if resp.status_code == 200 else {}
    except ValueError:
        data = {}
    token = str(data.get("access_token") or "")
    if not token:
        raise GitHubError(502, "github_failed", "GitHub did not issue a token for that sign-in.")
    scopes = sorted({x.strip() for x in str(data.get("scope", "")).replace(" ", ",").split(",") if x.strip()})
    return {"access_token": token, "scopes": scopes}


async def fetch_identity(token: str) -> dict:
    """Who the token belongs to, straight from GitHub: the stable numeric id, login, name, avatar and the
    primary email if (and only if) GitHub has verified it."""
    gh = GitHub(token)
    user = await gh.get("/user")
    if not isinstance(user, dict) or not user.get("id"):
        raise GitHubError(502, "github_failed", "GitHub did not return an account for that sign-in.")
    email = None
    try:
        emails = await gh.get("/user/emails")
        primary = next((e for e in emails if isinstance(e, dict) and e.get("primary") and e.get("verified")), None)
        email = str(primary["email"]).strip().lower() if primary else None
    except GitHubError as e:
        if e.code not in ("forbidden", "not_found"):
            raise
    return {"id": str(int(user["id"])), "login": str(user.get("login") or ""), "name": user.get("name"),
            "avatar_url": user.get("avatar_url"), "email": email}


async def revoke(token: str, *, whole_grant: bool = False) -> bool:
    """Ask GitHub to invalidate a token (or the user's whole authorization of this app). Best effort."""
    s = get_settings()
    path = f"/applications/{quote(s.github_client_id, safe='')}/{'grant' if whole_grant else 'token'}"
    try:
        async with httpx.AsyncClient(base_url=API, timeout=TIMEOUT, transport=transport,
                                     auth=(s.github_client_id, s.github_client_secret)) as client:
            resp = await client.request("DELETE", path, json={"access_token": token}, headers={
                "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION})
        return resp.status_code in (204, 404, 422)
    except httpx.HTTPError:
        return False


def now() -> datetime:
    return datetime.now(timezone.utc)
