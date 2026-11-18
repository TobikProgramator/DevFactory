"""GitHub integration: OAuth sign-in and linking, credentials, repository API, confirmations, webhooks, publishing.

GitHub itself is replaced by FakeGitHub (an httpx.MockTransport): no test needs live credentials or can touch a
real repository.
"""
import base64
import hashlib
import hmac
import json
import uuid
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.api import github as github_api
from app.core.db import session_scope
from app.core.security import decrypt_secret
from app.execution.client import RunnerError, get_runner
from app.main import app
from app.models import AuditEvent, Event, GitHubDelivery, GitHubRepoConnection, GitHubWebhook, User, UserIdentity
from app.services import github as gh
from tests.test_api import google_sign_in

REPO = {"id": 9001, "name": "app", "full_name": "octo/app", "owner": {"login": "octo"}, "private": True,
        "visibility": "private", "default_branch": "main", "html_url": "https://github.com/octo/app", "size": 12,
        "description": "Demo", "permissions": {"admin": True, "push": True, "pull": True}, "archived": False}


class FakeGitHub:
    """Just enough of github.com and api.github.com, plus a record of every request made."""

    def __init__(self):
        # code -> account. `email` None means GitHub has no verified primary email for the account.
        self.accounts = {
            "code-new": {"id": 501, "login": "newbie", "name": "New Person", "email": "gh-new@example.com"},
            "code-tester": {"id": 502, "login": "octo", "name": "Octo", "email": "octo@not-allowlisted.example"},
            "code-same-email": {"id": 503, "login": "impostor", "name": "Imp", "email": "tester@example.com"},
            "code-stranger": {"id": 504, "login": "stranger", "name": "S", "email": "stranger@example.com"},
            "code-unverified": {"id": 505, "login": "nomail", "name": "N", "email": None},
            "code-second": {"id": 506, "login": "octo-two", "name": "Two", "email": "two@not-allowlisted.example"},
        }
        self.tokens: dict[str, dict] = {}
        self.revoked: list[tuple[str, str]] = []
        self.requests: list[httpx.Request] = []
        self.verifiers: list[str] = []
        self.override: dict[tuple[str, str], httpx.Response] = {}
        self.hooks: dict[int, dict] = {}
        self.created: list[tuple[str, dict]] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path, method = request.url.path, request.method
        if request.url.host == "github.com" and path == "/login/oauth/access_token":
            form = parse_qs(request.content.decode())
            account = self.accounts.get(form.get("code", [""])[0])
            if not account or form.get("client_secret") != ["gh-test-secret"]:
                return httpx.Response(200, json={"error": "bad_verification_code"})
            self.verifiers.append(form["code_verifier"][0])
            token = f"gho_{uuid.uuid4().hex}"
            self.tokens[token] = account
            return httpx.Response(200, json={"access_token": token, "scope": "read:user,user:email,repo,read:project",
                                             "token_type": "bearer"})
        if path.startswith("/applications/"):
            self.revoked.append((path.rsplit("/", 1)[-1], json.loads(request.content)["access_token"]))
            return httpx.Response(204)
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        account = self.tokens.get(token)
        if account is None or any(t == token for _, t in self.revoked):
            return httpx.Response(401, json={"message": "Bad credentials"})
        if (method, path) in self.override:
            return self.override[(method, path)]
        scopes = {"x-oauth-scopes": "read:user, user:email, repo, read:project"}
        body = json.loads(request.content) if request.content else {}
        if (method, path) == ("GET", "/user"):
            return httpx.Response(200, json={"id": account["id"], "login": account["login"], "name": account["name"],
                                             "avatar_url": "https://example.com/gh.png"}, headers=scopes)
        if (method, path) == ("GET", "/user/emails"):
            e = account["email"]
            return httpx.Response(200, json=[{"email": e or "hidden@example.com", "primary": True, "verified": bool(e)}])
        if (method, path) == ("GET", "/user/repos"):
            return httpx.Response(200, json=[REPO], headers={"link": '<https://api.github.com/user/repos?page=2>; rel="next"'})
        if (method, path) == ("GET", "/user/orgs"):
            return httpx.Response(200, json=[{"login": "acme"}])
        if (method, path) == ("POST", "/orgs/acme/repos"):
            self.created.append(("org_repo", body))
            return httpx.Response(201, json={**REPO, "id": 9003, "name": body["name"], "full_name": f"acme/{body['name']}",
                                             "owner": {"login": "acme"}})
        if (method, path) == ("GET", "/repos/octo/app/pulls"):
            return httpx.Response(200, json=[
                {"number": 3, "title": "From DevFactory", "state": "open", "head": {"ref": "devfactory/main", "sha": "d" * 40}, "base": {"ref": "main"}},
                {"number": 4, "title": "Someone else's", "state": "open", "head": {"ref": "feature/x", "sha": "e" * 40}, "base": {"ref": "main"}}])
        if (method, path) == ("GET", f"/repos/octo/app/commits/{'d' * 40}/check-runs"):
            return httpx.Response(200, json={"check_runs": [{"name": "test", "status": "completed", "conclusion": "failure"},
                                                            {"name": "lint", "status": "completed", "conclusion": "success"}]})
        if (method, path) == ("GET", "/repos/octo/app/pulls/3/reviews"):
            return httpx.Response(200, json=[{"user": {"login": "rev"}, "state": "CHANGES_REQUESTED"}, {"user": {"login": "rev"}, "state": "APPROVED"}])
        if (method, path) == ("GET", "/repos/octo/app/actions/runs"):
            return httpx.Response(200, json={"workflow_runs": [{"id": 5, "name": "CI", "status": "completed", "conclusion": "failure"}]})
        if (method, path) == ("POST", "/user/repos"):
            self.created.append(("repo", body))
            return httpx.Response(201, json={**REPO, "id": 9002, "name": body["name"], "full_name": f"octo/{body['name']}"})
        if path in ("/repos/octo/app", "/repositories/9001") and method == "GET":
            return httpx.Response(200, json=REPO)
        if (method, path) == ("GET", "/repos/octo/app/branches/main"):
            return httpx.Response(200, json={"name": "main", "protected": True, "commit": {"sha": "a" * 40}})
        if method == "GET" and path.startswith("/repos/octo/app/branches/"):
            return httpx.Response(404, json={"message": "Branch not found"})
        if (method, path) == ("GET", "/repos/octo/app/issues"):
            return httpx.Response(200, json=[{"number": 1, "title": "Bug", "state": "open", "user": {"login": "octo"}},
                                             {"number": 2, "title": "A PR", "state": "open", "pull_request": {}}])
        if (method, path) == ("POST", "/repos/octo/app/issues"):
            self.created.append(("issue", body))
            return httpx.Response(201, json={"number": 7, "title": body["title"], "state": "open"})
        if (method, path) == ("PUT", "/repos/octo/app/pulls/3/merge"):
            self.created.append(("merge", body))
            return httpx.Response(200, json={"merged": True, "sha": "b" * 40})
        if (method, path) == ("POST", "/repos/octo/app/pages"):
            self.created.append(("pages", body))
            return httpx.Response(201, json={"status": None, "html_url": "https://octo.github.io/app/", "build_type": body["build_type"]})
        if (method, path) == ("GET", "/repos/octo/app/actions/workflows/devfactory-pages.yml"):
            return httpx.Response(200, json={"id": 11, "path": ".github/workflows/devfactory-pages.yml"})
        if (method, path) == ("POST", "/repos/octo/app/actions/workflows/devfactory-pages.yml/dispatches"):
            self.created.append(("dispatch", body))
            return httpx.Response(204)
        if (method, path) == ("POST", "/repos/octo/app/hooks"):
            self.hooks[77] = body
            return httpx.Response(201, json={"id": 77})
        if method == "DELETE" and path.startswith("/repos/octo/app/hooks/"):
            self.hooks.pop(int(path.rsplit("/", 1)[-1]), None)
            return httpx.Response(204)
        return httpx.Response(404, json={"message": "Not Found"})


