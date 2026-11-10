"""Shared helpers for the execution service: config, process spawning, path jail."""
from __future__ import annotations

import asyncio
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException

RUNNER_TOKEN = os.environ.get("RUNNER_TOKEN", "")
ROOT = Path(os.environ.get("WORKSPACES_ROOT", "/workspaces"))
SANDBOX_IMAGE = os.environ.get("SANDBOX_IMAGE", "devfactory-sandbox:3")
SANDBOX_UID = int(os.environ.get("SANDBOX_UID", "10001"))
PREVIEW_PORTS = range(
    int(os.environ.get("PREVIEW_PORT_START", "4100")), int(os.environ.get("PREVIEW_PORT_END", "4119")) + 1
)
EGRESS_NET, EGRESS_SUBNET = "df-egress", "172.31.0.0/16"
PREVIEW_NET, PREVIEW_SUBNET = "df-preview", "172.30.0.0/16"
OUTPUT_CAP = 60_000  # bytes kept from each end of a stream

_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
_BRANCH_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_./-]{0,120}$")


def check_id(value: str, what: str = "identifier") -> str:
    if not _ID_RE.match(value) or ".." in value:
        raise HTTPException(400, f"invalid {what}: {value!r}")
    return value


def check_branch(value: str) -> str:
    if not _BRANCH_RE.match(value) or ".." in value or value.endswith("/") or value.startswith("-"):
        raise HTTPException(400, f"invalid branch name: {value!r}")
    return value


def project_dir(pid: str) -> Path:
    return ROOT / check_id(pid, "project id")


def worktree_dir(pid: str, wt: str) -> Path:
    path = project_dir(pid) / "wt" / check_id(wt, "worktree")
    if not path.is_dir():
        raise HTTPException(404, f"worktree {wt!r} does not exist")
    return path


def jail(base: Path, rel: str, *, must_exist: bool = False) -> Path:
    """Resolve `rel` under `base`, refusing traversal and symlink escapes."""
    rel = (rel or "").strip().lstrip("/")
    if rel.startswith("workspace/"):
        rel = rel[len("workspace/"):]
    candidate = base / rel
    real_base = os.path.realpath(base)
    # realpath of the deepest existing ancestor catches symlinks pointing outside.
    probe = candidate
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    real = os.path.realpath(probe)
    if real != real_base and not real.startswith(real_base + os.sep):
        raise HTTPException(400, f"path escapes the workspace: {rel!r}")
    normal = os.path.normpath(candidate)
    if normal != str(base) and not normal.startswith(str(base) + os.sep):
        raise HTTPException(400, f"path escapes the workspace: {rel!r}")
    if ".git" in Path(rel).parts:
        raise HTTPException(400, "the .git entry is managed by the platform")
    if must_exist and not candidate.exists():
        raise HTTPException(404, f"no such file: {rel}")
    return Path(normal)


def chown_tree(path: Path) -> None:
    for dirpath, dirnames, filenames in os.walk(path):
        os.chown(dirpath, SANDBOX_UID, SANDBOX_UID, follow_symlinks=False)
        for name in filenames:
            os.chown(os.path.join(dirpath, name), SANDBOX_UID, SANDBOX_UID, follow_symlinks=False)


def chown_up(path: Path, stop: Path) -> None:
    """chown `path` and every parent below `stop` (for freshly created dirs)."""
    cur = path
    while cur != stop and stop in cur.parents:
        try:
            os.chown(cur, SANDBOX_UID, SANDBOX_UID, follow_symlinks=False)
        except FileNotFoundError:
            pass
        cur = cur.parent


@dataclass
class ProcResult:
    code: int
    out: str
    err: str
    duration: float
    timed_out: bool = False

    @property
    def ok(self) -> bool:
        return self.code == 0


async def _read_capped(stream: asyncio.StreamReader, cap: int) -> str:
    """Drain a stream fully but keep only the first and last `cap` bytes."""
    head = bytearray()
    tail = bytearray()
    dropped = 0
    while True:
        chunk = await stream.read(65536)
        if not chunk:
            break
        if len(head) < cap:
            take = cap - len(head)
            head += chunk[:take]
            chunk = chunk[take:]
        if chunk:
            tail += chunk
            if len(tail) > cap:
                dropped += len(tail) - cap
                del tail[: len(tail) - cap]
    text = head.decode("utf-8", "replace")
    if tail:
        if dropped:
            text += f"\n\n... [{dropped} bytes truncated] ...\n\n"
        text += tail.decode("utf-8", "replace")
    return text


async def sh(
    *args: str,
    cwd: Path | str | None = None,
    env: dict[str, str] | None = None,
    timeout: float = 120,
    as_sandbox_user: bool = False,
    stdin: bytes | None = None,
    cap: int = OUTPUT_CAP,
) -> ProcResult:
    started = time.monotonic()
    kwargs: dict = {}
    if as_sandbox_user:
        kwargs.update(user=SANDBOX_UID, group=SANDBOX_UID, extra_groups=[])
    proc = await asyncio.create_subprocess_exec(
        *args,
        cwd=str(cwd) if cwd else None,
        env={**os.environ, **(env or {})},
        stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        **kwargs,
    )
    if stdin is not None and proc.stdin:
        proc.stdin.write(stdin)
        await proc.stdin.drain()
        proc.stdin.close()
    timed_out = False
    assert proc.stdout and proc.stderr
    readers = asyncio.gather(_read_capped(proc.stdout, cap), _read_capped(proc.stderr, cap))
    try:
        out, err = await asyncio.wait_for(readers, timeout)
        await asyncio.wait_for(proc.wait(), 10)
    except asyncio.TimeoutError:
        timed_out = True
        proc.kill()
        await proc.wait()
        out, err = "", f"timed out after {timeout:.0f}s"
    return ProcResult(proc.returncode if proc.returncode is not None else -1, out, err,
                      time.monotonic() - started, timed_out)


async def docker(*args: str, timeout: float = 120, stdin: bytes | None = None, cap: int = OUTPUT_CAP) -> ProcResult:
    return await sh("docker", *args, timeout=timeout, stdin=stdin, cap=cap)
