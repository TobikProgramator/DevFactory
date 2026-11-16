"use client";

import { FolderGit2, Github, Plus, Search } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import useSWR from "swr";

import { PhaseRail } from "@/components/phase-rail";
import { NoProjects } from "@/components/project-picker";
import { Button, Empty, ErrorNote, Loading, Meter, PageHeader, Status } from "@/components/ui/primitives";
import { WorkflowControls } from "@/components/workflow-controls";
import { cost, humanize, timeAgo, tokens } from "@/lib/format";
import { PHASE_LABEL } from "@/lib/status";
import type { ProjectSummary } from "@/lib/types";

/** The project list, laid out like a GitHub repository list. */
export default function ProjectsPage() {
  const { data, error } = useSWR<ProjectSummary[]>("/projects", { refreshInterval: 10_000 });
  const [q, setQ] = React.useState("");
  const [status, setStatus] = React.useState("");
  const [sort, setSort] = React.useState<"updated" | "name" | "created">("updated");
  const statuses = [...new Set((data ?? []).map((p) => (p.is_running ? "running" : p.status)))].sort();
  const shown = (data ?? [])
    .filter((p) => (!q || `${p.name} ${p.slug} ${p.description}`.toLowerCase().includes(q.toLowerCase())) && (!status || (p.is_running ? "running" : p.status) === status))
    .sort((a, b) => sort === "name" ? a.name.localeCompare(b.name)
      : sort === "created" ? b.created_at.localeCompare(a.created_at)
        : (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at));
  return (
    <>
      <PageHeader title="Projects" description="Each project is a Git repository with its own sandbox containers, issues, pull requests and budget."
        actions={<>
          <Link href="/projects/import"><Button><Github className="h-3.5 w-3.5" aria-hidden />Start from GitHub</Button></Link>
          <Link href="/projects/new"><Button variant="primary"><Plus className="h-3.5 w-3.5" aria-hidden />New project</Button></Link>
        </>} />
      {error && <ErrorNote error={error} />}
      {!data && !error && <Loading />}
      {data && !data.length && <NoProjects />}
      {data && data.length > 0 && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <label className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-faint" aria-hidden />
              <input className="field h-8 pl-8" placeholder="Find a project…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a project" />
            </label>
            <select aria-label="Status" className="field h-8 w-auto text-xs" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Status: all</option>
              {statuses.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
            </select>
            <select aria-label="Sort" className="field h-8 w-auto text-xs" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="updated">Sort: last updated</option><option value="created">Sort: newest</option><option value="name">Sort: name</option>
            </select>
          </div>
          <ul className="panel divide-y divide-line/70 overflow-hidden">
            {shown.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start gap-x-6 gap-y-3 px-4 py-4">
                <div className="min-w-0 flex-1 basis-[420px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <FolderGit2 className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                    <Link href={`/projects/${p.id}`} className="text-base font-semibold text-accent hover:underline">{p.name}</Link>
                    <span className="rounded-full border border-line px-2 py-px text-xs"><Status status={p.is_running ? "running" : p.status} /></span>
                  </div>
                  {p.description && <p className="mt-1 line-clamp-2 max-w-[80ch] text-sm text-muted">{p.description}</p>}
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
                    <span className="flex items-center gap-2">
                      <span className="w-28"><PhaseRail phase={p.workflow?.phase} status={p.workflow?.status} compact /></span>
                      {p.workflow ? PHASE_LABEL[p.workflow.phase] ?? p.workflow.phase : "Not started"}
                    </span>
                    <span className="flex items-center gap-2">
                      <Meter className="w-20" total={p.tasks.total} parts={[
                        { value: p.tasks.done, hue: "mint", label: "done" }, { value: p.tasks.active, hue: "cyan", label: "in flight" },
                        { value: p.tasks.failed, hue: "rose", label: "failed" }]} />
                      <Link href={`/projects/${p.id}?tab=issues`} className="hover:text-ink">{p.tasks.done}/{p.tasks.total} issues closed</Link>
                    </span>
                    {p.tasks.failed > 0 && <span className="text-rose">{p.tasks.failed} failed</span>}
                    {p.usage.requests > 0 && <span className="font-mono">{tokens(p.usage.tokens)} tokens · {cost(p.usage.cost_usd)}</span>}
                    <span>Updated {timeAgo(p.updated_at ?? p.created_at)}</span>
                  </div>
                </div>
                <WorkflowControls project={p} size="sm" />
              </li>
            ))}
            {!shown.length && <li><Empty title="No projects match">Clear the search or the status filter.</Empty></li>}
          </ul>
        </>
      )}
    </>
  );
}
