"""Development workspace: files, git, terminal, tests, environments and preview for one project."""
import asyncio
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import get_db, session_scope
from ..core.events import emit
from ..core.logging import get_logger
from ..execution.client import RunnerError, get_runner
from ..models import (DockerEnvironment, GitCommit, MergeReview, Project, Task, TestExecution, TestResult,
                      ToolExecution, User)
from ..orchestrator import manager
from ..orchestrator.delivery import start_preview
from ..orchestrator.qa import platform_verify, read_manifest
from ..orchestrator.state import load_project, make_ctx
from ..schemas import (CommitOut, MergeReviewOut, RollbackIn, SearchIn, TerminalIn, TestExecutionOut, TestResultOut)
from ..tools.base import ToolError
from ..tools.shell import sandbox_exec
from .deps import audit, current_user, get_project

router = APIRouter(tags=["workspace"])
log = get_logger("api.workspace")
_verifying: set[str] = set()


def _runner_http(exc: RunnerError) -> HTTPException:
    return HTTPException(exc.status if exc.status in (400, 403, 404, 409) else 502, exc.detail)


async def _commit_index(db: AsyncSession, project_id: uuid.UUID) -> dict[str, GitCommit]:
    rows = (await db.execute(select(GitCommit).where(GitCommit.project_id == project_id))).scalars().all()
    return {c.sha: c for c in rows}


# ---------------------------------------------------------------------- files
@router.get("/projects/{project_id}/worktrees")
async def worktrees(project: Project = Depends(get_project)) -> list[str]:
    try:
        return await get_runner().worktrees(str(project.id))
    except RunnerError as exc:
        raise _runner_http(exc) from exc


@router.get("/projects/{project_id}/files/tree")
async def file_tree(project: Project = Depends(get_project), worktree: str = "main") -> dict:
    runner = get_runner()
    try:
        tree = await runner.tree(str(project.id), worktree)
        status = await runner.git(str(project.id), "status", worktree=worktree)
    except RunnerError as exc:
        if exc.status == 404:
            return {"entries": [], "truncated": False, "status": [], "branch": None, "initialised": False}
        raise _runner_http(exc) from exc
    return {**tree, "status": status["files"], "branch": status["branch"], "initialised": True}


@router.get("/projects/{project_id}/files/content")
async def file_content(path: str, project: Project = Depends(get_project), worktree: str = "main",
                       ref: str | None = None) -> dict:
    try:
        if ref:
            return {"path": path, "content": (await get_runner().git(str(project.id), "file_at", ref=ref, path=path)
                                              )["content"], "binary": False, "ref": ref}
        return await get_runner().read_file(str(project.id), path, worktree)
    except RunnerError as exc:
        raise _runner_http(exc) from exc


@router.post("/projects/{project_id}/files/search")
async def file_search(body: SearchIn, project: Project = Depends(get_project)) -> dict:
    try:
        return await get_runner().search(str(project.id), body.pattern, body.worktree, body.glob)
    except RunnerError as exc:
        raise _runner_http(exc) from exc


