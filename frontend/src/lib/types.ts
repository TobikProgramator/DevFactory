export type Json = Record<string, unknown>;

export interface EventItem {
  id: string; project_id: string | null; type: string; agent_role: string | null; task_id: string | null;
  message: string; payload: Json; created_at: string | null;
}

export interface ProjectSummary {
  id: string; name: string; slug: string; description: string; status: string; created_at: string;
  updated_at: string | null; delivered_at: string | null;
  tasks: { total: number; done: number; failed: number; active: number; by_status: Record<string, number> };
  workflow: { status: string; phase: string; pause_reason: string | null; error: string | null } | null;
  usage: { cost_usd: number | null; tokens: number; requests: number };
  running_agents: number; health: string; is_running: boolean;
}

export interface ProjectConfig {
  network_policy: string; services: string[]; max_task_iterations: number; max_repair_iterations: number;
  max_concurrent_agents: number; max_execution_seconds: number; budget_usd: number | null;
  budget_tokens: number | null; cpu_limit: number; memory_mb: number;
  ask_policy?: "never" | "blockers"; approvals?: { plan?: boolean; merge?: boolean; delivery?: boolean };
  round_budget_usd?: number | null; round_minutes?: number | null;
}

export interface Workflow {
  id: string; project_id: string; status: string; phase: string; state: Json; repair_iteration: number;
  pause_reason: string | null; error: string | null; started_at: string | null; updated_at: string | null;
  finished_at: string | null;
}

export interface ProjectDetail extends ProjectSummary {
  requirements: { id: string; kind: string; content: string }[];
  config: ProjectConfig | null;
  workflow_detail: Workflow | null;
}

export interface Task {
  id: string; project_id: string; key: string; title: string; description: string; agent_role: string;
  type: string; status: string; complexity: string; acceptance_criteria: string[]; relevant_files: string[];
  branch: string | null; iterations: number; result_summary: string | null; review_feedback: string | null;
  error: string | null; question?: string | null; escalations?: number; created_by_role: string | null; position: number; created_at: string;
  started_at: string | null; finished_at: string | null; depends_on: string[];
}

export interface AgentConfig {
  provider_config_id: string | null; model: string | null; temperature: number | null; effort: string | null;
  max_tokens: number; max_turns: number; budget_usd: number | null; budget_tokens: number | null;
  project_id: string | null;
}

export interface RunRef {
  run_id: string; project_id: string; purpose: string; task_key: string | null; task_title: string | null;
  started_at: string; finished_at: string | null; status: string;
}

export interface AgentInfo {
  role: string; name: string; description: string; icon: string; tools: string[]; builder: boolean;
  status: string; activity_detail: string | null; active_runs: number; current: RunRef | null;
  last_completed: RunRef | null; config: AgentConfig; tokens: number; cost_usd: number | null;
  requests: number; runs: number; seconds: number;
}

export interface AgentRun {
  id: string; project_id: string; agent_role: string; task_id: string | null; purpose: string; status: string;
  activity: string; activity_detail: string | null; provider: string | null; model: string | null; turns: number;
  input_tokens: number; output_tokens: number; cost_usd: number | null; error: string | null; created_at: string;
  finished_at: string | null;
}

export interface Provider {
  id: string; name: string; kind: string; base_url: string | null; default_model: string | null;
  effective_default_model: string | null; timeout_seconds: number; max_retries: number; is_default: boolean;
  enabled: boolean; key_source: string; has_stored_key: boolean; api_key_hint: string | null;
  configured: boolean; last_health: Json | null;
}

export interface TestExecution {
  id: string; project_id: string; task_id: string | null; trigger: string; kind: string; command: string;
  worktree: string; exit_code: number | null; passed: boolean; total: number | null; failed: number | null;
  skipped: number | null; duration_ms: number; output_tail: string; data: Json; created_at: string;
}

export interface Commit {
  sha: string; author: string; email: string; date: string; parents: string[]; subject: string;
  agent_role: string | null; task_key: string | null; files_changed: number | null; is_merge: boolean;
}

export interface FileEntry { path: string; type: "file" | "dir"; size?: number }
export interface DiffFile { status: string; path: string }
export interface Diff { stat: string; files: DiffFile[]; patch: string }

export interface SystemStatus {
  database: string; redis: string; runner: string; sandbox_image: string; status: string;
  sandbox_detail: string; providers_configured: string[]; llm_ready: boolean;
}
