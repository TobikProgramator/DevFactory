"""The person's controls: steering tasks, answering, approving, fixing, budgets and the attention inbox."""
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.api import control
from app.core.db import session_scope
from app.core.redis import get_redis
from app.models import (Agent, AgentRun, ApiUsage, Project, ProjectConfig, Task, TaskDependency, WorkflowExecution)
from app.orchestrator import manager
from app.orchestrator import tasks as orch
from app.agents import runner as agent_runner
from app.services.budget import BudgetExceeded, check_round_budget

from .test_api import _anon, google_sign_in

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def client():
    async with _anon() as c:
        await google_sign_in(c)
        c.headers["x-csrf-token"] = (await c.get("/api/auth/status")).json()["csrf_token"]
        yield c


async def _project(wf_status="running", **cfg):
    async with session_scope() as db:
        p = Project(name="Control", slug=f"control-{uuid.uuid4().hex[:8]}", description="d")
        db.add(p)
        await db.flush()
        db.add(ProjectConfig(project_id=p.id, services=[], **cfg))
        wf = WorkflowExecution(project_id=p.id, status=wf_status, phase="implementation", state={})
        db.add(wf)
        await db.flush()
        return p.id, wf.id


async def _task(pid, key, status, deps=(), **kw):
    async with session_scope() as db:
        t = Task(project_id=pid, key=key, title=f"{key} work", description="Build the thing properly.",
                 agent_role="frontend_engineer", status=status, iterations=kw.pop("iterations", 2),
                 acceptance_criteria=["it works"], relevant_files=[], **kw)
        db.add(t)
        await db.flush()
        for d in deps:
            db.add(TaskDependency(task_id=t.id, depends_on_id=d))
        return t.id


async def _get(task_id):
    async with session_scope() as db:
        return await db.get(Task, task_id)


@pytest.fixture
def no_start(monkeypatch):
    started = []

    async def fake_start(pid):
        started.append(pid)
    monkeypatch.setattr(manager, "start", fake_start)
    return started


async def test_retry_with_a_note_gives_the_engineer_instructions_and_frees_the_chain(client, no_start):
    pid, _ = await _project()
    a = await _task(pid, "T-001", "failed", error="Gave up after 3 attempts. Last feedback: chart is empty")
    b = await _task(pid, "T-002", "blocked", deps=[a], error="A task this one depends on did not complete.")
    r = await client.post(f"/api/tasks/{a}/retry", json={"note": "Use the existing chart library."})
    assert r.status_code == 200 and r.json()["unblocked"] == ["T-002"], r.text
    t = await _get(a)
    assert (t.status, t.iterations) == ("pending", 0)
    assert "Use the existing chart library." in t.review_feedback and "chart is empty" in t.review_feedback
    assert (await _get(b)).status == "pending"
    assert (await client.post(f"/api/tasks/{a}/retry", json={})).status_code == 409  # already pending


async def test_holding_and_skipping(client, no_start):
    pid, _ = await _project()
    a = await _task(pid, "T-001", "pending")
    b = await _task(pid, "T-002", "in_progress")
    assert (await client.post(f"/api/tasks/{a}/stop", json={"mode": "hold"})).json()["status"] == "held"
    assert (await client.post(f"/api/tasks/{a}/stop", json={"mode": "skip"})).json()["status"] == "dropped"
    assert (await _get(a)).error == "Skipped by you."
    # An agent is working on it: it is asked to stop at its next step.
    r = await client.post(f"/api/tasks/{b}/stop", json={"mode": "hold"})
    assert r.json()["status"] == "stopping"
    assert await get_redis().get(agent_runner.TASK_STOP_KEY.format(task_id=b)) == "hold"
    assert await orch.stopped_by_person(str(pid), b) is True
    assert (await _get(b)).status == "held" and await get_redis().get(agent_runner.TASK_STOP_KEY.format(task_id=b)) is None


async def test_editing_a_task_is_refused_while_an_agent_works_on_it(client):
    pid, _ = await _project()
    busy = await _task(pid, "T-001", "in_progress")
    idle = await _task(pid, "T-002", "failed")
    edit = {"description": "Show monthly totals as a bar chart, not a table.", "acceptance_criteria": ["bar chart", " "]}
    assert (await client.put(f"/api/tasks/{busy}", json=edit)).status_code == 409
    assert (await client.put(f"/api/tasks/{idle}", json=edit)).status_code == 200
    t = await _get(idle)
    assert t.description.startswith("Show monthly") and t.acceptance_criteria == ["bar chart"]


