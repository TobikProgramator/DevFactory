"""DevFactory execution service.

The only component allowed to talk to the isolated Docker daemon and the only
one that touches project workspaces. The backend reaches it over an internal
network with a shared bearer token; agents never reach it directly.
"""
from __future__ import annotations

import asyncio
import hmac
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from . import core, envs, gitops
from .core import jail, project_dir, sh, worktree_dir

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".next", "dist", "build", ".venv", "venv",
             ".pytest_cache", ".mypy_cache", ".ruff_cache", "coverage", "test-results"}
MAX_FILE = 400_000


@asynccontextmanager
async def lifespan(_: FastAPI):
    if not core.RUNNER_TOKEN:
        raise RuntimeError("RUNNER_TOKEN must be set")
    core.ROOT.mkdir(parents=True, exist_ok=True)
    task = asyncio.create_task(envs.ensure_image())
    yield
    task.cancel()


def auth(authorization: str = Header("")) -> None:
    token = authorization.removeprefix("Bearer ").strip()
    if not hmac.compare_digest(token, core.RUNNER_TOKEN):
        raise HTTPException(401, "invalid runner token")


app = FastAPI(title="DevFactory Runner", lifespan=lifespan)
api = FastAPI(dependencies=[Depends(auth)])


@app.get("/health")
async def health() -> dict:
    return {"ok": True, "sandbox_image": envs.image_state, "image": core.SANDBOX_IMAGE}


# ---------------------------------------------------------------- projects
@api.post("/projects/{pid}/init")
async def project_init(pid: str) -> dict:
    return await gitops.init_project(pid)


@api.delete("/projects/{pid}")
async def project_destroy(pid: str) -> dict:
    return await envs.destroy_project(pid)


class WorktreeReq(BaseModel):
    name: str
    branch: str
    base: str = "main"


@api.post("/projects/{pid}/worktrees")
async def worktree_add(pid: str, req: WorktreeReq) -> dict:
    return await gitops.add_worktree(pid, req.name, req.branch, req.base)


@api.delete("/projects/{pid}/worktrees/{name}")
async def worktree_remove(pid: str, name: str, delete_branch: str | None = None) -> dict:
    await envs.stop_env(pid, name)
    await gitops.remove_worktree(pid, name, delete_branch)
    return {"removed": True}


@api.get("/projects/{pid}/worktrees")
async def worktree_list(pid: str) -> list[str]:
    base = project_dir(pid) / "wt"
    return sorted(p.name for p in base.iterdir() if p.is_dir()) if base.is_dir() else []


# ------------------------------------------------------------------- files
@api.get("/projects/{pid}/files/tree")
async def files_tree(pid: str, worktree: str = "main", path: str = "", depth: int = Query(12, le=30)) -> dict:
    base = worktree_dir(pid, worktree)
    start = jail(base, path, must_exist=True)
    entries: list[dict] = []
    truncated = False
    for dirpath, dirnames, filenames in os.walk(start):
        rel_dir = Path(dirpath).relative_to(base)
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        if len(rel_dir.parts) - len(start.relative_to(base).parts) >= depth:
            dirnames[:] = []
        for d in dirnames:
            entries.append({"path": str(rel_dir / d), "type": "dir"})
        for f in sorted(filenames):
            if f == ".git":
                continue
            fp = Path(dirpath) / f
            try:
                size = fp.lstat().st_size
            except OSError:
                size = 0
            entries.append({"path": str(rel_dir / f), "type": "file", "size": size})
        if len(entries) > 5000:
            truncated = True
            break
    return {"entries": entries, "truncated": truncated}


@api.get("/projects/{pid}/files/content")
async def files_read(pid: str, path: str, worktree: str = "main") -> dict:
    target = jail(worktree_dir(pid, worktree), path, must_exist=True)
    if target.is_dir():
        raise HTTPException(400, f"{path} is a directory")
    size = target.stat().st_size
    raw = target.read_bytes()[:MAX_FILE]
    if b"\x00" in raw[:8000]:
        return {"path": path, "binary": True, "size": size, "content": ""}
    return {"path": path, "binary": False, "size": size, "truncated": size > MAX_FILE,
            "content": raw.decode("utf-8", "replace")}


