# API specification

REST API served by the FastAPI backend under `/api`. This file is generated from the application's OpenAPI schema; the live, interactive version is at `http://localhost:8000/api/docs` and the raw schema at `/api/openapi.json`.

## Conventions

- **Authentication:** session cookie `df_session` (HttpOnly, SameSite=Lax) obtained from `/api/auth/setup` or `/api/auth/login`. Every endpoint except `/api/health` and `/api/auth/*` requires it.
- **CSRF:** every non-GET request must send the `X-CSRF-Token` header with the token returned at login (also available from `GET /api/auth/status`).
- **Errors:** JSON `{"detail": "..."}` with a meaningful status: 400 invalid or unconfirmed request, 401 not authenticated, 403 CSRF failure or forbidden, 404 not found, 409 conflict with current state, 422 validation error (FastAPI format), 429 rate limited, 502 execution service failure.
- **Confirmation for destructive operations:** deleting a project and rolling back `main` require the project name in `confirm`; unrestricted sandbox networking and non-default provider endpoints require an explicit confirmation flag.
- **Rate limiting:** fixed window per client IP in Redis (600 requests/minute; 10/minute for login and setup).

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
| POST | `/api/auth/login` | Login | `LoginIn` |
| POST | `/api/auth/logout` | Logout |  |
| POST | `/api/auth/setup` | Create the first (admin) account. Only possible while no account exists. | `Credentials` |
| GET | `/api/auth/status` | Status |  |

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

### `Credentials`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `username` | string | yes | minLength=3; maxLength=64; pattern=^[A-Za-z0-9_.-]+$ |
| `password` | string | yes | minLength=10; maxLength=256 |

### `LoginIn`

| Field | Type | Required | Constraints |
|---|---|---|---|
| `username` | string | yes | maxLength=64 |
| `password` | string | yes | maxLength=256 |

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