async def test_answering_a_question_sends_the_task_back_to_work_and_continues_the_workflow(client, no_start, monkeypatch):
    async def ready(*_):
        return {"ready": True, "problems": []}
    monkeypatch.setattr(control, "workflow_readiness", ready)
    pid, wf_id = await _project(wf_status="paused")
    async with session_scope() as db:
        (await db.get(WorkflowExecution, wf_id)).pause_reason = "Waiting for you: T-001 has a question for you"
    q = await _task(pid, "T-001", "needs_input", question="Use real bank data or sample data?")
    r = await client.post(f"/api/tasks/{q}/answer", json={"answer": "Sample data for now."})
    assert r.status_code == 200 and "continued" in r.json()["message"]
    t = await _get(q)
    assert t.status == "pending" and t.question is None
    assert "Use real bank data" in t.review_feedback and "Sample data for now." in t.review_feedback
    assert no_start == [str(pid)]


async def test_merge_approval_and_sending_work_back(client, no_start, monkeypatch):
    merged = []

    async def fake_merge(project_id, task_id, how):
        merged.append(task_id)
        return {"merged": True, "sha": "a" * 40}
    monkeypatch.setattr(control, "merge_for_person", fake_merge)
    pid, _ = await _project()
    a = await _task(pid, "T-001", "awaiting_merge")
    b = await _task(pid, "T-002", "awaiting_merge")
    assert (await client.post(f"/api/tasks/{a}/merge", json={"approve": False})).status_code == 422  # say why
    r = await client.post(f"/api/tasks/{a}/merge", json={"approve": False, "note": "Totals must include pending."})
    assert r.json()["merged"] is False and (await _get(a)).status == "pending"
    assert "Totals must include pending." in (await _get(a)).review_feedback
    assert (await client.post(f"/api/tasks/{b}/merge", json={"approve": True})).json()["merged"] is True
    assert merged == [b]


async def test_changing_main_needs_a_confirmation_naming_the_task(client):
    pid, _ = await _project(wf_status="paused")
    a = await _task(pid, "T-001", "failed", branch="task/T-001")
    done = await _task(pid, "T-002", "done")
    assert (await client.post(f"/api/tasks/{a}/accept", json={"confirm": "yes"})).status_code == 428
    assert (await client.post(f"/api/tasks/{done}/revert", json={"confirm": "revert T-002"})).status_code == 409  # never merged


async def test_messages_reach_a_working_agent_at_its_next_step(client):
    pid, _ = await _project()
    async with session_scope() as db:
        agent = (await db.execute(select(Agent).where(Agent.role == "frontend_engineer"))).scalar_one()
        run = AgentRun(project_id=pid, agent_id=agent.id, agent_role="frontend_engineer", purpose="implement",
                       status="running", activity="thinking")
        done = AgentRun(project_id=pid, agent_id=agent.id, agent_role="frontend_engineer", purpose="implement",
                        status="completed", activity="idle")
        db.add_all([run, done])
        await db.flush()
        run_id, done_id = run.id, done.id
    assert (await client.post(f"/api/agent-runs/{run_id}/message", json={"text": "Use Tailwind."})).status_code == 200
    assert (await client.post(f"/api/agent-runs/{done_id}/message", json={"text": "late"})).status_code == 409
    assert await agent_runner._drain_inbox(run_id) == ["Use Tailwind."]
    assert await agent_runner._drain_inbox(run_id) == []  # read once


