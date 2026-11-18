"""Git operations on project repositories.

Layout per project:  <root>/<pid>/repo.git  (bare, never mounted into sandboxes)
                     <root>/<pid>/wt/<name> (linked worktrees, mounted at /workspace)

Sandboxed code can write anything inside a worktree, including its `.git`
pointer file, so git is always invoked with an explicit --git-dir/--work-tree
and with hooks, fsmonitor and user/system config disabled. Repository config
lives in repo.git, which generated code cannot reach.
"""
from __future__ import annotations

import base64
import re
import shutil
from pathlib import Path

from fastapi import HTTPException

from .core import ProcResult, check_branch, check_id, chown_tree, project_dir, sh

GIT_ENV = {
    "GIT_CONFIG_GLOBAL": "/dev/null",
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_TERMINAL_PROMPT": "0",
    "HOME": "/home/dev",
}
SAFE = [
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false",
    "-c", "protocol.allow=never", "-c", "core.quotePath=false", "-c", "gc.auto=0",
    "-c", "merge.conflictStyle=merge", "-c", "advice.detachedHead=false",
]
PLATFORM_AUTHOR = ("DevFactory", "platform@devfactory.local")
GITIGNORE = """node_modules/
__pycache__/
*.pyc
.venv/
venv/
.next/
dist/
build/
.pytest_cache/
.mypy_cache/
.ruff_cache/
coverage/
.coverage
*.log
.env
.DS_Store
test-results/
playwright-report/
"""


def repo_dir(pid: str) -> Path:
    return project_dir(pid) / "repo.git"


async def git(pid: str, wt: str | None, *args: str, author: tuple[str, str] | None = None,
              timeout: float = 120, check: bool = True, cap: int = 200_000,
              extra_env: dict[str, str] | None = None) -> ProcResult:
    repo = repo_dir(pid)
    if not repo.is_dir():
        raise HTTPException(404, "project repository not initialised")
    cmd = ["git", *SAFE]
    cwd: Path = repo
    if wt is None:
        cmd.append(f"--git-dir={repo}")
    else:
        check_id(wt, "worktree")
        cwd = project_dir(pid) / "wt" / wt
        admin = repo / "worktrees" / wt
        if not cwd.is_dir() or not admin.is_dir():
            raise HTTPException(404, f"worktree {wt!r} does not exist")
        cmd += [f"--git-dir={admin}", f"--work-tree={cwd}"]
    name, email = author or PLATFORM_AUTHOR
    env = {**GIT_ENV, "GIT_AUTHOR_NAME": name, "GIT_AUTHOR_EMAIL": email,
           "GIT_COMMITTER_NAME": name, "GIT_COMMITTER_EMAIL": email, **(extra_env or {})}
    res = await sh(*cmd, *args, cwd=cwd, env=env, timeout=timeout, as_sandbox_user=True, cap=cap)
    if check and not res.ok:
        raise HTTPException(409, f"git {' '.join(args[:2])} failed: {(res.err or res.out).strip()[:2000]}")
    return res


async def init_project(pid: str) -> dict:
    pdir = project_dir(pid)
    repo = pdir / "repo.git"
    if repo.is_dir():
        return {"created": False}
    (pdir / "wt").mkdir(parents=True, exist_ok=True)
    (pdir / "artifacts").mkdir(exist_ok=True)
    chown_tree(pdir)
    res = await sh("git", *SAFE, "init", "--bare", "-b", "main", str(repo), env=GIT_ENV, as_sandbox_user=True)
    if not res.ok:
        raise HTTPException(500, f"git init failed: {res.err}")
    tree = (await git(pid, None, "hash-object", "-t", "tree", "-w", "/dev/null")).out.strip()
    sha = (await git(pid, None, "commit-tree", tree, "-m", "Initialise repository")).out.strip()
    await git(pid, None, "update-ref", "refs/heads/main", sha)
    await git(pid, None, "worktree", "add", str(pdir / "wt" / "main"), "main")
    (pdir / "wt" / "main" / ".gitignore").write_text(GITIGNORE)
    chown_tree(pdir / "wt" / "main")
    await commit(pid, "main", "Add .gitignore", PLATFORM_AUTHOR)
    return {"created": True}


