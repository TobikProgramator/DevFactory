"""File tools. All paths are jailed to the agent's worktree by the execution service."""
from __future__ import annotations

from .base import ToolContext, ToolError, ToolOutput, tool


@tool("list_dir", "List files and directories in the workspace (dependency and build folders are skipped).",
      {"path": {"type": "string", "description": "Directory relative to the workspace root. Default: root."},
       "depth": {"type": "integer", "description": "How many levels deep to list (default 3, max 10)."}})
async def list_dir(ctx: ToolContext, args: dict) -> str:
    depth = max(1, min(int(args.get("depth") or 3), 10))
    res = await ctx.runner.tree(ctx.project_id, ctx.worktree, args.get("path") or "", depth)
    lines = [f"{e['path']}/" if e["type"] == "dir" else f"{e['path']}  ({e.get('size', 0)} bytes)"
             for e in res["entries"]]
    if not lines:
        return "(empty directory)"
    return "\n".join(lines[:800]) + ("\n... (truncated)" if res["truncated"] or len(lines) > 800 else "")


@tool("read_file", "Read a text file. Returns numbered lines. Use start_line/end_line for large files.",
      {"path": {"type": "string"},
       "start_line": {"type": "integer", "description": "1-based first line (optional)."},
       "end_line": {"type": "integer", "description": "1-based last line, inclusive (optional)."}}, ["path"])
async def read_file(ctx: ToolContext, args: dict) -> str:
    res = await ctx.runner.read_file(ctx.project_id, args["path"], ctx.worktree)
    if res.get("binary"):
        return f"{args['path']} is a binary file ({res['size']} bytes)."
    lines = res["content"].split("\n")
    start = max(1, int(args.get("start_line") or 1))
    end = min(len(lines), int(args.get("end_line") or len(lines)))
    body = "\n".join(f"{i:>5}  {ln}" for i, ln in enumerate(lines[start - 1:end], start))
    note = "\n[file truncated by size]" if res.get("truncated") else ""
    return f"{args['path']} (lines {start}-{end} of {len(lines)})\n{body}{note}"


@tool("write_file", "Create a file or overwrite it completely with the given content. Parent directories are created.",
      {"path": {"type": "string"}, "content": {"type": "string", "description": "Full file content."}},
      ["path", "content"])
async def write_file(ctx: ToolContext, args: dict) -> ToolOutput:
    res = await ctx.runner.write_file(ctx.project_id, args["path"], args["content"], ctx.worktree)
    kind = "file_created" if res["created"] else "file_modified"
    verb = "Created" if res["created"] else "Overwrote"
    return ToolOutput(f"{verb} {res['path']} ({res['bytes']} bytes).",
                      event=(kind, f"{verb} {res['path']}"), payload={"path": res["path"]})


@tool("edit_file", "Replace an exact text fragment in an existing file. old_text must match the file exactly "
                   "(including whitespace) and be unique unless replace_all is true.",
      {"path": {"type": "string"}, "old_text": {"type": "string"}, "new_text": {"type": "string"},
       "replace_all": {"type": "boolean"}}, ["path", "old_text", "new_text"])
async def edit_file(ctx: ToolContext, args: dict) -> ToolOutput:
    if args["old_text"] == args["new_text"]:
        raise ToolError("old_text and new_text are identical")
    res = await ctx.runner.edit_file(ctx.project_id, args["path"], args["old_text"], args["new_text"], ctx.worktree,
                                     bool(args.get("replace_all")))
    return ToolOutput(f"Edited {res['path']} ({res['replacements']} replacement(s)).",
                      event=("file_modified", f"Edited {res['path']}"), payload={"path": res["path"]})


@tool("delete_file", "Delete a file or directory inside the workspace.", {"path": {"type": "string"}}, ["path"])
async def delete_file(ctx: ToolContext, args: dict) -> ToolOutput:
    res = await ctx.runner.delete_file(ctx.project_id, args["path"], ctx.worktree)
    return ToolOutput(f"Deleted {res['deleted']}.", event=("file_deleted", f"Deleted {res['deleted']}"),
                      payload={"path": res["deleted"]})


@tool("search_files", "Search file contents with a regular expression (ripgrep). Returns path:line: text.",
      {"pattern": {"type": "string"}, "glob": {"type": "string", "description": "Optional file glob, e.g. '*.py'."},
       "path": {"type": "string", "description": "Optional subdirectory."},
       "literal": {"type": "boolean", "description": "Treat pattern as plain text."}}, ["pattern"])
async def search_files(ctx: ToolContext, args: dict) -> str:
    res = await ctx.runner.search(ctx.project_id, args["pattern"], ctx.worktree, args.get("glob"),
                                  args.get("path") or "", bool(args.get("literal")))
    if not res["matches"]:
        return "No matches."
    body = "\n".join(f"{m['path']}:{m['line']}: {m['text']}" for m in res["matches"])
    return body + ("\n... (more matches truncated)" if res["truncated"] else "")
