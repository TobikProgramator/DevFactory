"""TEST FIXTURE ONLY — a scripted OpenAI-compatible server.

It exists so the automated suite can drive the *real* pipeline (OpenAI adapter, agent loop,
tool permissions, sandbox execution, git, review, repair) deterministically and for free.
It is never imported by application code and is not a substitute for a real model run.
"""
from __future__ import annotations

import json
import re
import uuid
from collections import defaultdict

from fastapi import FastAPI, Request

app = FastAPI()
state: dict = {"reviews": defaultdict(int), "requests": 0}
LONG = ("This section is intentionally detailed so that the document passes the minimum length validation "
        "applied by the platform to planning documents. ") * 6

CALC_BUGGY = "def add(a, b):\n    return a - b\n\n\ndef mul(a, b):\n    return a * b\n"
TEST_MUL = "from calc import mul\n\n\ndef test_mul():\n    assert mul(3, 4) == 12\n"
TEST_SUB = "from calc import sub\n\n\ndef test_sub():\n    assert sub(5, 3) == 2\n"
TEST_ADD = "from calc import add\n\n\ndef test_add():\n    assert add(2, 3) == 5\n"
MANIFEST = json.dumps({"setup": ["pip install pytest"], "test": ["python -m pytest -q"],
                       "preview": {"command": "python -m http.server 8000", "port": 8000}}, indent=2)


def call(tool_name: str, /, **args) -> dict:
    return {"id": f"call_{uuid.uuid4().hex[:12]}", "type": "function",
            "function": {"name": tool_name, "arguments": json.dumps(args)}}


def task(key, title, role, deps=()):
    return {"key": key, "title": title, "agent_role": role, "complexity": "S", "depends_on": list(deps),
            "description": f"{title}. Implement exactly what the architecture document specifies for this part.",
            "acceptance_criteria": [f"{title} is complete and verified"]}