async def branch_exists(pid: str, branch: str) -> bool:
    res = await git(pid, None, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}", check=False)
    return res.ok


async def add_worktree(pid: str, name: str, branch: str, base: str = "main") -> dict:
    check_id(name, "worktree")
    check_branch(branch)
    check_branch(base)
    path = project_dir(pid) / "wt" / name
    if path.is_dir() and (repo_dir(pid) / "worktrees" / name).is_dir():
        return {"created": False, "path": str(path)}
    if path.exists():
        shutil.rmtree(path)
    await git(pid, None, "worktree", "prune")
    if await branch_exists(pid, branch):
        await git(pid, None, "worktree", "add", str(path), branch)
    else:
        await git(pid, None, "worktree", "add", "-b", branch, str(path), base)
    return {"created": True, "path": str(path)}


async def remove_worktree(pid: str, name: str, delete_branch: str | None = None) -> None:
    check_id(name, "worktree")
    if name == "main":
        raise HTTPException(400, "the main worktree cannot be removed")
    path = project_dir(pid) / "wt" / name
    await git(pid, None, "worktree", "remove", "--force", str(path), check=False)
    if path.exists():
        shutil.rmtree(path, ignore_errors=True)
    await git(pid, None, "worktree", "prune", check=False)
    if delete_branch:
        await git(pid, None, "branch", "-D", check_branch(delete_branch), check=False)


async def status(pid: str, wt: str) -> dict:
    res = await git(pid, wt, "status", "--porcelain=v1", "--branch")
    lines = res.out.splitlines()
    branch = lines[0][3:].split("...")[0] if lines and lines[0].startswith("##") else ""
    files = [{"status": ln[:2].strip() or "?", "path": ln[3:]} for ln in lines[1:] if len(ln) > 3]
    conflicts = [f["path"] for f in files if f["status"] in {"UU", "AA", "DU", "UD", "AU", "UA", "DD"}]
    return {"branch": branch, "files": files, "conflicts": conflicts, "clean": not files}


def _parse_name_status(text: str) -> list[dict]:
    files = []
    for ln in text.splitlines():
        parts = ln.split("\t")
        if len(parts) >= 2:
            files.append({"status": parts[0][:1], "path": parts[-1]})
    return files


async def commit(pid: str, wt: str, message: str, author: tuple[str, str] | None = None) -> dict | None:
    await git(pid, wt, "add", "-A")
    staged = await git(pid, wt, "diff", "--cached", "--quiet", check=False)
    merging = (repo_dir(pid) / "worktrees" / wt / "MERGE_HEAD").exists()
    if staged.ok and not merging:
        return None
    unmerged = (await git(pid, wt, "diff", "--name-only", "--diff-filter=U", check=False)).out.strip()
    if unmerged:
        raise HTTPException(409, f"unresolved merge conflicts in: {unmerged}")
    await git(pid, wt, "commit", "-m", message or "Update", author=author)
    return await show(pid, "HEAD", wt)


async def show(pid: str, ref: str, wt: str | None = None) -> dict:
    fmt = "%H%x1f%an%x1f%ae%x1f%aI%x1f%P%x1f%B"
    meta = (await git(pid, wt, "show", "-s", f"--format={fmt}", ref)).out
    sha, an, ae, date, parents, body = (meta.split("\x1f") + [""] * 6)[:6]
    names = (await git(pid, wt, "show", "--name-status", "--format=", "-m", "--first-parent", ref)).out
    return {"sha": sha.strip(), "author": an, "email": ae, "date": date, "parents": parents.split(),
            "message": body.strip(), "files": _parse_name_status(names)}