@pytest.fixture(scope="module")
def fake():
    f = FakeGitHub()
    gh.transport = httpx.MockTransport(f.handler)
    yield f
    gh.transport = None


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def _google(email: str, sub: str) -> httpx.AsyncClient:
    c = _client()
    assert (await google_sign_in(c, email=email, sub=sub)).headers["location"] == "http://test/"
    c.headers["x-csrf-token"] = (await c.get("/api/auth/status")).json()["csrf_token"]
    return c


async def github_flow(c: httpx.AsyncClient, code: str, purpose: str = "login", access: str = "identity", **params):
    """Run the real start -> callback flow against the fake. Returns (callback response, authorize query)."""
    if purpose == "login":
        url = (await c.get("/api/auth/github/start")).headers["location"]
    else:
        r = await c.post("/api/auth/github/link", json={"access": access})
        assert r.status_code == 200, r.text
        url = r.json()["authorize_url"]
    q = parse_qs(urlparse(url).query)
    cb = await c.get("/api/auth/github/callback", params={"code": code, "state": q["state"][0], **params})
    return cb, q


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def admin(fake):
    c = await _google("tester@example.com", "google-sub-1")
    yield c
    await c.aclose()


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def member(fake):
    c = await _google("other@example.com", "google-sub-2")
    yield c
    await c.aclose()


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def project(admin, linked):
    r = await admin.post("/api/projects", json={"name": f"GH {uuid.uuid4().hex[:6]}", "description": "A project for GitHub tests."})
    assert r.status_code == 201, r.text
    return r.json()["id"]


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def linked(admin, fake):
    """The admin with GitHub linked and repository access granted."""
    cb, _ = await github_flow(admin, "code-tester", "link", "repositories")
    assert cb.headers["location"] == "http://test/settings?section=integrations&github=linked", cb.headers["location"]
    return admin


