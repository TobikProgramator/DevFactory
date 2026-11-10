# System architecture

DevFactory turns a software idea into a working, tested application by coordinating ten LLM agents that write
real code in isolated containers, under Git, with review and automated verification. This document describes the
system as built.

## Components

```
 Browser ──HTTP──▶ frontend (Next.js) ──/api proxy──▶ backend (FastAPI) ──▶ PostgreSQL
    │                                                    │  │  └──────────▶ Redis (events, locks, stop flags, rate limits)
    └──────────────WebSocket /ws────────────────────────┘  │
                                                            │ bearer token, internal network
                                                            ▼
                                                    runner (execution service)
                                                            │ Docker API over mutual TLS
                                                            ▼
                                             dind (isolated Docker daemon, privileged)
                                               ├─ sandbox containers  (one per project branch)
                                               ├─ project Postgres    (one per project, optional)
                                               └─ preview containers  (published on 127.0.0.1:4100-4119)
```

| Service | Role | Code |
|---|---|---|
| `frontend` | Command centre UI. Proxies `/api` to the backend so the browser is same-origin. | `frontend/` |
| `backend` | REST API, WebSocket, agent engine, orchestrator, provider adapters. | `backend/app/` |
| `runner` | The only component that touches workspaces and the sandbox Docker daemon: file operations, git, container lifecycle, command execution, previews. | `runner/app/` |
| `dind` | A separate Docker daemon in which all generated code runs. Adds firewall rules at start. | `dind/` |
| `postgres` | Platform state. | – |
| `redis` | Event pub/sub, workflow locks, stop flags, rate limiting. | – |

Two compose networks keep the planes apart: `core` (frontend, backend, postgres, redis, runner) and `exec`
(runner, dind). The backend cannot reach dind, and nothing inside dind can reach the `core` network.

## Backend layout

```
backend/app/
  core/          config, database sessions, Redis, structured logging, security primitives, event bus
  models/        SQLAlchemy models (see DATABASE_SCHEMA.md)
  schemas.py     Pydantic request/response models
  api/           routers: auth, projects, work (workflows/tasks/agents), workspace, usage, providers, system, ws
  providers/     provider-neutral LLM interface + Anthropic, OpenAI, OpenAI-compatible adapters, pricing, registry
  agents/        role catalogue and permissions, system prompts, result schemas, the agent loop, consultation
  tools/         tool registry and permission-checked executor; file, shell, git, testing, research tools
  execution/     HTTP client for the runner
  orchestrator/  workflow state machine, phases, task scheduler, QA/repair, delivery, process manager
  services/      budgets, startup seeding
```

## Request and event flow

1. The browser calls `/api/...` on the frontend origin; Next.js rewrites it to the backend. Auth is a server-side
   session cookie; state-changing requests carry a CSRF token.
2. Anything that happens in the pipeline calls `core.events.emit()`, which inserts a row into `events` and
   publishes the same JSON on the Redis channel `devfactory:events`.
3. `/ws` subscribes to that channel and forwards events to the browser. The UI appends them to its feeds and
   revalidates its queries, so every view is driven by persisted state rather than by the socket alone.

There is no code path that emits an event without the corresponding action having happened; the feed cannot show
fabricated activity.

## The agent engine

`agents/runner.py::run_agent` runs one agent to completion:

1. Resolve the agent's effective configuration (project override, else global), provider and model. If no
   provider is configured the run ends with status `provider_unavailable`; nothing is simulated.
2. Loop: check the stop flag and budgets, call the model, record an `api_usage` row, execute the requested tools
   through `tools.execute_tool`, feed results back. All tool results of one model turn go back in one message.
3. The run finishes when the agent calls its **result tool** (`submit_document`, `submit_plan`, `complete_task`,
   `submit_review`, `submit_bug_tasks`, `submit_security_report`, `submit_delivery`) with arguments that pass
   schema validation. Invalid submissions are returned to the model as tool errors. Structured output via a tool
   call works identically on every provider.
4. Every message, tool call and result is stored (sanitised and truncated) in `agent_messages` and
   `tool_executions`.

### Provider abstraction

`providers/base.py` defines a neutral conversation format and `LLMProvider.complete()`, which adds exponential
backoff with jitter and honours `retry-after`. Adapters:

| Adapter | SDK surface | Notes |
|---|---|---|
| `AnthropicProvider` | `anthropic.AsyncAnthropic().messages.stream(...)` | Streaming with `get_final_message()`; automatic prompt caching; assistant content is replayed unchanged so thinking blocks stay valid; sampling parameters are only sent to models that accept them; optional server-side refusal fallback that disables itself if the account or SDK rejects it. |
| `OpenAIProvider` | `openai.AsyncOpenAI().chat.completions.create(...)` | Uses `max_completion_tokens`; drops `temperature` for models that reject it. |
| `OpenAICompatibleProvider` | same, with `base_url` | For local or gateway endpoints; uses `max_tokens`; API key optional. |

Provider errors are normalised into `ProviderError(kind=...)` so the orchestrator can tell "retry", "pause the
workflow" and "fail the run" apart.

