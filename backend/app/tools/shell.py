"""Terminal tools. Commands run only inside the project's sandbox container."""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone

from sqlalchemy.dialects.postgresql import insert

from ..agents.catalog import ROLES
from ..core.db import session_scope
from ..models import DockerEnvironment
from .base import ToolContext, ToolError, ToolOutput, tool

# Commands that may be granted temporary network egress under the "installs" policy.
_INSTALLERS = (r"(?:(?:pip3?|python3?\s+-m\s+pip)\s+(?:install|download)|uv\s+(?:pip\s+install|sync|add|lock)"
               r"|(?:npm|pnpm)\s+(?:install|i|ci|add|audit|update|create|init|rebuild)"
               r"|yarn(?:\s+(?:install|add|create))?(?=\s|$)|npx\s|corepack\s+\w+"
               r"|poetry\s+(?:install|add|lock|update)|pip-audit|playwright\s+install"
               r"|python3?\s+-m\s+playwright\s+install)")
_INSTALL_SEGMENT = re.compile(rf"^\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*{_INSTALLERS}")
_NEUTRAL_SEGMENT = re.compile(r"^\s*(cd|mkdir|echo|export|true|ls|pwd)\b")


def is_install_command(command: str) -> bool:
    """True when every segment of the command line is a package-manager call (or harmless glue)."""
    if any(tok in command for tok in ("`", "$(", "<(", "curl ", "wget ", "nc ", "ssh ", "scp ")):
        return False
    segments = [s for s in re.split(r"&&|\|\||;|\n", command) if s.strip()]
    if not segments or "|" in command.replace("||", ""):
        return False
    has_installer = False
    for seg in segments:
        if _INSTALL_SEGMENT.match(seg):
            has_installer = True
        elif not _NEUTRAL_SEGMENT.match(seg):
            return False
    return has_installer


async def track_env(ctx: ToolContext, container: str, seconds: float, kind: str = "sandbox",
                    host_port: int | None = None, status: str = "running") -> None:
    now = datetime.now(timezone.utc)
    stmt = insert(DockerEnvironment).values(
        id=uuid.uuid4(), project_id=uuid.UUID(ctx.project_id), worktree=ctx.worktree, container_name=container,
        kind=kind, status=status, host_port=host_port, limits=ctx.env_spec["limits"], exec_count=1,
        exec_seconds=seconds, last_used_at=now)
    stmt = stmt.on_conflict_do_update(
        index_elements=["project_id", "container_name"],
        set_={"exec_count": DockerEnvironment.exec_count + 1,
              "exec_seconds": DockerEnvironment.exec_seconds + seconds, "last_used_at": now, "status": status,
              "host_port": host_port if host_port is not None else DockerEnvironment.host_port})
    async with session_scope() as db:
        await db.execute(stmt)


def format_exec(res: dict) -> str:
    parts = [f"exit code: {res['exit_code']}" + ("  (TIMED OUT)" if res.get("timed_out") else "")
             + f"  duration: {res['duration']}s"]
    if res.get("stdout"):
        parts.append("--- stdout ---\n" + res["stdout"].rstrip())
    if res.get("stderr"):
        parts.append("--- stderr ---\n" + res["stderr"].rstrip())
    return "\n".join(parts)


async def sandbox_exec(ctx: ToolContext, command: str, *, timeout: int | None = None, cwd: str = "",
                       install: bool = False, env: dict[str, str] | None = None) -> dict:
    """Shared execution path for agents, platform checks and the user terminal."""
    limit = min(int(timeout or 120), ctx.max_execution_seconds)
    egress = False
    if install:
        if ctx.network_policy == "off":
            raise ToolError("External network access is disabled for this project; packages cannot be downloaded. "
                            "Work with what is already installed or report this as a blocker.")
        if ctx.network_policy == "installs":
            role = ROLES.get(ctx.agent_role)
            if role is not None and not role.can_install:
                raise ToolError(f"The {ctx.agent_role} role may not use network access.")
            if not is_install_command(command):
                raise ToolError("install=true is only allowed for plain package-manager commands "
                                "(pip, npm, npx, pnpm, yarn, uv, poetry, playwright install), optionally with "
                                "'cd dir &&'. Split other work into a separate run_command call.")
            egress = True
    res = await ctx.runner.exec(ctx.project_id, ctx.env_spec, command, timeout=limit, cwd=cwd, egress=egress, env=env)
    await track_env(ctx, res["container"], float(res["duration"]))
    return res


@tool("run_command",
      "Run a shell command (bash) in the project's isolated sandbox at /workspace. No network unless install=true, "
      "which is only for package-manager commands. Long-running servers must use start_server instead.",
      {"command": {"type": "string"},
       "timeout_seconds": {"type": "integer", "description": "Default 120."},
       "cwd": {"type": "string", "description": "Working directory relative to the workspace root."},
       "install": {"type": "boolean", "description": "Request network access to download packages."}}, ["command"])
async def run_command(ctx: ToolContext, args: dict) -> ToolOutput:
    res = await sandbox_exec(ctx, args["command"], timeout=args.get("timeout_seconds"), cwd=args.get("cwd") or "",
                             install=bool(args.get("install")))
    short = args["command"].strip().splitlines()[0][:140]
    return ToolOutput(format_exec(res), is_error=False,
                      event=("command_executed", f"$ {short}  → exit {res['exit_code']}"),
                      payload={"command": short, "exit_code": res["exit_code"], "duration": res["duration"]})


@tool("start_server",
      "Start a long-running process (e.g. an API or dev server) in the background inside the sandbox and wait for "
      "its port. It must listen on 0.0.0.0 or localhost. Returns startup logs.",
      {"name": {"type": "string", "description": "Short identifier, e.g. 'api' or 'web'."},
       "command": {"type": "string"}, "port": {"type": "integer"},
       "cwd": {"type": "string"}, "wait_seconds": {"type": "integer", "description": "Default 45."}},
      ["name", "command", "port"])
async def start_server(ctx: ToolContext, args: dict) -> ToolOutput:
    res = await ctx.runner.bg_start(ctx.project_id, ctx.env_spec, args["name"], args["command"], int(args["port"]),
                                    min(int(args.get("wait_seconds") or 45), 180), args.get("cwd") or "")
    state = "listening" if res["listening"] else ("running but port not open" if res["alive"] else "exited")
    return ToolOutput(f"server '{res['name']}' is {state} (port {res['port']}).\n--- logs ---\n{res['logs']}",
                      is_error=not res["listening"],
                      event=("server_started", f"Started {res['name']} on :{res['port']}"),
                      payload={"name": res["name"], "port": res["port"]})


@tool("stop_server", "Stop a background process started with start_server.", {"name": {"type": "string"}}, ["name"])
async def stop_server(ctx: ToolContext, args: dict) -> str:
    await ctx.runner.bg_stop(ctx.project_id, ctx.env_spec, args["name"])
    return f"server '{args['name']}' stopped."


@tool("server_logs", "Show recent output of a background process.", {"name": {"type": "string"}}, ["name"])
async def server_logs(ctx: ToolContext, args: dict) -> str:
    res = await ctx.runner.bg_logs(ctx.project_id, ctx.worktree, args["name"])
    return f"alive: {res['alive']}\n--- logs ---\n{res['logs']}"
