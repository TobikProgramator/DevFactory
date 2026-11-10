"""Research and collaboration tools: project documents, installed-package docs, Tech Lead consultation."""
from __future__ import annotations

import re
import shlex
import uuid

from sqlalchemy import select

from ..core.db import session_scope
from ..models import Artifact
from .base import ToolContext, ToolError, ToolOutput, clip, tool
from .shell import sandbox_exec

DOCUMENTS = {"prd": "Product requirements", "architecture": "Architecture", "design_spec": "UI/UX design spec",
             "plan": "Implementation plan", "security_report": "Security report", "test_report": "Test report"}


async def latest_artifact(project_id: str, kind: str) -> Artifact | None:
    async with session_scope() as db:
        return (await db.execute(select(Artifact).where(Artifact.project_id == uuid.UUID(project_id),
                                                        Artifact.kind == kind)
                                 .order_by(Artifact.version.desc()).limit(1))).scalar_one_or_none()


@tool("read_document", "Read one of the project's planning documents.",
      {"name": {"type": "string", "enum": list(DOCUMENTS)}}, ["name"])
async def read_document(ctx: ToolContext, args: dict) -> str:
    art = await latest_artifact(ctx.project_id, args["name"])
    if art is None:
        return f"The {DOCUMENTS.get(args['name'], args['name'])} document has not been written yet."
    return clip(f"# {art.title} (v{art.version})\n\n{art.content}", 40_000)


@tool("inspect_package",
      "Inspect an installed dependency inside the sandbox: version, metadata and the start of its README. "
      "Works offline against what is installed.",
      {"ecosystem": {"type": "string", "enum": ["python", "node"]}, "name": {"type": "string"},
       "cwd": {"type": "string", "description": "For node: directory containing node_modules."}},
      ["ecosystem", "name"])
async def inspect_package(ctx: ToolContext, args: dict) -> str:
    name = args["name"]
    if not re.fullmatch(r"[@\w.\-/]+", name):
        raise ToolError("invalid package name")
    q = shlex.quote(name)
    if args["ecosystem"] == "python":
        cmd = f"pip show {q} 2>&1 | head -40"
    else:
        cmd = (f"if [ -d node_modules/{q} ]; then head -c 1500 node_modules/{q}/package.json; echo; echo '--- README ---'; "
               f"head -c 5000 node_modules/{q}/README.md 2>/dev/null; else echo 'package {name} is not installed in '$(pwd); fi")
    res = await sandbox_exec(ctx, cmd, timeout=30, cwd=args.get("cwd") or "")
    return (res["stdout"] or res["stderr"] or "(no output)").strip()


@tool("ask_tech_lead",
      "Ask the Tech Lead a concrete question when the task specification, architecture or another agent's work "
      "is ambiguous or contradictory. Returns the Tech Lead's answer. Use sparingly.",
      {"question": {"type": "string"}}, ["question"])
async def ask_tech_lead(ctx: ToolContext, args: dict) -> ToolOutput:
    from ..agents.consult import consult_tech_lead  # local import: avoids a cycle with the agent runner
    answer = await consult_tech_lead(ctx, args["question"])
    return ToolOutput(answer, event=("agent_requested_assistance",
                                     f"{ctx.agent_role} asked the Tech Lead: {args['question'][:160]}"),
                      payload={"question": args["question"][:500]})
