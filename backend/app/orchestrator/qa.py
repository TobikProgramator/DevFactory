"""Phases 5-6: platform verification on main, Tech Lead triage, bounded self-repair, security review."""
from __future__ import annotations

import json
import re
import uuid

from sqlalchemy import select

from ..agents import results
from ..agents.runner import run_agent
from ..core.db import session_scope
from ..core.events import emit
from ..core.logging import get_logger
from ..execution.client import RunnerError, get_runner
from ..models import Task, WorkflowExecution
from ..services import pages_workflow
from ..tools.base import ToolError
from ..tools.shell import is_install_command
from ..tools.testing import run_and_record
from .planning import create_tasks
from .state import (checkpoint, commit_to_main, get_state, load_project, main_locks, make_ctx, raise_for_outcome,
                    round_of, save_artifact)
from .tasks import run_implementation

log = get_logger("orchestrator.qa")
MANIFEST = "devfactory.json"


async def read_manifest(project_id: str, worktree: str = "main") -> tuple[dict | None, str | None]:
    try:
        raw = await get_runner().read_file(project_id, MANIFEST, worktree)
    except RunnerError:
        return None, f"{MANIFEST} is missing from the repository root."
    try:
        data = json.loads(raw["content"])
    except json.JSONDecodeError as exc:
        return None, f"{MANIFEST} is not valid JSON: {exc}"
    if not isinstance(data, dict):
        return None, f"{MANIFEST} must contain a JSON object."

    def commands(key: str) -> list[str]:
        out = []
        for item in data.get(key) or []:
            cmd = item.get("command") if isinstance(item, dict) else item
            if isinstance(cmd, str) and cmd.strip():
                out.append(cmd.strip())
        return out

    preview = data.get("preview") if isinstance(data.get("preview"), dict) else None
    if preview and not (isinstance(preview.get("command"), str) and isinstance(preview.get("port"), int)):
        preview = None
    pages, pages_problem = pages_workflow.parse(data.get("pages"))
    return {"setup": commands("setup"), "test": commands("test"), "build": commands("build"),
            "preview": preview, "pages": pages, "pages_problem": pages_problem}, None


async def platform_verify(project_id: str) -> dict:
    """Run the project's own setup, test and build commands on main inside the sandbox.

    This is the platform's independent check: agents' claims are not consulted.
    """
    _, cfg = await load_project(project_id)
    ctx = make_ctx(project_id, cfg, "platform")
    await emit("verification_started", "Platform verification started on main", project_id=project_id)
    manifest, problem = await read_manifest(project_id)
    steps: list[dict] = []
    problems: list[str] = []
    if manifest is None:
        problems.append(problem or "manifest unreadable")
    else:
        if not manifest["test"]:
            problems.append(f"{MANIFEST} declares no test commands.")
        if manifest["pages_problem"]:
            problems.append(f"{MANIFEST}: {manifest['pages_problem']}")
        pages = manifest["pages"]
        plan = [("setup", c) for c in manifest["setup"]] + [("tests", c) for c in manifest["test"]] \
            + [("build", c) for c in manifest["build"]] \
            + [("build", c) for c in (pages["build"] if pages else []) if c not in manifest["build"]]
        async with main_locks[project_id]:
            for kind, command in plan:
                install = kind == "setup" and cfg.network_policy != "off" and is_install_command(command)
                try:
                    rec = await run_and_record(ctx, command, kind=kind, trigger="platform", install=install,
                                               timeout=cfg.max_execution_seconds)
                except (RunnerError, ToolError) as exc:
                    detail = exc.detail if isinstance(exc, RunnerError) else str(exc)
                    rec = {"passed": False, "exit_code": None, "output": f"could not run: {detail}",
                           "counts": {"total": None, "failed": None, "skipped": None}, "failures": [],
                           "command": command, "kind": kind}
                steps.append({"kind": kind, "command": command, "passed": rec["passed"],
                              "exit_code": rec["exit_code"], "counts": rec["counts"],
                              "output_tail": rec["output"][-6000:],
                              "failures": [f"{f['classname']}::{f['name']}: {(f['message'] or '')[:600]}"
                                           for f in rec["failures"][:25]]})
                c = rec["counts"]
                label = f"{c['total']} tests, {c['failed']} failed" if c["total"] is not None \
                    else f"exit {rec['exit_code']}"
                await emit("tests_passed" if rec["passed"] else "tests_failed",
                           f"[platform] {command[:120]} — {label}", project_id=project_id,
                           payload={"command": command[:200], "kind": kind, "passed": rec["passed"], **c})
                if not rec["passed"] and kind == "setup":
                    break  # nothing after a failed install is meaningful
    if manifest and manifest["pages"] and steps and all(s["passed"] for s in steps):
        if problem := await check_pages_output(project_id, manifest["pages"]["dir"]):
            problems.append(problem)
    passed = not problems and bool(steps) and all(s["passed"] for s in steps)
    await emit("verification_passed" if passed else "verification_failed",
               "Platform verification passed" if passed else "Platform verification failed", project_id=project_id,
               payload={"steps": len(steps), "failed": sum(not s["passed"] for s in steps), "problems": problems})
    return {"passed": passed, "steps": steps, "problems": problems}