# ------------------------------------------------------------- sign-in

async def test_google_is_unchanged_and_github_status_is_added(fake):
    async with _client() as c:
        providers = (await c.get("/api/auth/status")).json()["providers"]
        assert providers["google"] == {"configured": True, "allowlist_configured": True,
                                       "redirect_uri": "http://test/api/auth/google/callback"}
        assert providers["github"] == {"configured": True, "allowlist_configured": True,
                                       "redirect_uri": "http://test/api/auth/github/callback"}
        assert (await google_sign_in(c)).headers["location"] == "http://test/"


async def test_github_start_uses_state_pkce_and_identity_only_scopes(fake):
    async with _client() as c:
        r = await c.get("/api/auth/github/start")
        assert r.status_code == 302 and r.headers["location"].startswith("https://github.com/login/oauth/authorize?")
        q = parse_qs(urlparse(r.headers["location"]).query)
        assert q["scope"] == ["read:user user:email"] and q["code_challenge_method"] == ["S256"]
        assert q["redirect_uri"] == ["http://test/api/auth/github/callback"]
        cookie = r.headers["set-cookie"].lower()
        assert "df_github_oauth=" in cookie and "httponly" in cookie and "path=/api/auth/github" in cookie
        cb = await c.get("/api/auth/github/callback", params={"code": "code-new", "state": q["state"][0]})
        assert cb.headers["location"] == "http://test/"
        verifier = fake.verifiers[-1]
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        assert challenge == q["code_challenge"][0]


async def test_new_github_sign_in_creates_an_account_keyed_by_numeric_id_and_keeps_no_token(fake):
    async with _client() as c:
        cb, _ = await github_flow(c, "code-new")
        assert cb.headers["location"] == "http://test/" and "df_session=" in cb.headers["set-cookie"]
        me = (await c.get("/api/me")).json()
        ident = next(i for i in me["identities"] if i["provider"] == "github")
        assert me["email"] == "gh-new@example.com" and ident["login"] == "newbie" and ident["has_credential"] is False
    async with session_scope() as db:
        row = (await db.execute(select(UserIdentity).where(UserIdentity.provider == "github", UserIdentity.subject == "501"))).scalar_one()
        assert row.access_token_encrypted is None
    # the token used to read the profile was handed back to GitHub
    assert any(kind == "token" and fake.tokens[t]["id"] == 501 for kind, t in fake.revoked)


