"""Test tools: run suites, parse results, record them, and probe the running app in a real browser."""
from __future__ import annotations

import json
import re
import uuid
import xml.etree.ElementTree as ET

from ..core.db import session_scope
from ..models import TestExecution, TestResult
from .base import ToolContext, ToolError, ToolOutput, clip, tool
from .shell import format_exec, sandbox_exec


def parse_junit(xml_text: str) -> list[dict] | None:
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return None
    cases = []
    for case in root.iter("testcase"):
        outcome, message = "passed", None
        for child in case:
            if child.tag in ("failure", "error", "skipped"):
                outcome = {"failure": "failed", "error": "error", "skipped": "skipped"}[child.tag]
                message = ((child.get("message") or "") + "\n" + (child.text or "")).strip()[:4000]
                break
        cases.append({"name": case.get("name", "?")[:400], "classname": (case.get("classname") or "")[:400],
                      "outcome": outcome, "duration_ms": int(float(case.get("time") or 0) * 1000), "message": message})
    return cases


def parse_counts(output: str) -> dict[str, int | None]:
    """Best-effort totals from runner summaries (pytest, vitest, jest, playwright)."""
    def last(pattern: str) -> int | None:
        found = re.findall(pattern, output, flags=re.IGNORECASE)
        return int(found[-1]) if found else None
    passed, failed, skipped = last(r"(\d+)\s+passed"), last(r"(\d+)\s+failed"), last(r"(\d+)\s+skipped")
    errors = last(r"(\d+)\s+errors?\b")
    if passed is None and failed is None:
        return {"total": None, "failed": None, "skipped": skipped}
    bad = (failed or 0) + (errors or 0)
    return {"total": (passed or 0) + bad + (skipped or 0), "failed": bad, "skipped": skipped or 0}


async def run_and_record(ctx: ToolContext, command: str, *, kind: str = "tests", trigger: str = "agent",
                         timeout: int | None = None, cwd: str = "", install: bool = False) -> dict:
    """Run a check command in the sandbox and persist a TestExecution (+ per-test results when available)."""
    junit = f"/tmp/df-junit-{uuid.uuid4().hex[:10]}.xml"
    env = {"PYTEST_ADDOPTS": f"--junitxml={junit}"} if kind == "tests" else {}
    res = await sandbox_exec(ctx, command, timeout=timeout or 600, cwd=cwd, install=install, env=env)
    cases: list[dict] | None = None
    if kind == "tests":
        xml = await ctx.runner.exec(ctx.project_id, ctx.env_spec, f"cat {junit} 2>/dev/null; rm -f {junit}", timeout=20)
        if xml["stdout"].strip():
            cases = parse_junit(xml["stdout"])
    output = (res["stdout"] + "\n" + res["stderr"]).strip()
    if cases is not None:
        failed = sum(c["outcome"] in ("failed", "error") for c in cases)
        counts = {"total": len(cases), "failed": failed, "skipped": sum(c["outcome"] == "skipped" for c in cases)}
    else:
        counts = parse_counts(output) if kind == "tests" else {"total": None, "failed": None, "skipped": None}
    passed = res["exit_code"] == 0 and not res.get("timed_out")
    exec_id = uuid.uuid4()
    async with session_scope() as db:
        db.add(TestExecution(id=exec_id, project_id=uuid.UUID(ctx.project_id), task_id=ctx.task_id,
                             agent_run_id=ctx.agent_run_id, trigger=trigger, kind=kind, command=command[:4000],
                             worktree=ctx.worktree, exit_code=res["exit_code"], passed=passed, total=counts["total"],
                             failed=counts["failed"], skipped=counts["skipped"],
                             duration_ms=int(float(res["duration"]) * 1000), output_tail=output[-12000:],
                             data={"timed_out": bool(res.get("timed_out")), "agent_role": ctx.agent_role}))
        await db.flush()
        for c in (cases or [])[:2000]:
            db.add(TestResult(execution_id=exec_id, **c))
    return {"id": str(exec_id), "passed": passed, "exit_code": res["exit_code"], "counts": counts,
            "output": output, "raw": res, "command": command, "kind": kind,
            "failures": [c for c in (cases or []) if c["outcome"] in ("failed", "error")]}


