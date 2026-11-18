"""Sandbox containers: lifecycle, command execution, background servers, previews."""
from __future__ import annotations

import asyncio
import json
import logging
import shlex
from collections import defaultdict
from pathlib import Path

from fastapi import HTTPException
from pydantic import BaseModel, Field

from . import core
from .core import ProcResult, check_id, docker, project_dir, worktree_dir

log = logging.getLogger("runner.envs")

image_state: dict = {"status": "unknown", "detail": ""}
_egress_refs: dict[str, int] = defaultdict(int)
_egress_lock = asyncio.Lock()
_env_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)


class Limits(BaseModel):
    cpus: float = Field(2.0, gt=0, le=8)
    memory_mb: int = Field(2048, ge=256, le=8192)
    pids: int = Field(768, ge=64, le=4096)


class EnvSpec(BaseModel):
    worktree: str = "main"
    services: list[str] = []
    network: str = "installs"  # off | installs | full
    limits: Limits = Limits()


def short(pid: str) -> str:
    return check_id(pid, "project id").replace("-", "")[:16]


def cname(pid: str, wt: str) -> str:
    return f"df-{short(pid)}-{check_id(wt, 'worktree').lower()}"


def netname(pid: str) -> str:
    return f"dfn-{short(pid)}"


def dbname(wt: str) -> str:
    return "wt_" + "".join(c if c.isalnum() else "_" for c in wt.lower())


async def ensure_image() -> None:
    """Build the sandbox image inside the isolated daemon if it is missing."""
    for attempt in range(60):
        if (await docker("info", timeout=15)).ok:
            break
        image_state.update(status="waiting_for_docker", detail=f"attempt {attempt + 1}")
        await asyncio.sleep(3)
    else:
        image_state.update(status="error", detail="isolated docker daemon unreachable")
        return
    if (await docker("image", "inspect", core.SANDBOX_IMAGE, timeout=30)).ok:
        image_state.update(status="ready", detail="")
    else:
        image_state.update(status="building", detail="building sandbox image (first start takes several minutes)")
        log.info("building sandbox image %s", core.SANDBOX_IMAGE)
        res = await docker("build", "-t", core.SANDBOX_IMAGE, "/srv/sandbox", timeout=3600)
        if res.ok:
            image_state.update(status="ready", detail="")
        else:
            image_state.update(status="error", detail=(res.err or res.out)[-2000:])
            log.error("sandbox image build failed: %s", image_state["detail"])
            return
    for net, subnet in ((core.EGRESS_NET, core.EGRESS_SUBNET), (core.PREVIEW_NET, core.PREVIEW_SUBNET)):
        if not (await docker("network", "inspect", net)).ok:
            await docker("network", "create", "--subnet", subnet,
                         "-o", "com.docker.network.bridge.enable_icc=false", net)


def require_image() -> None:
    if image_state["status"] != "ready":
        raise HTTPException(503, f"sandbox image not ready: {image_state['status']} {image_state['detail']}")


async def _container_state(name: str) -> str | None:
    res = await docker("inspect", "-f", "{{.State.Status}}", name, timeout=30)
    return res.out.strip() if res.ok else None


async def _ensure_network(pid: str) -> str:
    net = netname(pid)
    if not (await docker("network", "inspect", net)).ok:
        res = await docker("network", "create", "--internal", "--label", f"df.project={pid}", net)
        if not res.ok and "already exists" not in res.err:
            raise HTTPException(500, f"network create failed: {res.err}")
    return net


async def _ensure_postgres(pid: str, wt: str) -> dict[str, str]:
    name = f"df-{short(pid)}-db"
    state = await _container_state(name)
    if state is None:
        res = await docker(
            "run", "-d", "--name", name, "--label", f"df.project={pid}", "--label", "df.kind=service",
            "--network", netname(pid), "--network-alias", "db",
            "--memory", "512m", "--cpus", "1", "--restart", "unless-stopped",
            "-e", "POSTGRES_USER=app", "-e", "POSTGRES_PASSWORD=app", "-e", "POSTGRES_DB=app",
            "-v", f"dfdb-{short(pid)}:/var/lib/postgresql/data", "postgres:16-alpine", timeout=600)
        if not res.ok:
            raise HTTPException(500, f"postgres start failed: {res.err[-800:]}")
    elif state != "running":
        await docker("start", name)
    for _ in range(60):
        if (await docker("exec", name, "pg_isready", "-U", "app", "-d", "app", timeout=15)).ok:
            break
        await asyncio.sleep(1)
    else:
        raise HTTPException(500, "postgres did not become ready")
    db = dbname(wt)
    test_db = f"{db}_test"[:63]  # a disposable twin, so tests never touch the database the app runs on
    for d in (db, test_db):
        exists = await docker("exec", name, "psql", "-U", "app", "-d", "app", "-tAc",
                              f"SELECT 1 FROM pg_database WHERE datname='{d}'")
        if exists.out.strip() != "1":
            await docker("exec", name, "psql", "-U", "app", "-d", "app", "-c", f'CREATE DATABASE "{d}"')
    return {"DATABASE_URL": f"postgresql://app:app@db:5432/{db}",
            "TEST_DATABASE_URL": f"postgresql://app:app@db:5432/{test_db}", "PGHOST": "db", "PGPORT": "5432",
            "PGUSER": "app", "PGPASSWORD": "app", "PGDATABASE": db}