async def test_github_sign_in_failures(fake):
    async def fails(expected: str, code: str = "code-new", **params):
        async with _client() as c:
            cb, _ = await github_flow(c, code, **params)
            assert cb.headers["location"] == f"http://test/?auth_error={expected}", cb.headers["location"]
            assert "df_session" not in cb.headers.get("set-cookie", "")
            assert not (await c.get("/api/auth/status")).json()["authenticated"]

    await fails("cancelled", error="access_denied")
    await fails("github_failed", code="not-a-real-code")
    await fails("github_email_unverified", code="code-unverified")
    await fails("not_allowed", code="code-stranger")
    async with _client() as c:
        await c.get("/api/auth/github/start")
        r = await c.get("/api/auth/github/callback", params={"code": "code-new", "state": "forged"})
        assert r.headers["location"] == "http://test/?auth_error=state_mismatch"
    async with _client() as c:  # no flow cookie at all
        r = await c.get("/api/auth/github/callback", params={"code": "code-new", "state": "x"})
        assert r.headers["location"] == "http://test/?auth_error=state_mismatch"


async def test_matching_email_never_links_automatically(admin, fake):
    """A GitHub account whose verified email equals an existing account's must not get into that account."""
    async with _client() as c:
        cb, _ = await github_flow(c, "code-same-email")
        assert cb.headers["location"] == "http://test/?auth_error=account_link_required"
        assert not (await c.get("/api/auth/status")).json()["authenticated"]
    async with session_scope() as db:
        assert (await db.execute(select(UserIdentity).where(UserIdentity.subject == "503"))).scalar_one_or_none() is None


# -------------------------------------------------------------- linking

async def test_linking_is_explicit_csrf_protected_and_ignores_the_allowlist(admin, fake):
    async with _client() as anon:
        assert (await anon.post("/api/auth/github/link", json={"access": "identity"})).status_code == 401
    r = await admin.post("/api/auth/github/link", json={"access": "identity"}, headers={"x-csrf-token": "forged"})
    assert r.status_code == 403
    # octo's GitHub email is not on the allowlist: irrelevant, the person is already signed in.
    cb, q = await github_flow(admin, "code-tester", "link", "identity")
    assert cb.headers["location"] == "http://test/settings?section=integrations&github=linked"
    assert q["scope"] == ["read:user user:email"]
    ident = next(i for i in (await admin.get("/api/me")).json()["identities"] if i["provider"] == "github")
    assert ident["login"] == "octo" and ident["has_credential"] is False


async def test_granting_repository_access_stores_an_encrypted_token_that_no_api_returns(linked, fake):
    token = next(t for t, a in fake.tokens.items() if a["id"] == 502 and ("token", t) not in fake.revoked)
    me = await linked.get("/api/me")
    ident = next(i for i in me.json()["identities"] if i["provider"] == "github")
    assert ident["has_credential"] and "repo" in ident["scopes"] and ident["credential_granted_at"]
    for path in ("/api/me", "/api/auth/status", "/api/github/status", "/api/audit"):
        text = (await linked.get(path)).text
        assert token not in text and "gho_" not in text, path
    async with session_scope() as db:
        row = (await db.execute(select(UserIdentity).where(UserIdentity.subject == "502"))).scalar_one()
        assert token not in row.access_token_encrypted and decrypt_secret(row.access_token_encrypted) == token
        details = json.dumps([a.detail for a in (await db.execute(select(AuditEvent))).scalars()])
        assert token not in details and "gho_" not in details
    assert "GitHub(<credential>)" == repr(gh.GitHub(token))


async def test_one_github_identity_cannot_be_linked_to_two_accounts(linked, member, fake):
    cb, _ = await github_flow(member, "code-tester", "link", "identity")
    assert cb.headers["location"] == "http://test/settings?section=integrations&github_error=github_already_linked"
    assert not any(i["provider"] == "github" for i in (await member.get("/api/me")).json()["identities"])
    # and one account cannot hold two GitHub identities
    cb, _ = await github_flow(linked, "code-second", "link", "identity")
    assert cb.headers["location"].endswith("github_error=github_other_linked")


async def test_link_needs_the_session_that_started_it(linked, fake):
    r = await linked.post("/api/auth/github/link", json={"access": "identity"})
    q = parse_qs(urlparse(r.json()["authorize_url"]).query)
    async with _client() as other:
        other.cookies.set("df_github_oauth", linked.cookies.get("df_github_oauth"))
        cb = await other.get("/api/auth/github/callback", params={"code": "code-tester", "state": q["state"][0]})
        assert cb.headers["location"].endswith("github_error=link_session_expired")


