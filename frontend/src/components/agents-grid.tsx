"use client";

import Link from "next/link";
import useSWR from "swr";

import { between, cost, duration, humanize, purposeLabel, roleName, tokens } from "@/lib/format";
import { cn } from "@/lib/cn";
import { hueVar, roleHue } from "@/lib/roles";
import { LIVE } from "@/lib/status";
import type { AgentInfo } from "@/lib/types";

import { RoleBadge } from "./role-icon";
import { ErrorNote, Loading, Status } from "./ui/primitives";

/** The ten agents as a dense roster. All figures come from recorded runs and API usage. */
export function AgentsRoster({ projectId }: { projectId?: string | null }) {
  const q = projectId ? `?project_id=${projectId}` : "";
  const { data, error } = useSWR<AgentInfo[]>(`/agents${q}`, { refreshInterval: 5000 });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const maxTokens = Math.max(1, ...data.map((a) => a.tokens));
  const working = data.filter((a) => LIVE.has(a.status) || a.status === "waiting").length;
  return (
    <div className="panel overflow-hidden xl:overflow-x-auto">
      <div className="flex items-center justify-between gap-3 border-b border-line px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-[3px] xl:flex-none" aria-hidden>
          {data.map((a) => {
            const on = LIVE.has(a.status) || a.status === "waiting";
            return <span key={a.role} className={cn("h-3 w-6 rounded-[3px] max-xl:w-auto max-xl:max-w-10 max-xl:flex-1", on && "seg-live")} style={{ background: on ? hueVar(roleHue(a.role)) : "rgb(var(--strong) / 0.7)" }} />;
          })}
        </div>
        <span className="text-xs font-semibold text-muted"><span className="num text-ink">{working}</span> of {data.length} working</span>
      </div>
      <ul className="divide-y divide-line/60 xl:hidden">
        {data.map((a) => {
          const live = LIVE.has(a.status) || a.status === "waiting";
          return (
            <li key={a.role} className={cn(live && "bg-cyan/[0.03]")}>
              <Link href={`/agents/${a.role}${q}`} className="flex items-start gap-3 px-3.5 py-3">
                <RoleBadge role={a.role} active={live} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-ink">{a.name}</span>
                    <Status status={a.status === "completed" ? "idle" : a.status} label={humanize(a.status)} />
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-ink/90">
                    {a.current ? (a.current.task_key ? `${a.current.task_key} ${a.current.task_title}` : purposeLabel(a.current.purpose))
                      : <span className="text-faint">{a.last_completed ? "Idle" : `${roleName(a.role)} has not run yet`}</span>}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-2xs text-muted">
                    <span className="truncate">{a.config.model || "provider default"}</span>
                    {a.requests > 0 && <span>{tokens(a.tokens)} tok</span>}
                    {a.runs > 0 && <span>{duration(a.seconds)}</span>}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <table className="w-full min-w-[1020px] border-collapse max-xl:hidden">
        <thead>
          <tr className="border-b border-line">
            <th className="th">Agent</th><th className="th">Status</th><th className="th">Current work</th>
            <th className="th">Model</th><th className="th w-[150px]">Tokens</th><th className="th text-right">Est. cost</th>
            <th className="th text-right">Working time</th><th className="th">Last finished</th>
          </tr>
        </thead>
        <tbody>
          {data.map((a) => {
            const live = LIVE.has(a.status) || a.status === "waiting";
            return (
              <tr key={a.role} className={cn("row-hover border-b border-line/60 last:border-0", live && "bg-cyan/[0.03]")}>
                <td className="td">
                  <Link href={`/agents/${a.role}${q}`} className="group flex items-center gap-2.5">
                    <RoleBadge role={a.role} active={live} />
                    <span className="whitespace-nowrap font-semibold text-ink group-hover:underline">{a.name}</span>
                  </Link>
                </td>
                <td className="td whitespace-nowrap"><Status status={a.status === "completed" ? "idle" : a.status} label={humanize(a.status)} />{a.active_runs > 1 && <span className="ml-1 font-mono text-2xs text-muted">×{a.active_runs}</span>}</td>
                <td className="td max-w-[300px]">
                  {a.current ? (
                    <Link href={`/runs/${a.current.run_id}`} className="block hover:underline">
                      <span className="block truncate">{a.current.task_key ? <><span className="font-mono text-xs text-muted">{a.current.task_key}</span> {a.current.task_title}</> : purposeLabel(a.current.purpose)}</span>
                      <span className="block truncate font-mono text-2xs text-muted">{a.activity_detail || "…"} · {between(a.current.started_at)}</span>
                    </Link>
                  ) : <span className="text-faint">–</span>}
                </td>
                <td className="td"><span className="inline-block max-w-[180px] truncate whitespace-nowrap rounded border border-line bg-canvas px-1.5 py-0.5 align-middle font-mono text-2xs text-muted" title={a.config.model || "provider default"}>{a.config.model || "provider default"}</span></td>
                <td className="td">
                  {a.requests ? (
                    <span className="flex items-center gap-2">
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-raised">
                        <span className="bar-grow block h-full rounded-full" style={{ width: `${Math.max(3, (a.tokens / maxTokens) * 100)}%`, background: "rgb(var(--muted) / 0.55)" }} />
                      </span>
                      <span className="w-12 text-right font-mono text-xs">{tokens(a.tokens)}</span>
                    </span>
                  ) : <span className="text-faint">–</span>}
                </td>
                <td className="td text-right font-mono text-xs text-muted">{a.requests ? cost(a.cost_usd) : <span className="text-faint">–</span>}</td>
                <td className="td text-right font-mono text-xs text-muted">{a.runs ? duration(a.seconds) : <span className="text-faint">–</span>}</td>
                <td className="td max-w-[220px]">
                  {a.last_completed ? (
                    <Link href={`/runs/${a.last_completed.run_id}`} className="block truncate text-muted hover:text-ink hover:underline">
                      {a.last_completed.task_key ? `${a.last_completed.task_key} ${a.last_completed.task_title}` : purposeLabel(a.last_completed.purpose)}
                    </Link>
                  ) : <span className="text-faint">{roleName(a.role)} has not run yet</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
