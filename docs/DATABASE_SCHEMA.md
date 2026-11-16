# Database schema

PostgreSQL 16, managed by Alembic (`backend/alembic/versions/`). This file is generated from the SQLAlchemy models (`backend/app/models/`), so it reflects the schema the code actually uses. All primary keys are UUIDs unless noted. Every foreign key has an explicit `ON DELETE` rule; deleting a project cascades to everything it owns.

## Entity overview

### Identity and configuration

| Table | Purpose |
|---|---|
| `users` | People who can sign in. No passwords; see `user_identities`. |
| `user_identities` | External sign-in accounts (Google, GitHub) linked to a user, unique by provider and subject. Holds the encrypted GitHub token when repository access was granted. |
| `github_repo_connections` | The GitHub repository a project is connected to (one per project). A link only: no code is copied. |
| `github_webhooks` | The webhook DevFactory registered on a connected repository, with its encrypted secret and delivery status. |
| `github_deliveries` | Accepted webhook delivery ids, kept to ignore redeliveries. Payloads are not stored. |
| `user_sessions` | Server-side sessions. Only the SHA-256 of the cookie token is stored; holds the CSRF token. |
| `audit_events` | Who did what: logins, config changes, deletions, rollbacks, terminal commands. Secrets redacted. |
| `provider_configs` | Model providers. `api_key_encrypted` is Fernet ciphertext; the key is never returned by the API. |
| `system_settings` | Key/value platform settings (global concurrency, pricing overrides). |

### Projects

| Table | Purpose |
|---|---|
| `projects` | One row per software project. |
| `project_requirements` | The client's input, by kind. |
| `project_configs` | Per-project limits: network policy, services, retries, concurrency, budgets, sandbox limits. |
| `artifacts` | Versioned generated documents (PRD, architecture, plan, reports, delivery summary). |
| `events` | Persistent activity feed; every row is emitted by real backend activity. |

### Agents and work

| Table | Purpose |
|---|---|
| `agents` | Catalogue of the ten roles (seeded at startup). |
| `agent_configs` | Model settings per agent. `project_id` NULL is the global default; a row with a project overrides it. |
| `workflow_executions` | One pipeline run per project: status, current phase, JSON state, repair round counter. |
| `workflow_checkpoints` | Append-only checkpoint log written transactionally with each phase transition. |
| `tasks` | Planned work items with owner, status, acceptance criteria, branch, attempt count and review feedback. |
| `task_dependencies` | Edges of the task DAG (composite primary key). |
| `agent_runs` | One execution of an agent: purpose, model, status, token totals, structured result. |
| `agent_messages` | Sanitised transcript of each run, including agent-to-agent consultations. |
| `tool_executions` | Audit log of every tool call (ok, error or denied) with agent, project and task. |
| `api_usage` | One row per model API call: tokens by class, latency, success, estimated cost (NULL when unpriced). |

### Engineering records

| Table | Purpose |
|---|---|
| `git_commits` | Commits recorded with the responsible agent and task. |
| `merge_reviews` | Internal merge requests: Tech Lead decision, issues, merge sha or conflicts. |
| `test_executions` | Every test/build/setup/browser run in a sandbox, by agents or the platform. |
| `test_results` | Per-test-case outcomes parsed from JUnit XML. |
| `docker_environments` | Sandbox and preview containers with usage counters. |

## Tables

### `agent_configs`

| Column | Type | Null | Notes |
|---|---|---|---|
| `agent_id` | UUID | no | FK → `agents.id` ON DELETE CASCADE; indexed |
| `project_id` | UUID | yes | FK → `projects.id` ON DELETE CASCADE |
| `provider_config_id` | UUID | yes | FK → `provider_configs.id` ON DELETE SET NULL |
| `model` | VARCHAR(120) | yes |  |
| `temperature` | FLOAT | yes |  |
| `effort` | VARCHAR(16) | yes |  |
| `max_tokens` | INTEGER | no |  |
| `max_turns` | INTEGER | no |  |
| `budget_usd` | FLOAT | yes |  |
| `budget_tokens` | INTEGER | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

unique(agent_id, project_id); index `uq_agent_config_global` on (agent_id) unique, partial

### `agent_messages`