## Execution architecture

Each project has, on a Docker volume owned by the runner:

```
/workspaces/<project-id>/repo.git      bare repository (never mounted into any sandbox)
/workspaces/<project-id>/wt/main       worktree of main
/workspaces/<project-id>/wt/<task>     one worktree per task branch
/workspaces/<project-id>/artifacts     screenshots written by browser checks
```

A sandbox container mounts exactly one worktree at `/workspace`, the project's home volume (installed Python
packages, npm cache) and the artifacts directory. It runs as uid 10001 with all capabilities dropped,
`no-new-privileges`, CPU, memory and PID limits, on an `--internal` per-project network. Commands run through
`docker exec` wrapped in `timeout`. Output is captured with a head-and-tail cap.

Network policy per project:

| Policy | Behaviour |
|---|---|
| `off` | No network at all. |
| `installs` (default) | No network, except that a command consisting only of package-manager calls may request egress; the runner attaches an egress network for the duration of that command (reference-counted) and detaches it afterwards. |
| `full` | Egress network attached permanently. Requires explicit confirmation. |

In every mode the dind firewall drops traffic from sandboxes to private address ranges, so the host LAN, the
compose networks and cloud metadata endpoints stay unreachable. Preview containers can answer published-port
traffic but cannot open outbound connections.

Git is run by the runner, never inside a sandbox, always with explicit `--git-dir`/`--work-tree`, with hooks,
fsmonitor, global and system config disabled. Sandboxed code can scribble on a worktree's `.git` pointer file
without affecting what the runner executes.

## Orchestration

`orchestrator/engine.py` is a custom state machine over the phases
`requirements → design → planning → implementation → qa → delivery → done`. Each phase handler is idempotent:
it inspects persisted state (artifacts, tasks, `workflow_executions.state`) and skips what is already done.

| Phase | What happens |
|---|---|
| requirements | Project Manager writes the PRD; committed to `docs/PRD.md`. |
| design | Software Architect and UI/UX Designer run in parallel. |
| planning | Tech Lead reviews both documents, may request one architecture revision, and submits a task DAG that is validated (unique keys, known roles, no cycles). |
| implementation | Dependency-aware scheduler runs ready tasks in parallel up to the project's limit. Each task: own branch and worktree → engineer implements and verifies → platform commits leftovers → Tech Lead reviews the real diff in the worktree → platform merges into main under a per-project lock. Rejections and merge conflicts send the task back with feedback, bounded by `max_task_iterations`. |
| qa | The platform runs the project's own `devfactory.json` setup, test and build commands on main. On failure the Tech Lead triages and files repair tasks, the scheduler runs them, and verification repeats, bounded by `max_repair_iterations`. Then the Security Engineer reviews; critical and high findings become tasks. |
| delivery | Test report generated from recorded executions; Tech Lead inspects main and decides; delivery summary committed; preview started. The project is only marked `delivered` if the platform's own verification passed, whatever the model says. |

### Persistence and recovery

- Every phase transition and verification writes `workflow_executions` and a `workflow_checkpoints` row in one
  transaction.
- Tasks are claimed with `SELECT … FOR UPDATE SKIP LOCKED`, so a task is never started twice.
- A Redis lock with a heartbeat guarantees one driver per project.
- On pause, cancel, crash or shutdown, in-flight tasks return to `ready`, running agent runs are marked
  `interrupted`, and an attempt cut off mid-implementation is not counted against the retry budget. The branch
  and worktree keep the partial work.
- On startup, workflows left `running` with no live lock are marked `interrupted`; they resume from the last
  checkpoint on request, or automatically with `AUTO_RESUME_WORKFLOWS=true`.

Resume granularity is the agent run: an interrupted run restarts with its previous file changes still present on
its branch, not from the middle of its conversation.

### Budgets and limits

Before every model call `services/budget.py` checks the project budget and the agent's budget for that project,
in dollars and in tokens. Dollar budgets only count calls whose price is known; token budgets always apply.
Exceeding one pauses the workflow with the reason shown in the UI. Other limits: attempts per task, self-repair
rounds, model calls per run, agents in parallel per project and globally, seconds per sandbox command.

## Frontend

Next.js App Router, React, TypeScript, Tailwind, SWR, React Flow (orchestration graph), Recharts (usage) and
Monaco (code viewer). One WebSocket provider feeds every page. Components under `frontend/src/components/` are
shared between the cross-project pages and the per-project workspace.

## Trade-offs

- **Custom state machine instead of LangGraph.** The workflow is a fixed pipeline with a task DAG inside one
  phase; persisting it in normal tables keeps recovery, querying and the UI simple.
- **Single backend process drives workflows.** The Redis lock makes the design safe to scale out later, but
  there is no separate worker tier today.
- **Chat Completions for OpenAI.** It is the interface OpenAI-compatible servers implement, so one adapter
  family covers both.
- **Docker-in-Docker requires one privileged container.** It is the price of giving generated code a daemon
  that is not the host's. See SECURITY_MODEL.md.
- **Monaco is loaded from the jsDelivr CDN** by `@monaco-editor/react` the first time a file is opened.