class WriteReq(BaseModel):
    worktree: str = "main"
    path: str
    content: str = Field(..., max_length=2_000_000)


@api.put("/projects/{pid}/files/content")
async def files_write(pid: str, req: WriteReq) -> dict:
    base = worktree_dir(pid, req.worktree)
    target = jail(base, req.path)
    if target == base or target.is_dir():
        raise HTTPException(400, "path is a directory")
    if target.is_symlink():
        raise HTTPException(400, "refusing to write through a symlink")
    existed = target.exists()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(req.content)
    core.chown_up(target, base)
    return {"path": req.path, "created": not existed, "bytes": len(req.content.encode())}


class EditReq(BaseModel):
    worktree: str = "main"
    path: str
    old: str
    new: str
    replace_all: bool = False


@api.post("/projects/{pid}/files/edit")
async def files_edit(pid: str, req: EditReq) -> dict:
    base = worktree_dir(pid, req.worktree)
    target = jail(base, req.path, must_exist=True)
    if target.is_symlink() or target.is_dir():
        raise HTTPException(400, "not a regular file")
    text = target.read_text(errors="replace")
    count = text.count(req.old) if req.old else 0
    if count == 0:
        raise HTTPException(409, "old text not found in file; read the file again and match it exactly")
    if count > 1 and not req.replace_all:
        raise HTTPException(409, f"old text matches {count} places; add more context or set replace_all")
    target.write_text(text.replace(req.old, req.new) if req.replace_all else text.replace(req.old, req.new, 1))
    os.chown(target, core.SANDBOX_UID, core.SANDBOX_UID)
    return {"path": req.path, "replacements": count if req.replace_all else 1}


@api.delete("/projects/{pid}/files/content")
async def files_delete(pid: str, path: str, worktree: str = "main") -> dict:
    import shutil
    base = worktree_dir(pid, worktree)
    target = jail(base, path, must_exist=True)
    if target == base:
        raise HTTPException(400, "refusing to delete the workspace root")
    if target.is_dir() and not target.is_symlink():
        shutil.rmtree(target)
    else:
        target.unlink()
    return {"deleted": path}


class SearchReq(BaseModel):
    worktree: str = "main"
    pattern: str = Field(..., min_length=1, max_length=500)
    glob: str | None = None
    path: str = ""
    fixed: bool = False
    max_results: int = Field(100, le=500)


@api.post("/projects/{pid}/files/search")
async def files_search(pid: str, req: SearchReq) -> dict:
    base = worktree_dir(pid, req.worktree)
    start = jail(base, req.path, must_exist=True)
    args = ["rg", "--line-number", "--no-heading", "--color", "never", "--max-columns", "300",
            "--max-count", "30", "--smart-case"]
    for d in SKIP_DIRS:
        args += ["-g", f"!{d}/"]
    if req.glob:
        args += ["-g", req.glob]
    if req.fixed:
        args.append("-F")
    args += ["-e", req.pattern, str(start.relative_to(base)) or "."]
    res = await sh(*args, cwd=base, timeout=30, as_sandbox_user=True, cap=200_000)
    if res.code not in (0, 1):
        raise HTTPException(400, f"search failed: {res.err[:500]}")
    matches = []
    for ln in res.out.splitlines():
        parts = ln.split(":", 2)
        if len(parts) == 3 and parts[1].isdigit():
            matches.append({"path": parts[0].removeprefix("./"), "line": int(parts[1]), "text": parts[2][:300]})
        if len(matches) >= req.max_results:
            break
    return {"matches": matches, "truncated": len(matches) >= req.max_results}


@api.get("/projects/{pid}/artifacts/{path:path}")
async def artifact_get(pid: str, path: str) -> FileResponse:
    target = jail(project_dir(pid) / "artifacts", path, must_exist=True)
    if target.is_symlink() or not target.is_file():
        raise HTTPException(404, "artifact not found")
    return FileResponse(target)