# A root-relative URL ("/assets/x.js", "/src/main.tsx") resolves against the domain, but a project site on GitHub
# Pages lives under /<repository>/, so such a page loads nothing and shows blank.
_ROOT_URL_RE = re.compile(r"""\b(?:src|href)\s*=\s*["']/(?!/)([^"']*)""", re.I)


async def check_pages_output(project_id: str, out_dir: str) -> str | None:
    """Check the built site the way GitHub Pages will serve it."""
    try:
        html = (await get_runner().read_file(project_id, f"{out_dir}/index.html", "main"))["content"]
    except RunnerError:
        return (f'GitHub Pages: the "pages" build did not produce {out_dir}/index.html. "pages.dir" must name the '
                "directory the build writes the static site to.")
    bad = sorted({m.group(1) for m in _ROOT_URL_RE.finditer(html)})
    if bad:
        return (f"GitHub Pages: {out_dir}/index.html loads root-relative URLs ({', '.join('/' + b for b in bad[:4])}). "
                "Pages serves a project site under /<repository>/, so these load nothing and the page is blank. "
                "Build with relative asset URLs (Vite: `base: './'` or `vite build --base=./`) or prefix them with "
                "the PAGES_BASE_PATH environment variable the workflow sets.")
    if re.search(r"""src\s*=\s*["'][^"']*\.(?:tsx?|jsx)["']""", html):
        return (f"GitHub Pages: {out_dir}/index.html loads TypeScript/JSX source directly, which browsers cannot run. "
                '"pages.dir" must be the build output, not the source.')
    return None


def _failure_digest(report: dict) -> str:
    parts = [f"- {p}" for p in report["problems"]]
    for s in report["steps"]:
        if s["passed"]:
            parts.append(f"PASSED [{s['kind']}] {s['command']}")
            continue
        parts.append(f"FAILED [{s['kind']}] {s['command']} (exit {s['exit_code']})")
        if s["failures"]:
            parts.append("Failing tests:\n" + "\n".join(f"  * {f}" for f in s["failures"]))
        parts.append(f"<output_tail>\n{s['output_tail'][-5000:]}\n</output_tail>")
    return "\n".join(parts)


async def _existing_keys(project_id: str) -> set[str]:
    async with session_scope() as db:
        return set((await db.execute(select(Task.key).where(Task.project_id == uuid.UUID(project_id)))).scalars())


async def triage(project_id: str, wf_id: uuid.UUID, report: dict, iteration: int) -> int:
    """Tech Lead inspects the failure on main and files repair tasks for the responsible engineers."""
    _, cfg = await load_project(project_id)
    keys = await _existing_keys(project_id)
    rnd = await round_of(wf_id)
    prefix = f"{rnd.prefix}R{iteration}"  # R1 in the first round, C2-R1 in a change round: never a repeat
    brief = (
        f"Automated verification of `main` failed (repair round {iteration}). Find the root causes and create "
        "repair tasks for the engineers responsible.\n\n"
        f"<verification_results>\n{_failure_digest(report)}\n</verification_results>\n\n"
        "Investigate with your tools first: read the failing tests and the code under test, and re-run commands "
        "if you need more detail. Then submit tasks that each name the root cause, the files involved and the "
        "exact expected behaviour. Group failures with a common cause into one task; do not create a task per "
        f"failing test. Use keys {prefix}-01, {prefix}-02, ... and type 'bugfix'. Tasks may depend on "
        "each other but not on finished tasks.")
    outcome = await run_agent(project_id=project_id, role="tech_lead", purpose="triage", brief=brief,
                              ctx=make_ctx(project_id, cfg, "tech_lead"), result_tool=results.bug_tasks_tool(keys),
                              workflow_id=wf_id)
    raise_for_outcome(outcome, "failure triage")
    if not outcome.ok or not outcome.result:
        await emit("triage_failed", f"Tech Lead triage failed: {outcome.error}", project_id=project_id,
                   agent_role="tech_lead")
        return 0
    items = [{**t, "type": "bugfix"} for t in outcome.result["tasks"]]
    created = await create_tasks(project_id, items, "tech_lead")
    await emit("repair_tasks_created", f"Tech Lead filed {len(created)} repair task(s): "
               + outcome.result["analysis"][:300], project_id=project_id, agent_role="tech_lead",
               payload={"iteration": iteration, "tasks": [t.key for t in created]})
    return len(created)


