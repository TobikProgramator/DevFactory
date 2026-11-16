# API specification

REST API served by the FastAPI backend under `/api`. This file is generated from the application's OpenAPI schema; the live, interactive version is at `http://localhost:8000/api/docs` and the raw schema at `/api/openapi.json`.

## Conventions

- **Authentication:** session cookie `df_session` (HttpOnly, SameSite=Lax) obtained by signing in with Google (`GET /api/auth/google/start`, which returns to `/api/auth/google/callback`). Every endpoint except `/api/health` and `/api/auth/*` requires it.
- **CSRF:** every non-GET request must send the `X-CSRF-Token` header from `GET /api/auth/status`.
- **Errors:** JSON `{"detail": "..."}` with a meaningful status: 400 invalid or unconfirmed request, 401 not authenticated, 403 CSRF failure or forbidden, 404 not found, 409 conflict with current state, 422 validation error (FastAPI format), 429 rate limited, 502 execution service failure.
- **Confirmation for destructive operations:** deleting a project and rolling back `main` require the project name in `confirm`; unrestricted sandbox networking and non-default provider endpoints require an explicit confirmation flag.
- **Rate limiting:** fixed window per client IP in Redis (600 requests/minute; 10/minute for sign-in).

## WebSocket

`GET /ws` (optionally `?project_id=<uuid>`). Authenticated by the session cookie and restricted to the frontend origin. The server pushes one JSON object per event:

```json
{"id": "uuid", "type": "merge_completed", "message": "T-003 merged into main (fd06e7c9c)",
 "project_id": "uuid", "agent_role": "tech_lead", "task_id": "uuid", "payload": {}, "created_at": "..."}
```

Event types include `agent_started`, `agent_completed`, `agent_failed`, `task_assigned`, `task_started`, `task_completed`, `task_failed`, `task_blocked`, `file_created`, `file_modified`, `file_deleted`, `command_executed`, `tests_passed`, `tests_failed`, `browser_checked`, `commit_created`, `review_requested`, `review_approved`, `review_changes_requested`, `merge_completed`, `merge_conflict`, `agent_requested_assistance`, `tool_denied`, `budget_exceeded`, `provider_unavailable`, `checkpoint`, `phase_started`, `phase_completed`, `verification_passed`, `verification_failed`, `repair_tasks_created`, `workflow_paused`, `workflow_interrupted`, `workflow_completed`, `preview_started`, `project_delivered`.

## Endpoints

### Auth

| Method | Path | Description | Request body |
|---|---|---|---|
| GET | `/api/auth/google/start` | Redirect to Google sign-in (PKCE, state, nonce). |  |
| GET | `/api/auth/google/callback` | Google redirect target: validates, applies the allowlist, opens a session and redirects to `/` (or `/?auth_error=<code>`). |  |
| GET | `/api/auth/github/start` | Redirect to GitHub sign-in (state, PKCE, identity scopes only). |  |
| POST | `/api/auth/github/link` | Start linking GitHub to the signed-in account; returns `authorize_url`. `access` is `identity` or `repositories`. |  |
| GET | `/api/auth/github/callback` | GitHub redirect target for both flows. Sign-in ends at `/` (or `/?auth_error=<code>`); linking ends at `/settings?section=integrations&github=linked` (or `&github_error=<code>`). |  |
| POST | `/api/auth/logout` | Logout |  |
| GET | `/api/auth/status` | Whether the caller is signed in, the user, the CSRF token, and whether Google sign-in is configured |  |

### Rounds of work

