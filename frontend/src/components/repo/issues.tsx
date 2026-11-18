"use client";

import { CheckCircle2, CircleDot, CircleSlash, Columns3, List, Search, XCircle } from "lucide-react";
import * as React from "react";

import { cn } from "@/lib/cn";
import { humanize, roleName, timeAgo } from "@/lib/format";
import { ROLE_ORDER } from "@/lib/roles";
import { TONE_TEXT, tone } from "@/lib/status";
import type { Task } from "@/lib/types";
import { useQueryParam } from "@/lib/url";

import { RoleBadge } from "../role-icon";
import { TaskBoard, TaskDetail } from "../task-board";
import { Empty } from "../ui/primitives";

const CLOSED = new Set(["done", "cancelled"]);
const SIZE_ORDER = ["XS", "S", "M", "L", "XL"];

function StateIcon({ t }: { t: Task }) {
  if (t.status === "done") return <CheckCircle2 className="h-4 w-4 text-violet" aria-label="Closed: done" />;
  if (t.status === "cancelled") return <CircleSlash className="h-4 w-4 text-faint" aria-label="Closed: cancelled" />;
  if (t.status === "failed" || t.status === "blocked") return <XCircle className="h-4 w-4 text-rose" aria-label={humanize(t.status)} />;
  return <CircleDot className={cn("h-4 w-4", t.status === "pending" ? "text-mint" : TONE_TEXT[tone(t.status)])} aria-label={`Open: ${humanize(t.status)}`} />;
}