async def log(pid: str, ref: str = "main", limit: int = 100, path: str | None = None) -> list[dict]:
    fmt = "%H%x1f%an%x1f%ae%x1f%aI%x1f%P%x1f%s%x1e"
    args = ["log", f"--format={fmt}", f"-n{min(limit, 500)}", ref]
    if path:
        args += ["--", path]
    res = await git(pid, None, *args, check=False)
    out = []
    for rec in res.out.split("\x1e"):
        parts = rec.strip().split("\x1f")
        if len(parts) == 6:
            out.append({"sha": parts[0], "author": parts[1], "email": parts[2], "date": parts[3],
                        "parents": parts[4].split(), "subject": parts[5]})
    return out


async def diff(pid: str, wt: str | None, base: str | None, head: str | None, path: str | None = None,
               stat_only: bool = False) -> dict:
    """Working-tree diff (wt, no refs), or base...head between refs."""
    if base and head:
        spec = [f"{check_branch(base)}...{check_branch(head)}"]
        target = None
    elif base:
        spec, target = [check_branch(base)], wt
    else:
        spec, target = ["HEAD"], wt
        if wt:
            await git(pid, wt, "add", "-A", "--intent-to-add", check=False)
    tail = ["--", path] if path else []
    stat = (await git(pid, target, "diff", "--stat=200", *spec, *tail, check=False)).out
    names = (await git(pid, target, "diff", "--name-status", *spec, *tail, check=False)).out
    patch = "" if stat_only else (await git(pid, target, "diff", *spec, *tail, check=False, cap=150_000)).out
    return {"stat": stat, "files": _parse_name_status(names), "patch": patch}


async def merge(pid: str, into_wt: str, branch: str, message: str, author: tuple[str, str] | None,
                abort_on_conflict: bool) -> dict:
    check_branch(branch)
    dirty = await status(pid, into_wt)
    if not dirty["clean"] and abort_on_conflict:
        raise HTTPException(409, f"worktree {into_wt} has uncommitted changes; refusing to merge")
    res = await git(pid, into_wt, "merge", "--no-ff", "-m", message, branch, author=author, check=False)
    if res.ok:
        head = await show(pid, "HEAD", into_wt)
        return {"merged": True, "sha": head["sha"], "files": head["files"], "conflicts": []}
    st = await status(pid, into_wt)
    conflicts = st["conflicts"]
    if abort_on_conflict or not conflicts:
        await git(pid, into_wt, "merge", "--abort", check=False)
    return {"merged": False, "sha": None, "files": [], "conflicts": conflicts,
            "detail": (res.out + res.err).strip()[:3000]}


async def revert(pid: str, sha: str, message: str, author: tuple[str, str] | None) -> dict:
    """Undo one commit on main with a new commit (a merge is undone against its first parent). Never rewrites history."""
    if not re.fullmatch(r"[0-9a-f]{7,40}", sha or ""):
        raise HTTPException(400, "a commit sha is required")
    dirty = await status(pid, "main")
    if not dirty["clean"]:
        raise HTTPException(409, "main has uncommitted changes; refusing to revert")
    parents = (await git(pid, "main", "rev-list", "--parents", "-n", "1", sha)).out.split()[1:]
    args = ["revert", "--no-edit"] + (["-m", "1"] if len(parents) > 1 else []) + [sha]
    res = await git(pid, "main", *args, author=author, check=False)
    if not res.ok:
        await git(pid, "main", "revert", "--abort", check=False)
        conflicts = (await status(pid, "main"))["conflicts"]
        raise HTTPException(409, "the revert conflicts with later changes on main"
                            + (f" in: {', '.join(conflicts)}" if conflicts else "") + f". {(res.out + res.err)[-800:]}")
    if message:
        await git(pid, "main", "commit", "--amend", "-m", message, author=author, check=False)
    head = await show(pid, "HEAD", "main")
    return {"reverted": True, "sha": head["sha"], "files": head["files"]}