| Method | Path | Summary |
|---|---|---|
| GET | `/api/projects/{project_id}/workflow/readiness` | Whether every agent has a provider and model, and whether the project has a brief; `problems` says what is missing |
| PUT | `/api/projects/{project_id}/brief` | Set what the agents should do (until the requirements have been written from it) |
| POST | `/api/projects/{project_id}/workflow/start` · `resume` | Start or resume; 409 with `code: not_ready` and `problems` when something is missing |
| POST | `/api/projects/{project_id}/changes` | Request a change (`request`): starts a new round of work on a project whose last round is finished. `mode` is `auto` (default: the Tech Lead sizes it and involves only the agents needed) or `full` (the whole process) |
| GET | `/api/projects/{project_id}/rounds` | Every round, newest first: number, request, status, and for a change the decided `mode` (`quick` or `full`), the specialists involved (`team`) and the reason (`sizing`) |

### Account

| Method | Path | Summary |
|---|---|---|
| GET | `/api/me` | Profile, linked identities (credentials described, never returned) and preferences |
| PATCH | `/api/me` | Change the display name |
| PUT | `/api/me/preferences` | Partial update of preferences |
| GET | `/api/me/sessions` | Active sessions |
| DELETE | `/api/me/sessions/{id}` | Revoke one of your other sessions |
| POST | `/api/me/sessions/revoke-others` | Revoke every session but this one |
| GET | `/api/me/alerts` | Recent security events |

### GitHub

GitHub calls are made with the caller's own stored credential. Errors carry a `code` next to `detail`:
`not_linked`, `no_repository_access`, `credential_invalid` (all 409), `forbidden` (403), `not_found` (404),
`rate_limited` (429), `rejected` (422), `invalid_input` (422), `github_unavailable` / `github_unreachable` (502),
`github_timeout` (504).

Every endpoint marked **confirm** changes something on GitHub (or the connection) and requires a `confirm`
value naming the target, in the JSON body for POST/PUT/PATCH and as a query parameter for DELETE. Without the
exact value the answer is 428 and nothing is sent to GitHub. `P` stands for `/api/projects/{project_id}/github`.

