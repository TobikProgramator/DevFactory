"use client";

import Link from "next/link";
import useSWR from "swr";

import { between, cost, duration, purposeLabel, roleName, tokens } from "@/lib/format";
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
  return (
    <div className="panel overflow-x-auto">
      <table className="w-full min-w-[980px] border-collapse">
        <thead>
          <tr className="border-b border-line">
            <th className="th">Agent</th><th className="th">Status</th><th className="th">Current work</th>
            <th className="th">Model</th><th className="th text-right">Tokens</th><th className="th text-right">Est. cost</th>
            <th className="th text-right">Working time</th><th className="th">Last finished</th>
          </tr>
        </thead>
        <tbody>
          {data.map((a) => {
            const live = LIVE.has(a.status) || a.status === "waiting";
            return (
              <tr key={a.role} className="row-hover border-b border-line/60 last:border-0">
                <td className="td">
                  <Link href={`/agents/${a.role}${q}`} className="flex items-center gap-2.5 hover:underline">
                    <RoleBadge role={a.role} active={live} />
                    <span className="font-medium">{a.name}</span>
                  </Link>
                </td>
                <td className="td"><Status status={a.status} />{a.active_runs > 1 && <span className="ml-1 text-2xs text-muted">×{a.active_runs}</span>}</td>
                <td className="td max-w-[280px]">
                  {a.current ? (
                    <Link href={`/runs/${a.current.run_id}`} className="block hover:underline">
                      <span className="block truncate">{a.current.task_key ? `${a.current.task_key} ${a.current.task_title}` : purposeLabel(a.current.purpose)}</span>
                      <span className="block truncate font-mono text-2xs text-muted">{a.activity_detail || "…"} · {between(a.current.started_at)}</span>
                    </Link>
                  ) : <span className="text-faint">–</span>}
                </td>
                <td className="td font-mono text-xs text-muted">{a.config.model || "provider default"}</td>
                <td className="td text-right">{a.requests ? tokens(a.tokens) : <span className="text-faint">–</span>}</td>
                <td className="td text-right text-muted">{a.requests ? cost(a.cost_usd) : <span className="text-faint">–</span>}</td>
                <td className="td text-right text-muted">{a.runs ? duration(a.seconds) : <span className="text-faint">–</span>}</td>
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
