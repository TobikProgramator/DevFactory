"""Structured outputs. Each agent run ends by calling one result tool whose arguments are
validated here; invalid submissions are returned to the model as tool errors so it can correct them."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from ..providers.base import ToolSpec
from .catalog import BUILDER_ROLES

_TYPES = {"string": str, "integer": int, "boolean": bool, "number": (int, float), "array": list, "object": dict}


def validate_schema(schema: dict[str, Any], value: Any, path: str = "") -> str | None:
    """Minimal JSON-Schema subset: type, enum, required, properties, items, minLength, minItems."""
    where = path or "arguments"
    typ = schema.get("type")
    if typ:
        want = _TYPES[typ]
        if not isinstance(value, want) or (typ in ("integer", "number") and isinstance(value, bool)):
            return f"{where} must be of type {typ}"
    if "enum" in schema and value not in schema["enum"]:
        return f"{where} must be one of {schema['enum']}"
    if typ == "string" and len(value.strip()) < schema.get("minLength", 0):
        return f"{where} is too short (minimum {schema['minLength']} characters)"
    if typ == "array":
        if len(value) < schema.get("minItems", 0):
            return f"{where} needs at least {schema['minItems']} item(s)"
        for i, item in enumerate(value):
            if "items" in schema and (err := validate_schema(schema["items"], item, f"{where}[{i}]")):
                return err
    if typ == "object":
        for req in schema.get("required", []):
            if req not in value or value[req] is None:
                return f"{where}.{req} is required"
        for k, v in value.items():
            sub = schema.get("properties", {}).get(k)
            if sub is not None and v is not None and (err := validate_schema(sub, v, f"{where}.{k}")):
                return err
    return None


@dataclass
class ResultTool:
    spec: ToolSpec
    extra_check: Callable[[dict[str, Any]], str | None] | None = None

    @property
    def name(self) -> str:
        return self.spec.name

    def validate(self, args: dict[str, Any]) -> str | None:
        return validate_schema(self.spec.input_schema, args) or (self.extra_check(args) if self.extra_check else None)


def _obj(props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required}


STR = {"type": "string"}
STR_LIST = {"type": "array", "items": STR}

TASK_ITEM = _obj({
    "key": {"type": "string", "description": "Unique id such as T-001."},
    "title": {"type": "string", "minLength": 5},
    "description": {"type": "string", "minLength": 40,
                    "description": "What to build, which files/modules, which contracts to honour. Self-contained."},
    "agent_role": {"type": "string", "enum": BUILDER_ROLES},
    "type": {"type": "string", "enum": ["feature", "infra", "qa", "docs", "bugfix", "security"]},
    "depends_on": {"type": "array", "items": STR, "description": "Keys of tasks that must be merged first."},
    "acceptance_criteria": {"type": "array", "items": STR, "minItems": 1},
    "complexity": {"type": "string", "enum": ["S", "M", "L"]},
    "relevant_files": STR_LIST,
}, ["key", "title", "description", "agent_role", "acceptance_criteria", "complexity"])


def check_task_graph(tasks: list[dict[str, Any]], existing_keys: set[str] | None = None) -> str | None:
    keys = [t["key"] for t in tasks]
    if len(set(keys)) != len(keys):
        return "task keys must be unique"
    known = set(keys) | (existing_keys or set())
    clash = set(keys) & (existing_keys or set())
    if clash:
        return f"task keys already exist: {sorted(clash)}"
    graph = {t["key"]: list(t.get("depends_on") or []) for t in tasks}
    for key, deps in graph.items():
        for d in deps:
            if d not in known:
                return f"task {key} depends on unknown task {d}"
            if d == key:
                return f"task {key} depends on itself"
    state: dict[str, int] = {}

    def visit(node: str) -> bool:
        if state.get(node) == 1:
            return True
        if state.get(node) == 2 or node not in graph:
            return False
        state[node] = 1
        if any(visit(d) for d in graph[node]):
            return True
        state[node] = 2
        return False

    for key in graph:
        if visit(key):
            return f"dependency cycle detected involving task {key}"
    return None


DOCUMENT = ResultTool(ToolSpec(
    "submit_document", "Submit the finished document. Call once, with the complete Markdown.",
    _obj({"title": STR, "markdown": {"type": "string", "minLength": 600,
                                     "description": "The full document in Markdown."},
          "summary": {"type": "string", "minLength": 20, "description": "Three-sentence summary for the team."}},
         ["title", "markdown", "summary"])))

PLAN = ResultTool(ToolSpec(
    "submit_plan",
    "Submit your review of the PRD and architecture together with the implementation plan as a task graph.",
    _obj({"prd_assessment": {"type": "string", "minLength": 20},
          "architecture_assessment": {"type": "string", "minLength": 20},
          "architecture_revision": {"type": "string",
                                    "description": "Only if the architecture has a defect that must be fixed "
                                                   "before work can start: the precise change required. "
                                                   "Otherwise omit."},
          "tasks": {"type": "array", "items": TASK_ITEM, "minItems": 1}},
         ["prd_assessment", "architecture_assessment", "tasks"])),
    extra_check=lambda a: check_task_graph(a["tasks"]))

# Specialists outside the build team. For a change, each is brought in only if the change needs them.
CHANGE_SPECIALISTS = {
    "project_manager": "writes the requirements, when the request is unclear or has many parts to pin down",
    "software_architect": "designs the change, when it alters the data model, an API contract or the structure",
    "ui_ux_designer": "specifies the interface, when the change adds or reshapes screens or interactions",
    "security_engineer": "reviews the result, when the change touches authentication, permissions, secrets, "
                         "user input handling or other security-sensitive code",
}


def _check_change_plan(a: dict[str, Any]) -> str | None:
    if a["size"] == "large":
        return None
    if not a.get("tasks"):
        return "a small change needs its tasks: plan it now"
    return check_task_graph(a["tasks"])


CHANGE_PLAN = ResultTool(ToolSpec(
    "submit_change_plan",
    "Submit your decision on how big this change is and, if it is small, the plan for it.",
    _obj({"size": {"type": "string", "enum": ["small", "large"],
                   "description": "small: you can plan it now. large: it needs the full process first."},
          "reason": {"type": "string", "minLength": 15, "description": "Why, in a sentence or two."},
          "specialists": {"type": "array", "uniqueItems": True,
                          "items": {"type": "string", "enum": list(CHANGE_SPECIALISTS)},
                          "description": "When size is large: only the specialists this change really needs "
                                         "before it can be planned or delivered. May be empty."},
          "tasks": {"type": "array", "items": TASK_ITEM,
                    "description": "Required when size is small. Omit when size is large."}},
         ["size", "reason"])),
    extra_check=_check_change_plan)

def _check_complete(a: dict[str, Any]) -> str | None:
    if a["status"] == "blocked" and not (a.get("blocker") or "").strip():
        return "blocker is required when status is 'blocked'"
    if a["status"] == "continue":
        h = a.get("handoff") or {}
        if not (h.get("done") or "").strip() or not (h.get("remaining") or "").strip():
            return "handoff.done and handoff.remaining are required when status is 'continue'"
    return None


COMPLETE_TASK = ResultTool(ToolSpec(
    "complete_task", "Report the outcome of your task: done, blocked, or continue (hand the rest to a fresh stretch).",
    _obj({"status": {"type": "string", "enum": ["done", "blocked", "continue"],
                     "description": "continue: the task is not finished and you are handing over to a fresh stretch "
                                    "of work on the same branch, which starts from the brief and your hand-off only."},
          "summary": {"type": "string", "minLength": 20, "description": "What you built or changed, and why."},
          "verification": {"type": "string", "minLength": 10,
                           "description": "Exactly which commands/tests/browser checks you ran and their results."},
          "files_changed": STR_LIST,
          "blocker": {"type": "string", "description": "Required when status is 'blocked'."},
          "handoff": _obj({"done": {"type": "string", "description": "What is finished and working (committed)."},
                           "remaining": {"type": "string", "description": "Exactly what is left, in order, with the "
                                                                          "next concrete step first."},
                           "files": {"type": "array", "items": STR, "maxItems": 8,
                                     "description": "The files the next stretch needs open first."},
                           "notes": {"type": "string", "description": "Anything learned that saves time: commands "
                                                                      "that work, pitfalls, decisions made."}},
                          ["done", "remaining"])},
         ["status", "summary", "verification"])),
    extra_check=_check_complete)


def unblock_tool(can_ask: bool) -> ResultTool:
    decisions = ["retry", "drop"] + (["ask"] if can_ask else [])
    props = {
        "decision": {"type": "string", "enum": decisions,
                     "description": "retry: the task can be done, with the guidance (and any revised scope) below. "
                                    "drop: it cannot or need not be done; the tasks after it go ahead without it."
                                    + (" ask: only the person you work for can decide (a product choice, a "
                                       "credential, an external account); the task waits for their answer."
                                       if can_ask else "")},
        "diagnosis": {"type": "string", "minLength": 30,
                      "description": "What actually went wrong, as you found it, not as the engineer reported it."},
        "guidance": {"type": "string", "description": "Required for retry: exactly what the engineer should do "
                                                       "differently, with commands or files where useful."},
        "description": {"type": "string", "minLength": 40,
                        "description": "Optional: a revised task description, when the scope must change."},
        "acceptance_criteria": {"type": "array", "items": STR, "minItems": 1,
                                "description": "Optional: revised acceptance criteria, e.g. without a criterion "
                                               "the sandbox makes impossible."}}
    if can_ask:
        props["question"] = {"type": "string", "description": "Required for ask: one clear question, with the "
                                                               "options you see and what you would recommend."}

    def check(a: dict[str, Any]) -> str | None:
        if a["decision"] == "retry" and not (a.get("guidance") or "").strip():
            return "guidance is required when the decision is 'retry'"
        if a["decision"] == "ask" and not (a.get("question") or "").strip():
            return "question is required when the decision is 'ask'"
        return None
    return ResultTool(ToolSpec("submit_unblock", "Decide how a stuck task continues.",
                               _obj(props, ["decision", "diagnosis"])), extra_check=check)


UNBLOCK = unblock_tool(False)

REVIEW = ResultTool(ToolSpec(
    "submit_review", "Submit your review decision for this task branch.",
    _obj({"decision": {"type": "string", "enum": ["approve", "request_changes"]},
          "summary": {"type": "string", "minLength": 20},
          "checks_run": {"type": "array", "items": STR,
                         "description": "Commands and inspections you actually performed."},
          "issues": {"type": "array", "items": _obj(
              {"file": STR, "problem": STR, "required_change": STR}, ["problem", "required_change"])}},
         ["decision", "summary", "checks_run"])),
    extra_check=lambda a: "request_changes needs at least one issue"
    if a["decision"] == "request_changes" and not a.get("issues") else None)


def bug_tasks_tool(existing_keys: set[str]) -> ResultTool:
    return ResultTool(ToolSpec(
        "submit_bug_tasks",
        "Submit your root-cause analysis and the repair tasks that will fix the failures.",
        _obj({"analysis": {"type": "string", "minLength": 30},
              "tasks": {"type": "array", "items": TASK_ITEM, "minItems": 1}}, ["analysis", "tasks"])),
        extra_check=lambda a: check_task_graph(a["tasks"], existing_keys))


SECURITY_REPORT = ResultTool(ToolSpec(
    "submit_security_report", "Submit the security review.",
    _obj({"summary": {"type": "string", "minLength": 30},
          "markdown": {"type": "string", "minLength": 300, "description": "Full report in Markdown."},
          "findings": {"type": "array", "items": _obj(
              {"severity": {"type": "string", "enum": ["critical", "high", "medium", "low", "info"]},
               "title": STR, "file": STR, "description": STR, "recommendation": STR,
               "fix_role": {"type": "string", "enum": BUILDER_ROLES}},
              ["severity", "title", "description", "recommendation"])}},
         ["summary", "markdown", "findings"])))

DELIVERY = ResultTool(ToolSpec(
    "submit_delivery", "Submit the final delivery decision for the project.",
    _obj({"ready": {"type": "boolean", "description": "True only if the project is genuinely ready to hand over."},
          "summary": {"type": "string", "minLength": 80, "description": "What was built, in Markdown."},
          "run_instructions": {"type": "string", "minLength": 20},
          "known_issues": STR_LIST},
         ["ready", "summary", "run_instructions", "known_issues"])))
