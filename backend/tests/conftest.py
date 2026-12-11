"""Test configuration.

Tests run against a dedicated database (devfactory_test) and Redis db 1 so they never touch
platform data. The environment is switched before any application module is imported.
"""
import asyncio
import os

import asyncpg

_base = os.environ.get("DATABASE_URL", "postgresql+asyncpg://devfactory:devfactory@localhost:5432/devfactory")
_admin = _base.replace("postgresql+asyncpg://", "postgresql://")
TEST_DB = "devfactory_test"


async def _recreate() -> None:
    conn = await asyncpg.connect(_admin)
    try:
        await conn.execute(f'DROP DATABASE IF EXISTS "{TEST_DB}" WITH (FORCE)')
        await conn.execute(f'CREATE DATABASE "{TEST_DB}"')
    finally:
        await conn.close()


asyncio.run(_recreate())
os.environ["DATABASE_URL"] = _base.rsplit("/", 1)[0] + f"/{TEST_DB}"
os.environ["REDIS_URL"] = os.environ.get("REDIS_URL", "redis://localhost:6379/0").rsplit("/", 1)[0] + "/1"
os.environ["AUTO_RESUME_WORKFLOWS"] = "false"
os.environ["ANTHROPIC_API_KEY"] = ""
os.environ["OPENAI_API_KEY"] = ""
os.environ["RATE_LIMIT_PER_MINUTE"] = "100000"
os.environ["LOGIN_RATE_LIMIT_PER_MINUTE"] = "100000"
os.environ["GOOGLE_CLIENT_ID"] = "test-client.apps.googleusercontent.com"
os.environ["GOOGLE_CLIENT_SECRET"] = "test-secret"
os.environ["ALLOWED_EMAILS"] = "tester@example.com, Other@Example.com; legacy@example.com, gh-new@example.com"
os.environ["FRONTEND_ORIGIN"] = "http://test"
os.environ["GITHUB_CLIENT_ID"] = "gh-test-client"
os.environ["GITHUB_CLIENT_SECRET"] = "gh-test-secret"
os.environ["GITHUB_WEBHOOK_BASE_URL"] = "https://devfactory.example.com"
if not os.environ.get("DEVFACTORY_SECRET_KEY"):
    # Stored credentials are encrypted; outside the compose stack there is no key, so use a throw-away one.
    from cryptography.fernet import Fernet

    os.environ["DEVFACTORY_SECRET_KEY"] = Fernet.generate_key().decode()

import pytest_asyncio  # noqa: E402

from app import tools  # noqa: E402,F401
from app.core.db import engine  # noqa: E402
from app.core.redis import get_redis  # noqa: E402
from app.models import Base  # noqa: E402
from app.services.bootstrap import seed  # noqa: E402


@pytest_asyncio.fixture(scope="session", autouse=True, loop_scope="session")
async def database():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await get_redis().flushdb()
    await seed()
    yield
    await engine.dispose()


def pytest_collection_modifyitems(items):
    """All async tests share the session event loop (the DB engine and Redis client are bound to it)."""
    import pytest
    from pytest_asyncio import is_async_test

    marker = pytest.mark.asyncio(loop_scope="session")
    for item in items:
        if is_async_test(item):
            item.add_marker(marker, append=False)