| Method | Path | Summary | confirm |
|---|---|---|---|
| GET | `/api/github/status` | Whether GitHub is configured and linked, granted scopes, credential state |  |
| POST | `/api/github/verify` | Ask GitHub whether the stored credential still works |  |
| GET | `/api/github/repos` | Repositories the account can reach (`q`, `visibility`, `page`, `per_page`) |  |
| GET | `/api/github/owners` | Accounts a repository can be created under, and the initialisation templates offered |  |
| POST | `/api/github/repos` | Create a repository (`owner`, `name`, `private`, `description`, `readme`, `gitignore_template`, `license_template`) | `create <private\|public> repository <owner>/<name>` |
| POST | `/api/github/import` | Create a project from a repository: connect it, download the default branch and start local `main` from it (`owner`, `name`, `project_name`, `task`) | `import <owner>/<repo> as a new project` |
| DELETE | `/api/github/access` | Delete and revoke the stored credential | `remove repository access` |
| DELETE | `/api/github/link` | Unlink GitHub (refused if it is the only sign-in method) | `unlink github` |
| GET | `P` | Connection, how local `main` relates to the last fetch (`local`), webhook and the caller's GitHub state |  |
| PUT | `P` | Connect a repository (`owner`, `name`) | `connect <owner>/<repo>` |
| DELETE | `P` | Disconnect | `disconnect <owner>/<repo>` |
| POST | `P/sync` | Refresh stored metadata from GitHub |  |
| POST | `P/fetch` | Download the default branch into the local mirror branch `github/<branch>`; changes nothing else |  |
| POST | `P/update-main` | Fast-forward local `main` to the fetched commit `sha` (or start an empty project from it). Refused if `main` has other work or a workflow is running | `update local main to <repo>@<first 12 of commit>` |
| GET | `P/summary` | Open issues and pull requests, latest workflow run and Pages status, live |  |
| GET | `P/published` | Open pull requests from `devfactory/*` branches with their checks and reviews |  |
| GET | `P/branches`, `P/commits`, `P/commits/{sha}`, `P/contents` | Browse code |  |
| GET | `P/issues`, `P/issues/meta`, `P/issues/{n}` | Issues, labels, milestones, assignees, comments |  |
| POST | `P/issues` | Create an issue | `create issue in <repo>` |
| POST | `P/issues/{n}/comments` | Comment on an issue or pull request | `comment on <repo>#<n>` |
| PATCH | `P/issues/{n}` | Close or reopen | `close <repo>#<n>` / `reopen <repo>#<n>` |
| GET | `P/pulls`, `P/pulls/{n}` | Pull requests; detail includes commits, files, reviews, checks and merge state |  |
| POST | `P/pulls` | Open a pull request | `open pull request <repo> <head> -> <base>` |
| POST | `P/pulls/{n}/reviews` | Submit a review | `approve\|request changes\|comment <repo>#<n>` |
| PUT | `P/pulls/{n}/merge` | Merge (`method`, and the reviewed head `sha`) | `<method> <repo>#<n>` |
| GET | `P/actions/workflows`, `P/actions/runs`, `P/actions/runs/{id}`, `P/actions/jobs/{id}/logs` | Workflows, runs, jobs, steps and the end of a job log |  |
| POST | `P/actions/runs/{id}/rerun` | Re-run all or failed jobs | `rerun <repo> run <id>` |
| POST | `P/actions/runs/{id}/cancel` | Cancel a run | `cancel <repo> run <id>` |
| POST | `P/actions/workflows/{id}/dispatch` | Start a workflow on a ref | `run workflow <id> on <repo>@<ref>` |
| GET | `P/pages` | Pages status, builds and deployments |  |
| POST | `P/pages` | Enable Pages from a branch | `enable pages for <repo> from <branch>:<path>` |
| PUT | `P/pages` | Change domain, HTTPS or source | `update pages for <repo>: <changes>` |
| POST | `P/pages/builds` | Request a build | `deploy pages for <repo>` |
| GET | `P/projects` | GitHub Projects linked to the repository (read-only) |  |
| POST | `P/webhook` | Register a webhook (needs `GITHUB_WEBHOOK_BASE_URL`) | `register webhook on <repo>` |
| DELETE | `P/webhook` | Remove it | `remove webhook from <repo>` |
| GET | `P/publish` | Preview pushing a local branch: target branch, commits, changes, and the `confirm` value |  |
| POST | `P/publish` | Push the branch (never the default or a protected branch, never forced) | `push <repo>:<branch>@<first 12 of commit>` |
| POST | `/api/github/webhooks/{id}` | GitHub's deliveries. No session; authenticated by `X-Hub-Signature-256`. |  |

### Projects

| Method | Path | Description | Request body |
|---|---|---|---|
| GET | `/api/projects` | List Projects |  |
| POST | `/api/projects` | Create Project | `ProjectIn` |
| DELETE | `/api/projects/{project_id}` | Destructive: requires the caller to repeat the project name. Removes containers, volumes and files. |  |
| GET | `/api/projects/{project_id}` | Get Project Detail |  |
| GET | `/api/projects/{project_id}/artifacts` | List Artifacts |  |
| PATCH | `/api/projects/{project_id}/config` | Update Config | `ProjectConfigIn` |
| GET | `/api/projects/{project_id}/events` | Project Events |  |
| GET | `/api/projects/{project_id}/graph` | Nodes and edges for the orchestration view: agents, tasks, dependencies and real communications. |  |

### Providers

| Method | Path | Description | Request body |
|---|---|---|---|
| GET | `/api/providers` | List Providers |  |
| POST | `/api/providers` | Create Provider | `ProviderIn` |
| DELETE | `/api/providers/{provider_id}` | Delete Provider |  |
| PATCH | `/api/providers/{provider_id}` | Update Provider | `ProviderPatch` |
| POST | `/api/providers/{provider_id}/health` | Live check against the provider (lists models; costs nothing). Never reports success without a real call. |  |
| GET | `/api/providers/{provider_id}/models` | List Models |  |