async def ensure_env(pid: str, spec: EnvSpec) -> dict:
    require_image()
    wt_path = worktree_dir(pid, spec.worktree)
    name = cname(pid, spec.worktree)
    async with _env_locks[name]:
        net = await _ensure_network(pid)
        env: dict[str, str] = {}
        if "postgres" in spec.services:
            env.update(await _ensure_postgres(pid, spec.worktree))
        state = await _container_state(name)
        if state == "running":
            return {"container": name, "status": "running", "created": False, "env": env}
        if state is not None:
            await docker("rm", "-f", name)
        args = [
            "run", "-d", "--init", "--name", name, "--hostname", "sandbox",
            "--label", f"df.project={pid}", "--label", f"df.worktree={spec.worktree}", "--label", "df.kind=sandbox",
            "--network", net,
            "--cpus", str(spec.limits.cpus), "--memory", f"{spec.limits.memory_mb}m",
            "--memory-swap", f"{spec.limits.memory_mb}m", "--pids-limit", str(spec.limits.pids),
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--user", f"{core.SANDBOX_UID}:{core.SANDBOX_UID}",
            "-v", f"{wt_path}:/workspace", "-v", f"dfh-{short(pid)}:/home/dev",
            "-v", f"{project_dir(pid) / 'artifacts'}:/artifacts",
            "-w", "/workspace",
        ]
        for k, v in env.items():
            args += ["-e", f"{k}={v}"]
        res = await docker(*args, core.SANDBOX_IMAGE, "sleep", "infinity", timeout=180)
        if not res.ok:
            raise HTTPException(500, f"sandbox start failed: {res.err[-1500:]}")
        if spec.network == "full":
            await docker("network", "connect", core.EGRESS_NET, name)
        return {"container": name, "status": "running", "created": True, "env": env}


def _service_env(env: dict[str, str]) -> list[str]:
    """Service settings (DATABASE_URL, TEST_DATABASE_URL, ...) for one command. Passed on every exec rather than
    only when the container is created, so a sandbox started before a setting existed still gets it."""
    out: list[str] = []
    for k, v in env.items():
        out += ["-e", f"{k}={v}"]
    return out


async def _egress(name: str, on: bool) -> None:
    async with _egress_lock:
        if on:
            _egress_refs[name] += 1
            if _egress_refs[name] == 1:
                res = await docker("network", "connect", core.EGRESS_NET, name)
                if not res.ok and "already exists" not in res.err:
                    _egress_refs[name] = 0
                    raise HTTPException(500, f"could not attach egress network: {res.err[-400:]}")
        else:
            _egress_refs[name] = max(0, _egress_refs[name] - 1)
            if _egress_refs[name] == 0:
                await docker("network", "disconnect", core.EGRESS_NET, name)


class ExecReq(EnvSpec):
    command: str
    timeout: int = Field(300, ge=1, le=3600)
    cwd: str = ""
    egress: bool = False  # attach the egress network for this command only
    env: dict[str, str] = {}


async def exec_in_env(pid: str, req: ExecReq) -> dict:
    info = await ensure_env(pid, req)
    name = info["container"]
    workdir = "/workspace"
    if req.cwd:
        rel = core.jail(worktree_dir(pid, req.worktree), req.cwd).relative_to(worktree_dir(pid, req.worktree))
        workdir = f"/workspace/{rel}" if str(rel) != "." else "/workspace"
    use_egress = req.egress and req.network == "installs"
    if req.egress and req.network == "off":
        raise HTTPException(403, "external network access is disabled for this project")
    args = ["exec", "-w", workdir, *_service_env(info["env"])]
    for k, v in req.env.items():
        if not k.replace("_", "").isalnum():
            raise HTTPException(400, f"invalid env var name {k!r}")
        args += ["-e", f"{k}={v}"]
    args += [name, "timeout", "--signal=TERM", "--kill-after=5", str(req.timeout), "bash", "-c", req.command]
    if use_egress:
        await _egress(name, True)
    try:
        res: ProcResult = await docker(*args, timeout=req.timeout + 30)
    finally:
        if use_egress:
            await _egress(name, False)
    timed_out = res.timed_out or res.code in (124, 137)
    return {"exit_code": res.code, "stdout": res.out, "stderr": res.err, "duration": round(res.duration, 3),
            "timed_out": timed_out, "container": name, "egress": use_egress or req.network == "full"}