async def test_a_fix_is_queued_on_a_live_round_and_starts_a_small_round_on_a_finished_one(client, no_start, monkeypatch):
    async def ready(*_):
        return {"ready": True, "problems": []}
    monkeypatch.setattr(control, "workflow_readiness", ready)
    changes = []

    async def fake_change(pid, text, mode="full"):
        changes.append((pid, text, mode))
    monkeypatch.setattr(manager, "start_change", fake_change)
    pid, wf_id = await _project(wf_status="paused")
    r = await client.post(f"/api/projects/{pid}/fix", json={"problem": "The totals ignore refunds.", "source": "issue"})
    assert r.status_code == 202 and no_start == [str(pid)]
    async with session_scope() as db:
        assert (await db.get(WorkflowExecution, wf_id)).state["fix_requests"] == [
            {"problem": "The totals ignore refunds.", "source": "issue"}]
        (await db.get(WorkflowExecution, wf_id)).status = "completed"
    await client.post(f"/api/projects/{pid}/fix", json={"problem": "Dark mode contrast is too low."})
    assert changes and changes[0][2] == "auto" and "Dark mode contrast" in changes[0][1]


async def test_queued_fixes_become_repair_tasks_planned_by_the_tech_lead(monkeypatch):
    from app.agents.runner import AgentOutcome
    briefs = []

    async def tech_lead(**kw):
        briefs.append(kw["brief"])
        return AgentOutcome("completed", result={"analysis": "Refunds are filtered out in the totals query.", "tasks": [
            {"key": "F1-01", "title": "Count refunds in totals", "description": "The totals query filters out refunds; "
             "include them as negative amounts.", "agent_role": "backend_engineer", "type": "bugfix",
             "acceptance_criteria": ["refunds reduce totals"], "complexity": "S", "depends_on": []}]})
    monkeypatch.setattr(orch, "run_agent", tech_lead)
    pid, wf_id = await _project()
    await orch.request_fix(str(pid), wf_id, "The totals ignore refunds.")
    async with session_scope() as db:
        cfg = (await db.execute(select(ProjectConfig).where(ProjectConfig.project_id == pid))).scalar_one()
    assert await orch.absorb_fix_requests(str(pid), wf_id, cfg) == 1
    assert "The totals ignore refunds." in briefs[0] and "F1-01" in briefs[0]
    assert await orch.absorb_fix_requests(str(pid), wf_id, cfg) == 0  # each request once
    async with session_scope() as db:
        keys = (await db.execute(select(Task.key).where(Task.project_id == pid))).scalars().all()
    assert keys == ["F1-01"]


async def test_the_workflow_stops_when_only_the_person_can_move_things_on():
    pid, _ = await _project()
    await _task(pid, "T-001", "done")
    await _task(pid, "T-002", "needs_input", question="?")
    await _task(pid, "T-003", "held")
    assert await orch.waiting_on_person(str(pid)) == ["T-002 has a question for you", "T-003 is on hold"]


async def test_approval_gates_stop_before_building_and_resuming_approves(monkeypatch):
    from app.orchestrator.engine import approval_gate
    from app.orchestrator.state import WorkflowPause

    pid, wf_id = await _project(approvals={"plan": True})
    await approval_gate(str(pid), wf_id, "design")  # not a gated phase
    with pytest.raises(WorkflowPause, match="approval"):
        await approval_gate(str(pid), wf_id, "implementation")

    async def nothing(*_):
        return None
    monkeypatch.setattr(manager, "_guarded", nothing)
    async with session_scope() as db:
        (await db.get(WorkflowExecution, wf_id)).status = "paused"
    try:
        await manager.start(str(pid))
        async with session_scope() as db:
            state = (await db.get(WorkflowExecution, wf_id)).state
        assert state.get("plan_approved") is True and "awaiting" not in state
        await approval_gate(str(pid), wf_id, "implementation")  # approved: passes
    finally:
        manager._running.pop(str(pid), None)
        await get_redis().delete(manager.LOCK_KEY.format(project_id=str(pid)))