async def repair_loop(project_id: str, wf_id: uuid.UUID) -> bool:
    """verify → triage → fix → verify, bounded by the project's max_repair_iterations."""
    _, cfg = await load_project(project_id)
    while True:
        report = await platform_verify(project_id)
        summary = {"passed": report["passed"], "problems": report["problems"],
                   "steps": [{k: s[k] for k in ("kind", "command", "passed", "exit_code", "counts")}
                             for s in report["steps"]]}
        await checkpoint(wf_id, "qa", "verification " + ("passed" if report["passed"] else "failed"),
                         {"last_verification": summary})
        if report["passed"]:
            return True
        async with session_scope() as db:
            wf = await db.get(WorkflowExecution, wf_id, with_for_update=True)
            iteration = wf.repair_iteration
            if iteration >= cfg.max_repair_iterations:
                exhausted = True
            else:
                wf.repair_iteration = iteration + 1
                exhausted = False
        if exhausted:
            await emit("repair_limit_reached",
                       f"Self-repair stopped after {iteration} round(s); verification still failing.",
                       project_id=project_id)
            return False
        if await triage(project_id, wf_id, report, iteration + 1) == 0:
            return False
        await run_implementation(project_id, wf_id)


async def security_review(project_id: str, wf_id: uuid.UUID) -> int:
    _, cfg = await load_project(project_id)
    brief = ("Perform the security review of the integrated codebase on `main` (checked out in your workspace). "
             "Read docs/ARCHITECTURE.md for context, then inspect the real code and configuration. Set `fix_role` "
             "on every critical or high finding so it can be assigned.")
    outcome = await run_agent(project_id=project_id, role="security_engineer", purpose="security", brief=brief,
                              ctx=make_ctx(project_id, cfg, "security_engineer"),
                              result_tool=results.SECURITY_REPORT, workflow_id=wf_id)
    raise_for_outcome(outcome, "security review")
    if not outcome.ok or not outcome.result:
        await emit("security_review_failed", f"Security review failed: {outcome.error}", project_id=project_id,
                   agent_role="security_engineer")
        return 0
    rep = outcome.result
    await save_artifact(project_id, "security_report", "Security Report", rep["markdown"], "security_engineer",
                        path="docs/SECURITY_REPORT.md", data={"findings": rep["findings"], "summary": rep["summary"]})
    await commit_to_main(project_id, {"docs/SECURITY_REPORT.md": rep["markdown"].rstrip() + "\n"},
                         "docs: add security report", "security_engineer")
    serious = [f for f in rep["findings"] if f["severity"] in ("critical", "high")]
    await emit("security_report", f"Security review: {len(rep['findings'])} finding(s), {len(serious)} critical/high",
               project_id=project_id, agent_role="security_engineer", payload={"serious": len(serious)})
    keys = await _existing_keys(project_id)
    items = []
    for i, f in enumerate(serious, 1):
        key = next(k for k in (f"S-{n:02d}" for n in range(i, i + 500)) if k not in keys)
        keys.add(key)
        items.append({"key": key, "title": f"Security: {f['title']}"[:240], "type": "security",
                      "agent_role": f.get("fix_role") or "backend_engineer", "complexity": "M",
                      "description": f"Security finding ({f['severity']}) in {f.get('file') or 'the codebase'}.\n\n"
                                     f"{f['description']}\n\nRequired fix: {f['recommendation']}",
                      "acceptance_criteria": [f"The issue is fixed: {f['recommendation']}",
                                              "Existing tests still pass"],
                      "relevant_files": [f["file"]] if f.get("file") else []})
    if items:
        await create_tasks(project_id, items, "security_engineer")
    return len(items)


async def phase_qa(project_id: str, wf_id: uuid.UUID) -> None:
    await run_implementation(project_id, wf_id)  # finish anything left runnable after a resume
    rnd = await round_of(wf_id)
    if rnd.sized and not rnd.needs("security_engineer"):
        # Verified by the platform's own test run (with repair if it fails). The Security Engineer reviews a
        # change only when the Tech Lead asked for it; the first build and unsized rounds always get the review.
        passed = await repair_loop(project_id, wf_id)
        await checkpoint(wf_id, "qa", "QA finished", {"verification_passed": passed})
        return
    state = await get_state(wf_id)
    if not state.get("security_done"):
        await repair_loop(project_id, wf_id)
        created = await security_review(project_id, wf_id)
        await checkpoint(wf_id, "qa", "security review complete", {"security_done": True})
        if created:
            await run_implementation(project_id, wf_id)
    passed = await repair_loop(project_id, wf_id)
    await checkpoint(wf_id, "qa", "QA finished", {"verification_passed": passed})
