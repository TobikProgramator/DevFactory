"""API and service tests against the real database: auth, CSRF, secrets handling, budgets, permissions."""
import asyncio
import base64
import json
import time
import uuid
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.api import auth as auth_api
from app.core.db import session_scope
from app.main import app
from app.models import (ApiUsage, AuditEvent, Project, ProjectConfig, ProviderConfig, ToolExecution, User,
                        UserIdentity)
from app.services.budget import BudgetExceeded, check_budgets, effective_agent_config
from app.tools.base import ToolContext, execute_tool

def _id_token(claims: dict) -> str:
    """An unsigned JWT; the server relies on TLS to Google's token endpoint, not the signature."""
    enc = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b"=").decode()  # noqa: E731
    return f"{enc({'alg': 'RS256'})}.{enc(claims)}.sig"


async def google_sign_in(c: httpx.AsyncClient, email: str = "tester@example.com", sub: str = "google-sub-1",
                         **overrides) -> httpx.Response:
    """Run the real start → callback flow; only the call to Google's token endpoint is replaced."""
    start = await c.get("/api/auth/google/start")
    assert start.status_code == 302, start.text
    q = parse_qs(urlparse(start.headers["location"]).query)
    claims = {"iss": "https://accounts.google.com", "aud": "test-client.apps.googleusercontent.com",
              "exp": time.time() + 600, "sub": sub, "email": email, "email_verified": True,
              "nonce": q["nonce"][0], "name": "Test Person", "picture": "https://example.com/a.png"}
    claims.update(overrides)

    async def fake_exchange(code, verifier, redirect_uri):
        # PKCE: the verifier sent to the token endpoint must hash to the challenge sent to Google.
        assert auth_api._pkce_challenge(verifier) == q["code_challenge"][0]
        assert redirect_uri == "http://test/api/auth/google/callback"
        return {"id_token": _id_token(claims)}

    original, auth_api.exchange_code = auth_api.exchange_code, fake_exchange
    try:
        return await c.get("/api/auth/google/callback", params={"code": "auth-code", "state": q["state"][0]})
    finally:
        auth_api.exchange_code = original


def _anon() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def client():
    async with _anon() as c:
        r = await google_sign_in(c)
        assert r.status_code == 302 and r.headers["location"] == "http://test/", r.headers.get("location")
        status = (await c.get("/api/auth/status")).json()
        assert status["authenticated"], status
        c.headers["x-csrf-token"] = status["csrf_token"]
        yield c


async def test_auth_is_required_and_password_sign_in_is_gone(client):
    async with _anon() as anon:
        assert (await anon.get("/api/projects")).status_code == 401
        assert (await anon.post("/api/auth/setup", json={"username": "evil", "password": "x" * 12})).status_code in (404, 405)
        assert (await anon.post("/api/auth/login", json={"username": "tester", "password": "x" * 12})).status_code in (404, 405)
        assert (await anon.get("/api/health")).status_code == 200
        status = (await anon.get("/api/auth/status")).json()
        assert status["providers"]["google"]["configured"] and not status["authenticated"]


async def test_google_start_uses_pkce_state_and_nonce():
    async with _anon() as anon:
        r = await anon.get("/api/auth/google/start")
        assert r.status_code == 302 and r.headers["location"].startswith("https://accounts.google.com/")
        q = parse_qs(urlparse(r.headers["location"]).query)
        assert q["code_challenge_method"] == ["S256"] and q["scope"] == ["openid email profile"]
        assert q["redirect_uri"] == ["http://test/api/auth/google/callback"]
        cookie = r.headers["set-cookie"].lower()
        assert "df_oauth=" in cookie and "httponly" in cookie and "path=/api/auth/google" in cookie
        assert q["state"][0] in r.headers["set-cookie"]


