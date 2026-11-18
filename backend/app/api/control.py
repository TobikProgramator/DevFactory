"""The person's controls over work in progress: steer a task, answer the agents, approve, fix, undo.

Every action here is the person overriding or directing the agents, so every one is audited. Actions that change
`main` (accepting work, reverting a merge) require a confirmation string naming the task.
"""
from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..agents.catalog import ROLES, author_for
from ..agents.runner import INBOX_KEY, TASK_STOP_KEY
from ..core.db import get_db
from ..core.events import emit
from ..core.redis import get_redis
from ..execution.client import RunnerError, get_runner
from ..models import AgentRun, Artifact, MergeReview, Project, Task, TaskDependency, User, WorkflowExecution
from ..orchestrator import manager
from ..providers import pricing
from ..orchestrator.state import main_locks
from ..orchestrator.tasks import WAITING_ON_PERSON, merge_for_person, request_fix
from ..services.readiness import workflow_readiness
from .deps import audit, current_user, get_project

router = APIRouter(tags=["control"])

ACTIVE = ("in_progress", "in_review", "waiting")          # an agent is working on it right now
RESTING = ("pending", "ready", "changes_requested", "failed", "blocked", "held", "needs_input", "dropped",
           "awaiting_merge")


async def _task(db: AsyncSession, task_id: uuid.UUID, user: User) -> tuple[Task, Project]:
    task = await db.get(Task, task_id)
    project = await db.get(Project, task.project_id) if task else None
    if task is None or project is None or (project.owner_id is not None and project.owner_id != user.id
                                           and not user.is_admin):
        raise HTTPException(404, "Task not found")
    return task, project


async def _latest_round(db: AsyncSession, project_id: uuid.UUID) -> WorkflowExecution | None:
    return (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == project_id)
                             .order_by(WorkflowExecution.created_at.desc()).limit(1))).scalar_one_or_none()


async def _require_current_round(db: AsyncSession, task: Task) -> None:
    """Reviving or merging a task from an earlier round would build what the current round already plans."""
    wf = await _latest_round(db, task.project_id)
    if wf is not None and task.created_at < wf.created_at:
        raise HTTPException(409, f"{task.key} belongs to an earlier round of work, which the current round has "
                                 "replaced. To get it done, ask for a fix or request a change instead.")


async def _unblock_chain(db: AsyncSession, task: Task) -> list[str]:
    """Everything blocked behind a task, however far down the chain, waits for it again."""
    found_all: list[Task] = []
    frontier = [task.id]
    while frontier:
        found = (await db.execute(select(Task).join(TaskDependency, TaskDependency.task_id == Task.id)
                                  .where(TaskDependency.depends_on_id.in_(frontier), Task.status == "blocked"))
                 ).scalars().all()
        found = [d for d in found if d not in found_all]
        for d in found:
            d.status, d.error, d.finished_at = "pending", None, None
        found_all += found
        frontier = [d.id for d in found]
    return [d.key for d in found_all]


async def _continue_if_unblocked(db: AsyncSession, project_id: uuid.UUID) -> str:
    """If the workflow stopped only to wait for the person and nothing waits any more, carry on by itself."""
    await db.commit()
    pid = str(project_id)
    wf = await _latest_round(db, project_id)
    if manager.is_running(pid):
        return "The running workflow picks this up within a few seconds."
    if wf is None or wf.status not in ("paused", "interrupted") or not (wf.pause_reason or "").startswith("Waiting for you"):
        return "It runs when the workflow is resumed."
    left = (await db.execute(select(Task.key).where(Task.project_id == project_id,
                                                    Task.status.in_(WAITING_ON_PERSON)))).scalars().all()
    if left:
        return f"The workflow continues once you have dealt with {', '.join(left)}."
    if not (await workflow_readiness(db, project_id))["ready"]:
        return "Resume the workflow when its settings are ready."
    try:
        await manager.start(pid)
    except manager.WorkflowConflict as exc:
        return f"Resume the workflow to continue ({exc})."
    return "Nothing else needed you, so the workflow has continued."


def _with_note(previous: str | None, note: str | None, lead: str) -> str | None:
    if not note:
        return previous
    return f"{lead}\n<note_from_the_person>\n{note}\n</note_from_the_person>" + (f"\n\n{previous}" if previous else "")