async def test_a_round_budget_pauses_the_round_and_a_resume_grants_it_again():
    pid, wf_id = await _project(round_budget_usd=1.0, round_minutes=30)
    async with session_scope() as db:
        agent = (await db.execute(select(Agent).where(Agent.role == "tech_lead"))).scalar_one()
        run = AgentRun(project_id=pid, agent_id=agent.id, agent_role="tech_lead", purpose="plan", workflow_id=wf_id,
                       status="completed", activity="idle")
        db.add(run)
        await db.flush()
        db.add(ApiUsage(project_id=pid, agent_run_id=run.id, agent_role="tech_lead", provider="p", model="m", cost_usd=1.5))
        wf = await db.get(WorkflowExecution, wf_id)
        wf.state = {"run_started_at": datetime.now(timezone.utc).isoformat()}
    async with session_scope() as db:
        with pytest.raises(BudgetExceeded, match=r"Round budget of \$1.00"):
            await check_round_budget(db, wf_id)
        wf = await db.get(WorkflowExecution, wf_id)
        wf.state = {**wf.state, "budget_extensions": 1}  # what a resume after that pause does
    async with session_scope() as db:
        await check_round_budget(db, wf_id)  # $2.00 allowed now
        wf = await db.get(WorkflowExecution, wf_id)
        wf.state = {**wf.state, "run_started_at": (datetime.now(timezone.utc) - timedelta(minutes=31)).isoformat()}
    async with session_scope() as db:
        with pytest.raises(BudgetExceeded, match="Round time limit of 30 minutes"):
            await check_round_budget(db, wf_id)


async def test_the_attention_list_explains_each_problem_and_offers_what_can_be_done(client):
    pid, wf_id = await _project(wf_status="paused")
    await _task(pid, "T-001", "failed", iterations=3, escalations=1, error="Turn limit of 80 reached without a result.")
    await _task(pid, "T-002", "needs_input", question="Which currency?")
    async with session_scope() as db:
        wf = await db.get(WorkflowExecution, wf_id)
        wf.pause_reason = "Waiting for you: T-002 has a question for you"
        wf.state = {"verification_passed": False, "last_verification": {"passed": False}}
    items = (await client.get(f"/api/projects/{pid}/attention")).json()
    kinds = [(i["kind"], i.get("task_key"), i["headline"]) for i in items]
    assert kinds[:2] == [("task", "T-002", "Needs your decision"), ("task", "T-001", "Failed")], kinds
    failed = items[1]
    assert "ran out of steps" in failed["explanation"] and "retry" in failed["actions"]
    assert failed["tried"] == ["Frontend Engineer made 3 attempts", "the Tech Lead stepped in 1 time to unblock it"]
    assert items[0]["question"] == "Which currency?" and items[0]["actions"][0] == "answer"
    assert any(i["kind"] == "verification" and "fix" in i["actions"] for i in items)
    everywhere = (await client.get("/api/attention")).json()
    assert any(i.get("project_id") == str(pid) for i in everywhere)


async def test_a_new_round_supersedes_everything_the_last_one_left_unfinished(client, monkeypatch):
    async def nothing(*_):
        return None
    monkeypatch.setattr(manager, "_guarded", nothing)
    pid, wf_id = await _project(wf_status="completed")
    failed = await _task(pid, "T-003", "failed", error="Gave up")
    blocked = await _task(pid, "T-004", "blocked")
    done = await _task(pid, "T-001", "done")
    try:
        await manager.start_change(str(pid), "Build the dashboard properly", mode="auto")
        assert [(await _get(t)).status for t in (failed, blocked, done)] == ["cancelled", "cancelled", "done"]
        assert (await _get(failed)).error == "Superseded by change 2."
        # Old-round work cannot be revived next to the round that replaced it.
        async with session_scope() as db:
            (await db.get(Task, failed)).status = "dropped"
        r = await client.post(f"/api/tasks/{failed}/retry", json={})
        assert r.status_code == 409 and "earlier round" in r.json()["detail"]
    finally:
        manager._running.pop(str(pid), None)
        await get_redis().delete(manager.LOCK_KEY.format(project_id=str(pid)))


async def test_a_model_without_a_price_is_flagged_because_dollar_budgets_cannot_work(client):
    pid, _ = await _project()
    async with session_scope() as db:
        agent = (await db.execute(select(Agent).where(Agent.role == "tech_lead"))).scalar_one()
        db.add_all([AgentRun(project_id=pid, agent_id=agent.id, agent_role="tech_lead", purpose="plan", model=m,
                             status="completed", activity="idle") for m in ("gpt-6-luna", "claude-haiku-4-5")])
    items = (await client.get(f"/api/projects/{pid}/attention")).json()
    flagged = [i for i in items if i["kind"] == "pricing"]
    assert len(flagged) == 1 and flagged[0]["models"] == ["gpt-6-luna"], items