async def test_linked_identity_signs_in_to_the_same_account(linked, fake):
    me = (await linked.get("/api/me")).json()
    async with _client() as c:
        cb, _ = await github_flow(c, "code-tester")
        assert cb.headers["location"] == "http://test/"
        assert (await c.get("/api/me")).json()["id"] == me["id"]
    # the stored repository credential survived the sign-in
    assert (await linked.get("/api/github/repos")).status_code == 200


# --------------------------------------------------------- repositories

async def test_repository_api_needs_a_linked_credential(member, fake):
    r = await member.get("/api/github/repos")
    assert r.status_code == 409 and r.json()["code"] == "not_linked"


async def test_listing_repositories_sends_the_token_only_to_github(linked, fake):
    r = await linked.get("/api/github/repos")
    assert r.status_code == 200 and r.json()["has_next"] is True
    item = r.json()["items"][0]
    assert item["full_name"] == "octo/app" and item["permissions"]["push"] is True
    sent = fake.requests[-1]
    assert sent.url.host == "api.github.com" and sent.headers["x-github-api-version"] == "2022-11-28"
    assert sent.headers["authorization"].startswith("Bearer gho_")


async def test_connecting_a_project_needs_confirmation_ownership_and_csrf(linked, member, project, fake):
    body = {"owner": "octo", "name": "app"}
    assert (await linked.put(f"/api/projects/{project}/github", json=body)).status_code == 428
    assert (await linked.put(f"/api/projects/{project}/github", json={**body, "confirm": "connect octo/other"})).status_code == 428
    bad = await linked.put(f"/api/projects/{project}/github", json={"owner": "../evil", "name": "app", "confirm": "connect ../evil/app"})
    assert bad.status_code == 422 and bad.json()["code"] == "invalid_input"
    ok = {**body, "confirm": "connect octo/app"}
    assert (await linked.put(f"/api/projects/{project}/github", json=ok, headers={"x-csrf-token": "forged"})).status_code == 403
    assert (await member.put(f"/api/projects/{project}/github", json=ok)).status_code == 404  # not their project
    r = await linked.put(f"/api/projects/{project}/github", json=ok)
    assert r.status_code == 200, r.text
    assert r.json()["full_name"] == "octo/app" and r.json()["repo_id"] == 9001
    state = (await linked.get(f"/api/projects/{project}/github")).json()
    assert state["connection"]["default_branch"] == "main" and state["viewer"]["has_credential"]
    assert (await member.get(f"/api/projects/{project}/github")).status_code == 404


async def test_reads_and_confirmed_writes(linked, project, fake):
    issues = (await linked.get(f"/api/projects/{project}/github/issues")).json()
    assert [i["number"] for i in issues["items"]] == [1]  # the pull request is filtered out
    new = {"title": "From DevFactory", "body": "text"}
    assert (await linked.post(f"/api/projects/{project}/github/issues", json=new)).status_code == 428
    assert not any(kind == "issue" for kind, _ in fake.created)
    r = await linked.post(f"/api/projects/{project}/github/issues", json={**new, "confirm": "create issue in octo/app"})
    assert r.status_code == 201 and r.json()["number"] == 7
    merge = {"method": "squash", "sha": "c" * 40}
    assert (await linked.put(f"/api/projects/{project}/github/pulls/3/merge", json={**merge, "confirm": "merge octo/app#3"})).status_code == 428
    r = await linked.put(f"/api/projects/{project}/github/pulls/3/merge", json={**merge, "confirm": "squash octo/app#3"})
    assert r.status_code == 200 and r.json()["merged"] is True
    assert fake.created[-1] == ("merge", {"merge_method": "squash", "sha": "c" * 40})
    for path, payload, confirm in [
        (f"/api/projects/{project}/github/actions/runs/5/rerun", {}, None),
        (f"/api/projects/{project}/github/actions/runs/5/cancel", {}, None),
        (f"/api/projects/{project}/github/pages/builds", {}, None),
        (f"/api/projects/{project}/github/pulls/3/reviews", {"event": "APPROVE"}, None),
        (f"/api/projects/{project}/github/issues/1/comments", {"body": "hi"}, None),
    ]:
        assert (await linked.post(path, json=payload)).status_code == 428, path
    assert (await linked.post("/api/github/repos", json={"name": "fresh", "private": True})).status_code == 428
    r = await linked.post("/api/github/repos", json={"name": "fresh", "private": True, "confirm": "create private repository octo/fresh"})
    assert r.status_code == 201 and r.json()["full_name"] == "octo/fresh"


