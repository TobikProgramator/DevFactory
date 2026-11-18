import { type DateFormat, formatPrefs } from "./prefs";

export function timeAgo(iso?: string | null): string {
  if (!iso) return "–";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function parts(d: Date, opts: Intl.DateTimeFormatOptions, locale: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat(locale, { timeZone: formatPrefs().timeZone, ...opts }).formatToParts(d)) out[p.type] = p.value;
  return out;
}

/** Time of day, in the user's time zone; 12-hour only for the US date format. */
export function clock(iso?: string | null): string {
  if (!iso) return "";
  const { timeZone, dateFormat } = formatPrefs();
  return new Date(iso).toLocaleTimeString(dateFormat === "us" ? "en-US" : "en-GB",
    { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: dateFormat === "us", timeZone });
}

/** Date and time in the user's chosen format and time zone. */
export function dateTime(iso?: string | null): string {
  return formatDateTime(iso, formatPrefs());
}

/** Date and time in an explicit format and zone (Settings previews a format before it is saved). */
export function formatDateTime(iso: string | null | undefined, opts: { dateFormat: DateFormat; timeZone?: string }): string {
  if (!iso) return "–";
  const d = new Date(iso);
  const { timeZone, dateFormat } = opts;
  const hm = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  if (dateFormat === "iso") {
    const p = parts(d, { year: "numeric", month: "2-digit", day: "2-digit", ...hm, timeZone }, "en-GB");
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  }
  if (dateFormat === "eu") {
    const p = parts(d, { year: "numeric", month: "2-digit", day: "2-digit", ...hm, timeZone }, "en-GB");
    return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
  }
  if (dateFormat === "us") {
    return d.toLocaleString("en-US", { month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone });
  }
  return d.toLocaleString("en-GB", { month: "short", day: "numeric", ...hm, timeZone });
}

/** A calendar date only, in the user's chosen format. */
export function dateOnly(iso?: string | null): string {
  if (!iso) return "–";
  const d = new Date(iso);
  const { timeZone, dateFormat } = formatPrefs();
  const p = parts(d, { year: "numeric", month: "2-digit", day: "2-digit" }, "en-GB");
  if (dateFormat === "iso") return `${p.year}-${p.month}-${p.day}`;
  if (dateFormat === "eu") return `${p.day}.${p.month}.${p.year}`;
  if (dateFormat === "us") return d.toLocaleDateString("en-US", { timeZone });
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone });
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
  delivery: "Delivery review", consult: "Answering a question", unblock: "Unblocking a stuck task",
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
