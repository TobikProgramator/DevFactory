"""Process-level workflow control: start, pause, resume, cancel and crash recovery."""
from __future__ import annotations

import asyncio
import uuid

from sqlalchemy import select, update

from ..agents.runner import STOP_KEY
from ..core.config import get_settings
from ..core.db import session_scope
from ..core.events import emit
from ..core.logging import get_logger
from ..core.redis import get_redis
from ..models import Project, Task, WorkflowExecution
from .engine import release_in_flight, run_workflow
from .state import now

log = get_logger("orchestrator.manager")
LOCK_KEY = "devfactory:wf:lock:{project_id}"
LOCK_TTL = 45
RESUMABLE = ("pending", "paused", "interrupted", "failed")
_running: dict[str, asyncio.Task] = {}


class WorkflowConflict(Exception):
    pass


def is_running(project_id: str) -> bool:
    task = _running.get(project_id)
    return bool(task and not task.done())


async def _guarded(project_id: str, wf_id: uuid.UUID, token: str) -> None:
    """Run the workflow while holding a Redis lock so two processes can never drive one project."""
    redis = get_redis()
    key = LOCK_KEY.format(project_id=project_id)

    async def heartbeat() -> None:
        while True:
            await asyncio.sleep(LOCK_TTL / 3)
            if await redis.get(key) == token:
                await redis.expire(key, LOCK_TTL)

    beat = asyncio.create_task(heartbeat())
    try:
        await run_workflow(project_id, wf_id)
    finally:
        beat.cancel()
        try:
            if await redis.get(key) == token:
                await redis.delete(key)
        except Exception:
            pass
        _running.pop(project_id, None)


async def start(project_id: str) -> WorkflowExecution:
    """Start a new workflow, or resume the project's latest unfinished one from its checkpoint."""
    if is_running(project_id):
        raise WorkflowConflict("A workflow is already running for this project.")
    pid = uuid.UUID(project_id)
    token = uuid.uuid4().hex
    redis = get_redis()
    if not await redis.set(LOCK_KEY.format(project_id=project_id), token, nx=True, ex=LOCK_TTL):
        raise WorkflowConflict("Another process is running this project's workflow.")
    try:
        async with session_scope() as db:
            if await db.get(Project, pid) is None:
                raise WorkflowConflict("Project not found.")
            wf = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == pid)
                                   .order_by(WorkflowExecution.created_at.desc()).limit(1))).scalar_one_or_none()
            if wf is None or wf.status in ("completed", "cancelled"):
                if wf is not None and wf.status == "completed":
                    raise WorkflowConflict("This project's workflow has already completed.")
                # A brand-new build is sized first ("auto": the Tech Lead involves only the agents it needs).
                # Restarting a cancelled build continues with the plan and documents it already has.
                wf = WorkflowExecution(project_id=pid, status="pending", phase="requirements",
                                       state={"mode": "auto"} if wf is None else {})
                db.add(wf)
                await db.flush()
            elif wf.status not in RESUMABLE and wf.status != "running":
                raise WorkflowConflict(f"Workflow is {wf.status} and cannot be started.")
            resuming = wf.status != "pending"
            revived = await _revive_failures(db, wf) if resuming else []
            state = dict(wf.state or {})
            if resuming and (wf.pause_reason or "").startswith("Budget exceeded") and "Round budget" in (wf.pause_reason or ""):
                state["budget_extensions"] = int(state.get("budget_extensions") or 0) + 1
            if state.get("awaiting"):
                # Resuming at an approval gate is the person's approval of it.
                state[f"{state.pop('awaiting')}_approved"] = True
            state["run_started_at"] = now().isoformat()
            wf.state = state
            wf.status, wf.updated_at = "running", now()
            wf_id = wf.id
        if resuming:
            # We hold the lock, so nothing else drives this workflow: whatever it left in flight (a process that
            # died before it could clean up) is abandoned and must be picked up again, not skipped.
            await release_in_flight(pid, "resumed")
    except BaseException:
        await redis.delete(LOCK_KEY.format(project_id=project_id))
        raise
    if revived:
        await emit("tasks_revived", f"Resuming: {len(revived)} failed or blocked task(s) get another go "
                   f"({', '.join(revived[:8])}{'…' if len(revived) > 8 else ''})", project_id=project_id,
                   payload={"tasks": revived})
    _running[project_id] = asyncio.create_task(_guarded(project_id, wf_id, token), name=f"workflow-{project_id}")
    return wf


async def _revive_failures(db, wf: WorkflowExecution) -> list[str]:
    """Resuming means "carry on and fix what went wrong": this round's failed and blocked tasks get a fresh budget,
    with what went wrong as their starting point, and the repair loop gets its rounds back."""
    tasks = (await db.execute(select(Task).where(Task.project_id == wf.project_id,
                                                 Task.created_at >= wf.created_at,
                                                 Task.status.in_(("failed", "blocked"))))).scalars().all()
    for t in tasks:
        if t.error and not t.error.startswith("A task this one depends on"):
            t.review_feedback = (f"An earlier attempt at this task did not succeed:\n{t.error[:3000]}\nWork out why "
                                 "and take a different approach; the work done so far is on this branch.")
        t.status, t.iterations, t.escalations, t.error, t.finished_at = "pending", 0, 0, None, None
    wf.repair_iteration = 0
    return [t.key for t in tasks]