# ----------------------------------------------------------------- tasks
class RetryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = Field(None, max_length=4000)


@router.post("/tasks/{task_id}/retry")
async def retry_task(task_id: uuid.UUID, request: Request, body: RetryIn | None = None,
                     db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Give a stopped task another go with a fresh budget, optionally with instructions for the engineer."""
    task, project = await _task(db, task_id, user)
    await _require_current_round(db, task)
    if task.status not in ("failed", "blocked", "held", "dropped", "changes_requested"):
        raise HTTPException(409, f"Only a failed, blocked, held or skipped task can be retried (this one is {task.status}).")
    note = (body.note or "").strip() if body else ""
    if task.status != "held" and task.error and not task.error.startswith("A task this one depends on"):
        task.review_feedback = f"An earlier attempt did not succeed:\n{task.error[:3000]}"
    task.review_feedback = _with_note(task.review_feedback, note, "The person you work for says:")
    task.status, task.iterations, task.escalations, task.error, task.finished_at = "pending", 0, 0, None, None
    unblocked = await _unblock_chain(db, task)
    await audit(db, request, "task.retry", "task", str(task.id), {"key": task.key, "note": bool(note)})
    await emit("task_retried", f"{task.key} retried by you" + (" with a note" if note else ""), project_id=project.id,
               task_id=task.id)
    return {"status": "pending", "unblocked": unblocked, "message": await _continue_if_unblocked(db, project.id)}


class StopIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["hold", "skip"]


@router.post("/tasks/{task_id}/stop")
async def stop_task(task_id: uuid.UUID, body: StopIn, request: Request, db: AsyncSession = Depends(get_db),
                    user: User = Depends(current_user)) -> dict:
    """Hold a task (it waits until you retry it) or skip it (what follows goes ahead without it)."""
    task, project = await _task(db, task_id, user)
    if task.status in ("done", "cancelled") or (body.mode == "hold" and task.status == "held") \
            or (body.mode == "skip" and task.status == "dropped"):
        raise HTTPException(409, f"The task is {task.status}.")
    await audit(db, request, f"task.{body.mode}", "task", str(task.id), {"key": task.key})
    if task.status in ACTIVE or (task.status == "changes_requested" and manager.is_running(str(project.id))):
        # An agent is on it: it stops at its next step and the platform files it where you asked.
        await get_redis().set(TASK_STOP_KEY.format(task_id=task.id), body.mode, ex=6 * 3600)
        return {"status": "stopping", "message": "The agent stops at its next step; its work so far is kept on the branch."}
    if body.mode == "skip":
        task.status, task.finished_at, task.error = "dropped", None, "Skipped by you."
    else:
        task.status = "held"
    await emit("task_dropped" if body.mode == "skip" else "task_held",
               f"{task.key} " + ("skipped by you" if body.mode == "skip" else "put on hold by you"),
               project_id=project.id, task_id=task.id)
    return {"status": task.status, "message": await _continue_if_unblocked(db, project.id)}


class TaskEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(None, min_length=5, max_length=240)
    description: str | None = Field(None, min_length=20, max_length=20_000)
    acceptance_criteria: list[str] | None = Field(None, min_length=1, max_length=40)


@router.put("/tasks/{task_id}")
async def edit_task(task_id: uuid.UUID, body: TaskEdit, request: Request, db: AsyncSession = Depends(get_db),
                    user: User = Depends(current_user)) -> dict:
    task, project = await _task(db, task_id, user)
    if task.status in ACTIVE:
        raise HTTPException(409, "An agent is working on this task. Put it on hold first, then edit it.")
    if task.status in ("done", "cancelled"):
        raise HTTPException(409, f"The task is {task.status}; request a change instead.")
    changed = body.model_dump(exclude_none=True)
    if "acceptance_criteria" in changed:
        changed["acceptance_criteria"] = [c.strip() for c in changed["acceptance_criteria"] if c.strip()]
        if not changed["acceptance_criteria"]:
            raise HTTPException(422, "Give at least one acceptance criterion.")
    for k, v in changed.items():
        setattr(task, k, v)
    await audit(db, request, "task.edit", "task", str(task.id), {"key": task.key, "fields": sorted(changed)})
    await emit("task_edited", f"{task.key} edited by you ({', '.join(sorted(changed))})", project_id=project.id,
               task_id=task.id)
    return {"ok": True}


class AnswerIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: str = Field(min_length=1, max_length=8000)


@router.post("/tasks/{task_id}/answer")
async def answer_task(task_id: uuid.UUID, body: AnswerIn, request: Request, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> dict:
    task, project = await _task(db, task_id, user)
    if task.status != "needs_input":
        raise HTTPException(409, "This task is not waiting for an answer.")
    task.review_feedback = (f"The Tech Lead asked the person you work for:\n{task.question}\n\nTheir answer:\n"
                            f"{body.answer.strip()}\n\nContinue the task accordingly.")
    task.status, task.error, task.question, task.finished_at = "pending", None, None, None
    await audit(db, request, "task.answer", "task", str(task.id), {"key": task.key})
    await emit("question_answered", f"You answered the question on {task.key}", project_id=project.id, task_id=task.id)
    return {"status": "pending", "message": await _continue_if_unblocked(db, project.id)}


class MergeDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    approve: bool
    note: str | None = Field(None, max_length=4000)


@router.post("/tasks/{task_id}/merge")
async def decide_merge(task_id: uuid.UUID, body: MergeDecision, request: Request, db: AsyncSession = Depends(get_db),
                       user: User = Depends(current_user)) -> dict:
    """Your decision on reviewed work that waits for your approval before it reaches main."""
    task, project = await _task(db, task_id, user)
    if task.status != "awaiting_merge":
        raise HTTPException(409, "This task is not waiting for your merge approval.")
    await audit(db, request, "task.merge_approve" if body.approve else "task.merge_reject", "task", str(task.id),
                {"key": task.key})
    if not body.approve:
        if not (body.note or "").strip():
            raise HTTPException(422, "Say what should change, so the engineer can act on it.")
        task.review_feedback = _with_note(None, body.note.strip(), "The person you work for reviewed your branch and "
                                          "did not accept it yet. Address this, re-verify, and submit again:")
        task.status = "pending"
        await emit("review_changes_requested", f"You sent {task.key} back: {body.note.strip()[:200]}",
                   project_id=project.id, task_id=task.id)
        return {"merged": False, "message": await _continue_if_unblocked(db, project.id)}
    await db.commit()
    merged = await merge_for_person(str(project.id), task.id, "approved after the Tech Lead's review")
    if not merged["merged"]:
        return {"merged": False, "message": "It could not be merged because main changed; it went back to its engineer "
                                            "to resolve. " + await _continue_if_unblocked(db, project.id)}
    return {"merged": True, "sha": merged.get("sha"), "message": await _continue_if_unblocked(db, project.id)}


class Confirmed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: str = ""


@router.post("/tasks/{task_id}/accept")
async def accept_task(task_id: uuid.UUID, body: Confirmed, request: Request, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> dict:
    """Merge a task's branch as it is, overruling the Tech Lead (for work you are happy with)."""
    task, project = await _task(db, task_id, user)
    if task.status not in ("failed", "blocked", "held", "changes_requested", "needs_input", "dropped"):
        raise HTTPException(409, f"Only stopped work can be accepted as it is (this task is {task.status}).")
    if not task.branch:
        raise HTTPException(409, "This task has no work to accept yet.")
    await _require_current_round(db, task)
    if body.confirm != f"accept {task.key}":
        raise HTTPException(428, f"Confirm by sending confirm='accept {task.key}'.")
    if manager.is_running(str(project.id)) and task.status == "changes_requested":
        raise HTTPException(409, "An agent may be working on it. Put it on hold first.")
    try:
        diff = await get_runner().git(str(project.id), "diff", base="main", head=task.branch, stat_only=True)
    except RunnerError as exc:
        raise HTTPException(409, f"The task's branch could not be read: {exc.detail}")
    if not diff.get("files"):
        raise HTTPException(409, "The task's branch has no changes compared with main.")
    await audit(db, request, "task.accept", "task", str(task.id), {"key": task.key, "from": task.status})
    await db.commit()
    merged = await merge_for_person(str(project.id), task.id, f"accepted as it was while {task.status}")
    if not merged["merged"]:
        raise HTTPException(409, "It conflicts with main, so it went back to its engineer to resolve.")
    unblocked = await _unblock_chain(db, task)
    return {"merged": True, "sha": merged.get("sha"), "unblocked": unblocked,
            "message": await _continue_if_unblocked(db, project.id)}


@router.post("/tasks/{task_id}/revert")
async def revert_task(task_id: uuid.UUID, body: Confirmed, request: Request, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> dict:
    """Undo a task's merge on main with a new commit. History is never rewritten."""
    task, project = await _task(db, task_id, user)
    mr = (await db.execute(select(MergeReview).where(MergeReview.task_id == task.id, MergeReview.status == "merged")
                           .order_by(MergeReview.created_at.desc()).limit(1))).scalar_one_or_none()
    if task.status != "done" or mr is None or not mr.merge_sha:
        raise HTTPException(409, "Only a task that was merged into main can be reverted.")
    if body.confirm != f"revert {task.key}":
        raise HTTPException(428, f"Confirm by sending confirm='revert {task.key}'.")
    if manager.is_running(str(project.id)):
        raise HTTPException(409, "Pause the workflow first, so nothing merges while main is being changed.")
    name, email = author_for("tech_lead")
    async with main_locks[str(project.id)]:
        try:
            res = await get_runner().git(str(project.id), "revert", sha=mr.merge_sha, author_name=name, author_email=email,
                                         message=f"Revert {task.key}: {task.title} (requested by the person)")
        except RunnerError as exc:
            raise HTTPException(409, f"The merge could not be reverted: {exc.detail}")
    mr.status = "reverted"
    task.status, task.error = "dropped", "Reverted by you: its merge was undone on main."
    await audit(db, request, "task.revert", "task", str(task.id), {"key": task.key, "sha": mr.merge_sha})
    await emit("merge_reverted", f"{task.key} reverted on main by you ({res['sha'][:9]})", project_id=project.id,
               task_id=task.id, payload={"sha": res["sha"]})
    return {"reverted": True, "sha": res["sha"]}


# --------------------------------------------------------------- agents
class MessageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=4000)


@router.post("/agent-runs/{run_id}/message")
async def message_agent(run_id: uuid.UUID, body: MessageIn, request: Request, db: AsyncSession = Depends(get_db),
                        user: User = Depends(current_user)) -> dict:
    """Say something to an agent while it works; it reads it before its next step."""
    run = await db.get(AgentRun, run_id)
    if run is None:
        raise HTTPException(404, "Run not found")
    await get_project(run.project_id, db, user)
    if run.status != "running":
        raise HTTPException(409, "This agent has finished; leave a note on its task instead (Retry with a note).")
    key = INBOX_KEY.format(run_id=run.id)
    await get_redis().rpush(key, body.text.strip())
    await get_redis().expire(key, 6 * 3600)
    await audit(db, request, "agent.message", "agent_run", str(run.id), {"role": run.agent_role})
    await emit("agent_messaged", f"You messaged the {ROLES[run.agent_role].name}: {body.text.strip()[:200]}",
               project_id=run.project_id, agent_role=run.agent_role, task_id=run.task_id)
    return {"queued": True}


# ------------------------------------------------------------------ fixes
class FixIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    problem: str = Field(min_length=5, max_length=8000)
    source: str | None = Field(None, max_length=6000)


@router.post("/projects/{project_id}/fix", status_code=202)
async def fix_problem(body: FixIn, request: Request, project: Project = Depends(get_project),
                      db: AsyncSession = Depends(get_db)) -> dict:
    """Get one specific problem fixed: a failing check, a known issue, anything you noticed."""
    pid = str(project.id)
    if not (await workflow_readiness(db, project.id))["ready"]:
        raise HTTPException(409, "The agents cannot run yet; fix the project's settings first.")
    wf = await _latest_round(db, project.id)
    await audit(db, request, "project.fix", "project", pid, {"length": len(body.problem)})
    await db.commit()
    if wf is None:
        raise HTTPException(409, "Build the project first.")
    if wf.status in ("completed", "cancelled"):
        # The round is over: a fix is a small change round of its own, sized (and kept small) by the Tech Lead.
        request_text = f"Fix this problem: {body.problem}" + (f"\n\nWhere it showed up: {body.source}" if body.source else "")
        try:
            await manager.start_change(pid, request_text, mode="auto")
        except manager.WorkflowConflict as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"queued": True, "message": "A fix round has started; the Tech Lead keeps it as small as the problem."}
    await request_fix(pid, wf.id, body.problem, body.source)
    await emit("fix_requested", f"You asked for a fix: {body.problem[:200]}", project_id=project.id)
    if manager.is_running(pid):
        return {"queued": True, "message": "The Tech Lead turns it into a repair task within a few seconds."}
    try:
        await manager.start(pid)
    except manager.WorkflowConflict as exc:
        return {"queued": True, "message": f"Queued; it is picked up when the workflow resumes ({exc})."}
    return {"queued": True, "message": "Queued, and the workflow has resumed to work on it."}