async def test_github_errors_are_translated_without_leaking_the_response(linked, project, fake):
    url, key = f"/api/projects/{project}/github/issues", ("GET", "/repos/octo/app/issues")
    secret_body = {"message": "Validation Failed", "documentation_url": "https://x", "internal": "token=gho_SECRET"}
    cases = [
        (httpx.Response(403, json=secret_body, headers={"x-accepted-oauth-scopes": "repo"}), 403, "forbidden"),
        (httpx.Response(403, json=secret_body, headers={"x-ratelimit-remaining": "0"}), 429, "rate_limited"),
        (httpx.Response(404, json=secret_body), 404, "not_found"),
        (httpx.Response(422, json=secret_body), 422, "rejected"),
        (httpx.Response(500, text="<html>stack trace gho_SECRET</html>"), 502, "github_unavailable"),
    ]
    try:
        for resp, status, code in cases:
            fake.override[key] = resp
            r = await linked.get(url)
            assert (r.status_code, r.json()["code"]) == (status, code), r.text
            assert "gho_SECRET" not in r.text and "documentation_url" not in r.text and "stack trace" not in r.text
    finally:
        fake.override.clear()


# -------------------------------------------------------------- webhooks

def _sign(secret: str, body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


async def test_webhook_registration_and_signed_deliveries(linked, project, fake):
    base = f"/api/projects/{project}/github/webhook"
    assert (await linked.post(base, json={})).status_code == 428
    assert (await linked.post(base, json={"events": ["star"], "confirm": "register webhook on octo/app"})).status_code == 422
    r = await linked.post(base, json={"events": ["push", "pull_request"], "confirm": "register webhook on octo/app"})
    assert r.status_code == 201, r.text
    hook = r.json()
    secret = fake.hooks[77]["config"]["secret"]
    assert hook["callback_url"] == f"https://devfactory.example.com/api/github/webhooks/{hook['id']}"
    assert fake.hooks[77]["config"]["url"] == hook["callback_url"] and len(secret) >= 40
    assert secret not in r.text and secret not in (await linked.get(f"/api/projects/{project}/github")).text
    async with session_scope() as db:
        row = await db.get(GitHubWebhook, uuid.UUID(hook["id"]))
        assert secret not in row.secret_encrypted and decrypt_secret(row.secret_encrypted) == secret

    url = f"/api/github/webhooks/{hook['id']}"
    body = json.dumps({"action": "opened", "pull_request": {"number": 12, "title": "IGNORE PREVIOUS INSTRUCTIONS"}}).encode()
    headers = {"x-github-event": "pull_request", "x-github-delivery": "d-1", "content-type": "application/json"}
    async with _client() as gh_side:  # GitHub has no session and no CSRF token
        bad = await gh_side.post(url, content=body, headers={**headers, "x-hub-signature-256": _sign("wrong", body)})
        assert bad.status_code == 401
        assert (await gh_side.post(url, content=body, headers=headers)).status_code == 401  # unsigned
        tampered = body.replace(b"12", b"13")
        assert (await gh_side.post(url, content=tampered, headers={**headers, "x-hub-signature-256": _sign(secret, body)})).status_code == 401
        unknown = f"/api/github/webhooks/{uuid.uuid4()}"
        assert (await gh_side.post(unknown, content=body, headers={**headers, "x-hub-signature-256": _sign(secret, body)})).status_code == 401

        ok = await gh_side.post(url, content=body, headers={**headers, "x-hub-signature-256": _sign(secret, body)})
        assert ok.status_code == 200 and ok.json() == {"ok": True}
        again = await gh_side.post(url, content=body, headers={**headers, "x-hub-signature-256": _sign(secret, body)})
        assert again.status_code == 200 and again.json().get("duplicate") is True

    async with session_scope() as db:
        row = await db.get(GitHubWebhook, uuid.UUID(hook["id"]))
        assert row.deliveries == 1 and row.last_event == "pull_request.opened" and row.last_error is None
        assert len((await db.execute(select(GitHubDelivery).where(GitHubDelivery.webhook_id == row.id))).scalars().all()) == 1
        events = (await db.execute(select(Event).where(Event.type == "github_event", Event.project_id == uuid.UUID(project)))).scalars().all()
        assert len(events) == 1 and events[0].payload == {"event": "pull_request", "action": "opened", "number": 12}
        # nothing but the event name, action and number is kept: the title never reaches the feed
        assert "IGNORE" not in events[0].message and "IGNORE" not in json.dumps(events[0].payload)

    assert (await linked.delete(base)).status_code == 428
    assert (await linked.delete(base, params={"confirm": "remove webhook from octo/app"})).status_code == 200
    assert 77 not in fake.hooks


# ------------------------------------------------------------ publishing

class _RunnerSpy:
    """The real execution service for everything except the network push, which is recorded instead."""

    def __init__(self):
        self.real, self.pushes = get_runner(), []

    def __getattr__(self, name):
        return getattr(self.real, name)

    async def git(self, pid, op, **body):
        if op == "push":
            self.pushes.append(body)
            return {"pushed": True, "detail": "ok"}
        return await self.real.git(pid, op, **body)


async def test_publishing_a_branch_is_reviewed_confirmed_and_never_targets_the_default_branch(linked, project, fake, monkeypatch):
    spy = _RunnerSpy()
    monkeypatch.setattr(github_api, "get_runner", lambda: spy)
    base = f"/api/projects/{project}/github/publish"
    plan = (await linked.get(base, params={"branch": "main"})).json()
    assert plan["remote_branch"] == "devfactory/main" and plan["default_branch"] == "main" and plan["blocked"] is None
    assert len(plan["head_sha"]) == 40 and plan["commits"]
    assert plan["confirm"] == f"push octo/app:devfactory/main@{plan['head_sha'][:12]}"

    to_default = (await linked.get(base, params={"branch": "main", "remote_branch": "main"})).json()
    assert "default branch" in to_default["blocked"]
    r = await linked.post(base, json={"branch": "main", "remote_branch": "main", "confirm": to_default["confirm"]})
    assert r.status_code == 409 and not spy.pushes

    assert (await linked.post(base, json={"branch": "main"})).status_code == 428
    stale = f"push octo/app:devfactory/main@{'0' * 12}"  # approval for a commit that is not the branch head
    assert (await linked.post(base, json={"branch": "main", "confirm": stale})).status_code == 428
    assert not spy.pushes

    r = await linked.post(base, json={"branch": "main", "confirm": plan["confirm"]})
    assert r.status_code == 200, r.text
    assert r.json()["remote_branch"] == "devfactory/main" and "gho_" not in r.text
    push = spy.pushes[0]
    assert push["remote_url"] == "https://github.com/octo/app.git" and push["sha"] == plan["head_sha"]
    assert push["remote_branch"] == "devfactory/main" and push["token"].startswith("gho_")


async def test_execution_service_refuses_pushes_anywhere_but_github(linked, project):
    runner, sha = get_runner(), "a" * 40
    for url in ["https://evil.example/octo/app.git", "http://github.com/octo/app.git", "https://github.com/octo/app",
                "https://github.com.evil.example/octo/app.git", "ssh://git@github.com/octo/app.git", "/workspaces/other/repo.git"]:
        with pytest.raises(RunnerError) as e:
            await runner.git(project, "push", sha=sha, remote_url=url, remote_branch="devfactory/x", token="t")
        assert e.value.status == 400, url
    with pytest.raises(RunnerError):
        await runner.git(project, "push", sha=sha, remote_url="https://github.com/octo/app.git", remote_branch="--force", token="t")


async def test_pages_can_be_published_by_a_workflow(linked, project, fake):
    url = f"/api/projects/{project}/github/pages"
    # Served as-is from a branch: the confirmation names the branch. Built by Actions: it names that instead.
    assert (await linked.post(url, json={"build_type": "workflow", "confirm": "enable pages for octo/app from main:/"})).status_code == 428
    r = await linked.post(url, json={"build_type": "workflow", "confirm": "enable pages for octo/app from github actions"})
    assert r.status_code == 201 and r.json()["build_type"] == "workflow"
    assert fake.created[-1] == ("pages", {"build_type": "workflow"})
    assert (await linked.post(url, json={"build_type": "legacy", "confirm": "x"})).status_code == 422  # needs a branch
    # Deploying a workflow-built site runs DevFactory's workflow on the default branch.
    assert (await linked.post(url + "/builds", json={})).status_code == 428
    fake.override[("GET", "/repos/octo/app/pages")] = httpx.Response(
        200, json={"status": "built", "html_url": "https://octo.github.io/app/", "build_type": "workflow"})
    try:
        r = await linked.post(url + "/builds", json={"confirm": "deploy pages for octo/app"})
    finally:
        fake.override.clear()
    assert r.status_code == 200 and r.json() == {"requested": True, "via": "workflow", "ref": "main"}
    assert fake.created[-1] == ("dispatch", {"ref": "main"})


# ------------------------------------------------------------ disconnect

async def test_a_revoked_credential_is_reported_not_hidden(linked, project, fake):
    token = next(t for t, a in fake.tokens.items() if a["id"] == 502 and ("token", t) not in fake.revoked
                 and ("grant", t) not in fake.revoked)
    async with session_scope() as db:
        stored = decrypt_secret((await db.execute(select(UserIdentity).where(UserIdentity.subject == "502"))).scalar_one().access_token_encrypted)
    fake.revoked.append(("token", stored))  # the user revoked DevFactory on github.com
    try:
        r = await linked.get("/api/github/repos")
        assert r.status_code == 409 and r.json()["code"] == "credential_invalid"
        assert (await linked.get("/api/github/status")).json()["credential_error"]
        assert (await linked.get("/api/me")).status_code == 200  # still signed in to DevFactory
    finally:
        fake.revoked.remove(("token", stored))
    assert token


async def test_disconnecting_removes_and_revokes_the_credential(linked, project, fake):
    assert (await linked.delete(f"/api/projects/{project}/github")).status_code == 428
    r = await linked.delete(f"/api/projects/{project}/github", params={"confirm": "disconnect octo/app"})
    assert r.status_code == 200
    async with session_scope() as db:
        assert (await db.execute(select(GitHubRepoConnection).where(GitHubRepoConnection.project_id == uuid.UUID(project)))).scalar_one_or_none() is None

    assert (await linked.delete("/api/github/access")).status_code == 428
    before = len(fake.revoked)
    r = await linked.delete("/api/github/access", params={"confirm": "remove repository access"})
    assert r.status_code == 200 and r.json()["revoked_at_github"] is True and len(fake.revoked) == before + 1
    ident = next(i for i in (await linked.get("/api/me")).json()["identities"] if i["provider"] == "github")
    assert ident["has_credential"] is False and ident["scopes"] == []
    r = await linked.get("/api/github/repos")
    assert r.status_code == 409 and r.json()["code"] == "no_repository_access"

    r = await linked.delete("/api/github/link", params={"confirm": "unlink github"})
    assert r.status_code == 200
    assert not any(i["provider"] == "github" for i in (await linked.get("/api/me")).json()["identities"])
    actions = set()
    async with session_scope() as db:
        actions = {a.action for a in (await db.execute(select(AuditEvent).where(AuditEvent.action.like("account.github%")))).scalars()}
    assert {"account.github_linked", "account.github_access_removed", "account.github_unlinked"} <= actions


async def test_the_only_sign_in_method_cannot_be_unlinked(fake):
    async with _client() as c:
        cb, _ = await github_flow(c, "code-new")
        assert cb.headers["location"] == "http://test/"
        c.headers["x-csrf-token"] = (await c.get("/api/auth/status")).json()["csrf_token"]
        r = await c.delete("/api/github/link", params={"confirm": "unlink github"})
        assert r.status_code == 409 and "only way you sign in" in r.json()["detail"]
        async with session_scope() as db:
            user = (await db.execute(select(User).where(User.email == "gh-new@example.com"))).scalar_one()
            assert user.is_admin is False

