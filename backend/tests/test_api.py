"""API and service tests against the real database: auth, CSRF, secrets handling, budgets, permissions."""
import uuid

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.db import session_scope
from app.main import app
from app.models import ApiUsage, AuditEvent, Project, ProjectConfig, ProviderConfig, ToolExecution
from app.services.budget import BudgetExceeded, check_budgets, effective_agent_config
from app.tools.base import ToolContext, execute_tool

PASSWORD = "a-long-test-password"


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        status = (await c.get("/api/auth/status")).json()
        if status["setup_required"]:
            r = await c.post("/api/auth/setup", json={"username": "tester", "password": PASSWORD})
        else:
            r = await c.post("/api/auth/login", json={"username": "tester", "password": PASSWORD})
        assert r.status_code == 200, r.text
        c.headers["x-csrf-token"] = r.json()["csrf_token"]
        yield c


async def test_auth_is_required_and_setup_is_one_time(client):
    anon = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    assert (await anon.get("/api/projects")).status_code == 401
    assert (await anon.post("/api/auth/setup", json={"username": "evil", "password": PASSWORD})).status_code == 409
    assert (await anon.post("/api/auth/login", json={"username": "tester", "password": "wrong-password"})
            ).status_code == 401
    assert (await anon.get("/api/health")).status_code == 200
    await anon.aclose()


async def test_csrf_token_is_required_for_mutations(client):
    body = {"name": "CSRF probe", "description": "A project used to probe CSRF handling."}
    r = await client.post("/api/projects", json=body, headers={"x-csrf-token": "forged"})
    assert r.status_code == 403
    assert (await client.get("/api/projects")).status_code == 200


async def test_session_cookie_is_httponly(client):
    c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    r = await c.post("/api/auth/login", json={"username": "tester", "password": PASSWORD})
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    await c.aclose()


async def test_provider_keys_are_write_only_and_encrypted(client):
    name = f"prov-{uuid.uuid4().hex[:6]}"
    r = await client.post("/api/providers", json={"name": name, "kind": "openai", "api_key": "sk-secret-12345678"})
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
