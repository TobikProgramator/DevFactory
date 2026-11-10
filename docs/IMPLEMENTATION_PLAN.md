# Implementation plan and status

The order the system was built in, what each step delivered, and how it was verified. Status reflects the code
in this repository.

| # | Step | Delivered | Verified by |
|---|---|---|---|
| 1 | Environment inspection | Docker 29 with Compose, Node 24, no Python 3.12 on the host (so everything Python runs in containers), no provider credentials in the environment. | – |
| 2 | Execution service | `runner/` FastAPI service, `dind/` daemon with firewall rules, sandbox image (Python 3.12, Node 22, Playwright + Chromium, pytest, ripgrep, psql). Workspaces, worktrees, file API with path jail, git API, sandbox lifecycle, command exec with timeouts, background servers, previews, per-project Postgres. | `test_sandbox_isolation`; manual exec, install and preview checks. |
| 3 | Backend foundation | Config, async SQLAlchemy, Alembic initial migration, Redis, structured logging, Argon2 passwords, Fernet secrets, sessions, CSRF, rate limiting, audit log. | `tests/test_api.py`. |
| 4 | Provider layer | Neutral interface, Anthropic and OpenAI adapters on the official SDKs, OpenAI-compatible adapter, retry with backoff, health checks, pricing table with overrides. | Unit tests for message conversion and pricing; OpenAI-compatible adapter exercised end to end by the pipeline test. Anthropic and OpenAI adapters have **not** been run against the live APIs (no credentials available). |
| 5 | Agent engine | Role catalogue and permissions, prompts, result schemas, agent loop, usage recording, budgets, Tech Lead consultation. | Unit tests; pipeline test. |
| 6 | Tools | 19 tools across files, shell, git, testing, browser and research, with schema validation, permission checks, audit rows and events. | `test_tool_permissions_are_enforced_and_audited`; pipeline test; manual `browser_check` run. |
| 7 | Orchestrator | Phase state machine, checkpoints, planning with DAG validation, parallel scheduler, review and merge, conflict handling, verification, triage and repair loop, security review, delivery, preview, pause/resume/cancel, crash recovery. | `test_full_autonomous_pipeline`. |
| 8 | REST API and WebSocket | 57 endpoints, OpenAPI at `/api/docs`, live event stream. | `test_openapi_and_overview`; browser checks. |
| 9 | Command centre | Eleven sections plus project workspace with eleven tabs, agent and run detail pages. | Type-check, production build, manual browser walk-through of every page with console inspection. |
| 10 | Documentation | This directory and the README. Schema and API documents are generated from the code. | – |

## Bugs found and fixed during integration

| Symptom | Cause | Fix |
|---|---|---|
| Runner returned 500 on every git call | uvloop does not support running a subprocess as another user | Runner uses the standard asyncio loop. |
| A task ran twice after an interrupted workflow was resumed | Cancelling the scheduler did not cancel its child task coroutines, so an orphan kept working | The scheduler cancels and awaits its children when it exits for any reason; regression assertion in the pipeline test. |
| A backend restart marked another process's live workflow as interrupted | Startup recovery ignored the Redis lock | Recovery skips workflows whose lock is held. |
| Inherited text invisible in parts of the UI | A colour token named `base` collided with Tailwind's `text-base` size utility | Token renamed. |
| Usage chart rendered empty | Chart container collapsed inside a flex column | Fixed-height wrapper. |

## Not done

See the "Limitations" section of `FINAL_REPORT.md` for the complete list. In short: no run with a real model has
been performed, there are no automated frontend tests, and agent-initiated approval requests are not implemented.