def implement(key: str, brief: str, step: int) -> list[dict]:
    if "conflict markers" in brief:
        return [[call("write_file", path="NOTES.md", content="notes from qa\nnotes from devops\n")],
                [call("complete_task", status="done", summary="Resolved the merge conflict in NOTES.md.",
                      verification="Checked the file has no conflict markers.")]][min(step, 1)]
    scripts = {
        "T-001": [[call("write_file", path="calc.py", content=CALC_BUGGY)],
                  [call("write_file", path="tests/test_mul.py", content=TEST_MUL),
                   call("write_file", path="devfactory.json", content=MANIFEST)],
                  [call("run_tests", command="python -m pytest -q")],
                  [call("git_commit", message="Add calculator module with tests and manifest")],
                  [call("complete_task", status="done", summary="Added calc.py, a multiplication test and manifest.",
                        verification="python -m pytest -q passed (1 test).", files_changed=["calc.py"])]],
        "T-002": [[call("write_file", path="tests/test_add.py", content=TEST_ADD),
                   call("write_file", path="NOTES.md", content="notes from qa\n")],
                  [call("run_tests", command="python -m pytest -q")],
                  [call("complete_task", status="done", summary="Added a test for add() and QA notes.",
                        verification="Ran python -m pytest -q (see recorded execution).")]],
        "T-003": [[call("write_file", path="README.md", content="# Calc\n\nA tiny calculator.\n"),
                   call("write_file", path="NOTES.md", content="notes from devops\n")],
                  [call("complete_task", status="done", summary="Wrote the README and devops notes.",
                        verification="Read the file back.")]],
        # Round 2, a change request: add subtraction to the existing calculator.
        "C2-T-001": [[call("read_file", path="calc.py")],
                     [call("edit_file", path="calc.py", old_text="def mul(a, b):",
                           new_text="def sub(a, b):\n    return a - b\n\n\ndef mul(a, b):"),
                      call("write_file", path="tests/test_sub.py", content=TEST_SUB)],
                     [call("run_tests", command="python -m pytest -q")],
                     [call("git_commit", message="Add sub() with a test")],
                     [call("complete_task", status="done", summary="Added sub() and a test for it.",
                           verification="python -m pytest -q passed (3 tests).", files_changed=["calc.py"])]],
        "R1-01": [[call("read_file", path="calc.py")],
                  [call("edit_file", path="calc.py", old_text="return a - b", new_text="return a + b")],
                  [call("run_tests", command="python -m pytest -q")],
                  [call("complete_task", status="done", summary="Fixed add(): it subtracted instead of adding.",
                        verification="python -m pytest -q passed (2 tests).", files_changed=["calc.py"])]],
    }
    if key == "T-002":
        # Works in two stretches: the first writes the test and hands over, a fresh one finishes from the note.
        if "continuing this task in a fresh stretch" not in brief:
            script = [[call("write_file", path="tests/test_add.py", content=TEST_ADD)],
                      [call("complete_task", status="continue", summary="Wrote the addition test; notes still to do.",
                            verification="Not run yet: the test file is written.",
                            handoff={"done": "tests/test_add.py covers add().",
                                     "remaining": "Write NOTES.md with the QA notes, then run python -m pytest -q.",
                                     "files": ["tests/test_add.py"]})]]
        else:
            state["handoff_brief"] = brief
            script = [[call("write_file", path="NOTES.md", content="notes from qa\n")],
                      [call("run_tests", command="python -m pytest -q")],
                      [call("complete_task", status="done", summary="Added a test for add() and QA notes.",
                            verification="Ran python -m pytest -q (see recorded execution).")]]
        return script[min(step, len(script) - 1)]
    if key == "T-003" and "This is attempt" in brief:
        return [[call("edit_file", path="README.md", old_text="A tiny calculator.\n",
                      new_text="A tiny calculator.\n\nRun tests with `python -m pytest -q`.\n")],
                [call("complete_task", status="done", summary="README now documents how to run the tests.",
                      verification="Read the file back.")]][min(step, 1)]
    if re.fullmatch(r"C\d+-T-001", key) and "negation" in brief:
        # A quick change: one engineer adds the function and its test in the same task.
        script = [[call("read_file", path="calc.py")],
                  [call("edit_file", path="calc.py", old_text="def mul(a, b):", new_text="def neg(a):\n    return -a\n\n\ndef mul(a, b):"),
                   call("write_file", path="tests/test_neg.py", content="from calc import neg\n\n\ndef test_neg():\n    assert neg(3) == -3\n")],
                  [call("run_tests", command="python -m pytest -q")],
                  [call("git_commit", message="Add neg() with a test")],
                  [call("complete_task", status="done", summary="Added neg() and its test.",
                        verification="python -m pytest -q passed (4 tests).", files_changed=["calc.py"])]]
        return script[min(step, len(script) - 1)]
    if re.fullmatch(r"C\d+-T-001", key):
        key = "C2-T-001"  # later full rounds reuse the subtraction script
    script = scripts[key]
    return script[min(step, len(script) - 1)]