class BgReq(EnvSpec):
    name: str = "server"
    command: str = ""
    port: int | None = Field(None, ge=1, le=65535)
    wait_seconds: int = Field(45, ge=0, le=300)
    cwd: str = ""


def _bg_paths(name: str) -> tuple[str, str]:
    check_id(name, "process name")
    return f"/tmp/df-bg-{name}.log", f"/tmp/df-bg-{name}.pid"


async def bg_start(pid: str, req: BgReq) -> dict:
    await bg_stop(pid, req)
    info = await ensure_env(pid, req)
    logf, pidf = _bg_paths(req.name)
    workdir = f"/workspace/{req.cwd.strip('/')}" if req.cwd.strip("/") else "/workspace"
    inner = f"cd {shlex.quote(workdir)} && exec {req.command}"
    script = f"setsid bash -c {shlex.quote(inner)} > {logf} 2>&1 < /dev/null & echo $! > {pidf}"
    res = await docker("exec", *_service_env(info["env"]), info["container"], "bash", "-c", script, timeout=30)
    if not res.ok:
        raise HTTPException(500, f"failed to start process: {res.err[-500:]}")
    listening = None
    if req.port:
        probe = (f"for i in $(seq 1 {max(1, req.wait_seconds * 2)}); do "
                 f"(echo > /dev/tcp/127.0.0.1/{req.port}) 2>/dev/null && exit 0; "
                 f"kill -0 $(cat {pidf}) 2>/dev/null || exit 3; sleep 0.5; done; exit 1")
        pr = await docker("exec", info["container"], "bash", "-c", probe, timeout=req.wait_seconds + 30)
        listening = pr.code == 0
    logs = await docker("exec", info["container"], "tail", "-c", "6000", logf, timeout=20)
    alive = (await docker("exec", info["container"], "bash", "-c", f"kill -0 $(cat {pidf})", timeout=20)).ok
    return {"name": req.name, "alive": alive, "listening": listening, "port": req.port, "logs": logs.out}


async def bg_stop(pid: str, req: BgReq) -> dict:
    name = cname(pid, req.worktree)
    if await _container_state(name) != "running":
        return {"stopped": False}
    logf, pidf = _bg_paths(req.name)
    script = (f"[ -f {pidf} ] || exit 0; p=$(cat {pidf}); kill -TERM -- -$p 2>/dev/null; sleep 1; "
              f"kill -KILL -- -$p 2>/dev/null; rm -f {pidf}; exit 0")
    await docker("exec", name, "bash", "-c", script, timeout=30)
    return {"stopped": True}


async def bg_logs(pid: str, wt: str, proc: str, tail: int = 8000) -> dict:
    name = cname(pid, wt)
    logf, pidf = _bg_paths(proc)
    if await _container_state(name) != "running":
        return {"alive": False, "logs": ""}
    logs = await docker("exec", name, "tail", "-c", str(min(tail, 60000)), logf, timeout=20)
    alive = (await docker("exec", name, "bash", "-c", f"kill -0 $(cat {pidf} 2>/dev/null) 2>/dev/null", timeout=20)).ok
    return {"alive": alive, "logs": logs.out}


class PreviewReq(BaseModel):
    command: str
    port: int = Field(3000, ge=1, le=65535)
    services: list[str] = []
    limits: Limits = Limits()
    worktree: str = "main"


async def _used_ports() -> set[int]:
    res = await docker("ps", "-a", "--filter", "label=df.kind=preview", "--format", '{{.Label "df.host_port"}}')
    return {int(x) for x in res.out.split() if x.isdigit()}


