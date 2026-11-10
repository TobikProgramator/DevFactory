"use client";

import Link from "next/link";
import useSWR from "swr";

import { ActivityFeed, useFeed } from "@/components/activity-feed";
import { PhaseRail } from "@/components/phase-rail";
import { RoleBadge } from "@/components/role-icon";
import { Button, Empty, ErrorNote, Loading, PageHeader, Panel, Stat, StatStrip, Status } from "@/components/ui/primitives";
import { between, cost, purposeLabel, roleName, tokens } from "@/lib/format";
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
  return (
    <>
      <PageHeader title="Overview" description="The state of the factory right now: every figure is read from recorded runs, tasks and API usage."
        actions={<Link href="/projects/new"><Button variant="primary">New project</Button></Link>} />
      <StatStrip>
        <Stat label="Active projects" value={data.projects.active} sub={`${data.projects.total} total, ${data.projects.delivered} delivered`} t={data.projects.active ? "amber" : undefined} />
        <Stat label="Running agents" value={data.running_agents.length} t={data.running_agents.length ? "amber" : undefined} sub="model calls or tools in flight" />
        <Stat label="Completed tasks" value={data.tasks.completed} sub={`of ${data.tasks.total} planned`} />
        <Stat label="Failed or blocked tasks" value={data.tasks.failed} t={data.tasks.failed ? "coral" : undefined} />
        <Stat label="API usage, last 24h" value={tokens(u.last_24h.tokens)} sub={`${u.last_24h.requests} requests · ${tokens(u.all_time.tokens)} all time`} />
        <Stat label="Estimated cost" value={u.all_time.requests ? cost(u.all_time.cost_usd) : "$0.00"} sub={u.all_time.requests ? `24h: ${cost(u.last_24h.cost_usd)}` : "no model calls yet"} />
      </StatStrip>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-4">
          <Panel title="Current execution">
            {data.running_agents.length ? (
              <ul className="divide-y divide-line/60">
                {data.running_agents.map((r) => (
                  <li key={r.run_id}>
                    <Link href={`/runs/${r.run_id}`} className="row-hover flex items-center gap-3 px-3 py-2">
                      <RoleBadge role={r.role} active />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">
                          <span className="font-medium">{roleName(r.role)}</span>{" "}
                          <span className="text-muted">{r.task_key ? `${r.task_key} ${r.task_title}` : purposeLabel(r.purpose)} in {r.project_name}</span>
                        </span>
                        <span className="block truncate font-mono text-2xs text-muted">{r.detail || r.activity}</span>
                      </span>
                      <span className="whitespace-nowrap text-xs text-muted">{between(r.started_at)}</span>
                      <Status status={r.activity} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <Empty title="No agent is working right now">Start or resume a project&apos;s workflow and its agents appear here while they work.</Empty>}
          </Panel>

          <Panel title="Projects" actions={<Link href="/projects" className="text-xs text-muted hover:text-ink">All projects</Link>}>
            {data.projects.items.length ? (
              <ul className="divide-y divide-line/60">
                {data.projects.items.map((p) => (
                  <li key={p.id}>
                    <Link href={`/projects/${p.id}`} className="row-hover grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] items-center gap-4 px-3 py-2.5">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{p.name}</span>
                        <span className="block truncate text-xs text-muted">
                          {p.workflow ? PHASE_LABEL[p.workflow.phase] ?? p.workflow.phase : "Not started"} · {p.tasks.done}/{p.tasks.total} tasks
                          {p.tasks.failed ? ` · ${p.tasks.failed} failed` : ""}
                        </span>
                      </span>
                      <PhaseRail phase={p.workflow?.phase} status={p.workflow?.status} compact />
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
        <Panel title="Recent activity" bodyClass="max-h-[640px] overflow-y-auto">
          <ActivityFeed events={feed} showProject projectNames={names} />
        </Panel>
      </div>
    </>
  );
}
