"use client";

import { BookOpen, ExternalLink, FileText, GitCommitHorizontal } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { cost, dateTime, duration, humanize, purposeLabel, roleName, timeAgo, tokens } from "@/lib/format";
import { LIVE, PHASE_LABEL } from "@/lib/status";
import type { AgentInfo, Commit, EventItem, ProjectDetail } from "@/lib/types";
import { useQueryParam } from "@/lib/url";

import { ActivityFeed, useFeed } from "../activity-feed";
import { AttentionList } from "../attention";
import { Markdown } from "../markdown";
import { PhaseRail } from "../phase-rail";
import { ConfigPanel, DOC_LABEL, DeleteProject, DocMeta, OversightPanel, ProjectNotices, type Artifact } from "../project-tabs";
import { RoleBadge, RoleIcon } from "../role-icon";
import { Empty, Loading, Meter, Status } from "../ui/primitives";

/** The repository home: README and activity on the left, an "About" column on the right, as on GitHub. */
type Round = {
  id: string; round: number; request: string | null; status: string; phase: string; ready: boolean | null; started_at: string;
  finished_at: string | null; mode: string; sizing: string | null; team: string[] | null;
  stats: { runs: number; wall_seconds: number; agent_seconds: number; avg_parallel: number; peak_parallel: number } | null;
};

/** Who the Tech Lead involved in a change, in words. */
function involved(r: Round): string | null {
  if (r.round === 1) return null;
  if (r.mode === "auto") return "Being sized by the Tech Lead";
  if (r.mode === "quick") return "Small change: Tech Lead and engineers only";
  if (!r.team) return "Whole team";
  return r.team.length ? `Larger change: plus ${r.team.map((x) => roleName(x)).join(", ")}` : "Larger change: Tech Lead and engineers only";
}

/** Every round of work on the project: the first build, then each change request, newest first. */
function Rounds({ projectId }: { projectId: string }) {
  const { data } = useSWR<Round[]>(`/projects/${projectId}/rounds`);
  const [open, setOpen] = React.useState<string | null>(null);
  if (!data || data.length < 1) return null;
  const done = data[0].status === "completed" || data[0].status === "cancelled";
  return (
    <section>
      <h2 className="mb-2 font-semibold">Rounds of work</h2>
      <ol className="divide-y divide-line/60 rounded-lg border border-line bg-surface">
        {data.map((r) => (
          <li key={r.id} className="px-3 py-2.5">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-ink">{r.round === 1 ? "First build" : `Change ${r.round}`}</span>
              <Status status={r.status === "completed" ? (r.ready === false ? "needs_attention" : "completed") : r.status} />
              <span className="ml-auto text-faint">{timeAgo(r.finished_at ?? r.started_at)}</span>
            </div>
            {r.request && (
              <button onClick={() => setOpen(open === r.id ? null : r.id)} className="mt-1 block w-full text-left text-xs text-muted hover:text-ink" aria-expanded={open === r.id}>
                <span className={open === r.id ? "whitespace-pre-wrap" : "line-clamp-2"}>{r.request}</span>
              </button>
            )}
            {involved(r) && <p className="mt-1 text-xs text-ink/80">{involved(r)}</p>}
            {r.stats && (
              <p className="mt-1 text-xs text-muted" title="Average: agent working time divided by the round's elapsed time. Peak: the most agents working at one moment.">
                {duration(r.stats.wall_seconds)} · {r.stats.runs} agent run{r.stats.runs === 1 ? "" : "s"}
                {r.stats.runs > 1 && <> · on average {r.stats.avg_parallel.toFixed(1)} at once, at most {r.stats.peak_parallel}</>}
              </p>
            )}
            {open === r.id && r.sizing && <p className="mt-1 text-xs text-muted">Tech Lead: {r.sizing}</p>}
            {r.round > 1 && r.status !== "pending" && (
              <p className="mt-1 font-mono text-2xs text-faint">docs/changes/{String(r.round).padStart(2, "0")}/ · tasks C{r.round}-…</p>
            )}
          </li>
        ))}
      </ol>
      <p className="mt-1.5 text-xs text-faint">{done ? "Use Request a change at the top of the page to start another round on this code." : "Another change can be requested when this round has finished."}</p>
    </section>
  );
}