| Column | Type | Null | Notes |
|---|---|---|---|
| `agent_run_id` | UUID | no | FK → `agent_runs.id` ON DELETE CASCADE; indexed |
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `seq` | INTEGER | no |  |
| `role` | VARCHAR(16) | no |  |
| `kind` | VARCHAR(24) | no |  |
| `from_role` | VARCHAR(40) | yes |  |
| `to_role` | VARCHAR(40) | yes |  |
| `content` | TEXT | no |  |
| `data` | JSONB | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `agent_runs`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `agent_id` | UUID | no | FK → `agents.id` ON DELETE CASCADE; indexed |
| `agent_role` | VARCHAR(40) | no | indexed |
| `task_id` | UUID | yes | FK → `tasks.id` ON DELETE SET NULL; indexed |
| `workflow_id` | UUID | yes | FK → `workflow_executions.id` ON DELETE SET NULL |
| `purpose` | VARCHAR(32) | no |  |
| `status` | VARCHAR(24) | no | indexed |
| `activity` | VARCHAR(24) | no |  |
| `activity_detail` | VARCHAR(300) | yes |  |
| `provider` | VARCHAR(80) | yes |  |
| `model` | VARCHAR(120) | yes |  |
| `turns` | INTEGER | no |  |
| `input_tokens` | INTEGER | no |  |
| `output_tokens` | INTEGER | no |  |
| `cost_usd` | FLOAT | yes |  |
| `result` | JSONB | yes |  |
| `error` | TEXT | yes |  |
| `finished_at` | DATETIME | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `agents`

| Column | Type | Null | Notes |
|---|---|---|---|
| `role` | VARCHAR(40) | no | unique |
| `name` | VARCHAR(80) | no |  |
| `description` | TEXT | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `api_usage`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | yes | FK → `projects.id` ON DELETE CASCADE; indexed |
| `agent_run_id` | UUID | yes | FK → `agent_runs.id` ON DELETE SET NULL |
| `agent_role` | VARCHAR(40) | yes | indexed |
| `task_id` | CHAR(32) | yes |  |
| `provider` | VARCHAR(80) | no |  |
| `model` | VARCHAR(120) | no | indexed |
| `input_tokens` | INTEGER | no |  |
| `output_tokens` | INTEGER | no |  |
| `cache_read_tokens` | INTEGER | no |  |
| `cache_write_tokens` | INTEGER | no |  |
| `cost_usd` | FLOAT | yes |  |
| `latency_ms` | INTEGER | no |  |
| `success` | BOOLEAN | no |  |
| `error_type` | VARCHAR(80) | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `artifacts`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `kind` | VARCHAR(40) | no | indexed |
| `title` | VARCHAR(200) | no |  |
| `content` | TEXT | no |  |
| `path` | VARCHAR(400) | yes |  |
| `data` | JSONB | no |  |
| `created_by_role` | VARCHAR(40) | yes |  |
| `version` | INTEGER | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

unique(project_id, kind, version)

### `audit_events`

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | UUID | yes | FK → `users.id` ON DELETE SET NULL |
| `action` | VARCHAR(80) | no | indexed |
| `target_type` | VARCHAR(40) | yes |  |
| `target_id` | VARCHAR(80) | yes |  |
| `detail` | JSONB | no |  |
| `ip` | VARCHAR(64) | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `docker_environments`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `worktree` | VARCHAR(64) | no |  |
| `container_name` | VARCHAR(120) | no |  |
| `kind` | VARCHAR(16) | no |  |
| `status` | VARCHAR(24) | no |  |
| `image` | VARCHAR(160) | yes |  |
| `host_port` | INTEGER | yes |  |
| `limits` | JSONB | no |  |
| `exec_count` | INTEGER | no |  |
| `exec_seconds` | FLOAT | no |  |
| `last_used_at` | DATETIME | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

unique(project_id, container_name)

### `events`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | yes | FK → `projects.id` ON DELETE CASCADE; indexed |
| `type` | VARCHAR(48) | no | indexed |
| `agent_role` | VARCHAR(40) | yes |  |
| `task_id` | CHAR(32) | yes |  |
| `message` | TEXT | no |  |
| `payload` | JSONB | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `git_commits`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `sha` | VARCHAR(40) | no |  |
| `branch` | VARCHAR(160) | no |  |
| `message` | TEXT | no |  |
| `author_role` | VARCHAR(40) | yes | indexed |
| `task_id` | UUID | yes | FK → `tasks.id` ON DELETE SET NULL |
| `files` | JSONB | no |  |
| `is_merge` | BOOLEAN | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

unique(project_id, sha)

### `merge_reviews`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `task_id` | UUID | yes | FK → `tasks.id` ON DELETE CASCADE; indexed |
| `branch` | VARCHAR(160) | no |  |
| `reviewer_run_id` | UUID | yes | FK → `agent_runs.id` ON DELETE SET NULL |
| `decision` | VARCHAR(24) | yes |  |
| `summary` | TEXT | no |  |
| `issues` | JSONB | no |  |
| `diff_stat` | TEXT | no |  |
| `status` | VARCHAR(24) | no | indexed |
| `merge_sha` | VARCHAR(40) | yes |  |
| `conflicts` | JSONB | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `project_configs`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; unique |
| `network_policy` | VARCHAR(16) | no |  |
| `services` | JSONB | no |  |
| `max_task_iterations` | INTEGER | no |  |
| `max_repair_iterations` | INTEGER | no |  |
| `max_concurrent_agents` | INTEGER | no |  |
| `max_execution_seconds` | INTEGER | no |  |
| `budget_usd` | FLOAT | yes |  |
| `budget_tokens` | INTEGER | yes |  |
| `cpu_limit` | FLOAT | no |  |
| `memory_mb` | INTEGER | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `project_requirements`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `kind` | VARCHAR(32) | no |  |
| `content` | TEXT | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `projects`