def respond(body: dict) -> tuple[str, list[dict]]:
    msgs = body["messages"]
    names = {t["function"]["name"] for t in body.get("tools") or []}
    system, brief = msgs[0]["content"], msgs[1]["content"]
    step = sum(m["role"] == "assistant" for m in msgs)
    if "submit_document" in names:
        if "<change_request>" in brief:
            state.setdefault("change_documents", []).append(system[:40])
            return "", [call("submit_document", title="Change", markdown="# Change\n\n" + LONG,
                             summary="A scripted document for a change request.")]
        if "Project Manager" in system and step == 0:
            # Deliberately call a tool this role must not have: the platform has to deny it.
            return "", [call("write_file", path="hack.txt", content="should be denied")]
        return "", [call("submit_document", title="Document", markdown="# Document\n\n" + LONG,
                         summary="A scripted planning document used by the automated test-suite.")]
    if "submit_change_plan" in names:
        # The Tech Lead sizes a change: small ones are planned on the spot, large ones get the full process.
        if step == 0:
            return "", [call("read_file", path="calc.py")]
        if "<change_request>" not in brief:
            # A new project. One whose brief says "simple" is built directly; the calculator library gets the
            # whole team, which is what the full-pipeline test exercises.
            state["build_sizing_brief"] = brief
            if "simple calculator" in brief:  # the client's words, not the sizing instructions' own
                return "", [call("submit_change_plan", size="small", reason="One module with its tests.",
                                 tasks=[{**task("T-001", "Build the calculator module", "backend_engineer"), "complexity": "M"}])]
            return "", [call("submit_change_plan", size="large", reason="A library with several parts to coordinate.",
                             specialists=["project_manager", "software_architect", "ui_ux_designer", "security_engineer"])]
        state["sizing_brief"] = brief
        if "thoroughly" in brief:
            return "", [call("submit_change_plan", size="large", specialists=["software_architect"],
                             reason="Restructuring the module needs a design first; nothing else is needed.")]
        return "", [call("submit_change_plan", size="small", reason="One function and its test in calc.py.",
                         tasks=[{**task("T-001", "Add negation to the calculator", "backend_engineer"), "complexity": "S"}])]
    if "submit_plan" in names:
        if step == 0:
            return "", [call("read_document", name="architecture")]
        if "<change_request>" in brief:
            state["change_briefs"] = state.get("change_briefs", 0) + 1
            return "", [call("submit_plan", prd_assessment="The change request is clear and testable.",
                             architecture_assessment="The design fits the existing calculator module.",
                             tasks=[task("T-001", "Add subtraction to the calculator", "backend_engineer")])]
        return "", [call("submit_plan", prd_assessment="The PRD is complete and consistent.",
                         architecture_assessment="The architecture covers the PRD.",
                         tasks=[task("T-001", "Build the calculator module", "backend_engineer"),
                                task("T-002", "Add tests for addition", "qa_engineer", ["T-001"]),
                                task("T-003", "Write the README", "devops_engineer", ["T-001"])])]
    if "complete_task" in names:
        key = re.search(r"Your task: (\S+)", brief).group(1)
        return "", implement(key, brief, step)
    if "submit_review" in names:
        key = re.search(r"Review task (\S+)", brief).group(1)
        if step == 0:
            return "Inspecting the branch.", [call("git_diff", against_main=True)]
        state["reviews"][key] += 1
        if key == "T-003" and state["reviews"][key] == 1:
            return "", [call("submit_review", decision="request_changes", checks_run=["git_diff"],
                             summary="The README does not explain how to run the tests.",
                             issues=[{"file": "README.md", "problem": "No test instructions.",
                                      "required_change": "Document the pytest command."}])]
        return "", [call("submit_review", decision="approve", checks_run=["git_diff"],
                         summary="Changes match the task and nothing is broken.")]
    if "submit_bug_tasks" in names:
        if step == 0:
            return "", [call("read_file", path="calc.py")]
        return "", [call("submit_bug_tasks", analysis="add() subtracts its operands, so test_add fails on main.",
                         tasks=[{**task("R1-01", "Fix add() in calc.py", "backend_engineer"), "type": "bugfix"}])]
    if "submit_security_report" in names:
        if step == 0:
            return "", [call("search_files", pattern="password")]
        return "", [call("submit_security_report", summary="No serious issues in this small codebase.",
                         markdown="# Security Report\n\n" + LONG,
                         findings=[{"severity": "low", "title": "No dependency pinning", "file": "devfactory.json",
                                    "description": "pytest is installed unpinned.",
                                    "recommendation": "Pin versions."}])]
    if "submit_delivery" in names:
        if step == 0:
            return "", [call("list_dir", path="")]
        return "", [call("submit_delivery", ready=True, known_issues=[],
                         summary="A small calculator library with tests. " + LONG[:120],
                         run_instructions="Run `python -m pytest -q` from the repository root.")]
    return "Proceed with the simplest interpretation.", []


@app.get("/v1/models")
async def models() -> dict:
    return {"object": "list", "data": [{"id": "scripted-test-model", "object": "model", "owned_by": "tests"}]}


@app.post("/v1/chat/completions")
async def completions(request: Request) -> dict:
    body = await request.json()
    state["requests"] += 1
    text, calls = respond(body)
    message: dict = {"role": "assistant", "content": text or None}
    if calls:
        message["tool_calls"] = calls
    prompt = sum(len(json.dumps(m)) for m in body["messages"]) // 4
    return {"id": f"chatcmpl-{uuid.uuid4().hex[:10]}", "object": "chat.completion", "model": body["model"],
            "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if calls else "stop"}],
            "usage": {"prompt_tokens": prompt, "completion_tokens": 40, "total_tokens": prompt + 40}}
