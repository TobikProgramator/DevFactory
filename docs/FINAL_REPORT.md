# Final engineering report

> **Historical snapshot (10 November 2026).** Written when the platform was first built, before any run with a real
> language model. What happened once real models ran is in [EXPERIMENT.md](EXPERIMENT.md).

Date: 2026-11-10

## Outcome

DevFactory is built and running: backend, execution service, isolated Docker daemon, PostgreSQL, Redis and the
command centre start with `docker compose up`. The complete pipeline, from requirements to a running preview,
works end to end against real sandbox containers and real Git repositories, and is covered by an automated test.

**One thing was not done: no run with a real language model.** No provider credentials were available in the
environment, so the mandatory finance-dashboard demonstration has not been executed. Every integration it needs
is implemented, the project is already created in the platform and waiting, and the steps to run it are below.
Nothing in this report or in the UI presents a scripted run as an AI run.

## What was verified, and how

| Claim | Evidence |
|---|---|
| Platform starts from production images | `docker compose up -d --build`; `/api/health` reports database, Redis, runner and sandbox image ok. |
| 35 automated tests pass in the production backend image | `docker compose exec backend python -m pytest tests -q` → 35 passed. |
| Full pipeline works | `test_full_autonomous_pipeline` drives the real orchestrator, agent loop, OpenAI-compatible adapter, tools, sandboxes and git with a scripted model. It asserts: PRD, architecture, design spec and plan produced and committed; three planned tasks plus one repair task all merged; two tasks ran in parallel; a Tech Lead rejection cost an attempt and was fixed; a genuine add/add merge conflict was detected and resolved; platform verification failed first (1 of 2 tests), triage filed a repair task, verification then passed; security report, test report and delivery summary written; preview container running. |
| Interruption and resume | Same test stops the backend's workflow mid-implementation, asserts the task returned to `ready` with no lost retry and no orphaned run, resumes, and asserts the task ran exactly once. |
| Tool permissions enforced | The scripted Project Manager attempts `write_file`; the test asserts the call was denied, logged, and that the file does not exist. A separate test covers denial, unknown tools and invalid arguments. |
| Sandbox isolation | `test_sandbox_isolation`: path traversal, `.git` writes and symlink escapes refused; uid 10001; no Docker socket; no network by default; private ranges blocked even with egress; timeouts enforced; egress refused under policy `off`. |
| Auth, CSRF, secrets, budgets | `tests/test_api.py`: one-time setup, 401 without a session, 403 with a forged CSRF token, HttpOnly cookie, API keys encrypted and never returned or audited, unconfigured provider reported honestly, token and dollar budgets enforced, unpriced calls excluded from dollar budgets. |
| Command centre | Production build type-checks. Every section was opened in a browser against real data: overview, project workspace (files with Monaco, git history with diffs, test results, live preview in an iframe), task board, agent roster, run transcript, orchestration graph, usage, settings, environments. A project was created through the form and started; with no provider key the workflow paused with the reason shown, and the live feed updated over the WebSocket. |
| Headless browser tool | `browser_check.py` run in a sandbox against a served page: status 200, title, text, no console errors, screenshot retrievable through the API. |

## Definition of done

| Item | Status | Note |
|---|---|---|
| Full frontend implemented | Done | 11 sections, project workspace with 11 tabs, agent and run detail. |
| Backend implemented | Done | 57 endpoints, WebSocket, OpenAPI. |
| PostgreSQL persistence works | Done | 25 tables, Alembic migration. |
| Redis integration works | Done | Event fan-out, workflow locks, stop flags, rate limits. |
| Docker Compose starts the platform | Done | |
| Provider abstraction works | Done | Exercised end to end through the OpenAI-compatible adapter. |
| Real Anthropic API integration implemented | Implemented, **not run live** | Official SDK, streaming Messages API. Parameters checked against the installed SDK (2.7.0). Never called with a real key. |
| Real OpenAI API integration implemented | Implemented, **not run live** | Official SDK. Shares its code path with the compatible adapter that the pipeline test exercises. |
| Agents can be configured independently | Done | Global and per-project. |
| All ten specialised agents implemented | Done | Frontend and Database Engineers are implemented but were not assigned work in the scripted run. |
| Agents can invoke authorised tools | Done | |
| Agents can create and modify actual files | Done | |
| Agents can execute commands in isolated environments | Done | |
| Git integration works | Done | |
| Task orchestration works | Done | |
| Parallel task execution works | Done | |
| Persistent workflow state works | Done | |
| WebSocket activity updates work | Done | |
| Automated QA works | Done | |
| Self-repair loop works | Done | |
| Usage tracking works | Done | |
| Budget controls work | Done | Enforcement unit-tested; the pause-and-resume path was exercised through the provider-unavailable pause, not through a budget hit in a full run. |
| Project preview works | Done | |
| End-to-end demonstration | **Not run: credentials missing** | See below. |
| Critical automated tests pass | Done | 35/35. |
| README and setup instructions | Done | |
| No critical console errors | Done | The only console errors seen were WebSocket reconnects while the backend was being restarted during development. |
| No fake functionality presented as complete | Done | |

## Running the demonstration

The project "Personal Finance Dashboard" already exists in the platform with the specified requirements. Its
workflow is paused at the first step with the message that the Anthropic provider has no API key.

1. Open http://localhost:3000, go to **Settings → Model providers**, edit Anthropic (or OpenAI), paste a key and
   press **Check connection**.
2. Optional but recommended for a first run: on the project's Overview tab, edit **Limits and budget** and set
   a dollar or token budget. All agents default to `claude-opus-5-5`; a build of this size makes several hundred
   model calls, so choose models per agent under **Agent workforce** with cost in mind.
3. Open the project and press **Resume**.

What to expect on a first real run: agent behaviour has only been exercised with a script, so prompts, turn
limits and the review strictness have not been tuned against a real model. The pipeline is built to absorb
that (bounded retries, repair rounds, pause on budget), and a real run is the next piece of engineering work.

## Limitations

- **No real-model run**, as above. Consequences: prompt quality, token consumption and end-to-end success rate
  with real models are unmeasured.
- **Anthropic refusal fallback** is requested through a beta parameter and switches itself off for the process
  if the API or SDK rejects it. That branch is untested against the live API.
- **Resume granularity is the agent run.** An interrupted run restarts with its file changes intact, not from
  the middle of its conversation, so some model calls are repeated after a restart.
- **Agent-initiated approval requests are not implemented.** Human approval exists as confirmation gates on
  the destructive operations a user can trigger. Agents cannot publish, deploy or reach external services with
  credentials at all, so there is nothing of that kind for them to ask approval for.
- **`installs` network policy** gives a package manager's child processes internet access while it runs.
- **The dind container is privileged**, which Docker-in-Docker requires.
- **No automated frontend tests.** The UI was verified by type-check, production build and a manual browser
  walk-through.
- **Costs are known only for Anthropic models** (list prices cached October 2026). Other models show token
  usage and "no price data" until a price is entered under Settings → Pricing.
- **Monaco loads from the jsDelivr CDN** on first use of the code viewer.
- **One backend process drives workflows.** A Redis lock prevents double execution, but there is no worker tier.
- **JUnit parsing covers pytest.** Other runners are recorded by exit code and a best-effort summary count.
- **Rate limiting is per client IP**, and requests proxied by the frontend share one bucket; adequate for a
  single local user.

## Size

About 7,000 lines of Python in the backend and runner, 800 lines of tests, 3,800 lines of TypeScript.
