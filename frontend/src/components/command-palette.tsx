"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight, CircleDot, FileCode2, FolderGit2, GitCommitHorizontal, GitPullRequest, History, Plus, Search, type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import useSWR from "swr";

import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { roleName } from "@/lib/format";
import { NAV, PROJECT_TABS, SETTINGS_NAV } from "@/lib/nav";
import type { AgentInfo, Commit, EventItem, ProjectSummary, Task } from "@/lib/types";

import { RoleIcon } from "./role-icon";

export const OPEN_SEARCH_EVENT = "devfactory:open-search";
export function openSearch() { window.dispatchEvent(new Event(OPEN_SEARCH_EVENT)); }

type Item = {
  id: string; group: string; label: string; hint?: string; href?: string; run?: () => void;
  icon?: LucideIcon; role?: string | null; haystack: string;
};
type Review = { id: string; branch: string; status: string; task_key: string | null; task_title: string | null; author_role: string | null };
type ProjectExtras = { projectId: string; projectName: string; commits: Commit[]; reviews: Review[] };

const GROUP_ORDER = ["Jump to", "Projects", "Agents", "Issues", "Pull requests", "Commits", "Code", "Logs"];
const LIMIT: Record<string, number> = { Code: 8 };

function escapeRegex(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/** Global search and command palette, GitHub-style. Opens with "/" or Cmd/Ctrl+K. Every result is real data. */
export function CommandPalette({ projectId }: { projectId: string | null }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const [active, setActive] = React.useState(0);
  const [extras, setExtras] = React.useState<ProjectExtras[]>([]);
  const [files, setFiles] = React.useState<{ path: string; line: number; text: string }[] | null>(null);
  const list = React.useRef<HTMLDivElement>(null);

  const { data: projects } = useSWR<ProjectSummary[]>(open ? "/projects" : null);
  const { data: agents } = useSWR<AgentInfo[]>(open ? "/agents" : null);
  const { data: tasks } = useSWR<Task[]>(open ? "/tasks" : null);
  const { data: events } = useSWR<EventItem[]>(open ? "/events?limit=200" : null);

  React.useEffect(() => {
    const onOpen = () => setOpen(true);
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest(".monaco-editor"));
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener(OPEN_SEARCH_EVENT, onOpen); window.removeEventListener("keydown", onKey); };
  }, []);

  // Commits and pull requests are per project; load them once per opening.
  React.useEffect(() => {
    if (!open || !projects) return;
    let cancelled = false;
    Promise.all(projects.map(async (p) => {
      const [c, r] = await Promise.all([
        api.get<{ commits: Commit[] }>(`/projects/${p.id}/git/commits?ref=main`).catch(() => ({ commits: [] as Commit[] })),
        api.get<Review[]>(`/projects/${p.id}/git/reviews`).catch(() => [] as Review[]),
      ]);
      return { projectId: p.id, projectName: p.name, commits: c.commits ?? [], reviews: r ?? [] };
    })).then((x) => { if (!cancelled) setExtras(x); });
    return () => { cancelled = true; };
  }, [open, projects]);

  const codeProject = projectId ?? (projects?.length === 1 ? projects[0].id : null);
  const codeProjectName = projects?.find((p) => p.id === codeProject)?.name;
  // File contents: the project's own search endpoint, debounced.
  React.useEffect(() => {
    setFiles(null);
    if (!open || !codeProject || q.trim().length < 3) return;
    const t = setTimeout(() => {
      api.post<{ matches: { path: string; line: number; text: string }[] }>(`/projects/${codeProject}/files/search`, { pattern: escapeRegex(q.trim()), worktree: "main" })
        .then((r) => setFiles(r.matches)).catch(() => setFiles([]));
    }, 300);
    return () => clearTimeout(t);
  }, [q, open, codeProject]);

  const items = React.useMemo<Item[]>(() => {
    const out: Item[] = [];
    const names = Object.fromEntries((projects ?? []).map((p) => [p.id, p.name]));
    for (const { items: navItems } of NAV) for (const n of navItems) out.push({ id: `nav:${n.href}`, group: "Jump to", label: n.label, href: n.href, icon: n.icon, haystack: `${n.label} ${n.keywords ?? ""}` });
    out.push({ id: "nav:settings", group: "Jump to", label: SETTINGS_NAV.label, href: SETTINGS_NAV.href, icon: SETTINGS_NAV.icon, haystack: `settings ${SETTINGS_NAV.keywords}` });
    out.push({ id: "cmd:new", group: "Jump to", label: "New project", href: "/projects/new", icon: Plus, haystack: "new project create" });
    if (projectId && names[projectId]) {
      for (const t of PROJECT_TABS) out.push({ id: `tab:${t.id}`, group: "Jump to", label: `${t.label}`, hint: names[projectId], href: `/projects/${projectId}?tab=${t.id}`, icon: ArrowRight, haystack: `${t.label} ${names[projectId]}` });
    }
    for (const p of projects ?? []) out.push({ id: `p:${p.id}`, group: "Projects", label: p.name, hint: p.status.replace(/_/g, " "), href: `/projects/${p.id}`, icon: FolderGit2, haystack: `${p.name} ${p.slug} ${p.description}` });
    for (const a of agents ?? []) out.push({ id: `a:${a.role}`, group: "Agents", label: a.name, hint: a.status.replace(/_/g, " "), href: `/agents/${a.role}`, role: a.role, haystack: `${a.name} ${a.role} ${a.config.model ?? ""}` });
    for (const t of tasks ?? []) out.push({ id: `t:${t.id}`, group: "Issues", label: `${t.key} ${t.title}`, hint: `${roleName(t.agent_role)} · ${names[t.project_id] ?? ""}`, href: `/projects/${t.project_id}?tab=issues&issue=${t.id}`, icon: CircleDot, haystack: `${t.key} ${t.title} ${t.type} ${t.status} ${t.agent_role}` });
    for (const x of extras) {
      for (const r of x.reviews) out.push({ id: `pr:${r.id}`, group: "Pull requests", label: `${r.task_key ?? ""} ${r.task_title ?? r.branch}`.trim(), hint: `${r.status.replace(/_/g, " ")} · ${x.projectName}`, href: `/projects/${x.projectId}?tab=pulls&pr=${r.id}`, icon: GitPullRequest, haystack: `${r.task_key} ${r.task_title} ${r.branch} ${r.status}` });
      for (const c of x.commits) out.push({ id: `c:${x.projectId}:${c.sha}`, group: "Commits", label: c.subject, hint: `${c.sha.slice(0, 7)} · ${x.projectName}`, href: `/projects/${x.projectId}?tab=code&commit=${c.sha}`, icon: GitCommitHorizontal, haystack: `${c.subject} ${c.sha} ${c.task_key ?? ""} ${c.agent_role ?? ""}` });
    }
    for (const e of events ?? []) {
      if (!e.message) continue;
      out.push({ id: `e:${e.id}`, group: "Logs", label: e.message, hint: `${roleName(e.agent_role)}${e.project_id && names[e.project_id] ? ` · ${names[e.project_id]}` : ""}`, href: e.project_id ? `/projects/${e.project_id}?tab=actions&view=log` : undefined, icon: History, haystack: `${e.message} ${e.type}` });
    }
    for (const f of files ?? []) out.push({ id: `f:${f.path}:${f.line}`, group: "Code", label: `${f.path}:${f.line}`, hint: f.text.trim().slice(0, 80), href: `/projects/${codeProject}?tab=code&path=${encodeURIComponent(f.path)}`, icon: FileCode2, haystack: `${f.path} ${f.text}` });
    return out;
  }, [projects, agents, tasks, events, extras, files, projectId, codeProject]);

  const results = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    const scored = items
      .map((it) => {
        if (it.group === "Code") return { it, s: 1 };
        if (!needle) return { it, s: it.group === "Jump to" ? 1 : 0 };
        const h = `${it.label} ${it.haystack}`.toLowerCase();
        if (!needle.split(/\s+/).every((w) => h.includes(w))) return { it, s: 0 };
        return { it, s: it.label.toLowerCase().startsWith(needle) ? 3 : it.label.toLowerCase().includes(needle) ? 2 : 1 };
      })
      .filter((x) => x.s > 0);
    const groups = new Map<string, Item[]>();
    for (const g of GROUP_ORDER) {
      const inGroup = scored.filter((x) => x.it.group === g).sort((a, b) => b.s - a.s).slice(0, needle ? (LIMIT[g] ?? 5) : (g === "Jump to" ? 8 : 0)).map((x) => x.it);
      if (inGroup.length) groups.set(g, inGroup);
    }
    return groups;
  }, [items, q]);
  const flat = React.useMemo(() => [...results.values()].flat(), [results]);
  React.useEffect(() => setActive(0), [q]);
  React.useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function choose(it: Item | undefined) {
    if (!it) return;
    setOpen(false);
    setQ("");
    if (it.run) it.run();
    else if (it.href) router.push(it.href);
  }

  let index = -1;
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-40 bg-[#05060A]/70" />
        <Dialog.Content aria-describedby={undefined}
          className="dialog-content fixed left-1/2 top-[10vh] z-50 flex max-h-[72vh] w-[calc(100vw-2rem)] max-w-[640px] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-strong bg-surface shadow-[0_24px_60px_-12px_rgb(0_0_0/0.75)] max-sm:top-3">
          <Dialog.Title className="sr-only">Search DevFactory</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-line px-3.5">
            <Search className="h-4 w-4 shrink-0 text-faint" aria-hidden />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects, issues, pull requests, commits, agents, code and logs"
              aria-label="Search" role="combobox" aria-expanded aria-controls="palette-results" aria-activedescendant={flat[active] ? `pi-${active}` : undefined}
              className="h-12 min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-faint focus:outline-none"
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, flat.length - 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
                else if (e.key === "Enter") { e.preventDefault(); choose(flat[active]); }
              }} />
            <kbd className="rounded border border-line px-1.5 font-mono text-2xs text-faint">esc</kbd>
          </div>
          <div ref={list} id="palette-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {[...results.entries()].map(([group, its]) => (
              <div key={group} className="mb-1">
                <p className="px-2.5 pb-1 pt-2 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">{group}</p>
                {its.map((it) => {
                  index += 1;
                  const i = index;
                  const Icon = it.icon;
                  return (
                    <button key={it.id} id={`pi-${i}`} data-index={i} role="option" aria-selected={i === active}
                      onMouseMove={() => setActive(i)} onClick={() => choose(it)}
                      className={cn("flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm", i === active ? "bg-raised text-ink" : "text-ink/85")}>
                      {it.role ? <RoleIcon role={it.role} tinted className="h-4 w-4" /> : Icon ? <Icon className="h-4 w-4 shrink-0 text-faint" aria-hidden /> : null}
                      <span className={cn("min-w-0 flex-1 truncate", it.group === "Code" && "font-mono text-xs")}>{it.label}</span>
                      {it.hint && <span className="max-w-[45%] truncate text-xs text-faint">{it.hint}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
            {q.trim() && !flat.length && (
              <p className="px-3 py-6 text-center text-sm text-muted">
                No results for “{q.trim()}”{!projects || !tasks ? ", still loading" : ""}.
              </p>
            )}
            {q.trim().length >= 3 && codeProject && files === null && (
              <p className="px-3 py-2 text-xs text-faint">Searching code in {codeProjectName}…</p>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line px-3.5 py-2 text-2xs text-faint">
            <span><kbd className="font-mono">↑↓</kbd> to move · <kbd className="font-mono">↵</kbd> to open</span>
            <span>{codeProjectName ? `Code search covers ${codeProjectName} (main)` : "Open a project to search its code"}</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
