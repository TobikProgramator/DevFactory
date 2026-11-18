# DevFactory

An autonomous AI software development company that runs on your machine. You describe a product; ten specialist
LLM agents write the requirements, design the architecture, plan the work, implement it on Git branches inside
isolated Docker containers, review each other's changes, run the tests, repair failures and deliver a runnable
application with a live preview. A command centre shows all of it as it happens.

Everything the interface shows comes from recorded activity: real model calls, real tool executions, real
exit codes. Without a model provider configured, workflows pause and say so.

## Requirements

- Docker Desktop (or Docker Engine) with Compose v2, at least 8 GB of memory available to Docker
- About 6 GB of disk for images
- An API key for Anthropic or OpenAI, or an OpenAI-compatible endpoint, to run agents
- A Google OAuth client for sign-in (free; see below)

## Start

```bash
./scripts/setup.sh
```

```bash
docker compose up -d --build
```

Then open http://localhost:3000 and sign in with Google.

### Set up Google sign-in

There are no passwords: you sign in with a Google account, and only addresses you list are let in.

1. In the [Google Cloud console](https://console.cloud.google.com/apis/credentials), create an OAuth client
   ID of type **Web application** (set up the OAuth consent screen first if asked; "External" in testing mode
   with yourself as a test user is enough).
2. Add the authorised redirect URI `http://localhost:3000/api/auth/google/callback`.
3. Put the client ID and secret, and the addresses allowed to sign in, in `.env`:

   ```bash
   GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   ALLOWED_EMAILS=you@gmail.com
   ```

4. `docker compose up -d backend` and sign in.

The first sign-in creates the administrator account. On an installation that had a password account, the
first allowed Google sign-in takes over that account with its projects and settings.

The first start builds the sandbox image inside the isolated Docker daemon, which takes several minutes. The
"Sandbox" lamp in the top bar turns green when it is ready; the Execution environments page shows progress.

### Set up GitHub (optional)

GitHub adds a second way to sign in and lets a project be connected to a repository on github.com.

1. On GitHub, open **Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Set the authorization callback URL to `http://localhost:3000/api/auth/github/callback`.
3. Put the client ID and a generated client secret in `.env`, then run `docker compose up -d backend`:

   ```bash
   GITHUB_CLIENT_ID=Ov23...
   GITHUB_CLIENT_SECRET=...
   ```

**Signing in and linking.** "Continue with GitHub" signs in an account whose GitHub identity is already linked,
or creates one when the GitHub account's verified primary email is on `ALLOWED_EMAILS`. To add GitHub to an
account you already use, sign in to it and choose **Settings → Integrations → GitHub → Link**. Accounts are
never joined just because their email addresses match.

**Permissions.** Sign-in and linking request only `read:user` and `user:email`, and no token is kept.
Repository features are a separate, explicit grant in Settings that requests `repo` and `read:project`.
`repo` is broad: GitHub cannot limit an OAuth app to chosen repositories, so the token can read and write every
repository the account can reach. It is stored encrypted, never shown again, never given to agents or
sandboxes, and removable in Settings (which also revokes it at GitHub). A GitHub App with per-repository
permissions would be narrower; DevFactory does not support that yet.

**Working on a GitHub repository.** The path from a repository to a pull request:

1. **Projects → Start from GitHub.** Choose a repository you can access, or create one (owner, name,
   visibility, optional README, .gitignore and licence). Say what the agents should do, review, and import.
   DevFactory creates a project, connects it, downloads the default branch and starts the project's local
   `main` from that commit. Nothing changes on GitHub.
2. **Start building.** The agents plan and implement the change as they do for any project: each task on its
   own branch, in an isolated sandbox, reviewed and merged into the project's local `main`. They are told the
   code is an existing codebase to work within. They never receive a GitHub credential.
3. **Review.** The project's Code, Pull requests (agent branches and their reviews) and Tests tabs show the
   result. The GitHub tab shows the commits and files GitHub does not have yet.
4. **Publish.** On the GitHub tab, push the branch to `devfactory/<branch>` and open a pull request. Each is a
   separate confirmation naming the repository, branch and commit. DevFactory never pushes to the default
   branch or a protected branch, never force-pushes and never merges on its own.
5. **Follow up.** The GitHub tab lists the pull requests this project opened with their checks and reviews, and
   lets you comment, review or merge when you decide to.
6. **Change it again.** See *Changing an existing project* below.

An existing project can also be connected to a repository from its **GitHub** tab, to browse issues, pull
requests, Actions runs, Pages and Projects, and to publish its code to an empty repository.

**Local workspace and GitHub.** The GitHub tab shows how the project's `main` relates to the repository: in
sync, ahead, behind or diverged. **Fetch from GitHub** downloads the default branch into a local mirror branch
(`github/<branch>`) and changes nothing else. **Update local main** fast-forwards to it after confirmation; if
`main` has work GitHub does not have, DevFactory refuses rather than overwrite it.

**Webhooks (optional).** GitHub can only deliver to a public HTTPS address. Point a tunnel or reverse proxy at
port 3000 and set `GITHUB_WEBHOOK_BASE_URL=https://your-public-host`; a webhook can then be registered from the
project's GitHub tab and is delivered to `https://your-public-host/api/github/webhooks/<id>`. Without it,
GitHub views refresh when you open or refresh them.

**Upgrading.** The new tables are created by `alembic upgrade head`, which the backend runs on start.

**Limits.**

- One round of work runs at a time per project. A further change can be requested when the current round has
  finished or been cancelled.
- Only the default branch is imported, without tags, submodules or Git LFS content.
- Connecting a repository that already has commits to a project that already has its own code leaves two
  unrelated histories: the branch can be pushed, but GitHub cannot open a pull request between them. Start the
  project from the repository instead.
- Diverged work is not merged locally: publish it as a pull request and resolve it on GitHub.
- Pushes that change files under `.github/workflows` are rejected by GitHub, because the `workflow` scope is
  deliberately not requested.
- Organisations with private membership are not listed as repository owners (that needs `read:org`).
- Agents never push or open pull requests by themselves: a person does, from the GitHub tab.
- The agent pipeline has so far been exercised with a scripted model in tests, not with a real model on an
  imported codebase.

### How much process a project gets

DevFactory sizes the work before doing it, so a small thing is delivered fast and a large thing gets the care it
needs. The Tech Lead reads the brief and decides:

- **Most projects** are built by **one engineer**, including a complete web app with a backend, a database and
  a frontend. The Tech Lead plans it in that same step as one task, and the engineer builds all of it, tests
  included, working in stretches of about 40 steps with a hand-off note between them, so a long build never
  drags a huge conversation along. One review, the platform's own test run, delivered. No requirements,
  architecture or design documents. One engineer who holds the whole design in mind is faster and much
  cheaper than a team that has to coordinate, review and merge each other's work.
- **A larger project** is one that clearly splits into big parts that can be built independently against a
  fixed contract (separate services or apps, a mobile app and its API), or that needs written requirements,
  design or a security review first (real money, payment credentials, multi-tenant accounts, an unclear brief).
  It brings in only the specialists it needs and is planned as one task per independent part; those parts are
  built at the same time.

The same sizing applies to every later change (below). The project's Overview shows what was decided and why.

### Changing an existing project

A project is not finished for good when its first build is delivered. Press **Request a change** at the top of
the project, describe what should be different, and a new round of work starts on the code as it is now. This
works for projects DevFactory built and for projects started from a GitHub repository.

You only say what you want; the Tech Lead decides how much process it needs and involves only the agents the
change requires:

- **A small change** (appearance, wording, configuration, a bug fix, a modest addition) is planned in the same
  step and goes straight to an engineer. No requirements or design documents, no security review, no delivery
  review. Typically one task: plan, implement, review, test.
- **A larger change** brings in specialists, but only the ones it needs: the Project Manager when the request
  must be pinned down, the Architect when the data model, an API or the structure changes, the Designer when
  the interface is reshaped, the Security Engineer when sensitive code is touched.

Whatever the size, every task is implemented on its own branch in an isolated sandbox, reviewed by the Tech
Lead before it is merged, and followed by the platform's own test run on `main`. Independent tasks are worked
on at the same time. The agents are told to change only what the request needs and to keep everything else
working, and the engineer who makes a change also writes its tests, so no separate test task is queued.

Reasoning effort follows the task: tasks the Tech Lead marks as harder get more, and a task sent back by
review is retried with more than the attempt before. An effort set on an agent under Agents → Configuration
overrides this.

- A round's documents are kept under `docs/changes/NN/`, next to the product's own documents, and its tasks are
  numbered `CN-T-001…`, so earlier rounds stay intact. The project's Overview lists every round and its request.
- The result lands in the project's local `main`. For a project connected to GitHub, publish it from the GitHub
  tab as a pull request, as before.
- One round runs at a time. Requesting a change after cancelling a round abandons that round's unfinished
  tasks.
- Sizing is the Tech Lead's judgement. The project's Overview shows what was decided for each round and why.

### Add a model provider

Either open **Settings → Model providers**, edit a provider, paste the key and press **Check connection**, or
put the key in `.env` and restart the backend:

```bash
docker compose up -d backend
```

Keys entered in the UI are encrypted at rest and never sent back to the browser. Each agent uses the default
provider and model (`claude-opus-5-5` for Anthropic) unless you change it under **Agent workforce**. For a
cheaper trial run, give the builder agents a smaller model there and set a budget on the project.

### Build something

1. **Projects → New project**. "Fill with the finance dashboard example" loads the reference project: a
   personal finance dashboard with transactions, categories, budgets, monthly analytics, charts, PostgreSQL,
   a REST API and automated tests.
2. Set a budget if you want a spending cap, then create the project and press **Start building**.
3. Watch the pipeline on the project page. **Orchestration** shows the task graph, **Agent workforce** shows
   each agent's model calls and tool executions, **Git & changes** shows commits and reviews.
4. When delivery completes, the **Preview** tab runs the app from `main`.

A paused workflow (budget reached, provider unavailable, backend restarted) resumes from its last checkpoint
with **Resume**.

## What is in the box

| Area | Summary |
|---|---|
| Agents | Project Manager, Software Architect, UI/UX Designer, Frontend, Backend and Database Engineers, QA, Security, DevOps, Tech Lead. Each has a prompt, a model, tool permissions and budgets. |
| Providers | Anthropic and OpenAI through their official SDKs, plus any OpenAI-compatible endpoint. Retries with backoff, health checks, token and cost tracking. |
| Tools | Files, shell, background servers, tests, headless browser checks, git, documents, package inspection, Tech Lead consultation. Permission-checked and audited per call. |
| Execution | Docker-in-Docker sandboxes: non-root, no capabilities, resource limits, no network by default, per-project isolation. |
| Git | A real repository per project. One branch and worktree per task, Tech Lead review, platform-performed merges, conflict handling, rollback. |
| Pipeline | Requirements → architecture and design → plan review → parallel implementation → verification and self-repair → security review → delivery. Checkpointed and resumable. |
| Command centre | Overview, Projects, Agent workforce, Task board, Orchestration, Development workspace, Testing & QA, Git & changes, Execution environments, Usage & costs, Settings. |

## Verifying the installation

Run the automated suite inside the backend container:

```bash
docker compose exec backend python -m pytest tests -q
```

It includes an end-to-end test that drives the real orchestrator, tool system, sandbox containers and git
through a complete project using a **scripted stand-in for the model** (`backend/tests/fake_llm.py`). The same
scripted run can be executed against the live platform so you can see a finished project in the UI:

```bash
docker compose exec backend python -m tests.selftest
```

This creates a project named "Self-test: scripted pipeline run". It proves the machinery works; it is not an AI
demonstration, and the project says so in its description.

## Layout

```
backend/     FastAPI application, agent engine, orchestrator, Alembic migrations, tests
runner/      execution service and the sandbox image definition
dind/        isolated Docker daemon with firewall rules
frontend/    Next.js command centre
docs/        architecture, agents, API, database, security, plan, final report
scripts/     setup.sh
```

## Configuration

`.env` (created by `scripts/setup.sh`; see `.env.example`):

| Variable | Purpose |
|---|---|
| `POSTGRES_PASSWORD`, `RUNNER_TOKEN`, `DEVFACTORY_SECRET_KEY` | Generated local secrets. The secret key encrypts stored provider keys; keep it if you keep the database. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENAI_BASE_URL` | Optional provider credentials from the environment. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client used for sign-in. Required. |
| `ALLOWED_EMAILS` | Comma-separated Google addresses allowed to sign in. Required. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth app for sign-in, linking and repository features. Optional. |
| `GITHUB_WEBHOOK_BASE_URL` | Public HTTPS address that forwards to this installation; needed only for webhooks. Optional. |
| `AUTO_RESUME_WORKFLOWS` | `true` resumes interrupted workflows automatically when the backend starts. |

Ports, all bound to 127.0.0.1: 3000 (UI), 8000 (API and WebSocket), 4100–4119 (project previews).

## Development

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
```

mounts `backend/` and `runner/app/` into their containers with live reload. For the frontend, run
`npm install && npm run dev` in `frontend/` against the backend on port 8000.

Create a migration after changing models:

```bash
docker compose exec backend alembic revision --autogenerate -m "describe the change"
```

## Documentation

- [System architecture](docs/SYSTEM_ARCHITECTURE.md)
- [Agent design](docs/AGENT_DESIGN.md)
- [Security model](docs/SECURITY_MODEL.md)
- [API specification](docs/API_SPECIFICATION.md) (interactive: http://localhost:8000/api/docs)
- [Database schema](docs/DATABASE_SCHEMA.md)
- [Implementation plan and status](docs/IMPLEMENTATION_PLAN.md)
- [Final engineering report](docs/FINAL_REPORT.md)

## Stopping and removing

```bash
docker compose down
```

keeps all data. Adding `-v` deletes the database, every project workspace and the sandbox image.