function Label({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full border border-line px-2 text-2xs font-medium leading-[18px] text-muted", className)}>{children}</span>;
}

/** GitHub-style issue list over the agents' tasks, with a board view. Labels, assignees and sizes are real task fields. */
export function IssuesView({ tasks, projectNames }: { tasks: Task[]; projectNames?: Record<string, string> }) {
  const [view, setView] = useQueryParam("view");
  const [issue, setIssue] = useQueryParam("issue");
  const [state, setState] = React.useState<"open" | "closed">(() => (tasks.length && tasks.every((t) => CLOSED.has(t.status)) ? "closed" : "open"));
  const [q, setQ] = React.useState("");
  const [label, setLabel] = React.useState("");
  const [assignee, setAssignee] = React.useState("");
  const [status, setStatus] = React.useState("");
  const [size, setSize] = React.useState("");
  const [sort, setSort] = React.useState<"newest" | "oldest" | "key">("key");

  const types = [...new Set(tasks.map((t) => t.type))].sort();
  const statuses = [...new Set(tasks.map((t) => t.status))].sort();
  const sizes = [...new Set(tasks.map((t) => t.complexity))].sort((a, b) => SIZE_ORDER.indexOf(a) - SIZE_ORDER.indexOf(b));
  const roles = ROLE_ORDER.filter((r) => tasks.some((t) => t.agent_role === r));
  const byKey = Object.fromEntries(tasks.map((t) => [t.key, t]));

  const filtered = tasks.filter((t) => {
    if (q) {
      const h = `${t.key} ${t.title} ${t.description} ${t.type} ${t.agent_role}`.toLowerCase();
      if (!q.toLowerCase().split(/\s+/).every((w) => h.includes(w))) return false;
    }
    return (!label || t.type === label) && (!assignee || t.agent_role === assignee) && (!status || t.status === status) && (!size || t.complexity === size);
  });
  const open = filtered.filter((t) => !CLOSED.has(t.status));
  const closed = filtered.filter((t) => CLOSED.has(t.status));
  const shown = (state === "open" ? open : closed).slice().sort((a, b) =>
    sort === "key" ? a.position - b.position || a.key.localeCompare(b.key)
      : sort === "newest" ? b.created_at.localeCompare(a.created_at) : a.created_at.localeCompare(b.created_at));
  const filtersOn = !!(q || label || assignee || status || size);
  const board = view === "board";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-faint" aria-hidden />
          <input className="field h-8 pl-8" placeholder="Search issues by key, title or text" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search issues" />
        </label>
        <div className="flex rounded-md border border-line p-0.5" role="group" aria-label="Layout">
          <button onClick={() => setView(null)} aria-pressed={!board} className={cn("flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium", !board ? "bg-raised text-ink" : "text-muted hover:text-ink")}><List className="h-3.5 w-3.5" aria-hidden />List</button>
          <button onClick={() => setView("board")} aria-pressed={board} className={cn("flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium", board ? "bg-raised text-ink" : "text-muted hover:text-ink")}><Columns3 className="h-3.5 w-3.5" aria-hidden />Board</button>
        </div>
      </div>

      {board ? (
        <TaskBoard tasks={filtered} projectNames={projectNames} onOpen={(id) => setIssue(id)} />
      ) : (
        <div className="panel overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-raised/30 px-3.5 py-2.5">
            <div className="flex items-center gap-3 text-sm">
              <button onClick={() => setState("open")} className={cn("flex items-center gap-1.5", state === "open" ? "font-semibold text-ink" : "text-muted hover:text-ink")}>
                <CircleDot className="h-4 w-4" aria-hidden />{open.length} Open
              </button>
              <button onClick={() => setState("closed")} className={cn("flex items-center gap-1.5", state === "closed" ? "font-semibold text-ink" : "text-muted hover:text-ink")}>
                <CheckCircle2 className="h-4 w-4" aria-hidden />{closed.length} Closed
              </button>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-1.5 text-xs">
              <FilterSelect label="Label" value={label} onChange={setLabel} options={types.map((x) => [x, humanize(x)])} />
              <FilterSelect label="Assignee" value={assignee} onChange={setAssignee} options={roles.map((r) => [r, roleName(r)])} />
              <FilterSelect label="Status" value={status} onChange={setStatus} options={statuses.map((x) => [x, humanize(x)])} />
              <FilterSelect label="Size" value={size} onChange={setSize} options={sizes.map((x) => [x, x])} />
              <FilterSelect label="Sort" value={sort} onChange={(v) => setSort((v || "key") as typeof sort)} options={[["key", "Plan order"], ["newest", "Newest"], ["oldest", "Oldest"]]} keepLabel />
            </div>
          </div>
          {shown.length ? (
            <ul className="divide-y divide-line/70">
              {shown.map((t) => (
                <li key={t.id} className="flex items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-raised/40">
                  <span className="mt-0.5"><StateIcon t={t} /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <button onClick={() => setIssue(t.id)} className="text-left text-sm font-semibold text-ink hover:text-accent">{t.title}</button>
                      <Label>{humanize(t.type)}</Label>
                      <Label>size {t.complexity}</Label>
                      {["in_progress", "waiting", "in_review", "changes_requested", "blocked", "failed"].includes(t.status) && (
                        <Label className={cn("border-current/30", TONE_TEXT[tone(t.status)])}>{humanize(t.status)}</Label>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      <span className="font-mono">{t.key}</span> · opened {timeAgo(t.created_at)} by {roleName(t.created_by_role ?? "tech_lead")}
                      {t.iterations > 1 && <> · attempt {t.iterations}</>}
                      {t.depends_on.length > 0 && <> · after {t.depends_on.map((k, i) => (
                        <React.Fragment key={k}>{i > 0 && ", "}<button className="font-mono hover:text-ink hover:underline" onClick={() => byKey[k] && setIssue(byKey[k].id)}>{k}</button></React.Fragment>
                      ))}</>}
                      {projectNames?.[t.project_id] && <> · {projectNames[t.project_id]}</>}
                    </p>
                  </div>
                  <span title={`Assigned to ${roleName(t.agent_role)}`}><RoleBadge role={t.agent_role} size="sm" active={t.status === "in_progress"} /></span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={tasks.length ? (filtersOn ? "No issues match these filters" : `No ${state} issues`) : "No issues yet"}>
              {tasks.length ? (filtersOn ? "Clear a filter or the search to see more." : state === "open" ? "Every planned task is closed." : "Nothing has been closed yet.")
                : "Issues are the tasks the Tech Lead plans once the requirements and architecture are approved. Start the project's workflow to see them here."}
            </Empty>
          )}
        </div>
      )}
      <TaskDetail taskId={issue} onClose={() => setIssue(null)} />
    </div>
  );
}

function FilterSelect({ label, value, onChange, options, keepLabel }: {
  label: string; value: string; onChange: (v: string) => void; options: [string, string][]; keepLabel?: boolean;
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
      className={cn("field h-7 w-auto py-0 pr-7 text-xs", value && !keepLabel ? "border-violet/40 text-ink" : "text-muted")}>
      {!keepLabel && <option value="">{label}</option>}
      {options.map(([v, l]) => <option key={v} value={v}>{keepLabel ? `${label}: ${l}` : l}</option>)}
    </select>
  );
}