@tool("run_tests",
      "Run a test, lint or build command and record the result in the project's QA history. Use this instead of "
      "run_command whenever you are verifying work (pytest, npm test, npm run build, linters...).",
      {"command": {"type": "string"},
       "kind": {"type": "string", "enum": ["tests", "build", "lint"], "description": "Default: tests."},
       "cwd": {"type": "string"}, "timeout_seconds": {"type": "integer", "description": "Default 600."}}, ["command"])
async def run_tests(ctx: ToolContext, args: dict) -> ToolOutput:
    kind = args.get("kind") or "tests"
    rec = await run_and_record(ctx, args["command"], kind="tests" if kind == "tests" else "build",
                               timeout=args.get("timeout_seconds"), cwd=args.get("cwd") or "")
    c = rec["counts"]
    summary = f"{c['total']} tests, {c['failed']} failed" if c["total"] is not None else f"exit {rec['exit_code']}"
    label = "passed" if rec["passed"] else "FAILED"
    short = args["command"].strip().splitlines()[0][:120]
    return ToolOutput(f"RESULT: {label} ({summary})\n{format_exec(rec['raw'])}",
                      event=("tests_passed" if rec["passed"] else "tests_failed", f"{short} — {summary}"),
                      payload={"command": short, "passed": rec["passed"], **c, "execution_id": rec["id"]})


@tool("browser_check",
      "Open a page of the app running in the sandbox with a real headless Chromium. Returns HTTP status, page "
      "title, visible text excerpt, console errors, uncaught exceptions and failed requests, and saves a "
      "screenshot. Start the app with start_server first.",
      {"port": {"type": "integer"}, "path": {"type": "string", "description": "URL path, default '/'."},
       "wait_ms": {"type": "integer", "description": "Extra settle time after load (default 1500)."}}, ["port"])
async def browser_check(ctx: ToolContext, args: dict) -> ToolOutput:
    path = "/" + (args.get("path") or "/").lstrip("/")
    if not re.fullmatch(r"[\w\-./?=&%#:+~]*", path):
        raise ToolError("path contains unsupported characters")
    shot = f"screenshots/{ctx.worktree}-{uuid.uuid4().hex[:8]}.png"
    url = f"http://127.0.0.1:{int(args['port'])}{path}"
    cmd = (f"mkdir -p /artifacts/screenshots && python3 /opt/devfactory/browser_check.py '{url}' "
           f"/artifacts/{shot} {int(args.get('wait_ms') or 1500)}")
    res = await sandbox_exec(ctx, cmd, timeout=90)
    try:
        data = json.loads(res["stdout"].strip().splitlines()[-1])
    except (json.JSONDecodeError, IndexError):
        raise ToolError(f"browser check did not produce a result:\n{format_exec(res)}")
    problems = len(data.get("console_errors", [])) + len(data.get("page_errors", []))
    ok = not data.get("navigation_error") and (data.get("status") or 500) < 400 and problems == 0
    async with session_scope() as db:
        db.add(TestExecution(project_id=uuid.UUID(ctx.project_id), task_id=ctx.task_id, agent_run_id=ctx.agent_run_id,
                             trigger="agent", kind="browser", command=f"browser_check {url}", worktree=ctx.worktree,
                             exit_code=0 if ok else 1, passed=ok, duration_ms=int(float(res["duration"]) * 1000),
                             output_tail=json.dumps(data, indent=1)[:12000],
                             data={"screenshot": shot if data.get("screenshot") else None, "url": url,
                                   "console_errors": len(data.get("console_errors", [])),
                                   "page_errors": len(data.get("page_errors", [])), "agent_role": ctx.agent_role}))
    data.pop("console", None)
    return ToolOutput(clip(json.dumps(data, indent=1), 8000),
                      event=("browser_checked", f"{path} → HTTP {data.get('status')} · {problems} console/page errors"),
                      payload={"url": url, "screenshot": shot, "ok": ok})