# -------------------------------------------------------------- attention
PLAIN = [
    ("Turn limit", "It ran out of steps before it finished."),
    ("A task this one depends on", "Something it builds on did not complete."),
    ("could not be merged", "Its work conflicted with changes that reached main first."),
    ("Conflict markers", "Merge conflicts were left unresolved."),
    ("provider", "The model provider could not be reached."),
]


def _plain(error: str | None) -> str:
    if not error:
        return "It did not complete."
    for needle, text in PLAIN:
        if needle.lower() in error.lower():
            return f"{text} ({error[:300]})"
    return error[:600]


async def attention_items(db: AsyncSession, project: Project) -> list[dict]:
    """Everything that needs the person on one project, each with what happened, what was tried and what to do."""
    items: list[dict] = []
    wf = await _latest_round(db, project.id)
    since = wf.created_at if wf else None
    q = select(Task).where(Task.project_id == project.id,
                           Task.status.in_(("failed", "blocked", "held", "needs_input", "awaiting_merge", "dropped")))
    if since is not None:
        q = q.where(Task.created_at >= since)
    tasks = (await db.execute(q.order_by(Task.position))).scalars().all()
    reviews: dict[uuid.UUID, int] = {}
    for tid, decision in (await db.execute(select(MergeReview.task_id, MergeReview.decision)
                                           .where(MergeReview.project_id == project.id))).all():
        if decision == "changes_requested":
            reviews[tid] = reviews.get(tid, 0) + 1
    order = {"needs_input": 0, "awaiting_merge": 1, "failed": 2, "blocked": 3, "held": 4, "dropped": 5}
    for t in sorted(tasks, key=lambda t: (order[t.status], t.position)):
        who = ROLES[t.agent_role].name if t.agent_role in ROLES else t.agent_role
        tried = []
        if t.iterations:
            tried.append(f"{who} made {t.iterations} attempt{'s' if t.iterations != 1 else ''}")
        if reviews.get(t.id):
            tried.append(f"the Tech Lead sent it back {reviews[t.id]} time{'s' if reviews[t.id] != 1 else ''}")
        if t.escalations:
            tried.append(f"the Tech Lead stepped in {t.escalations} time{'s' if t.escalations != 1 else ''} to unblock it")
        base = {"kind": "task", "task_id": str(t.id), "task_key": t.key, "status": t.status, "title": f"{t.key} {t.title}",
                "role": t.agent_role, "tried": tried, "has_branch": bool(t.branch)}
        if t.status == "needs_input":
            items.append({**base, "severity": "action", "headline": "Needs your decision",
                          "explanation": t.error or "", "question": t.question, "actions": ["answer", "skip", "edit"]})
        elif t.status == "awaiting_merge":
            items.append({**base, "severity": "action", "headline": "Waiting for your OK to merge",
                          "explanation": "The Tech Lead approved this work. Approve to merge it into main, or send it "
                                         "back with what should change.", "actions": ["approve_merge", "reject_merge"]})
        elif t.status == "failed":
            items.append({**base, "severity": "action", "headline": "Failed",
                          "explanation": _plain(t.error), "actions": ["retry", "edit", "skip", "accept"]})
        elif t.status == "blocked":
            dep = (t.error or "").startswith("A task this one depends on")
            items.append({**base, "severity": "action" if not dep else "info", "headline": "Blocked",
                          "explanation": _plain(t.error) + (" Retry or skip the task it waits for." if dep else ""),
                          "actions": ["retry", "edit", "skip"] + ([] if dep else ["accept"])})
        elif t.status == "held":
            items.append({**base, "severity": "action", "headline": "On hold",
                          "explanation": "You put this on hold. It waits until you retry it, and so does anything "
                                         "that builds on it.", "actions": ["retry", "edit", "skip", "accept"]})
        else:
            items.append({**base, "severity": "info", "headline": "Not done",
                          "explanation": _plain(t.error), "actions": ["retry"]})
    if wf is not None:
        state = wf.state or {}
        if state.get("awaiting") and wf.status == "paused":
            items.insert(0, {"kind": "approval", "severity": "action", "gate": state["awaiting"],
                             "title": "Plan approval" if state["awaiting"] == "plan" else "Delivery approval",
                             "headline": "Waiting for your approval", "explanation": wf.pause_reason or "",
                             "tried": [], "actions": ["approve_gate"]})
        elif wf.status in ("paused", "failed", "interrupted") and not (wf.pause_reason or "").startswith("Waiting for you"):
            items.insert(0, {"kind": "workflow", "severity": "action", "status": wf.status,
                             "title": f"Workflow {wf.status}", "headline": f"The workflow is {wf.status}",
                             "explanation": _plain(wf.error or wf.pause_reason),
                             "tried": [f"{wf.repair_iteration} repair round(s)"] if wf.repair_iteration else [],
                             "actions": ["resume"]})
        if wf.status != "running" and state.get("verification_passed") is False and state.get("last_verification"):
            items.append({"kind": "verification", "severity": "action", "title": "Verification of main is failing",
                          "headline": "Checks fail on main",
                          "explanation": "The platform's own run of the project's setup, tests and build on main did "
                                         "not pass.", "detail": str(state["last_verification"])[:4000],
                          "tried": [f"{wf.repair_iteration} repair round(s)"] if wf.repair_iteration else [],
                          "actions": ["fix"]})
        if wf.status == "completed":
            summary = (await db.execute(select(Artifact).where(Artifact.project_id == project.id,
                                                               Artifact.kind == "delivery_summary")
                                        .order_by(Artifact.version.desc()).limit(1))).scalar_one_or_none()
            data = (summary.data or {}) if summary else {}
            for issue in (data.get("known_issues") or [])[:20]:
                items.append({"kind": "issue", "severity": "info", "title": "Known issue",
                              "headline": "Open after delivery", "explanation": str(issue)[:800], "tried": [],
                              "actions": ["fix"]})
    recent = (await db.execute(select(AgentRun.model).where(AgentRun.project_id == project.id, AgentRun.model.is_not(None))
                               .order_by(AgentRun.created_at.desc()).limit(200))).scalars().all()
    unpriced = sorted({m for m in recent if pricing.lookup(m) is None})
    if unpriced:
        items.append({"kind": "pricing", "severity": "info", "title": f"No price set for {', '.join(unpriced)}",
                      "headline": "Costs unknown",
                      "explanation": "Without a price, every cost shows as unknown and dollar budgets cannot stop "
                                     "anything; only token budgets apply. Enter the model's price per million tokens "
                                     "under Settings → AI & models → Pricing.",
                      "tried": [], "actions": ["pricing"], "models": unpriced})
    for i, it in enumerate(items):
        it["id"] = f"{it['kind']}:{it.get('task_id') or it.get('gate') or i}"
    return items


@router.get("/projects/{project_id}/attention")
async def project_attention(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db)) -> list[dict]:
    return await attention_items(db, project)


@router.get("/attention")
async def all_attention(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> list[dict]:
    """Everything across your projects that needs you, newest projects first."""
    q = select(Project).order_by(Project.updated_at.desc().nulls_last())
    if not user.is_admin:
        q = q.where((Project.owner_id == user.id) | (Project.owner_id.is_(None)))
    out = []
    for p in (await db.execute(q)).scalars().all():
        for it in await attention_items(db, p):
            out.append({**it, "project_id": str(p.id), "project_name": p.name})
    return out
