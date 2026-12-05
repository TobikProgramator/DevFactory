<div align="center">

# 🏭 DevFactory

**A software company made of AI agents, built to answer one question:<br/>
can a team of agents on a cheaper model, working in parallel, beat one strong agent?**

<sub>Spoiler: it can't. Read on for why.</sub>

<br/>

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)
![Status](https://img.shields.io/badge/status-experimental-f59e0b?style=flat-square)
![Python](https://img.shields.io/badge/python-3.12-3776AB?style=flat-square&logo=python&logoColor=white)
![Node](https://img.shields.io/badge/node-22-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white)
![Built with Claude Code](https://img.shields.io/badge/built_with-Claude_Code-D97757?style=flat-square&logo=claude&logoColor=white)

![Agents](https://img.shields.io/badge/agents-10-6366f1?style=for-the-badge)
![Tokens burned](https://img.shields.io/badge/tokens_burned-75M-ef4444?style=for-the-badge)
![Model calls](https://img.shields.io/badge/model_calls-2,624-0ea5e9?style=for-the-badge)
![Verdict](https://img.shields.io/badge/verdict-one_agent_wins-22c55e?style=for-the-badge)

<br/>

<a href="#-built-with"><img src="https://skillicons.dev/icons?i=py,fastapi,postgres,redis,docker,nextjs,react,ts,tailwind,git,github&perline=11" alt="Tech stack: Python, FastAPI, PostgreSQL, Redis, Docker, Next.js, React, TypeScript, Tailwind CSS, Git, GitHub" /></a>

<br/>

[**The finding**](#-the-finding) · [**Full write-up**](docs/EXPERIMENT.md) · [**How it works**](#%EF%B8%8F-how-it-fits-together) · [**Try it**](#-try-it) · [**Guide**](docs/GUIDE.md)

</div>

---

DevFactory runs ten LLM agents (a project manager, an architect, a designer, six kinds of engineer and a tech
lead) as a software team on your machine. You describe a product. They write requirements, design it, split
it into tasks, build each task on its own Git branch in its own Docker sandbox, review each other's work, run
the tests, repair what fails and deliver an app you can open in a live preview.

It is an experimental side project. It works, it is honest about what it records, and its most interesting
output is what it showed about multi-agent software development.

## 🔬 The finding

**No. One engineer agent beat the team on every project, on speed and on cost.**

| Project | Team of agents | One engineer agent |
|---|---|---|
| "Make the background red" in a small game | 13 min, 14 agent runs | "make it green": **0.8 min, 3 runs** |
| A small platformer game, from scratch | — | **3 min, 3 runs**, published to GitHub Pages |
| A snake game, from scratch | 49 min, 28 runs, 7.8M tokens | — |
| A personal finance dashboard | 2 rounds, 152 min, **61M tokens**, not delivered | estimated 1.5–3 h (not a measured run) |

Every agent in the team ran on OpenAI's `gpt-6-luna`. DevFactory itself, about 24,000 lines of backend,
interface, sandbox service and tests, was written almost entirely by a single agent: Claude in Claude Code,
directed by one person.

What went wrong for the team:

- **Parallelism mostly did not happen.** Plans came out as chains (set up, then backend, then frontend, then
  tests), so real runs averaged at most 1.14 agents working at a time. Forcing wide plans got the finance
  dashboard to 6 agents at once; that round used 51M tokens and still did not deliver.
- **Coordination costs more than parallelism saves.** Every task starts cold, rediscovers the repository,
  waits for review, gets merged and conflicts with its siblings.
- **Failures cascade.** One stuck setup task blocked everything behind it. Agents misread their sandbox (no
  network inside scripts, no Docker) and reported dead ends instead of working around them.
- **Long runs cost quadratically.** Every step re-sends the whole conversation: one 124-step run used 4.6M
  tokens, over 90% of it repetition.

The full write-up, with every number, what the platform changed in response, and the honest caveats (the
single-agent side was estimated, not timed), is in **[docs/EXPERIMENT.md](docs/EXPERIMENT.md)**.

## 🧰 What DevFactory does now

The experiment reshaped the platform:

- **One engineer by default.** The Tech Lead sizes each project and brings in the full team only when the
  work genuinely splits into large independent parts.
- **Stretches and hand-offs.** Engineers work in 40-step stretches and hand over with a note, so a long build
  never drags a huge conversation along.
- **Stuck work is unblocked, not abandoned.** The Tech Lead investigates blockers, retries the task with
  guidance, drops it, or asks you.
- **You stay in control.** You can retry, hold, skip, edit or accept any task, answer the agents' questions, add
  approval gates, ask for a fix on any failure, message a working agent, and set per-round budgets. The
  **Needs you** inbox lists everything waiting on you.
- **Real infrastructure.** Each agent works in a non-root Docker sandbox with resource limits and no network
  by default. Each task gets its own Git branch and worktree, reviewed and merged by the platform. Projects can
  be imported from GitHub, and finished work can be pushed and published to GitHub Pages.
- **Everything is recorded.** Every model call, tool call, token, test run and merge is stored and shown. With
  no model provider configured, workflows pause and say so instead of pretending.

## 🏗️ How it fits together

```mermaid
flowchart LR
  UI["Next.js command centre"] -->|REST + WebSocket| API["FastAPI backend<br/>orchestrator, agents, tools"]
  API --> PG[(PostgreSQL)]
  API --> RD[(Redis)]
  API -->|model calls| LLM["Anthropic / OpenAI /<br/>OpenAI-compatible"]
  API -->|bearer token| RUN["Execution service<br/>Git repos and worktrees"]
  RUN --> DIND["Isolated Docker daemon"]
  DIND --> SB["Per-task sandboxes<br/>non-root, no network by default"]
  API -.->|your OAuth token, confirmed actions only| GH["GitHub"]
```

A round of work goes: size the request, then (only if needed) requirements, architecture and design, then
the plan, implementation on branches with review, verification of `main` with self-repair, an optional
security review, and delivery with a live preview. Every step is checkpointed and resumable.

## 🚀 Try it

You need Docker with Compose v2 (8 GB of memory for Docker), a Google OAuth client for sign-in, and an API key
for Anthropic, OpenAI or an OpenAI-compatible endpoint.

```bash
./scripts/setup.sh
docker compose up -d --build
```

Open http://localhost:3000 and sign in with Google. The **[guide](docs/GUIDE.md)** covers Google and GitHub
setup, model providers, building and changing projects, configuration and development.

The test suite drives the real orchestrator, sandboxes and Git through complete projects with a scripted
stand-in for the model:

```bash
docker compose exec backend python -m pytest tests -q
```

## 🧱 Built with

| Layer | Stack |
|---|---|
| **Backend** | ![Python](https://img.shields.io/badge/Python_3.12-3776AB?style=flat-square&logo=python&logoColor=white) ![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white) ![Pydantic](https://img.shields.io/badge/Pydantic-E92063?style=flat-square&logo=pydantic&logoColor=white) ![SQLAlchemy](https://img.shields.io/badge/SQLAlchemy_2-D71F00?style=flat-square&logo=sqlalchemy&logoColor=white) ![Alembic](https://img.shields.io/badge/Alembic-6BA81E?style=flat-square) |
| **Data** | ![PostgreSQL](https://img.shields.io/badge/PostgreSQL_16-4169E1?style=flat-square&logo=postgresql&logoColor=white) ![Redis](https://img.shields.io/badge/Redis_7-FF4438?style=flat-square&logo=redis&logoColor=white) |
| **Frontend** | ![Next.js](https://img.shields.io/badge/Next.js_15-000000?style=flat-square&logo=nextdotjs&logoColor=white) ![React](https://img.shields.io/badge/React_19-149ECA?style=flat-square&logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white) ![React Flow](https://img.shields.io/badge/React_Flow-FF0072?style=flat-square) ![Monaco](https://img.shields.io/badge/Monaco_Editor-0078D4?style=flat-square) |
| **Sandboxing** | ![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white) ![Docker in Docker](https://img.shields.io/badge/isolated_Docker--in--Docker-1D63ED?style=flat-square) ![Playwright](https://img.shields.io/badge/Playwright-2EAD33?style=flat-square) ![Git](https://img.shields.io/badge/Git_worktrees-F05032?style=flat-square&logo=git&logoColor=white) |
| **Models** | ![Anthropic](https://img.shields.io/badge/Anthropic-191919?style=flat-square&logo=anthropic&logoColor=white) ![OpenAI](https://img.shields.io/badge/OpenAI_Responses_API-412991?style=flat-square) ![OpenAI-compatible](https://img.shields.io/badge/any_OpenAI--compatible_endpoint-555555?style=flat-square) |
| **Integrations** | ![Google](https://img.shields.io/badge/Google_sign--in-4285F4?style=flat-square&logo=google&logoColor=white) ![GitHub](https://img.shields.io/badge/GitHub_repos_%26_Pages-181717?style=flat-square&logo=github&logoColor=white) |
| **Testing** | ![pytest](https://img.shields.io/badge/pytest-0A9EDC?style=flat-square&logo=pytest&logoColor=white) ![Scripted model](https://img.shields.io/badge/end--to--end_with_a_scripted_model-6366f1?style=flat-square) |

## 📁 Repository

```
backend/     FastAPI app: orchestrator, agent runner, tools, providers, API, migrations, tests
runner/      execution service (Git, sandboxes, previews) and the sandbox image
dind/        isolated Docker daemon with egress firewall rules
frontend/    Next.js command centre
docs/        experiment write-up, guide, architecture, agents, API, database, security
```

## 📄 License

[MIT](LICENSE)