| Column | Type | Null | Notes |
|---|---|---|---|
| `owner_id` | UUID | yes | FK → `users.id` ON DELETE SET NULL; indexed |
| `name` | VARCHAR(120) | no |  |
| `slug` | VARCHAR(140) | no | unique |
| `description` | TEXT | no |  |
| `status` | VARCHAR(24) | no | indexed |
| `updated_at` | DATETIME | yes |  |
| `delivered_at` | DATETIME | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `provider_configs`

| Column | Type | Null | Notes |
|---|---|---|---|
| `name` | VARCHAR(80) | no | unique |
| `kind` | VARCHAR(32) | no |  |
| `base_url` | VARCHAR(500) | yes |  |
| `api_key_encrypted` | TEXT | yes |  |
| `api_key_hint` | VARCHAR(16) | yes |  |
| `default_model` | VARCHAR(120) | yes |  |
| `timeout_seconds` | INTEGER | no |  |
| `max_retries` | INTEGER | no |  |
| `is_default` | BOOLEAN | no |  |
| `enabled` | BOOLEAN | no |  |
| `extra` | JSONB | no |  |
| `last_health` | JSONB | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `system_settings`

| Column | Type | Null | Notes |
|---|---|---|---|
| `key` | VARCHAR(80) | no | PK |
| `value` | JSONB | no |  |

### `task_dependencies`

| Column | Type | Null | Notes |
|---|---|---|---|
| `task_id` | UUID | no | PK; FK → `tasks.id` ON DELETE CASCADE |
| `depends_on_id` | UUID | no | PK; FK → `tasks.id` ON DELETE CASCADE; indexed |

### `tasks`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `key` | VARCHAR(24) | no |  |
| `title` | VARCHAR(240) | no |  |
| `description` | TEXT | no |  |
| `agent_role` | VARCHAR(40) | no | indexed |
| `type` | VARCHAR(24) | no |  |
| `status` | VARCHAR(24) | no | indexed |
| `complexity` | VARCHAR(8) | no |  |
| `acceptance_criteria` | JSONB | no |  |
| `relevant_files` | JSONB | no |  |
| `branch` | VARCHAR(160) | yes |  |
| `worktree` | VARCHAR(64) | yes |  |
| `iterations` | INTEGER | no |  |
| `result_summary` | TEXT | yes |  |
| `review_feedback` | TEXT | yes |  |
| `error` | TEXT | yes |  |
| `parent_task_id` | UUID | yes | FK → `tasks.id` ON DELETE SET NULL |
| `created_by_role` | VARCHAR(40) | yes |  |
| `position` | INTEGER | no |  |
| `started_at` | DATETIME | yes |  |
| `finished_at` | DATETIME | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

unique(project_id, key)

### `test_executions`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `task_id` | UUID | yes | FK → `tasks.id` ON DELETE SET NULL |
| `agent_run_id` | UUID | yes | FK → `agent_runs.id` ON DELETE SET NULL |
| `trigger` | VARCHAR(16) | no |  |
| `kind` | VARCHAR(24) | no |  |
| `command` | TEXT | no |  |
| `worktree` | VARCHAR(64) | no |  |
| `exit_code` | INTEGER | yes |  |
| `passed` | BOOLEAN | no |  |
| `total` | INTEGER | yes |  |
| `failed` | INTEGER | yes |  |
| `skipped` | INTEGER | yes |  |
| `duration_ms` | INTEGER | no |  |
| `output_tail` | TEXT | no |  |
| `data` | JSONB | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `test_results`

| Column | Type | Null | Notes |
|---|---|---|---|
| `execution_id` | UUID | no | FK → `test_executions.id` ON DELETE CASCADE; indexed |
| `name` | VARCHAR(400) | no |  |
| `classname` | VARCHAR(400) | yes |  |
| `outcome` | VARCHAR(16) | no |  |
| `duration_ms` | INTEGER | no |  |
| `message` | TEXT | yes |  |
| `id` | UUID | no | PK |