### System

| Method | Path | Description | Request body |
|---|---|---|---|
| GET | `/api/audit` | Audit Log |  |
| GET | `/api/events` | Global Events |  |
| GET | `/api/health` | Unauthenticated liveness/readiness. Reports component state only; no configuration details. |  |
| GET | `/api/overview` | Overview |  |
| GET | `/api/settings` | Get Settings Api |  |
| PUT | `/api/settings` | Put Settings | `SettingsIn` |
| GET | `/api/system/status` | System Status |  |

### Usage

| Method | Path | Description | Request body |
|---|---|---|---|
| GET | `/api/usage/pricing` | Pricing Table |  |
| GET | `/api/usage/summary` | Summary |  |

### Work

| Method | Path | Description | Request body |
|---|---|---|---|
| GET | `/api/agent-runs` | List Runs |  |
| GET | `/api/agent-runs/{run_id}` | Sanitised view of one run: the brief, model replies, and every tool call with its result summary. |  |
| GET | `/api/agents` | List Agents |  |
| GET | `/api/agents/{role}` | Get Agent |  |
| PUT | `/api/agents/{role}/config` | Set Agent Config | `AgentConfigIn` |
| GET | `/api/projects/{project_id}/workflow` | Get Workflow |  |
| POST | `/api/projects/{project_id}/workflow/{action}` | Control Workflow |  |
| GET | `/api/tasks` | List Tasks |  |
| GET | `/api/tasks/{task_id}` | Get Task |  |
| POST | `/api/tasks/{task_id}/retry` | Human override: give a failed or blocked task a fresh retry budget. Runs when the workflow resumes. |  |
| GET | `/api/tool-executions` | List Tool Executions |  |

### Workspace

| Method | Path | Description | Request body |
|---|---|---|---|
| GET | `/api/environments` | Live container state from the execution service joined with persisted usage metadata. |  |
| GET | `/api/projects/{project_id}/artifact-file` | Artifact File |  |
| DELETE | `/api/projects/{project_id}/environments/{worktree}` | Stop and remove a sandbox container. Workspace files are kept; it is recreated on next use. |  |
| GET | `/api/projects/{project_id}/files/content` | File Content |  |
| GET | `/api/projects/{project_id}/files/history` | Commits that touched a file, with the agent responsible for each. |  |
| POST | `/api/projects/{project_id}/files/search` | File Search | `SearchIn` |
| GET | `/api/projects/{project_id}/files/tree` | File Tree |  |
| GET | `/api/projects/{project_id}/git/commits` | Git Commits |  |
| GET | `/api/projects/{project_id}/git/commits/{sha}` | Git Commit |  |
| GET | `/api/projects/{project_id}/git/diff` | Git Diff |  |
| GET | `/api/projects/{project_id}/git/reviews` | Git Reviews |  |
| POST | `/api/projects/{project_id}/git/rollback` | Destructive: reset main to an earlier commit. Requires the project name as confirmation. | `RollbackIn` |
| GET | `/api/projects/{project_id}/preview` | Preview Status |  |
| POST | `/api/projects/{project_id}/preview/{action}` | Preview Control |  |
| POST | `/api/projects/{project_id}/terminal` | Run a command in the project's sandbox on the user's behalf (never on the host). | `TerminalIn` |
| POST | `/api/projects/{project_id}/tests/run` | Run the project's manifest (setup, tests, build) on main now. Results arrive as events and test rows. |  |
| GET | `/api/projects/{project_id}/worktrees` | Worktrees |  |
| GET | `/api/tests` | List Tests |  |
| GET | `/api/tests/{execution_id}` | Get Test |  |

## Request schemas