export function RepoOverview({ project }: { project: ProjectDetail }) {
  const { data: history } = useSWR<EventItem[]>(`/projects/${project.id}/events?limit=40`);
  const feed = useFeed(history, project.id, 12);
  const { data: readme, error: readmeErr } = useSWR<{ content: string }>(`/projects/${project.id}/files/content?worktree=main&path=README.md`, { shouldRetryOnError: false });
  const { data: commits } = useSWR<{ commits: Commit[] }>(`/projects/${project.id}/git/commits?ref=main`);
  const { data: agents } = useSWR<AgentInfo[]>(`/agents?project_id=${project.id}`, { refreshInterval: 5000 });
  const { data: preview } = useSWR<{ status: string; url: string | null }>(`/projects/${project.id}/preview`);
  const w = project.workflow_detail;
  const verification = w?.state?.last_verification as { passed?: boolean } | undefined;
  const stack = project.requirements.find((r) => r.kind === "tech_stack")?.content;
  const working = (agents ?? []).filter((a) => LIVE.has(a.status) || a.status === "waiting");

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_296px]">
      <div className="min-w-0 space-y-4">
        <AttentionList projectId={project.id} emptyHidden />
        <ProjectNotices project={project} />
        <section className="panel px-5 py-4 max-sm:px-3.5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">Pipeline</h2>
            <span className="text-xs text-muted">
              {w ? <>{PHASE_LABEL[w.phase] ?? w.phase} · {humanize(project.is_running ? "running" : w.status)}</> : "Not started"}
            </span>
          </div>
          <PhaseRail phase={project.workflow?.phase} status={project.workflow?.status} />
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line pt-3 text-xs text-muted">
            <span className="flex min-w-[200px] flex-1 items-center gap-2">
              <Meter className="max-w-[220px]" total={project.tasks.total} parts={[
                { value: project.tasks.done, hue: "mint", label: "done" }, { value: project.tasks.active, hue: "cyan", label: "in flight" },
                { value: project.tasks.failed, hue: "rose", label: "failed or blocked" }]} />
              <span className="whitespace-nowrap"><span className="font-semibold text-ink">{project.tasks.done}</span> of {project.tasks.total} issues closed</span>
            </span>
            <span>Verification on main: <span className={cn("font-semibold", verification ? (verification.passed ? "text-mint" : "text-rose") : "text-ink")}>{verification ? (verification.passed ? "passing" : "failing") : "not run"}</span></span>
            {w && <span>{w.repair_iteration} repair round{w.repair_iteration === 1 ? "" : "s"}</span>}
          </div>
        </section>

        <section className="panel overflow-hidden">
          <h2 className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm font-semibold"><BookOpen className="h-4 w-4 text-faint" aria-hidden />README</h2>
          {readme ? <div className="px-6 py-5 max-sm:px-4"><Markdown>{readme.content}</Markdown></div>
            : readmeErr ? <Empty title="No README yet">The DevOps Engineer and Tech Lead add a README on main during implementation and delivery.</Empty>
              : <Loading />}
        </section>

        <section className="panel overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <h2 className="text-sm font-semibold">Recent activity</h2>
            <Link href={`/projects/${project.id}?tab=actions&view=log`} className="text-xs text-muted hover:text-ink">View full log</Link>
          </div>
          <ActivityFeed events={feed} />
        </section>
      </div>

      <aside className="min-w-0 space-y-5 text-sm">
        <Rounds projectId={project.id} />
        <section>
          <h2 className="mb-2 font-semibold">About</h2>
          <p className="whitespace-pre-wrap text-ink/85">{project.description || <span className="text-muted">No brief yet. Press Start building and you will be asked what the agents should do.</span>}</p>
          {preview?.status === "running" && preview.url && (
            <a href={preview.url} target="_blank" rel="noreferrer" className="mt-2 flex items-center gap-1.5 text-sm font-medium text-ink hover:underline">
              <ExternalLink className="h-3.5 w-3.5 text-faint" aria-hidden />{preview.url.replace(/^https?:\/\//, "")}
            </a>
          )}
          {stack && (
            <div className="mt-3">
              <p className="mb-1.5 text-xs font-semibold text-muted">Technology stack</p>
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink/80">{stack}</p>
            </div>
          )}
          <dl className="mt-3 space-y-1.5 border-t border-line pt-3 text-xs">
            <Row k="Status" v={<Status status={project.is_running ? "running" : project.status} />} />
            <Row k="Created" v={dateTime(project.created_at)} />
            <Row k="Tokens" v={<span className="font-mono">{project.usage.requests ? tokens(project.usage.tokens) : "–"}</span>} />
            <Row k="Estimated cost" v={<span className="font-mono">{project.usage.requests ? cost(project.usage.cost_usd) : "–"}</span>} />
            <Row k="Budget" v={project.config?.budget_usd != null ? `$${project.config.budget_usd.toFixed(2)}` : "no limit"} />
          </dl>
        </section>

        <section className="border-t border-line pt-4">
          <h2 className="mb-2 flex items-center justify-between font-semibold">
            Agents at work <span className="text-xs font-normal text-muted">{working.length} of 10</span>
          </h2>
          {working.length ? (
            <ul className="space-y-2">
              {working.map((a) => (
                <li key={a.role}>
                  <Link href={a.current ? `/runs/${a.current.run_id}` : `/agents/${a.role}`} className="flex items-start gap-2.5 rounded-md hover:bg-raised/50">
                    <RoleBadge role={a.role} size="sm" active />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{a.name}</span>
                      <span className="block truncate text-xs text-muted">{a.current ? (a.current.task_key ? `${a.current.task_key} ${a.current.task_title}` : purposeLabel(a.current.purpose)) : humanize(a.status)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-muted">No agent is working on this project right now.</p>}
        </section>

        <section className="border-t border-line pt-4">
          <h2 className="mb-2 flex items-center justify-between font-semibold">
            Latest commits
            {commits && <Link href={`/projects/${project.id}?tab=code&code=commits`} className="text-xs font-normal text-muted hover:text-ink">{commits.commits.length} total</Link>}
          </h2>
          {commits?.commits.length ? (
            <ul className="space-y-2">
              {commits.commits.slice(0, 5).map((c) => (
                <li key={c.sha}>
                  <Link href={`/projects/${project.id}?tab=code&commit=${c.sha}`} className="group flex items-start gap-2">
                    <GitCommitHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate text-xs text-ink/90 group-hover:underline">{c.subject}</span>
                      <span className="flex items-center gap-1 text-2xs text-faint">
                        <RoleIcon role={c.agent_role} tinted className="h-3 w-3" />{c.agent_role ? roleName(c.agent_role) : c.author} · <span className="font-mono">{c.sha.slice(0, 7)}</span> · {timeAgo(c.date)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-muted">{commits ? "No commits on main yet." : "Loading…"}</p>}
        </section>
      </aside>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="min-w-0 truncate text-right text-ink/90">{v}</dd></div>;
}

const REQ_LABEL: Record<string, string> = { requirements: "Requirements", tech_stack: "Preferred technology stack", design_reference: "Design references", constraints: "Constraints" };
const DOC_ORDER = ["prd", "architecture", "design_spec", "plan", "security_report", "test_report", "delivery_summary"];

/** Project documents, wiki-style: the original brief plus everything the agents wrote. */
export function DocsView({ project }: { project: ProjectDetail }) {
  const { data } = useSWR<Artifact[]>(`/projects/${project.id}/artifacts`);
  const [docParam, setDoc] = useQueryParam("doc");
  const docs = DOC_ORDER.map((k) => data?.find((a) => a.kind === k)).filter((d): d is Artifact => !!d);
  const current = docParam && docParam !== "brief" ? docs.find((d) => d.kind === docParam) : null;
  const labelOf = (d: Artifact) => (d.kind === "prd" ? "Product requirements" : DOC_LABEL[d.kind] ?? d.title);
  return (
    <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav aria-label="Documents" className="flex flex-col gap-px max-lg:flex-row max-lg:flex-wrap max-lg:gap-1">
        <DocLink active={!current} onClick={() => setDoc(null)}>Project brief</DocLink>
        {docs.map((d) => <DocLink key={d.kind} active={current?.kind === d.kind} onClick={() => setDoc(d.kind)}>{labelOf(d)}</DocLink>)}
        {data && !docs.length && <p className="px-2.5 py-1.5 text-xs text-faint">Agent documents appear here as each phase completes.</p>}
      </nav>
      <article className="panel min-w-0 overflow-hidden">
        {current ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2.5">
              <h2 className="text-sm font-semibold">{labelOf(current)}</h2>
              <DocMeta doc={current} />
            </div>
            <div className="px-6 py-5 max-sm:px-4"><Markdown>{current.content}</Markdown></div>
          </>
        ) : (
          <>
            <h2 className="border-b border-line px-5 py-2.5 text-sm font-semibold">Project brief</h2>
            <div className="space-y-5 px-6 py-5 max-sm:px-4">
              <div><h3 className="label">Description</h3><p className="max-w-[76ch] whitespace-pre-wrap text-sm leading-relaxed">{project.description || <span className="text-muted">No brief yet.</span>}</p></div>
              {project.requirements.map((r) => (
                <div key={r.id}><h3 className="label">{REQ_LABEL[r.kind] ?? humanize(r.kind)}</h3><p className="max-w-[76ch] whitespace-pre-wrap text-sm leading-relaxed">{r.content}</p></div>
              ))}
            </div>
          </>
        )}
      </article>
    </div>
  );
}

function DocLink({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} aria-current={active ? "page" : undefined}
      className={cn("flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
        active ? "bg-raised font-semibold text-ink" : "text-muted hover:bg-raised/60 hover:text-ink")}>
      <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />{children}
    </button>
  );
}

/** Repository settings: limits and budget, then the danger zone. */
export function SettingsView({ project }: { project: ProjectDetail }) {
  return (
    <div className="max-w-3xl space-y-6">
      {project.config ? <>
        <OversightPanel projectId={project.id} config={project.config} />
        <ConfigPanel projectId={project.id} config={project.config} />
      </> : <p className="text-sm text-muted">This project has no configuration yet.</p>}
      <section>
        <h2 className="mb-2 text-base font-semibold">Danger zone</h2>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose/30 px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold">Delete this project</p>
            <p className="text-xs text-muted">Removes the repository, every sandbox container and volume, and all recorded history. This cannot be undone.</p>
          </div>
          <DeleteProject project={project} variant="danger" />
        </div>
      </section>
    </div>
  );
}
