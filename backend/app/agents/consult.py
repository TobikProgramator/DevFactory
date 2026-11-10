"""Agent-to-agent consultation: a builder asks the Tech Lead a question (a real model call)."""
from __future__ import annotations

from ..tools.base import ToolContext
from ..tools.research import latest_artifact


async def consult_tech_lead(ctx: ToolContext, question: str) -> str:
    from .runner import _set_activity, run_agent  # local import: runner imports the tool registry

    if ctx.agent_run_id:
        await _set_activity(ctx.agent_run_id, ctx.project_id, ctx.agent_role, "waiting", "waiting for the Tech Lead")
    arch = await latest_artifact(ctx.project_id, "architecture")
    plan = await latest_artifact(ctx.project_id, "plan")
    brief = (
        f"The {ctx.agent_role} (working on branch `{ctx.branch}`) asks for a decision:\n\n"
        f"<question>\n{question[:4000]}\n</question>\n\n"
        "Answer decisively in a few sentences so they can continue. You may inspect their workspace with your "
        "read tools if needed. Reply in plain text.\n\n"
        f"<architecture>\n{(arch.content if arch else 'not written')[:20000]}\n</architecture>\n\n"
        f"<plan>\n{(plan.content if plan else 'not written')[:12000]}\n</plan>")
    lead_ctx = ToolContext(project_id=ctx.project_id, agent_role="tech_lead", worktree=ctx.worktree,
                           task_id=ctx.task_id, branch=ctx.branch, services=ctx.services,
                           network_policy=ctx.network_policy, cpus=ctx.cpus, memory_mb=ctx.memory_mb,
                           max_execution_seconds=ctx.max_execution_seconds)
    outcome = await run_agent(project_id=ctx.project_id, role="tech_lead", purpose="consult", brief=brief,
                              ctx=lead_ctx, result_tool=None,
                              tool_subset={"list_dir", "read_file", "search_files", "read_document", "git_diff"},
                              counterpart=ctx.agent_role)
    if not outcome.ok:
        return (f"The Tech Lead could not answer ({outcome.status}: {outcome.error}). "
                "Proceed with the most reasonable interpretation and record the assumption in your result.")
    return outcome.text.strip() or "(the Tech Lead gave no answer; proceed with your best judgement)"