### `AgentConfigIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `provider_config_id` | string/null | no |  |
| `model` | string/null | no | maxLength=120 |
| `temperature` | number/null | no | minimum=0.0; maximum=2.0 |
| `effort` | string/null | no | one of low, medium, high, xhigh, max |
| `max_tokens` | integer | no | minimum=256.0; maximum=128000.0; default=16000 |
| `max_turns` | integer | no | minimum=1.0; maximum=300.0; default=60 |
| `budget_usd` | number/null | no | minimum=0.0 |
| `budget_tokens` | integer/null | no | minimum=0.0 |

### `ProjectConfigIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `network_policy` | string/null | no | one of off, installs, full |
| `services` | array/null | no |  |
| `max_task_iterations` | integer/null | no | minimum=1.0; maximum=10.0 |
| `max_repair_iterations` | integer/null | no | minimum=0.0; maximum=10.0 |
| `max_concurrent_agents` | integer/null | no | minimum=1.0; maximum=8.0 |
| `max_execution_seconds` | integer/null | no | minimum=30.0; maximum=3600.0 |
| `budget_usd` | number/null | no | minimum=0.0 |
| `budget_tokens` | integer/null | no | minimum=0.0 |
| `cpu_limit` | number/null | no | maximum=8.0 |
| `memory_mb` | integer/null | no | minimum=512.0; maximum=8192.0 |
| `clear_budget_usd` | boolean | no | default=False |
| `clear_budget_tokens` | boolean | no | default=False |
| `confirm_full_network` | boolean | no | default=False |

### `ProjectIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | yes | minLength=2; maxLength=120 |
| `description` | string | yes | minLength=10; maxLength=20000 |
| `requirements` | string | no | maxLength=50000; default= |
| `tech_stack` | string | no | maxLength=5000; default= |
| `design_references` | string | no | maxLength=10000; default= |
| `constraints` | string | no | maxLength=10000; default= |
| `config` | ProjectConfigIn | no | default={'clear_budget_usd': False, 'clear_budget_tokens': False, 'confirm_full_network': False} |

### `ProviderIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string | yes | minLength=2; maxLength=80 |
| `kind` | string | yes | one of anthropic, openai, openai_compatible |
| `base_url` | string/null | no | maxLength=500 |
| `api_key` | string/null | no | maxLength=500 |
| `default_model` | string/null | no | maxLength=120 |
| `timeout_seconds` | integer | no | minimum=10.0; maximum=3600.0; default=600 |
| `max_retries` | integer | no | minimum=0.0; maximum=10.0; default=4 |
| `is_default` | boolean | no | default=False |
| `enabled` | boolean | no | default=True |
| `confirm_external` | boolean | no | default=False |

### `ProviderPatch`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `name` | string/null | no | maxLength=80 |
| `base_url` | string/null | no | maxLength=500 |
| `api_key` | string/null | no | maxLength=500 |
| `clear_api_key` | boolean | no | default=False |
| `default_model` | string/null | no | maxLength=120 |
| `timeout_seconds` | integer/null | no | minimum=10.0; maximum=3600.0 |
| `max_retries` | integer/null | no | minimum=0.0; maximum=10.0 |
| `is_default` | boolean/null | no |  |
| `enabled` | boolean/null | no |  |
| `confirm_external` | boolean | no | default=False |

### `RollbackIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `sha` | string | yes | minLength=7; maxLength=40; pattern=^[0-9a-f]+$ |
| `confirm` | string | yes |  |

### `SearchIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `pattern` | string | yes | minLength=1; maxLength=500 |
| `worktree` | string | no | default=main |
| `glob` | string/null | no |  |

### `SettingsIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `max_concurrent_agents` | integer/null | no | minimum=1.0; maximum=16.0 |
| `pricing` | object/null | no |  |

### `TerminalIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `command` | string | yes | minLength=1; maxLength=4000 |
| `worktree` | string | no | maxLength=64; default=main |
| `install` | boolean | no | default=False |
| `timeout_seconds` | integer | no | minimum=1.0; maximum=1800.0; default=120 |