@router.get("/projects/{project_id}/files/history")
async def file_history(path: str, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> dict:
    """Commits that touched a file, with the agent responsible for each."""
    try:
        commits = (await get_runner().git(str(project.id), "log", ref="main", path=path, limit=100))["commits"]
    except RunnerError as exc:
        raise _runner_http(exc) from exc
    index = await _commit_index(db, project.id)
    task_keys = {t.id: t.key for t in (await db.execute(select(Task).where(Task.project_id == project.id))).scalars()}
    for c in commits:
        rec = index.get(c["sha"])
        c["agent_role"] = rec.author_role if rec else None
        c["task_key"] = task_keys.get(rec.task_id) if rec and rec.task_id else None
    return {"path": path, "commits": commits}


# ------------------------------------------------------------------------ git
@router.get("/projects/{project_id}/git/commits")
async def git_commits(project: Project = Depends(get_project), ref: str = "main", limit: int = Query(150, le=500),
                      db: AsyncSession = Depends(get_db)) -> dict:
    runner = get_runner()
    try:
        commits = (await runner.git(str(project.id), "log", ref=ref, limit=limit))["commits"]
        branches = (await runner.git(str(project.id), "branches"))["branches"]
    except RunnerError as exc:
        if exc.status == 404:
            return {"commits": [], "branches": [], "initialised": False}
        raise _runner_http(exc) from exc
    index = await _commit_index(db, project.id)
    task_keys = {t.id: t.key for t in (await db.execute(select(Task).where(Task.project_id == project.id))).scalars()}
    for c in commits:
        rec = index.get(c["sha"])
        c["agent_role"] = rec.author_role if rec else None
        c["task_key"] = task_keys.get(rec.task_id) if rec and rec.task_id else None
        c["files_changed"] = len(rec.files) if rec else None
        c["is_merge"] = len(c["parents"]) > 1
    return {"commits": commits, "branches": branches, "initialised": True}


@router.get("/projects/{project_id}/git/commits/{sha}")
async def git_commit(sha: str, project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> dict:
    runner = get_runner()
    try:
        info = await runner.git(str(project.id), "show", sha=sha)
        parent = info["parents"][0] if info["parents"] else None
        diff = await runner.git(str(project.id), "diff", base=parent, head=info["sha"]) if parent else \
            {"stat": "", "files": info["files"], "patch": ""}
    except RunnerError as exc:
        raise _runner_http(exc) from exc
    rec = (await _commit_index(db, project.id)).get(info["sha"])
    return {**info, "diff": diff, "agent_role": rec.author_role if rec else None,
            "record": CommitOut.model_validate(rec).model_dump(mode="json") if rec else None}


@router.get("/projects/{project_id}/git/diff")
async def git_diff(project: Project = Depends(get_project), base: str = "main", head: str | None = None,
                   worktree: str | None = None) -> dict:
    try:
        if head:
            return await get_runner().git(str(project.id), "diff", base=base, head=head)
        return await get_runner().git(str(project.id), "diff", worktree=worktree or "main")
    except RunnerError as exc:
        raise _runner_http(exc) from exc


@router.get("/projects/{project_id}/git/reviews")
async def git_reviews(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> list[dict]:
    rows = (await db.execute(select(MergeReview, Task.key, Task.title, Task.agent_role)
                             .join(Task, Task.id == MergeReview.task_id, isouter=True)
                             .where(MergeReview.project_id == project.id)
                             .order_by(MergeReview.created_at.desc()).limit(300))).all()
    return [{**MergeReviewOut.model_validate(mr).model_dump(mode="json"), "task_key": key, "task_title": title,
             "author_role": role} for mr, key, title, role in rows]


@router.post("/projects/{project_id}/git/rollback")
async def git_rollback(body: RollbackIn, request: Request, project: Project = Depends(get_project),
                       db: AsyncSession = Depends(get_db)) -> dict:
    """Destructive: reset main to an earlier commit. Requires the project name as confirmation."""
    if body.confirm != project.name:
        raise HTTPException(400, "Confirmation does not match the project name.")
    if manager.is_running(str(project.id)):
        raise HTTPException(409, "Pause the workflow before rolling back.")
    try:
        head = await get_runner().git(str(project.id), "reset_main", sha=body.sha)
    except RunnerError as exc:
        raise _runner_http(exc) from exc
    await audit(db, request, "git.rollback", "project", str(project.id), {"sha": body.sha})
    await emit("rollback", f"main rolled back to {head['sha'][:9]} by the user", project_id=project.id,
               payload={"sha": head["sha"]})
    return {"head": head["sha"]}


# ------------------------------------------------------------------- terminal
@router.post("/projects/{project_id}/terminal")
async def terminal(body: TerminalIn, request: Request, project: Project = Depends(get_project),
                   db: AsyncSession = Depends(get_db)) -> dict:
    """Run a command in the project's sandbox on the user's behalf (never on the host)."""
    _, cfg = await load_project(str(project.id))
    ctx = make_ctx(str(project.id), cfg, "user", worktree=body.worktree, branch=body.worktree)
    await audit(db, request, "terminal.exec", "project", str(project.id),
                {"command": body.command[:500], "worktree": body.worktree, "install": body.install})
    await db.commit()
    try:
        res = await sandbox_exec(ctx, body.command, timeout=body.timeout_seconds, install=body.install)
    except ToolError as exc:
        raise HTTPException(400, str(exc)) from exc
    except RunnerError as exc:
        raise _runner_http(exc) from exc
    async with session_scope() as s:
        s.add(ToolExecution(project_id=project.id, agent_role="user", tool="terminal",
                            input={"command": body.command[:600], "worktree": body.worktree},
                            output_summary=(res["stdout"] + res["stderr"])[:2000],
                            status="ok" if res["exit_code"] == 0 else "error",
                            duration_ms=int(float(res["duration"]) * 1000)))
    await emit("command_executed", f"[user] $ {body.command[:140]}  → exit {res['exit_code']}", project_id=project.id,
               payload={"exit_code": res["exit_code"], "by": "user"})
    return res


# ---------------------------------------------------------------------- tests
@router.get("/tests", response_model=list[TestExecutionOut])
async def list_tests(project_id: uuid.UUID | None = None, limit: int = Query(200, le=1000),
                     db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> list[TestExecution]:
    q = select(TestExecution)
    if project_id:
        q = q.where(TestExecution.project_id == project_id)
    return list((await db.execute(q.order_by(TestExecution.created_at.desc()).limit(limit))).scalars())


@router.get("/tests/{execution_id}")
async def get_test(execution_id: uuid.UUID, db: AsyncSession = Depends(get_db),
                   user: User = Depends(current_user)) -> dict:
    ex = await db.get(TestExecution, execution_id)
    if ex is None:
        raise HTTPException(404, "Test execution not found")
    results = (await db.execute(select(TestResult).where(TestResult.execution_id == execution_id)
                                .order_by(TestResult.outcome, TestResult.classname, TestResult.name))).scalars().all()
    return {"execution": TestExecutionOut.model_validate(ex).model_dump(mode="json"),
            "results": [TestResultOut.model_validate(r).model_dump() for r in results]}


@router.post("/projects/{project_id}/tests/run", status_code=202)
async def run_verification(request: Request, project: Project = Depends(get_project),
                           db: AsyncSession = Depends(get_db)) -> dict:
    """Run the project's manifest (setup, tests, build) on main now. Results arrive as events and test rows."""
    pid = str(project.id)
    if manager.is_running(pid):
        raise HTTPException(409, "The workflow is running; it performs verification itself.")
    if pid in _verifying:
        raise HTTPException(409, "Verification is already running for this project.")
    await audit(db, request, "tests.run", "project", pid)

    async def job() -> None:
        try:
            await platform_verify(pid)
        except Exception as exc:
            log.error("manual_verification_failed", project_id=pid, error=repr(exc))
            await emit("verification_failed", f"Verification could not run: {exc}"[:300], project_id=pid)
        finally:
            _verifying.discard(pid)

    _verifying.add(pid)
    asyncio.create_task(job())
    return {"status": "started"}


@router.get("/projects/{project_id}/artifact-file")
async def artifact_file(path: str, project: Project = Depends(get_project)) -> Response:
    try:
        data, ctype = await get_runner().artifact(str(project.id), path)
    except RunnerError as exc:
        raise _runner_http(exc) from exc
    if not ctype.startswith(("image/png", "image/jpeg", "text/plain")):
        ctype = "application/octet-stream"
    return Response(data, media_type=ctype, headers={"X-Content-Type-Options": "nosniff",
                                                     "Content-Security-Policy": "default-src 'none'"})


# --------------------------------------------------------------- environments
@router.get("/environments")
async def environments(project_id: uuid.UUID | None = None, db: AsyncSession = Depends(get_db),
                       user: User = Depends(current_user)) -> dict:
    """Live container state from the execution service joined with persisted usage metadata."""
    q = select(DockerEnvironment, Project.name).join(Project, Project.id == DockerEnvironment.project_id)
    if project_id:
        q = q.where(DockerEnvironment.project_id == project_id)
    meta = {row.container_name: (row, name) for row, name in await db.execute(q)}
    live: dict = {"environments": [], "stats": []}
    reachable, health = True, {}
    try:
        live = await get_runner().envs(str(project_id) if project_id else None)
        health = await get_runner().health()
    except RunnerError as exc:
        reachable, health = False, {"error": exc.detail}
    stats = {s["container"]: s for s in live.get("stats", [])}
    names = {p.id: p.name for p in (await db.execute(select(Project))).scalars()}
    out, seen = [], set()
    for e in live.get("environments", []):
        seen.add(e["container"])
        row = meta.get(e["container"], (None, None))[0]
        pid = e.get("project_id")
        out.append({**e, "project_name": names.get(uuid.UUID(pid)) if pid else None,
                    "stats": stats.get(e["container"]),
                    "exec_count": row.exec_count if row else 0, "exec_seconds": row.exec_seconds if row else 0,
                    "limits": row.limits if row else None,
                    "last_used_at": row.last_used_at.isoformat() if row and row.last_used_at else None})
    for cname, (row, pname) in meta.items():
        if cname not in seen:
            out.append({"container": cname, "state": "removed", "status": "removed", "kind": row.kind,
                        "worktree": row.worktree, "project_id": str(row.project_id), "project_name": pname,
                        "host_port": None, "stats": None, "exec_count": row.exec_count,
                        "exec_seconds": row.exec_seconds, "limits": row.limits, "image": row.image,
                        "last_used_at": row.last_used_at.isoformat() if row.last_used_at else None})
    return {"environments": out, "runner": {"reachable": reachable, **health}}


@router.delete("/projects/{project_id}/environments/{worktree}")
async def remove_environment(worktree: str, request: Request, project: Project = Depends(get_project),
                             db: AsyncSession = Depends(get_db)) -> dict:
    """Stop and remove a sandbox container. Workspace files are kept; it is recreated on next use."""
    if manager.is_running(str(project.id)):
        raise HTTPException(409, "Pause the workflow before removing its environments.")
    try:
        res = await get_runner().remove_env(str(project.id), worktree)
    except RunnerError as exc:
        raise _runner_http(exc) from exc
    await audit(db, request, "environment.remove", "project", str(project.id), {"worktree": worktree})
    await emit("environment_removed", f"Sandbox for '{worktree}' removed", project_id=project.id)
    return res


# -------------------------------------------------------------------- preview
@router.get("/projects/{project_id}/preview")
async def preview_status(project: Project = Depends(get_project)) -> dict:
    manifest, problem = await read_manifest(str(project.id))
    try:
        status = await get_runner().preview_status(str(project.id))
    except RunnerError as exc:
        status = {"status": "unavailable", "error": exc.detail}
    port = status.get("host_port")
    return {**status, "url": f"http://{get_settings().preview_host}:{port}" if port else None,
            "manifest": manifest.get("preview") if manifest else None,
            "manifest_problem": problem if manifest is None else
            (None if manifest.get("preview") else "devfactory.json has no valid 'preview' section.")}


@router.post("/projects/{project_id}/preview/{action}")
async def preview_control(action: str, request: Request, project: Project = Depends(get_project),
                          db: AsyncSession = Depends(get_db)) -> dict:
    await audit(db, request, f"preview.{action}", "project", str(project.id))
    try:
        if action == "start":
            res = await start_preview(str(project.id))
            if res is None:
                raise HTTPException(409, "This project has no runnable preview yet: devfactory.json is missing "
                                         "or has no 'preview' section.")
            return {**res, "url": f"http://{get_settings().preview_host}:{res['host_port']}"}
        if action == "stop":
            res = await get_runner().preview_stop(str(project.id))
            await emit("preview_stopped", "Preview stopped", project_id=project.id)
            return res
    except RunnerError as exc:
        raise _runner_http(exc) from exc
    raise HTTPException(404, "Unknown preview action")
