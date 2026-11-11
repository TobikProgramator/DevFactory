"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import useSWR from "swr";

import { ActivityFeed, useFeed } from "@/components/activity-feed";
import { PhaseRail } from "@/components/phase-rail";
import { RoleBadge } from "@/components/role-icon";
import { Button, Empty, ErrorNote, Loading, Meter, PageHeader, Panel, Stat, StatStrip, Status } from "@/components/ui/primitives";
import { between, cost, purposeLabel, roleName, tokens } from "@/lib/format";
import { ROLE_ORDER, hueVar, roleHue } from "@/lib/roles";
import { PHASE_LABEL } from "@/lib/status";
import type { EventItem, ProjectSummary } from "@/lib/types";

type Overview = {
  projects: { total: number; active: number; delivered: number; items: ProjectSummary[] };
  tasks: { completed: number; failed: number; active: number; total: number };
  running_agents: { run_id: string; role: string; purpose: string; activity: string; detail: string | null; project_id: string;
    project_name: string; task_key: string | null; task_title: string | null; model: string | null; started_at: string }[];
  usage: { all_time: { requests: number; tokens: number; cost_usd: number | null }; last_24h: { requests: number; tokens: number; cost_usd: number | null } };
  recent_events: EventItem[];
};

export default function OverviewPage() {
  const { data, error } = useSWR<Overview>("/overview", { refreshInterval: 10_000 });
  const feed = useFeed(data?.recent_events, null, 60);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const names = Object.fromEntries(data.projects.items.map((p) => [p.id, p.name]));
  const u = data.usage;
  const tk = data.tasks;
  const runningRoles = new Set(data.running_agents.map((r) => r.role));
  return (
    <>
      <PageHeader title="Dashboard" description="The state of the factory right now. Every figure is read from recorded runs, tasks and API usage."
        actions={<Link href="/projects/new"><Button variant="primary"><Plus className="h-3.5 w-3.5" aria-hidden />New project</Button></Link>} />
      <StatStrip>
        <Stat label="Active projects" value={data.projects.active} t={data.projects.active ? "cyan" : undefined}
          meter={<Meter total={data.projects.total} parts={[
            { value: data.projects.active, hue: "cyan", label: "active" },
            { value: data.projects.delivered, hue: "mint", label: "delivered" }]} />}
          sub={`${data.projects.total} total, ${data.projects.delivered} delivered`} />
        <Stat label="Running agents" value={<>{data.running_agents.length}<span className="text-base text-faint"> / {ROLE_ORDER.length}</span></>}
          t={data.running_agents.length ? "cyan" : undefined}
          meter={(
            <div className="flex h-1.5 gap-px" role="img" aria-label={`${runningRoles.size} roles working`}>
              {ROLE_ORDER.map((r) => (
                <span key={r} title={roleName(r)} className="flex-1 first:rounded-l-full last:rounded-r-full"
                  style={{ background: runningRoles.has(r) ? hueVar(roleHue(r)) : "rgb(var(--strong) / 0.6)" }} />
              ))}
            </div>
          )}
          sub="model calls or tools in flight" />
        <Stat label="Completed tasks" value={<>{tk.completed}<span className="text-base text-faint"> / {tk.total}</span></>}
          meter={<Meter total={tk.total} parts={[
            { value: tk.completed, hue: "mint", label: "done" }, { value: tk.active, hue: "cyan", label: "in flight" },
            { value: tk.failed, hue: "rose", label: "failed or blocked" }]} />}
          sub={tk.total ? `${Math.round((tk.completed / tk.total) * 100)}% of planned work` : "no tasks planned yet"} />
        <Stat label="Failed or blocked tasks" value={tk.failed} t={tk.failed ? "rose" : undefined} sub={tk.failed ? "open the task board to retry" : "nothing stuck"} />
        <Stat label="API usage, last 24h" value={<span className="font-mono text-[22px]">{tokens(u.last_24h.tokens)}</span>} sub={`${u.last_24h.requests} requests · ${tokens(u.all_time.tokens)} all time`} />
        <Stat label="Estimated cost" value={u.all_time.requests ? cost(u.all_time.cost_usd) : "$0.00"} sub={u.all_time.requests ? `24h: ${cost(u.last_24h.cost_usd)}` : "no model calls yet"} />
      </StatStrip>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-4">
          <Panel title="Current execution"
            actions={data.running_agents.length ? <span className="font-mono text-2xs text-muted">{data.running_agents.length} live</span> : undefined}>
            {data.running_agents.length ? (
              <ul className="divide-y divide-line/60">
                {data.running_agents.map((r) => (
                  <li key={r.run_id}>
                    <Link href={`/runs/${r.run_id}`} className="row-hover flex items-center gap-3 px-3.5 py-2.5">
                      <RoleBadge role={r.role} active />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">
                          <span className="font-semibold">{roleName(r.role)}</span>{" "}
                          <span className="text-ink/90">{r.task_key ? <><span className="font-mono text-xs text-muted">{r.task_key}</span> {r.task_title}</> : purposeLabel(r.purpose)}</span>
                          <span className="text-muted"> in {r.project_name}</span>
                        </span>
                        <span className="block truncate font-mono text-2xs text-muted">{r.detail || r.activity}{r.model ? ` · ${r.model}` : ""}</span>
                      </span>
                      <span className="whitespace-nowrap font-mono text-xs text-muted max-sm:hidden">{between(r.started_at)}</span>
                      <Status status={r.activity} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <Empty title="No agent is working right now">Start or resume a project&apos;s workflow and its agents appear here while they work.</Empty>}
          </Panel>

          <Panel title="Projects" actions={<Link href="/projects" className="rounded-md px-1.5 py-0.5 text-xs font-semibold text-muted transition-colors hover:bg-raised hover:text-ink">All projects</Link>}>
            {data.projects.items.length ? (
              <ul className="divide-y divide-line/60">
                {data.projects.items.map((p) => (
                  <li key={p.id}>
                    <Link href={`/projects/${p.id}`} className="row-hover grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] items-center gap-5 px-3.5 py-3 max-sm:grid-cols-1 max-sm:gap-2">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold">{p.name}</span>
                        <span className="mt-1 flex items-center gap-2">
                          <Meter className="max-w-[160px]" total={p.tasks.total} parts={[
                            { value: p.tasks.done, hue: "mint", label: "done" }, { value: p.tasks.active, hue: "cyan", label: "in flight" },
                            { value: p.tasks.failed, hue: "rose", label: "failed" }]} />
                          <span className="whitespace-nowrap font-mono text-2xs text-muted">{p.tasks.done}/{p.tasks.total}</span>
                        </span>
                      </span>
                      <span className="min-w-0">
                        <PhaseRail phase={p.workflow?.phase} status={p.workflow?.status} compact />
                        <span className="mt-1 block truncate text-2xs text-faint">{p.workflow ? PHASE_LABEL[p.workflow.phase] ?? p.workflow.phase : "Not started"}</span>
                      </span>
                      <Status status={p.is_running ? "running" : p.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No projects yet" action={<Link href="/projects/new"><Button variant="primary">Create a project</Button></Link>}>
                Describe a software idea in plain language. Ten specialist agents plan it, build it in isolated containers, test it and deliver it.
              </Empty>
            )}
          </Panel>
        </div>
        <Panel title="Recent activity" bodyClass="max-h-[680px] overflow-y-auto" className="xl:sticky xl:top-0 xl:self-start">
          <ActivityFeed events={feed} showProject projectNames={names} />
        </Panel>
      </div>
    </>
  );
}