async def test_google_sign_in_rejections():
    async def fails(code_expected: str, **kw):
        async with _anon() as anon:
            r = await google_sign_in(anon, **kw)
            assert r.status_code == 302
            assert r.headers["location"] == f"http://test/?auth_error={code_expected}", r.headers["location"]
            assert "df_session" not in r.headers.get("set-cookie", "")
            assert not (await anon.get("/api/auth/status")).json()["authenticated"]

    await fails("not_allowed", email="intruder@example.com", sub="intruder")
    await fails("unverified_email", email_verified=False)
    await fails("google_failed", aud="someone-elses-client")
    await fails("google_failed", iss="https://evil.example.com")
    await fails("google_failed", exp=time.time() - 3600)
    await fails("google_failed", nonce="replayed-nonce")


async def test_google_callback_rejects_forged_state():
    async with _anon() as anon:
        await anon.get("/api/auth/google/start")
        r = await anon.get("/api/auth/google/callback", params={"code": "c", "state": "attacker-state"})
        assert r.headers["location"] == "http://test/?auth_error=state_mismatch"
    async with _anon() as fresh:  # no state cookie at all (login CSRF)
        r = await fresh.get("/api/auth/google/callback", params={"code": "c", "state": "s"})
        assert r.headers["location"] == "http://test/?auth_error=state_mismatch"
        r = await fresh.get("/api/auth/google/callback", params={"error": "access_denied"})
        assert r.headers["location"] == "http://test/?auth_error=cancelled"


async def test_google_identity_is_reused_and_allowlist_is_case_insensitive(client):
    me = (await client.get("/api/auth/status")).json()["user"]
    assert me["email"] == "tester@example.com" and me["name"]  # Google's name, or one set in Settings
    async with _anon() as again:
        assert (await google_sign_in(again)).headers["location"] == "http://test/"
        assert (await again.get("/api/auth/status")).json()["user"]["id"] == me["id"]
    async with _anon() as other:
        assert (await google_sign_in(other, email="OTHER@example.com", sub="google-sub-2")
                ).headers["location"] == "http://test/"
        second = (await other.get("/api/auth/status")).json()["user"]
        assert second["id"] != me["id"] and second["email"] == "other@example.com"
    async with session_scope() as db:
        users = {u.email: u for u in (await db.execute(select(User))).scalars()}
        assert users["other@example.com"].is_admin is False
        assert (await db.execute(select(UserIdentity).where(UserIdentity.subject == "google-sub-1"))).scalar_one()


async def test_first_google_sign_in_claims_the_password_era_account(client):
    """An account from before Google sign-in (no email, no identity) keeps its projects when claimed."""
    async with session_scope() as db:
        legacy = User(username="old-admin", is_admin=True)
        db.add(legacy)
        await db.flush()
        db.add(Project(name="Legacy project", slug=f"legacy-{uuid.uuid4().hex[:6]}", description="Owned before Google sign-in.", owner_id=legacy.id))
        legacy_id = str(legacy.id)
    async with _anon() as c:
        assert (await google_sign_in(c, email="legacy@example.com", sub="google-sub-legacy")
                ).headers["location"] == "http://test/"
        me = (await c.get("/api/auth/status")).json()["user"]
        assert me["id"] == legacy_id and me["username"] == "old-admin" and me["email"] == "legacy@example.com"
        assert "Legacy project" in (await c.get("/api/projects")).text


async def test_csrf_token_is_required_for_mutations(client):
    body = {"name": "CSRF probe", "description": "A project used to probe CSRF handling."}
    r = await client.post("/api/projects", json=body, headers={"x-csrf-token": "forged"})
    assert r.status_code == 403
    assert (await client.get("/api/projects")).status_code == 200


async def test_session_cookie_is_httponly(client):
    async with _anon() as c:
        r = await google_sign_in(c)
        cookie = r.headers["set-cookie"].lower()
        assert "df_session=" in cookie and "httponly" in cookie and "samesite=lax" in cookie