async def preview_start(pid: str, req: PreviewReq) -> dict:
    require_image()
    wt_path = worktree_dir(pid, req.worktree)
    name = f"df-{short(pid)}-preview"
    async with _env_locks[name]:
        await docker("rm", "-f", name)
        net = await _ensure_network(pid)
        env: dict[str, str] = {"PORT": str(req.port), "HOST": "0.0.0.0", "HOSTNAME": "0.0.0.0"}
        if "postgres" in req.services:
            env.update(await _ensure_postgres(pid, req.worktree))
        used = await _used_ports()
        host_port = next((p for p in core.PREVIEW_PORTS if p not in used), None)
        if host_port is None:
            raise HTTPException(409, "no free preview ports; stop another preview first")
        args = [
            "create", "--init", "--name", name,
            "--label", f"df.project={pid}", "--label", "df.kind=preview", "--label", f"df.host_port={host_port}",
            "--label", f"df.worktree={req.worktree}",
            "--network", core.PREVIEW_NET, "-p", f"{host_port}:{req.port}",
            "--cpus", str(req.limits.cpus), "--memory", f"{req.limits.memory_mb}m",
            "--pids-limit", str(req.limits.pids), "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--user", f"{core.SANDBOX_UID}:{core.SANDBOX_UID}",
            "-v", f"{wt_path}:/workspace", "-v", f"dfh-{short(pid)}:/home/dev", "-w", "/workspace",
        ]
        for k, v in env.items():
            args += ["-e", f"{k}={v}"]
        res = await docker(*args, core.SANDBOX_IMAGE, "bash", "-c", req.command, timeout=180)
        if not res.ok:
            raise HTTPException(500, f"preview create failed: {res.err[-1500:]}")
        await docker("network", "connect", net, name)
        res = await docker("start", name, timeout=60)
        if not res.ok:
            raise HTTPException(500, f"preview start failed: {res.err[-1500:]}")
        return {"container": name, "host_port": host_port, "port": req.port, "status": "starting"}


async def preview_status(pid: str) -> dict:
    name = f"df-{short(pid)}-preview"
    res = await docker("inspect", "-f", '{{.State.Status}}|{{index .Config.Labels "df.host_port"}}|{{.State.ExitCode}}', name)
    if not res.ok:
        return {"status": "absent"}
    state, port, code = (res.out.strip().split("|") + ["", "", ""])[:3]
    logs = await docker("logs", "--tail", "200", name, timeout=30)
    return {"status": state, "host_port": int(port) if port.isdigit() else None, "exit_code": int(code or 0),
            "logs": (logs.out + logs.err)[-12000:], "container": name}


async def preview_stop(pid: str) -> dict:
    res = await docker("rm", "-f", f"df-{short(pid)}-preview")
    return {"stopped": res.ok}


async def list_envs(pid: str | None = None) -> list[dict]:
    args = ["ps", "-a", "--format", "{{json .}}"]
    args += ["--filter", f"label=df.project={pid}"] if pid else ["--filter", "label=df.project"]
    res = await docker(*args, timeout=30)
    out = []
    for ln in res.out.splitlines():
        try:
            row = json.loads(ln)
        except json.JSONDecodeError:
            continue
        labels = dict(kv.split("=", 1) for kv in row.get("Labels", "").split(",") if "=" in kv)
        out.append({"container": row.get("Names"), "image": row.get("Image"), "state": row.get("State"),
                    "status": row.get("Status"), "project_id": labels.get("df.project"),
                    "worktree": labels.get("df.worktree"), "kind": labels.get("df.kind", "sandbox"),
                    "host_port": int(labels["df.host_port"]) if labels.get("df.host_port", "").isdigit() else None,
                    "created": row.get("CreatedAt")})
    return out


async def stats(pid: str | None = None) -> list[dict]:
    envs = [e for e in await list_envs(pid) if e["state"] == "running"]
    if not envs:
        return []
    res = await docker("stats", "--no-stream", "--format", "{{json .}}", *[e["container"] for e in envs], timeout=30)
    out = []
    for ln in res.out.splitlines():
        try:
            row = json.loads(ln)
            out.append({"container": row.get("Name"), "cpu": row.get("CPUPerc"), "memory": row.get("MemUsage"),
                        "memory_pct": row.get("MemPerc"), "pids": row.get("PIDs")})
        except json.JSONDecodeError:
            continue
    return out


async def stop_env(pid: str, wt: str, remove: bool = True) -> dict:
    name = cname(pid, wt)
    res = await docker("rm", "-f", name) if remove else await docker("stop", "-t", "3", name)
    _egress_refs.pop(name, None)
    return {"removed": res.ok}


async def destroy_project(pid: str) -> dict:
    """Remove every container, network and volume belonging to a project, then its files."""
    import shutil
    ids = (await docker("ps", "-aq", "--filter", f"label=df.project={pid}")).out.split()
    if ids:
        await docker("rm", "-f", *ids, timeout=120)
    await docker("network", "rm", netname(pid))
    await docker("volume", "rm", "-f", f"dfh-{short(pid)}", f"dfdb-{short(pid)}")
    pdir: Path = project_dir(pid)
    if pdir.exists():
        shutil.rmtree(pdir, ignore_errors=True)
    return {"destroyed": True}
