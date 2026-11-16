"""Account API: profile, preferences, sessions, security alerts and admin-only platform settings."""
import uuid

import httpx
import pytest_asyncio

from app.main import app
from tests.test_api import google_sign_in


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def _signed_in(email: str, sub: str) -> httpx.AsyncClient:
    c = _client()
    r = await google_sign_in(c, email=email, sub=sub)
    assert r.headers["location"] == "http://test/", r.headers["location"]
    c.headers["x-csrf-token"] = (await c.get("/api/auth/status")).json()["csrf_token"]
    return c


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def admin():
    c = await _signed_in("tester@example.com", "google-sub-1")
    yield c
    await c.aclose()


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def member():
    c = await _signed_in("other@example.com", "google-sub-2")
    yield c
    await c.aclose()


async def test_me_returns_the_google_profile_and_default_preferences(admin):
    me = (await admin.get("/api/me")).json()
    assert me["email"] == "tester@example.com" and me["avatar_url"] and me["created_at"]
    assert me["identities"][0]["provider"] == "google" and me["identities"][0]["last_login_at"]
    assert me["preferences"]["theme"] == "dark" and me["preferences"]["notifications"]["security_alerts"] is True


async def test_display_name_is_validated_and_survives_the_next_google_sign_in(admin):
    for bad in ["", "   ", "x" * 81, "bad\x00name"]:
        assert (await admin.patch("/api/me", json={"display_name": bad})).status_code == 422, bad
    assert (await admin.patch("/api/me", json={"email": "evil@example.com", "display_name": "X"})).status_code == 422
    r = await admin.patch("/api/me", json={"display_name": "  Ada   Lovelace "})
    assert r.status_code == 200 and r.json()["name"] == "Ada Lovelace"
    again = await _signed_in("tester@example.com", "google-sub-1")  # Google still says "Test Person"
    assert (await again.get("/api/me")).json()["name"] == "Ada Lovelace"
    await again.aclose()


async def test_preferences_merge_validate_and_persist(admin):
    r = await admin.put("/api/me/preferences", json={"theme": "light", "notifications": {"project_activity": False}})
    assert r.status_code == 200, r.text
    r = await admin.put("/api/me/preferences", json={"time_zone": "Europe/Prague", "density": "compact"})
    prefs = (await admin.get("/api/me")).json()["preferences"]
    assert prefs["theme"] == "light" and prefs["time_zone"] == "Europe/Prague" and prefs["density"] == "compact"
    assert prefs["notifications"] == {"agent_completion": True, "failed_workflows": True,
                                      "project_activity": False, "security_alerts": True}
    for bad in [{"theme": "neon"}, {"time_zone": "Mars/Olympus"}, {"landing_page": "https://evil.example"},
                {"accent": "black"}, {"is_admin": True}]:
        assert (await admin.put("/api/me/preferences", json=bad)).status_code == 422, bad
    assert (await admin.get("/api/me")).json()["preferences"]["theme"] == "light"


async def test_preferences_are_per_user(admin, member):
    await admin.put("/api/me/preferences", json={"accent": "coral"})
    await member.put("/api/me/preferences", json={"accent": "mint"})
    assert (await admin.get("/api/me")).json()["preferences"]["accent"] == "coral"
    assert (await member.get("/api/me")).json()["preferences"]["accent"] == "mint"


async def test_sessions_can_be_listed_and_revoked_but_only_your_own(admin, member):
    second = await _signed_in("tester@example.com", "google-sub-1")
    sessions = (await admin.get("/api/me/sessions")).json()
    assert sum(s["current"] for s in sessions) == 1 and len(sessions) >= 2
    current = next(s for s in sessions if s["current"])
    assert (await admin.delete(f"/api/me/sessions/{current['id']}")).status_code == 400

    member_session = next(s for s in (await member.get("/api/me/sessions")).json() if s["current"])
    assert (await admin.delete(f"/api/me/sessions/{member_session['id']}")).status_code == 404
    assert (await member.get("/api/me")).status_code == 200
    assert (await admin.delete(f"/api/me/sessions/{uuid.uuid4()}")).status_code == 404

    second_id = next(s["id"] for s in (await second.get("/api/me/sessions")).json() if s["current"])
    assert (await admin.delete(f"/api/me/sessions/{second_id}")).status_code == 200
    assert (await second.get("/api/me")).status_code == 401
    await second.aclose()

    third = await _signed_in("tester@example.com", "google-sub-1")
    r = await admin.post("/api/me/sessions/revoke-others")
    assert r.status_code == 200 and r.json()["revoked"] >= 1
    assert (await third.get("/api/me")).status_code == 401
    assert (await admin.get("/api/me")).status_code == 200
    assert (await member.get("/api/me")).status_code == 200  # other people's sessions are untouched
    await third.aclose()


async def test_security_alerts(admin, member):
    other_device = await _signed_in("tester@example.com", "google-sub-1")
    rejected = _client()
    await google_sign_in(rejected, email="stranger@example.com", sub="stranger")
    await rejected.aclose()
    alerts = (await admin.get("/api/me/alerts")).json()
    assert any(a["type"] == "auth.login" for a in alerts)
    assert any(a["type"] == "auth.login_failed" and "stranger@example.com" in a["message"] for a in alerts)
    assert not any(a["type"] == "auth.login_failed" for a in (await member.get("/api/me/alerts")).json())
    await other_device.aclose()


async def test_platform_settings_are_admin_only(admin, member):
    assert (await member.get("/api/settings")).status_code == 200
    assert (await member.put("/api/settings", json={"max_concurrent_agents": 2})).status_code == 403
    assert (await member.get("/api/audit")).status_code == 403
    assert (await member.post("/api/providers", json={"name": "x-prov", "kind": "openai"})).status_code == 403
    assert (await member.put("/api/agents/tech_lead/config", json={"model": "m"})).status_code == 403
    assert (await admin.get("/api/audit")).status_code == 200
    r = await admin.put("/api/settings", json={"max_concurrent_agents": 3})
    assert r.status_code == 200, r.text


async def test_sign_out_ends_the_session():
    c = await _signed_in("tester@example.com", "google-sub-1")
    assert (await c.post("/api/auth/logout")).status_code == 200
    assert (await c.get("/api/me")).status_code == 401
    assert not (await c.get("/api/auth/status")).json()["authenticated"]
    await c.aclose()