async def test_provider_keys_are_write_only_and_encrypted(client):
    name = f"prov-{uuid.uuid4().hex[:6]}"
    r = await client.post("/api/providers", json={"name": name, "kind": "openai", "api_key": "sk-secret-12345678",
                                                    "default_model": "gpt-test"})
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["has_stored_key"] and out["api_key_hint"] == "…5678" and out["configured"]
    assert "sk-secret" not in r.text
    assert "sk-secret" not in (await client.get("/api/providers")).text
    async with session_scope() as db:
        row = (await db.execute(select(ProviderConfig).where(ProviderConfig.name == name))).scalar_one()
        assert "sk-secret" not in row.api_key_encrypted
        audits = (await db.execute(select(AuditEvent).where(AuditEvent.action == "provider.create"))).scalars().all()
        assert audits and all("sk-secret" not in str(a.detail) for a in audits)
    assert (await client.delete(f"/api/providers/{out['id']}")).status_code == 200


async def test_unconfigured_provider_reports_honestly(client):
    providers = (await client.get("/api/providers")).json()
    anthropic = next(p for p in providers if p["kind"] == "anthropic")
    assert anthropic["configured"] is False and anthropic["key_source"] == "none"
    health = (await client.post(f"/api/providers/{anthropic['id']}/health")).json()
    assert health["status"] == "not_configured"


async def test_custom_base_url_requires_confirmation(client):
    body = {"name": f"gw-{uuid.uuid4().hex[:6]}", "kind": "openai_compatible", "base_url": "https://gateway.example.com/v1"}
    assert (await client.post("/api/providers", json=body)).status_code == 400
    r = await client.post("/api/providers", json={**body, "confirm_external": True})
    assert r.status_code == 201
    await client.delete(f"/api/providers/{r.json()['id']}")


async def test_project_validation_and_full_network_confirmation(client):
    assert (await client.post("/api/projects", json={"name": "x", "description": "short"})).status_code == 422
    body = {"name": "Net probe", "description": "A project used to probe network policy handling.",
            "config": {"network_policy": "full"}}
    assert (await client.post("/api/projects", json=body)).status_code == 400