async def branches(pid: str) -> list[dict]:
    fmt = "%(refname:short)%1f%(objectname)%1f%(committerdate:iso-strict)%1f%(subject)"
    res = await git(pid, None, "for-each-ref", f"--format={fmt}", "refs/heads")
    out = []
    for ln in res.out.splitlines():
        p = ln.split("\x1f")
        if len(p) == 4:
            out.append({"name": p[0], "sha": p[1], "date": p[2], "subject": p[3]})
    return out


async def file_at(pid: str, ref: str, path: str) -> str:
    res = await git(pid, None, "show", f"{ref}:{path}", check=False, cap=400_000)
    if not res.ok:
        raise HTTPException(404, f"{path} not found at {ref}")
    return res.out


async def reset_main(pid: str, sha: str) -> dict:
    """Roll main back to an earlier commit. Destructive: caller must have human approval."""
    check_id(sha, "commit sha")
    await git(pid, None, "merge-base", "--is-ancestor", sha, "main")
    await git(pid, "main", "reset", "--hard", sha)
    return await show(pid, "HEAD", "main")


_GITHUB_REMOTE_RE = re.compile(r"^https://github\.com/[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}\.git$")
_SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def _github_env(token: str) -> dict[str, str]:
    """Per-call git configuration for talking to github.com: HTTPS allowed for this one command, the credential
    (when there is one) passed as a header through the environment, and no credential helper."""
    env = {"GIT_CONFIG_COUNT": "2",
           "GIT_CONFIG_KEY_0": "protocol.https.allow", "GIT_CONFIG_VALUE_0": "always",
           "GIT_CONFIG_KEY_1": "credential.helper", "GIT_CONFIG_VALUE_1": ""}
    if token:
        basic = base64.b64encode(f"x-access-token:{token}".encode()).decode()
        env.update({"GIT_CONFIG_COUNT": "3", "GIT_CONFIG_KEY_2": "http.https://github.com/.extraheader",
                    "GIT_CONFIG_VALUE_2": f"Authorization: Basic {basic}"})
    return env


def _scrub(text: str, token: str) -> str:
    if not token:
        return text.strip()
    basic = base64.b64encode(f"x-access-token:{token}".encode()).decode()
    return text.replace(token, "[credential]").replace(basic, "[credential]").strip()


def _check_remote(remote_url: str, token: str, *, need_token: bool) -> None:
    if not _GITHUB_REMOTE_RE.match(remote_url or "") or ".." in remote_url:
        raise HTTPException(400, "remote must be an https://github.com/<owner>/<repo>.git URL")
    if (need_token and not token) or any(c.isspace() for c in token or ""):
        raise HTTPException(400, "credential missing")


async def push(pid: str, sha: str, remote_url: str, remote_branch: str, token: str) -> dict:
    """Push one commit to one branch of a GitHub repository. Never forced, never a tag, never another host.

    The credential arrives with the request and is handed to git through the process environment for this single
    command: it is not written to the repository config, a remote URL, a credential store or any file, and
    sandboxes (which run in a different Docker daemon) cannot see this process. HTTPS is enabled for this call
    only; every other git invocation keeps all network protocols disabled.
    """
    _check_remote(remote_url, token, need_token=True)
    if not _SHA_RE.match(sha or ""):
        raise HTTPException(400, "sha must be a full commit id")
    check_branch(remote_branch)
    await git(pid, None, "cat-file", "-e", f"{sha}^{{commit}}")
    res = await git(pid, None, "push", "--porcelain", "--no-follow-tags", remote_url, f"{sha}:refs/heads/{remote_branch}",
                    extra_env=_github_env(token), timeout=170, check=False, cap=20_000)
    detail = _scrub(res.out + "\n" + res.err, token)
    if not res.ok:
        raise HTTPException(409, f"git push was rejected: {detail[-1500:]}")
    return {"pushed": True, "sha": sha, "remote_branch": remote_branch, "detail": detail[-600:]}


