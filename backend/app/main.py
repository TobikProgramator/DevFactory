"""DevFactory backend entrypoint."""
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from . import tools  # noqa: F401  (registers all tools)
from .api import auth, control, github, me, projects, providers, system, usage, work, workspace, ws
from .api.deps import api_rate_limit
from .core.config import get_settings
from .core.db import session_scope
from .core.logging import configure_logging, get_logger
from .core.redis import close_redis
from .execution.client import get_runner
from .orchestrator import manager
from .services.bootstrap import seed
from .services.github import GitHubError

settings = get_settings()
configure_logging(settings.log_level)
log = get_logger("main")


@asynccontextmanager
async def lifespan(_: FastAPI):
    await seed()
    async with session_scope() as db:
        await system.apply_settings(db)
    await manager.recover_on_startup()
    log.info("devfactory_started")
    if get_settings().dev_login:
        log.warning("dev_login_enabled", detail="anyone who can reach the frontend can sign in as admin 'dev'")
    yield
    await manager.shutdown()
    await get_runner().close()
    await close_redis()


app = FastAPI(title="DevFactory API", version="1.0.0", lifespan=lifespan,
              description="Autonomous AI software development platform.",
              docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=[settings.frontend_origin], allow_credentials=True,
                   allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"], allow_headers=["content-type", "x-csrf-token"])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.exception_handler(GitHubError)
async def github_error(request: Request, exc: GitHubError) -> JSONResponse:
    """A GitHub failure, already reduced to a safe message and a machine-readable code the interface can act on."""
    return JSONResponse({"detail": exc.message, "code": exc.code}, status_code=exc.status)


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception) -> JSONResponse:
    log.error("unhandled_error", path=request.url.path, error=repr(exc))
    return JSONResponse({"detail": "Internal server error"}, status_code=500)


for r in (auth.router, me.router, github.router, projects.router, work.router, control.router, workspace.router, usage.router,
          providers.router, system.router):
    app.include_router(r, prefix="/api", dependencies=[Depends(api_rate_limit)])
app.include_router(ws.router)
