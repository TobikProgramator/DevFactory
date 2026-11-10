export function timeAgo(iso?: string | null): string {
  if (!iso) return "–";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function clock(iso?: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function dateTime(iso?: string | null): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function tokens(n?: number | null): string {
  if (n == null) return "–";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** Costs are estimates; null means the model has no known price and we say so instead of showing $0. */
export function cost(n?: number | null): string {
  if (n == null) return "no price data";
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function duration(seconds?: number | null): string {
  if (seconds == null) return "–";
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

export function between(start?: string | null, end?: string | null): string {
  if (!start) return "–";
  return duration(((end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime()) / 1000);
}

export function humanize(s?: string | null): string {
  if (!s) return "";
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const PURPOSES: Record<string, string> = {
  prd: "Writing the requirements document", architecture: "Designing the architecture",
  design_spec: "Writing the design specification", plan: "Reviewing and planning", implement: "Implementing",
  review: "Reviewing a branch", triage: "Triaging failures", security: "Security review",
  delivery: "Delivery review", consult: "Answering a question",
};

export function purposeLabel(purpose?: string | null): string {
  return (purpose && PURPOSES[purpose]) || humanize(purpose);
}

export const ROLE_NAMES: Record<string, string> = {
  project_manager: "Project Manager", software_architect: "Software Architect", ui_ux_designer: "UI/UX Designer",
  frontend_engineer: "Frontend Engineer", backend_engineer: "Backend Engineer",
  database_engineer: "Database Engineer", qa_engineer: "QA Engineer", security_engineer: "Security Engineer",
  devops_engineer: "DevOps Engineer", tech_lead: "Tech Lead", platform: "Platform", user: "You",
};

export function roleName(role?: string | null): string {
  if (!role) return "Platform";
  return ROLE_NAMES[role] ?? humanize(role);
}