OPEN_TASK_STATES = ("pending", "ready", "in_progress", "in_review", "changes_requested", "waiting", "held",
                    "needs_input", "awaiting_merge")
SUPERSEDED_TASK_STATES = OPEN_TASK_STATES + ("failed", "blocked")


async def start_change(project_id: str, request: str, mode: str = "full") -> WorkflowExecution:
    """Begin a new round of work on a project whose last round is finished: the whole team, on one change.

    Tasks an abandoned earlier round left unfinished are cancelled first, so the new round runs its own plan and
    nothing else.
    """
    if is_running(project_id):
        raise WorkflowConflict("A workflow is already running for this project.")
    pid = uuid.UUID(project_id)
    async with session_scope() as db:
        if await db.get(Project, pid) is None:
            raise WorkflowConflict("Project not found.")
        rounds = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == pid)
                                   .order_by(WorkflowExecution.created_at.desc()))).scalars().all()
        if not rounds:
            raise WorkflowConflict("This project has not been built yet. Start it first.")
        if rounds[0].status not in ("completed", "cancelled"):
            raise WorkflowConflict("The current round of work is not finished. Let it finish, or cancel it, "
                                   "before requesting another change.")
        number = max(int((w.state or {}).get("round") or 1) for w in rounds) + 1
        # The new round plans its own work. Anything an earlier round left unfinished, including what failed or
        # was blocked, is superseded: reviving it later would build the same thing twice.
        await db.execute(update(Task).where(Task.project_id == pid, Task.status.in_(SUPERSEDED_TASK_STATES))
                         .values(status="cancelled", error=f"Superseded by change {number}.", question=None))
        db.add(WorkflowExecution(project_id=pid, status="pending", phase="requirements",
                                 state={"round": number, "request": request, "mode": mode}))
    await emit("change_requested", f"Change {number} requested ({mode}): {request[:300]}", project_id=project_id,
               payload={"round": number, "mode": mode})
    return await start(project_id)


async def request_stop(project_id: str, mode: str) -> bool:
    """Ask a running workflow to stop at the next safe point. mode: 'pause' | 'cancel'."""
    if not is_running(project_id):
        return False
    await get_redis().set(STOP_KEY.format(project_id=project_id), mode, ex=3600)
    await emit(f"workflow_{mode}_requested", f"{mode.capitalize()} requested; agents stop at their next step",
               project_id=project_id)
    return True


async def cancel_idle(project_id: str) -> bool:
    """Cancel a workflow that is not currently running (paused/interrupted/failed)."""
    pid = uuid.UUID(project_id)
    async with session_scope() as db:
        wf = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == pid)
                               .order_by(WorkflowExecution.created_at.desc()).limit(1))).scalar_one_or_none()
        if wf is None or wf.status in ("completed", "cancelled", "running"):
            return False
        wf.status, wf.finished_at = "cancelled", now()
        project = await db.get(Project, pid)
        if project:
            project.status = "cancelled"
    return True


async def recover_on_startup() -> None:
    """After a restart nothing is running: mark stale 'running' workflows interrupted and optionally resume."""
    if await _recover_stale():
        # A lock left by a process that just died lives on for up to LOCK_TTL. Look again once it has had time to
        # expire; a workflow another live process drives keeps its lock alive through the heartbeat.
        task = asyncio.create_task(_recover_later())
        _recovery_tasks.add(task)
        task.add_done_callback(_recovery_tasks.discard)


_recovery_tasks: set[asyncio.Task] = set()


async def _recover_later() -> None:
    await asyncio.sleep(LOCK_TTL + 5)
    try:
        await _recover_stale()
    except Exception as exc:  # noqa: BLE001 - recovery is best effort; never take the app down
        log.warning("late_recovery_failed", error=str(exc))


async def _recover_stale() -> int:
    """Mark 'running' workflows that nothing drives as interrupted. Returns how many still hold a lock."""
    redis = get_redis()
    async with session_scope() as db:
        candidates = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.status == "running"))
                      ).scalars().all()
        candidates = [wf for wf in candidates if not is_running(str(wf.project_id))]
        # A live lock means another process may be driving that workflow right now: it is not stale (yet).
        locked = {wf.id for wf in candidates if await redis.exists(LOCK_KEY.format(project_id=str(wf.project_id)))}
        stale = [wf for wf in candidates if wf.id not in locked]
        ids = [(str(wf.project_id), wf.id) for wf in stale]
        for wf in stale:
            wf.status, wf.pause_reason = "interrupted", "Backend restarted while the workflow was running"
            project = await db.get(Project, wf.project_id)
            if project:
                project.status = "interrupted"
    for project_id, _ in ids:
        await release_in_flight(uuid.UUID(project_id), "backend restarted")
        await get_redis().delete(LOCK_KEY.format(project_id=project_id), STOP_KEY.format(project_id=project_id))
        await emit("workflow_interrupted", "Backend restarted; workflow can be resumed from its last checkpoint",
                   project_id=project_id)
        if get_settings().auto_resume_workflows:
            try:
                await start(project_id)
                log.info("workflow_auto_resumed", project_id=project_id)
            except WorkflowConflict as exc:
                log.warning("auto_resume_failed", project_id=project_id, error=str(exc))
    return len(locked)


async def shutdown() -> None:
    tasks = [t for t in _running.values() if not t.done()]
    for t in tasks:
        t.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