### `tool_executions`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `agent_run_id` | UUID | yes | FK → `agent_runs.id` ON DELETE CASCADE; indexed |
| `agent_role` | VARCHAR(40) | no | indexed |
| `task_id` | UUID | yes | FK → `tasks.id` ON DELETE SET NULL |
| `tool` | VARCHAR(48) | no | indexed |
| `input` | JSONB | no |  |
| `output_summary` | TEXT | no |  |
| `status` | VARCHAR(16) | no |  |
| `duration_ms` | INTEGER | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `user_sessions`

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | UUID | no | FK → `users.id` ON DELETE CASCADE; indexed |
| `token_hash` | VARCHAR(64) | no | unique |
| `csrf_token` | VARCHAR(64) | no |  |
| `expires_at` | DATETIME | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `users`

| Column | Type | Null | Notes |
|---|---|---|---|
| `username` | VARCHAR(64) | no | unique |
| `email` | VARCHAR(320) | yes | unique |
| `display_name` | VARCHAR(200) | yes |  |
| `avatar_url` | TEXT | yes |  |
| `is_active` | BOOLEAN | no |  |
| `is_admin` | BOOLEAN | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `user_identities`

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | UUID | no | FK users.id, indexed |
| `provider` | VARCHAR(32) | no | unique with subject |
| `subject` | VARCHAR(255) | no | the provider's stable account id |
| `email` | VARCHAR(320) | yes |  |
| `last_login_at` | DATETIME | yes |  |
| `login` | VARCHAR(100) | yes | display handle (GitHub login); never the key |
| `access_token_encrypted` | TEXT | yes | GitHub token, Fernet-encrypted; never returned by an API |
| `scopes` | VARCHAR(400) | yes | scopes GitHub granted, space-separated |
| `token_updated_at` | DATETIME | yes | when access was granted |
| `token_checked_at` | DATETIME | yes | when GitHub last accepted or rejected the token |
| `token_error` | VARCHAR(200) | yes | set when GitHub rejected the token |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `github_repo_connections`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK projects.id, unique |
| `connected_by` | UUID | yes | FK users.id |
| `repo_id` | BIGINT | no | GitHub's numeric repository id, indexed; survives renames |
| `owner`, `name` | VARCHAR(100) | no |  |
| `private` | BOOLEAN | no |  |
| `default_branch` | VARCHAR(255) | yes | null for an empty repository |
| `html_url` | VARCHAR(400) | no |  |
| `description` | TEXT | yes |  |
| `permissions` | JSONB | no | as seen by whoever last synced |
| `synced_at` | DATETIME | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `github_webhooks`

| Column | Type | Null | Notes |
|---|---|---|---|
| `connection_id` | UUID | no | FK github_repo_connections.id, unique |
| `created_by` | UUID | yes | FK users.id |
| `hook_id` | BIGINT | no | GitHub's id for the hook |
| `secret_encrypted` | TEXT | no | Fernet-encrypted signing secret |
| `events` | JSONB | no | subscribed event names |
| `callback_url` | VARCHAR(500) | no |  |
| `last_delivery_at` | DATETIME | yes |  |
| `last_event` | VARCHAR(80) | yes | e.g. `pull_request.opened` |
| `last_error` | VARCHAR(200) | yes | e.g. an invalid signature was rejected |
| `deliveries` | BIGINT | no | accepted deliveries |
| `id` | UUID | no | PK; also the id in the callback URL |
| `created_at` | DATETIME | no | indexed |

### `github_deliveries`

| Column | Type | Null | Notes |
|---|---|---|---|
| `webhook_id` | UUID | no | FK github_webhooks.id, indexed |
| `delivery_id` | VARCHAR(80) | no | unique; GitHub's `X-GitHub-Delivery` |
| `event` | VARCHAR(60) | no |  |
| `action` | VARCHAR(60) | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `workflow_checkpoints`

| Column | Type | Null | Notes |
|---|---|---|---|
| `workflow_id` | UUID | no | FK → `workflow_executions.id` ON DELETE CASCADE; indexed |
| `seq` | INTEGER | no |  |
| `phase` | VARCHAR(32) | no |  |
| `note` | TEXT | no |  |
| `state` | JSONB | no |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

### `workflow_executions`

| Column | Type | Null | Notes |
|---|---|---|---|
| `project_id` | UUID | no | FK → `projects.id` ON DELETE CASCADE; indexed |
| `status` | VARCHAR(24) | no | indexed |
| `phase` | VARCHAR(32) | no |  |
| `state` | JSONB | no |  |
| `repair_iteration` | INTEGER | no |  |
| `pause_reason` | TEXT | yes |  |
| `error` | TEXT | yes |  |
| `started_at` | DATETIME | yes |  |
| `updated_at` | DATETIME | yes |  |
| `finished_at` | DATETIME | yes |  |
| `id` | UUID | no | PK |
| `created_at` | DATETIME | no | indexed |