# --------------------------------------------------------------------- git
class GitReq(BaseModel):
    worktree: str | None = None
    message: str = ""
    author_name: str | None = None
    author_email: str | None = None
    branch: str | None = None
    base: str | None = None
    head: str | None = None
    ref: str = "main"
    path: str | None = None
    limit: int = 100
    stat_only: bool = False
    abort_on_conflict: bool = True
    sha: str | None = None
    remote_url: str | None = None
    remote_branch: str | None = None
    token: str | None = None  # GitHub credential for one push; never logged or stored


@api.post("/projects/{pid}/git/{op}")
async def git_op(pid: str, op: str, req: GitReq) -> dict:
    author = (req.author_name, req.author_email) if req.author_name and req.author_email else None
    wt = req.worktree
    match op:
        case "status":
            return await gitops.status(pid, wt or "main")
        case "commit":
            return {"commit": await gitops.commit(pid, wt or "main", req.message, author)}
        case "diff":
            return await gitops.diff(pid, wt, req.base, req.head, req.path, req.stat_only)
        case "log":
            return {"commits": await gitops.log(pid, req.ref, req.limit, req.path)}
        case "show":
            return await gitops.show(pid, req.sha or req.ref)
        case "merge":
            if not req.branch:
                raise HTTPException(400, "branch is required")
            return await gitops.merge(pid, wt or "main", req.branch, req.message or f"Merge {req.branch}",
                                      author, req.abort_on_conflict)
        case "merge_abort":
            await gitops.git(pid, wt or "main", "merge", "--abort", check=False)
            return {"aborted": True}
        case "branches":
            return {"branches": await gitops.branches(pid)}
        case "revert":
            return await gitops.revert(pid, req.sha or "", req.message, author)
        case "file_at":
            return {"content": await gitops.file_at(pid, req.ref, req.path or "")}
        case "reset_main":
            if not req.sha:
                raise HTTPException(400, "sha is required")
            return await gitops.reset_main(pid, req.sha)
        case "push":
            return await gitops.push(pid, req.sha or "", req.remote_url or "", req.remote_branch or "", req.token or "")
        case "fetch":
            return await gitops.fetch(pid, req.remote_url or "", req.branch or "", req.token or "")
        case "relation":
            return await gitops.relation(pid, req.base or "", req.head or "")
        case "adopt":
            return await gitops.adopt(pid, req.branch or "", req.sha or "")
        case "ahead":
            res = await gitops.git(pid, None, "rev-list", "--count", f"{req.base or 'main'}..{req.head}", check=False)
            return {"ahead": int(res.out.strip() or 0) if res.ok else 0}
    raise HTTPException(404, f"unknown git operation {op!r}")


# ------------------------------------------------------------ environments
@api.post("/projects/{pid}/envs")
async def env_ensure(pid: str, spec: envs.EnvSpec) -> dict:
    return await envs.ensure_env(pid, spec)


@api.get("/envs")
async def env_list(project_id: str | None = None) -> dict:
    return {"environments": await envs.list_envs(project_id), "stats": await envs.stats(project_id)}


@api.delete("/projects/{pid}/envs/{worktree}")
async def env_remove(pid: str, worktree: str) -> dict:
    return await envs.stop_env(pid, worktree)


@api.post("/projects/{pid}/exec")
async def env_exec(pid: str, req: envs.ExecReq) -> dict:
    return await envs.exec_in_env(pid, req)


@api.post("/projects/{pid}/bg/start")
async def bg_start(pid: str, req: envs.BgReq) -> dict:
    return await envs.bg_start(pid, req)


@api.post("/projects/{pid}/bg/stop")
async def bg_stop(pid: str, req: envs.BgReq) -> dict:
    return await envs.bg_stop(pid, req)


@api.get("/projects/{pid}/bg/logs")
async def bg_logs(pid: str, worktree: str = "main", name: str = "server") -> dict:
    return await envs.bg_logs(pid, worktree, name)


@api.post("/projects/{pid}/preview/start")
async def preview_start(pid: str, req: envs.PreviewReq) -> dict:
    return await envs.preview_start(pid, req)


@api.get("/projects/{pid}/preview")
async def preview_status(pid: str) -> dict:
    return await envs.preview_status(pid)


@api.post("/projects/{pid}/preview/stop")
async def preview_stop(pid: str) -> dict:
    return await envs.preview_stop(pid)


app.mount("/v1", api)