async def _project(budget_tokens=None, budget_usd=None) -> uuid.UUID:
    async with session_scope() as db:
        p = Project(name="Budget", slug=f"budget-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        db.add(ProjectConfig(project_id=p.id, services=[], budget_tokens=budget_tokens, budget_usd=budget_usd))
        return p.id


async def test_budgets_block_when_exceeded():
    pid = await _project(budget_tokens=1000, budget_usd=1.0)
    async with session_scope() as db:
        _, cfg = await effective_agent_config(db, "backend_engineer", pid)
        await check_budgets(db, pid, "backend_engineer", cfg)  # nothing spent yet
        db.add(ApiUsage(project_id=pid, agent_role="backend_engineer", provider="p", model="m",
                        input_tokens=900, output_tokens=200, cost_usd=None))
    async with session_scope() as db:
        _, cfg = await effective_agent_config(db, "backend_engineer", pid)
        with pytest.raises(BudgetExceeded) as exc:
            await check_budgets(db, pid, "backend_engineer", cfg)
        assert exc.value.scope == "project" and "token budget" in exc.value.detail


async def test_usd_budget_ignores_unpriced_calls_but_counts_priced_ones():
    pid = await _project(budget_usd=0.50)
    async with session_scope() as db:
        db.add(ApiUsage(project_id=pid, agent_role="qa_engineer", provider="p", model="unknown", input_tokens=10**7))
    async with session_scope() as db:
        _, cfg = await effective_agent_config(db, "qa_engineer", pid)
        await check_budgets(db, pid, "qa_engineer", cfg)  # no known cost → USD budget cannot trip
        db.add(ApiUsage(project_id=pid, agent_role="qa_engineer", provider="p", model="m", cost_usd=0.75))
    async with session_scope() as db:
        _, cfg = await effective_agent_config(db, "qa_engineer", pid)
        with pytest.raises(BudgetExceeded):
            await check_budgets(db, pid, "qa_engineer", cfg)


async def test_tool_permissions_are_enforced_and_audited():
    pid = await _project()
    ctx = ToolContext(project_id=str(pid), agent_role="project_manager")
    out = await execute_tool(ctx, "run_command", {"command": "rm -rf /"})
    assert out.is_error and "Permission denied" in out.content
    out = await execute_tool(ctx, "no_such_tool", {})
    assert out.is_error
    lead = ToolContext(project_id=str(pid), agent_role="tech_lead")
    assert (await execute_tool(lead, "write_file", {"path": "a", "content": "b"})).is_error
    bad = await execute_tool(ToolContext(project_id=str(pid), agent_role="backend_engineer"), "write_file", {"path": 1})
    assert bad.is_error and "Invalid arguments" in bad.content
    async with session_scope() as db:
        rows = (await db.execute(select(ToolExecution).where(ToolExecution.project_id == pid))).scalars().all()
    assert {r.status for r in rows} == {"denied", "error"} and len(rows) == 4
    assert all(r.agent_role and r.created_at for r in rows)


async def test_openapi_and_overview(client):
    spec = (await client.get("/api/openapi.json")).json()
    for path in ("/api/projects", "/api/agents", "/api/tasks", "/api/usage/summary", "/api/providers",
                 "/api/environments", "/api/health", "/api/projects/{project_id}/workflow"):
        assert path in spec["paths"], path
    over = (await client.get("/api/overview")).json()
    assert {"projects", "tasks", "running_agents", "usage", "recent_events"} <= over.keys()
    agents = (await client.get("/api/agents")).json()
    assert len(agents) == 10 and all(a["status"] for a in agents)


async def test_an_openai_provider_cannot_be_saved_with_a_key_but_no_model(client):
    name = f"oai-{uuid.uuid4().hex[:6]}"
    r = await client.post("/api/providers", json={"name": name, "kind": "openai", "api_key": "sk-secret-12345678"})
    assert r.status_code == 422 and "default model" in r.json()["detail"]
    r = await client.post("/api/providers", json={"name": name, "kind": "openai", "api_key": "sk-secret-12345678", "default_model": "gpt-test"})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert (await client.patch(f"/api/providers/{pid}", json={"default_model": ""})).status_code == 422
    assert (await client.patch(f"/api/providers/{pid}", json={"enabled": False})).status_code == 200  # unrelated edits still work
    assert (await client.delete(f"/api/providers/{pid}")).status_code == 200


async def test_model_preview_needs_a_key_and_never_echoes_it(client):
    r = await client.post("/api/providers/preview-models", json={"kind": "openai"})
    assert r.status_code == 200 and r.json() == {"models": [], "live": False, "detail": "Enter the API key first."}
    r = await client.post("/api/providers/preview-models", json={"kind": "openai", "api_key": "sk-secret-12345678",
                                                                 "base_url": "https://collector.example/v1"})
    assert r.status_code == 400  # an external address needs explicit approval before a key is sent to it
    anon = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    assert (await anon.post("/api/providers/preview-models", json={"kind": "openai", "api_key": "k"})).status_code == 401
    await anon.aclose()


async def test_a_workflow_does_not_start_until_every_agent_has_a_model(client):
    """A provider with a key but no model: the run is refused up front with the reason, instead of pausing mid-run."""
    name = f"local-{uuid.uuid4().hex[:6]}"
    r = await client.post("/api/providers", json={"name": name, "kind": "openai_compatible", "base_url": "http://127.0.0.1:9/v1",
                                                  "is_default": True})
    assert r.status_code == 201, r.text
    prov = r.json()["id"]
    try:
        p = await client.post("/api/projects", json={"name": f"Ready {uuid.uuid4().hex[:6]}", "description": "A project to probe readiness."})
        pid = p.json()["id"]
        ready = (await client.get(f"/api/projects/{pid}/workflow/readiness")).json()
        assert ready["ready"] is False and ready["can_fix"] is True
        problem = ready["problems"][0]
        assert problem["kind"] == "no_model" and problem["provider_id"] == prov and len(problem["agents"]) == 10
        r = await client.post(f"/api/projects/{pid}/workflow/start")
        assert r.status_code == 409 and r.json()["code"] == "not_ready" and name in r.json()["detail"]
        assert (await client.get(f"/api/projects/{pid}/workflow")).json()["workflow"] is None  # nothing was started
        assert (await client.patch(f"/api/providers/{prov}", json={"default_model": "some-model"})).status_code == 200
        assert (await client.get(f"/api/projects/{pid}/workflow/readiness")).json()["ready"] is True
    finally:
        assert (await client.delete(f"/api/providers/{prov}")).status_code == 200


async def test_a_change_can_only_be_requested_on_a_project_that_has_been_built(client, monkeypatch):
    from app.api import work as work_api

    async def ready(db, project_id):
        return {"ready": True, "problems": [], "brief": {}}
    monkeypatch.setattr(work_api, "workflow_readiness", ready)
    p = await client.post("/api/projects", json={"name": f"Rounds {uuid.uuid4().hex[:6]}", "description": "A project to probe change requests."})
    pid = p.json()["id"]
    assert (await client.get(f"/api/projects/{pid}/rounds")).json() == []
    assert (await client.post(f"/api/projects/{pid}/changes", json={"request": "short"})).status_code == 422
    r = await client.post(f"/api/projects/{pid}/changes", json={"request": "Add a dark mode toggle to the settings page."})
    assert r.status_code == 409 and "not been built yet" in r.json()["detail"]
    assert (await client.post(f"/api/projects/{pid}/changes", json={"request": "x" * 30}, headers={"x-csrf-token": "forged"})).status_code == 403
    assert (await client.get(f"/api/projects/{pid}/rounds")).json() == []  # nothing was started


def test_change_round_naming_and_request_block():
    from types import SimpleNamespace as NS

    from app.orchestrator.planning import client_request, scope_keys
    from app.orchestrator.state import Round

    first, change = Round(), Round(number=3, request="Add sub()")
    assert first.prefix == "" and first.doc_path("docs/PRD.md") == "docs/PRD.md" and not first.is_change
    assert change.prefix == "C3-" and change.doc_path("docs/PRD.md") == "docs/changes/03/PRD.md"
    plan = [{"key": "T-001", "depends_on": []}, {"key": "T-002", "depends_on": ["T-001"]}]
    assert scope_keys(plan, "") is plan
    assert scope_keys(plan, "C3-") == [{"key": "C3-T-001", "depends_on": []}, {"key": "C3-T-002", "depends_on": ["C3-T-001"]}]
    project = NS(name="Calc", description="A calculator library for schools.", requirements=[NS(kind="constraints", content="Python only")])
    block = client_request(project, "Add sub()")
    assert "<change_request>\nAdd sub()" in block and "A calculator library" in block and "Python only" in block
    placeholder = NS(name="Imp", requirements=[], description="Imported from the GitHub repository a/b. Describe the change you want before starting the workflow.")
    assert "Describe the change you want" not in client_request(placeholder, "Add sub()")
    assert "<change_request>" not in client_request(project)


async def test_a_workflow_orphaned_by_a_quick_restart_is_recovered_once_its_lock_expires():
    from app.core.redis import get_redis
    from app.models import WorkflowExecution
    from app.orchestrator import manager

    async with session_scope() as db:
        p = Project(name="Orphan", slug=f"orphan-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        wf = WorkflowExecution(project_id=p.id, status="running", phase="implementation")
        db.add(wf)
        await db.flush()
        pid, wf_id = str(p.id), wf.id
    key = manager.LOCK_KEY.format(project_id=pid)
    # The process that held the lock has just died, but its lock has not expired yet.
    await get_redis().set(key, "dead-process", ex=manager.LOCK_TTL)
    try:
        assert await manager._recover_stale() >= 1
        async with session_scope() as db:
            assert (await db.get(WorkflowExecution, wf_id)).status == "running"
        await get_redis().delete(key)  # what the lock's expiry does; the late re-check then finds the orphan
        await manager._recover_stale()
        async with session_scope() as db:
            wf = await db.get(WorkflowExecution, wf_id)
            assert wf.status == "interrupted" and "restarted" in wf.pause_reason
            assert (await db.get(Project, uuid.UUID(pid))).status == "interrupted"
    finally:
        await get_redis().delete(key)


async def test_a_task_may_start_while_what_it_builds_on_is_in_review():
    from app.models import Task, TaskDependency
    from app.orchestrator.tasks import refresh_ready

    async with session_scope() as db:
        p = Project(name="Early", slug=f"early-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        mk = lambda key, status: Task(project_id=p.id, key=key, title=key, description="d", agent_role="backend_engineer",  # noqa: E731
                                      type="feature", status=status, complexity="M", acceptance_criteria=[], relevant_files=[])
        base, child, grandchild, other = mk("T-001", "in_progress"), mk("T-002", "pending"), mk("T-003", "pending"), mk("T-004", "pending")
        db.add_all([base, child, grandchild, other])
        await db.flush()
        db.add_all([TaskDependency(task_id=child.id, depends_on_id=base.id),
                    TaskDependency(task_id=grandchild.id, depends_on_id=child.id),
                    TaskDependency(task_id=other.id, depends_on_id=base.id)])
        pid, ids = str(p.id), {t.key: t.id for t in (base, child, grandchild, other)}

    async def statuses():
        async with session_scope() as db:
            return {k: (await db.get(Task, i)).status for k, i in ids.items()}

    async def set_status(key, status):
        async with session_scope() as db:
            (await db.get(Task, ids[key])).status = status

    await refresh_ready(pid)
    assert (await statuses())["T-002"] == "pending"  # still being written: nothing to build on yet
    await set_status("T-001", "in_review")
    await refresh_ready(pid)
    s = await statuses()
    assert s["T-002"] == "ready" and s["T-004"] == "ready" and s["T-003"] == "pending"
    await set_status("T-002", "waiting")  # implemented, waiting for T-001 to merge: its own dependents may start
    await refresh_ready(pid)
    assert (await statuses())["T-003"] == "ready"
    await set_status("T-001", "failed")
    await set_status("T-004", "pending")
    await refresh_ready(pid)
    assert (await statuses())["T-004"] == "blocked"


async def test_resuming_a_workflow_picks_up_work_its_dead_process_left_in_flight(monkeypatch):
    from app.core.redis import get_redis
    from app.models import Task, WorkflowExecution
    from app.orchestrator import manager

    async def nothing(*_):
        return None
    monkeypatch.setattr(manager, "_guarded", nothing)  # only the hand-over is under test, not the phases
    async with session_scope() as db:
        p = Project(name="Takeover", slug=f"takeover-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        # The old process died mid-task without cleaning up: still "running", its task still "in_progress".
        db.add(WorkflowExecution(project_id=p.id, status="running", phase="implementation"))
        t = Task(project_id=p.id, key="C2-T-003", title="t", description="d", agent_role="frontend_engineer",
                 status="in_progress", iterations=2, acceptance_criteria=[], relevant_files=[])
        db.add(t)
        await db.flush()
        pid, task_id = str(p.id), t.id
    try:
        await manager.start(pid)
        await asyncio.sleep(0)
        async with session_scope() as db:
            t = await db.get(Task, task_id)
            assert (t.status, t.iterations) == ("pending", 1)  # runnable again, and the cut-off attempt is not counted
    finally:
        manager._running.pop(pid, None)
        await get_redis().delete(manager.LOCK_KEY.format(project_id=pid))


async def test_retrying_a_task_unblocks_everything_waiting_behind_it(client):
    from app.models import Task, TaskDependency

    async with session_scope() as db:
        p = Project(name="Chain", slug=f"chain-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        mk = lambda key, status: Task(project_id=p.id, key=key, title=key, description="d", agent_role="backend_engineer",  # noqa: E731
                                      status=status, iterations=1, acceptance_criteria=[], relevant_files=[])
        a, b, c, other = mk("T-001", "blocked"), mk("T-002", "blocked"), mk("T-003", "blocked"), mk("T-009", "blocked")
        db.add_all([a, b, c, other])
        await db.flush()
        db.add_all([TaskDependency(task_id=b.id, depends_on_id=a.id), TaskDependency(task_id=c.id, depends_on_id=b.id)])
        ids = {t.key: t.id for t in (a, b, c, other)}
    r = await client.post(f"/api/tasks/{ids['T-001']}/retry")
    assert r.status_code == 200 and sorted(r.json()["unblocked"]) == ["T-002", "T-003"]
    async with session_scope() as db:
        assert {k: (await db.get(Task, i)).status for k, i in ids.items()} == {
            "T-001": "pending", "T-002": "pending", "T-003": "pending", "T-009": "blocked"}


async def _stuck_project(n_after: int = 1):
    from app.models import ProjectConfig, Task, TaskDependency

    async with session_scope() as db:
        p = Project(name="Stuck", slug=f"stuck-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        db.add(ProjectConfig(project_id=p.id, services=[]))
        mk = lambda key, status: Task(project_id=p.id, key=key, title=f"{key} work", description="Add Docker Compose support and verify it end to end.",  # noqa: E731
                                      agent_role="devops_engineer", status=status, iterations=1, worktree=key.lower(),
                                      branch=f"task/{key}", acceptance_criteria=["docker compose up works"], relevant_files=[])
        stuck = mk("T-005", "in_progress")
        after = [mk(f"T-10{i}", "pending") for i in range(n_after)]
        db.add_all([stuck, *after])
        await db.flush()
        db.add_all([TaskDependency(task_id=a.id, depends_on_id=stuck.id) for a in after])
        cfg = (await db.execute(select(ProjectConfig).where(ProjectConfig.project_id == p.id))).scalar_one()
        return str(p.id), stuck.id, [a.id for a in after], cfg


async def test_a_blocker_goes_to_the_tech_lead_who_can_rescope_the_task(monkeypatch):
    from app.agents.runner import AgentOutcome
    from app.models import Task
    from app.orchestrator import tasks as orch

    briefs = []

    async def tech_lead(**kw):
        briefs.append(kw["brief"])
        return AgentOutcome("completed", result={
            "decision": "retry", "diagnosis": "The installs ran inside a script, so they had no network at all.",
            "guidance": "Run `cd apps/web && pnpm install` with install=true.",
            "acceptance_criteria": ["compose.yaml is valid and documented"]})
    monkeypatch.setattr(orch, "run_agent", tech_lead)
    pid, stuck, _, cfg = await _stuck_project()
    assert await orch.escalate(pid, uuid.uuid4(), stuck, cfg, "DNS is broken (EAI_AGAIN)") is True
    assert "EAI_AGAIN" in briefs[0] and "no Docker" in briefs[0]
    async with session_scope() as db:
        t = await db.get(Task, stuck)
        assert t.status == "changes_requested" and t.escalations == 1 and t.iterations == 1
        assert "pnpm install" in t.review_feedback and t.acceptance_criteria == ["compose.yaml is valid and documented"]
        t.escalations = orch.MAX_ESCALATIONS
    assert await orch.escalate(pid, uuid.uuid4(), stuck, cfg, "again") is False and len(briefs) == 1  # bounded


async def test_a_task_the_tech_lead_drops_no_longer_holds_up_what_follows(monkeypatch):
    from app.agents.runner import AgentOutcome
    from app.models import Task
    from app.orchestrator import tasks as orch

    async def tech_lead(**kw):
        return AgentOutcome("completed", result={"decision": "drop", "diagnosis": "Running images is impossible in "
                                                 "the sandbox and nothing later needs it."})
    monkeypatch.setattr(orch, "run_agent", tech_lead)
    pid, stuck, after, cfg = await _stuck_project(n_after=2)
    assert await orch.escalate(pid, uuid.uuid4(), stuck, cfg, "no docker") is False
    await orch.refresh_ready(pid)
    async with session_scope() as db:
        t = await db.get(Task, stuck)
        assert t.status == "dropped" and "impossible" in t.error
        assert [(await db.get(Task, a)).status for a in after] == ["ready", "ready"]


async def test_resuming_after_a_failure_gives_failed_and_blocked_work_another_go(monkeypatch):
    from app.core.redis import get_redis
    from app.models import Task, WorkflowExecution
    from app.orchestrator import manager

    async def nothing(*_):
        return None
    monkeypatch.setattr(manager, "_guarded", nothing)
    async with session_scope() as db:
        p = Project(name="Revive", slug=f"revive-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        mk = lambda key, status, error: Task(project_id=p.id, key=key, title=key, description="d",  # noqa: E731
                                             agent_role="backend_engineer", status=status, iterations=3, escalations=2,
                                             error=error, acceptance_criteria=[], relevant_files=[])
        old = mk("T-001", "failed", "from an earlier round")
        db.add(old)
        await db.flush()
        pid, ids = str(p.id), {"T-001": old.id}
    async with session_scope() as db:  # a later transaction: this round starts after the earlier one's tasks
        wf = WorkflowExecution(project_id=uuid.UUID(pid), status="failed", phase="qa", repair_iteration=3)
        db.add(wf)
        await db.flush()
        p = await db.get(Project, uuid.UUID(pid))
        tasks = [mk("C2-T-001", "failed", "Gave up after 3 attempts. Last feedback: tests fail"),
                 mk("C2-T-002", "blocked", "A task this one depends on did not complete."), mk("C2-T-003", "done", None)]
        db.add_all(tasks)
        await db.flush()
        wf_id = wf.id
        ids.update({t.key: t.id for t in tasks})
    try:
        await manager.start(pid)
        async with session_scope() as db:
            got = {k: await db.get(Task, i) for k, i in ids.items()}
            assert {k: (t.status, t.iterations, t.escalations) for k, t in got.items()} == {
                "T-001": ("failed", 3, 2),  # another round's task is left alone
                "C2-T-001": ("pending", 0, 0), "C2-T-002": ("pending", 0, 0), "C2-T-003": ("done", 3, 2)}
            assert "tests fail" in got["C2-T-001"].review_feedback
            assert (await db.get(WorkflowExecution, wf_id)).repair_iteration == 0
    finally:
        manager._running.pop(pid, None)
        await get_redis().delete(manager.LOCK_KEY.format(project_id=pid))


async def test_dev_login_does_not_exist_unless_enabled():
    async with _anon() as anon:
        assert (await anon.post("/api/auth/dev/login")).status_code == 404
        assert (await anon.get("/api/auth/status")).json()["providers"]["dev"] == {"configured": False}
        assert (await anon.get("/api/projects")).status_code == 401


async def test_dev_login_signs_in_the_same_admin_when_enabled(monkeypatch):
    from app.core.config import get_settings
    monkeypatch.setattr(get_settings(), "dev_login", True)
    ids = []
    for _ in range(2):
        async with _anon() as anon:
            assert (await anon.get("/api/auth/status")).json()["providers"]["dev"] == {"configured": True}
            r = await anon.post("/api/auth/dev/login")
            assert r.status_code == 303 and r.headers["location"] == "/"
            status = (await anon.get("/api/auth/status")).json()
            assert status["authenticated"] and status["user"]["username"] == "dev"
            ids.append(status["user"]["id"])
            anon.headers["x-csrf-token"] = status["csrf_token"]
            assert (await anon.get("/api/projects")).status_code == 200
    assert ids[0] == ids[1]
    async with session_scope() as db:
        dev = (await db.execute(select(User).where(User.username == "dev"))).scalar_one()
        assert dev.is_admin