def mirror_branch(branch: str) -> str:
    return f"github/{branch}"


async def fetch(pid: str, remote_url: str, branch: str, token: str) -> dict:
    """Download one branch of a GitHub repository into the local mirror branch `github/<branch>`.

    Only that mirror branch changes: no worktree, and not `main`. Tags and submodules are not fetched, and no
    remote is recorded. The mirror is never checked out, so agents and sandboxes cannot write to it.
    """
    _check_remote(remote_url, token, need_token=False)
    check_branch(branch)
    mirror = mirror_branch(branch)
    res = await git(pid, None, "fetch", "--no-tags", "--no-recurse-submodules", "--force", remote_url,
                    f"+refs/heads/{branch}:refs/heads/{mirror}", extra_env=_github_env(token), timeout=600,
                    check=False, cap=20_000)
    if not res.ok:
        raise HTTPException(409, f"git fetch failed: {_scrub(res.out + chr(10) + res.err, token)[-1500:]}")
    sha = (await git(pid, None, "rev-parse", f"refs/heads/{mirror}")).out.strip()
    return {"fetched": True, "mirror_branch": mirror, "sha": sha}


async def relation(pid: str, base: str, head: str) -> dict:
    """How two local branches relate: commits only on each side, and whether they share any history."""
    check_branch(base), check_branch(head)
    if not await branch_exists(pid, base) or not await branch_exists(pid, head):
        return {"exists": False, "related": False, "ahead": 0, "behind": 0}
    related = (await git(pid, None, "merge-base", base, head, check=False)).ok
    count = lambda spec: git(pid, None, "rev-list", "--count", spec, check=False)  # noqa: E731
    ahead, behind = await count(f"{base}..{head}"), await count(f"{head}..{base}")
    sha = lambda ref: git(pid, None, "rev-parse", f"refs/heads/{ref}")  # noqa: E731
    return {"exists": True, "related": related, "ahead": int(ahead.out.strip() or 0), "behind": int(behind.out.strip() or 0),
            "base_sha": (await sha(base)).out.strip(), "head_sha": (await sha(head)).out.strip()}


async def _pristine_main(pid: str) -> bool:
    """True while `main` holds nothing but the platform's own bootstrap commits and a clean worktree."""
    commits = await log(pid, "main", 5)
    if len(commits) > 2 or any(c["email"] != PLATFORM_AUTHOR[1] for c in commits):
        return False
    return bool((await status(pid, "main")).get("clean"))


async def adopt(pid: str, branch: str, expected_sha: str) -> dict:
    """Bring `main` up to the mirror of a GitHub branch, without ever discarding work.

    Fast-forwards when `main` is behind the mirror. When `main` is still just the platform's bootstrap commits
    (a new project), it is restarted from the mirror so the project shares GitHub's history. Anything else is
    refused: diverged work must be published as a pull request, not overwritten.
    """
    mirror = mirror_branch(check_branch(branch))
    if not await branch_exists(pid, mirror):
        raise HTTPException(409, "nothing has been fetched from GitHub yet")
    sha = (await git(pid, None, "rev-parse", f"refs/heads/{mirror}")).out.strip()
    if not _SHA_RE.match(expected_sha or "") or sha != expected_sha:
        raise HTTPException(409, "the fetched commit changed since it was reviewed; fetch and review again")
    if (await git(pid, None, "merge-base", "--is-ancestor", "main", mirror, check=False)).ok:
        await git(pid, "main", "merge", "--ff-only", mirror)
        mode = "fast_forward"
    elif await _pristine_main(pid):
        await git(pid, "main", "reset", "--hard", mirror)
        await git(pid, "main", "clean", "-fdq", check=False)
        mode = "started_from_github"
    else:
        raise HTTPException(409, "local main has work that is not on GitHub; it will not be overwritten")
    return {"mode": mode, "sha": sha}
