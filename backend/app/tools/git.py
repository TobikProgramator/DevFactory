"""Git tools. Agents work on their own task branch; merging is done by the platform after review."""
from __future__ import annotations

import uuid

from sqlalchemy.dialects.postgresql import insert

from ..core.db import session_scope
from ..models import GitCommit
from .base import ToolContext, ToolOutput, clip, tool


async def record_commit(project_id: str, commit: dict, branch: str, role: str | None, task_id: uuid.UUID | None,
                        is_merge: bool = False) -> None:
    stmt = insert(GitCommit).values(id=uuid.uuid4(), project_id=uuid.UUID(project_id), sha=commit["sha"],
                                    branch=branch, message=commit.get("message", "")[:4000], author_role=role,
                                    task_id=task_id, files=commit.get("files", [])[:500], is_merge=is_merge)
    async with session_scope() as db:
        await db.execute(stmt.on_conflict_do_nothing(index_elements=["project_id", "sha"]))


async def commit_worktree(ctx: ToolContext, message: str) -> dict | None:
    name, email = ctx.author
    res = await ctx.runner.git(ctx.project_id, "commit", worktree=ctx.worktree, message=message,
                               author_name=name, author_email=email)
    commit = res.get("commit")
    if commit:
        await record_commit(ctx.project_id, commit, ctx.branch, ctx.agent_role, ctx.task_id)
    return commit


@tool("git_status", "Show the current branch and uncommitted changes.", {})
async def git_status(ctx: ToolContext, args: dict) -> str:
    res = await ctx.runner.git(ctx.project_id, "status", worktree=ctx.worktree)
    lines = [f"branch: {res['branch']}"]
    lines += [f"{f['status']:>2} {f['path']}" for f in res["files"]] or ["working tree clean"]
    if res["conflicts"]:
        lines.append("UNRESOLVED CONFLICTS: " + ", ".join(res["conflicts"]))
    return "\n".join(lines)


@tool("git_diff", "Show a diff. Without arguments: uncommitted changes. With against_main=true: everything this "
                  "branch changes relative to main.",
      {"against_main": {"type": "boolean"}, "path": {"type": "string"}})
async def git_diff(ctx: ToolContext, args: dict) -> str:
    if args.get("against_main"):
        res = await ctx.runner.git(ctx.project_id, "diff", base="main", head=ctx.branch, path=args.get("path"))
    else:
        res = await ctx.runner.git(ctx.project_id, "diff", worktree=ctx.worktree, path=args.get("path"))
    if not res["files"]:
        return "No differences."
    return clip(f"{res['stat']}\n{res['patch']}", 20_000)


@tool("git_log", "Show recent commits on the current branch (or on main).",
      {"branch": {"type": "string", "description": "'current' (default) or 'main'."},
       "limit": {"type": "integer"}})
async def git_log(ctx: ToolContext, args: dict) -> str:
    ref = "main" if args.get("branch") == "main" else ctx.branch
    res = await ctx.runner.git(ctx.project_id, "log", ref=ref, limit=min(int(args.get("limit") or 20), 100))
    return "\n".join(f"{c['sha'][:9]} {c['date'][:16]} {c['author']}: {c['subject']}" for c in res["commits"]) \
        or "No commits."


@tool("git_commit", "Stage all changes in the workspace and commit them to your task branch.",
      {"message": {"type": "string", "description": "Imperative summary of what changed and why."}}, ["message"])
async def git_commit(ctx: ToolContext, args: dict) -> ToolOutput:
    commit = await commit_worktree(ctx, args["message"])
    if not commit:
        return ToolOutput("Nothing to commit (working tree clean).")
    files = ", ".join(f["path"] for f in commit["files"][:12])
    return ToolOutput(f"Committed {commit['sha'][:9]} on {ctx.branch}: {len(commit['files'])} file(s) — {files}",
                      event=("commit_created", f"{commit['sha'][:9]} {args['message'][:120]}"),
                      payload={"sha": commit["sha"], "branch": ctx.branch, "files": len(commit["files"])})
