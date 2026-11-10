"""Platform self-test: run the whole pipeline against the SCRIPTED model in fake_llm.py.

    docker compose exec backend python -m tests.selftest

This is NOT an AI demonstration. No model is called: a script plays every agent so that the
orchestrator, tool permissions, sandbox containers, git, review, repair loop and preview can be
verified end to end without credentials or cost. The project and provider it creates are named
accordingly, and only that project is pointed at the scripted provider (per-project agent
overrides); global agent configuration is not touched.
"""
import asyncio
import sys
import uuid

import uvicorn
from sqlalchemy import select

from app import tools  # noqa: F401
from app.core.db import engine, session_scope
from app.core.redis import close_redis
from app.execution.client import get_runner
from app.models import (Agent, AgentConfig, Project, ProjectConfig, ProjectRequirement, ProviderConfig, Task,
                        WorkflowExecution)
from app.orchestrator import manager
from app.services.bootstrap import seed

from . import fake_llm

PORT = 9912
PROVIDER = "Scripted self-test (not a real model)"


async def main() -> int:
    await seed()
    server = uvicorn.Server(uvicorn.Config(fake_llm.app, host="127.0.0.1", port=PORT, log_level="warning"))
    serving = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.05)
    async with session_scope() as db:
        provider = (await db.execute(select(ProviderConfig).where(ProviderConfig.name == PROVIDER))).scalar_one_or_none()
        if provider is None:
            provider = ProviderConfig(name=PROVIDER, kind="openai_compatible", default_model="scripted-test-model",
                                      max_retries=0, timeout_seconds=30)
            db.add(provider)
        provider.base_url, provider.enabled = f"http://127.0.0.1:{PORT}/v1", True
        await db.flush()
        project = Project(name=f"Self-test: scripted pipeline run {uuid.uuid4().hex[:4]}",
                          slug=f"self-test-{uuid.uuid4().hex[:8]}",
                          description="Platform self-test. Every agent in this project was played by a script, "
                                      "not by an AI model. It verifies orchestration, sandboxing, git, review, "
                                      "self-repair and preview.")
        db.add(project)
        await db.flush()
        db.add(ProjectRequirement(project_id=project.id, kind="requirements",
                                  content="A calculator module with add and mul, tests, and a run manifest."))
        db.add(ProjectConfig(project_id=project.id, services=[], max_task_iterations=4, max_repair_iterations=2,
                             max_concurrent_agents=2))
        for agent in (await db.execute(select(Agent))).scalars():
            db.add(AgentConfig(agent_id=agent.id, project_id=project.id, provider_config_id=provider.id))
        pid = project.id
    print(f"project {pid}: running scripted pipeline…", flush=True)
    await manager.start(str(pid))
    status = "running"
    for _ in range(1200):
        await asyncio.sleep(0.5)
        async with session_scope() as db:
            wf = (await db.execute(select(WorkflowExecution).where(WorkflowExecution.project_id == pid))).scalar_one()
            status, phase, reason = wf.status, wf.phase, wf.error or wf.pause_reason
        if status != "running":
            break
    async with session_scope() as db:
        tasks = (await db.execute(select(Task).where(Task.project_id == pid).order_by(Task.position))).scalars().all()
        project = await db.get(Project, pid)
        provider = (await db.execute(select(ProviderConfig).where(ProviderConfig.name == PROVIDER))).scalar_one()
        provider.enabled = False  # the scripted server stops with this process
        print(f"workflow: {status} (phase {phase}) {reason or ''}\nproject status: {project.status}")
        for t in tasks:
            print(f"  {t.key:6} {t.status:10} attempts={t.iterations} {t.title}")
    preview = await get_runner().preview_status(str(pid))
    print(f"preview: {preview['status']} on host port {preview.get('host_port')}")
    await manager.shutdown()
    server.should_exit = True
    await serving
    await get_runner().close()
    await close_redis()
    await engine.dispose()
    ok = status == "completed" and project.status == "delivered" and all(t.status == "done" for t in tasks)
    print("SELF-TEST PASSED" if ok else "SELF-TEST FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
