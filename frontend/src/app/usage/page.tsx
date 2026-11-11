"use client";

import * as React from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import useSWR from "swr";

import { ProjectPicker, useProjectPick } from "@/components/project-picker";
import { Empty, ErrorNote, Loading, Notice, PageHeader, Panel, Stat, StatStrip, Tag } from "@/components/ui/primitives";
import { cost, duration, roleName, tokens } from "@/lib/format";
import { hueVar } from "@/lib/roles";
import { CHART } from "@/lib/status";

type Agg = { requests: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number;
  cost_usd: number | null; failed: number; unpriced: number; total_tokens: number };
type Summary = {
  days: number; totals: Agg; by_agent: (Agg & { agent_role: string | null })[]; by_model: (Agg & { model: string; provider: string; priced: boolean })[];
  by_project: (Agg & { project_id: string | null; project_name: string | null })[]; timeseries: (Agg & { day: string })[];
  docker: { exec_seconds: number; exec_count: number }; errors: { error_type: string | null; count: number }[]; cost_note: string;
};

export default function UsagePage() {
  const { projects, projectId, select } = useProjectPick(true);
  const [days, setDays] = React.useState(30);
  const { data, error } = useSWR<Summary>(`/usage/summary?days=${days}${projectId ? `&project_id=${projectId}` : ""}`, { refreshInterval: 15_000 });
  if (error) return <ErrorNote error={error} />;
  const t = data?.totals;
  return (
    <>
      <PageHeader title="Usage & costs" description="Token usage is recorded from each provider response. Costs are estimates from list prices; a model without a known price is shown in tokens only."
        actions={<>
          <select aria-label="Period" className="field h-8 w-32 py-0" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={365}>Last year</option>
          </select>
          <ProjectPicker projects={projects} value={projectId} onChange={select} allowAll />
        </>} />
      {!data || !t ? <Loading /> : (
        <>
          <StatStrip>
            <Stat label="API requests" value={t.requests} sub={`${t.failed} failed`} />
            <Stat label="Input tokens" value={tokens(t.input_tokens + t.cache_read_tokens + t.cache_write_tokens)} sub={`${tokens(t.cache_read_tokens)} read from cache`} />
            <Stat label="Output tokens" value={tokens(t.output_tokens)} />
            <Stat label="Estimated cost" value={t.requests ? (t.cost_usd == null ? "No price data" : cost(t.cost_usd)) : "$0.00"}
              sub={t.unpriced ? `${t.unpriced} calls have no known price` : "all calls priced"} />
            <Stat label="Failed requests" value={t.failed} t={t.failed ? "rose" : undefined} sub={data.errors.map((e) => `${e.error_type}: ${e.count}`).join(", ") || undefined} />
            <Stat label="Sandbox execution" value={duration(data.docker.exec_seconds)} sub={`${data.docker.exec_count} commands`} />
          </StatStrip>
          {t.unpriced > 0 && (
            <Notice tone="blue" className="mt-4">
              {t.unpriced} successful calls used a model with no known price, so they are excluded from the cost figures. Add a price for the model under Settings to include them.
            </Notice>
          )}
          {!t.requests ? (
            <div className="panel mt-4"><Empty title="No model calls in this period">Usage appears here as soon as an agent makes its first API call. Nothing is estimated in advance.</Empty></div>
          ) : (
            <>
              <Panel title="Tokens per day" className="mt-4" bodyClass="px-2 py-3"
                actions={<span className="flex items-center gap-3 text-2xs font-semibold text-muted">
                  {([["Input", "blue", 1], ["Cached", "muted", 0.5], ["Output", "violet", 1]] as const).map(([l, h, a]) => (
                    <span key={l} className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-[3px]" style={{ background: hueVar(h, a) }} />{l}</span>
                  ))}
                </span>}>
                <div className="h-[240px]"><ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.timeseries.map((d) => ({ day: d.day.slice(5), Input: d.input_tokens, Cached: d.cache_read_tokens + d.cache_write_tokens, Output: d.output_tokens }))}>
                    <CartesianGrid stroke={CHART.grid} strokeDasharray="2 4" vertical={false} />
                    <XAxis dataKey="day" stroke={CHART.axis} fontSize={11} fontFamily="var(--font-mono)" tickLine={false} axisLine={{ stroke: CHART.grid }} />
                    <YAxis stroke={CHART.axis} fontSize={11} fontFamily="var(--font-mono)" tickLine={false} axisLine={false} tickFormatter={(v: number) => tokens(v)} width={48} />
                    <Tooltip cursor={{ fill: CHART.raised }} contentStyle={{ background: CHART.surface, border: `1px solid ${CHART.strong}`, borderRadius: 8, fontSize: 12, boxShadow: "0 10px 30px -10px rgb(0 0 0 / 0.6)" }}
                      labelStyle={{ color: CHART.muted, fontFamily: "var(--font-mono)" }} itemStyle={{ padding: 0 }} formatter={(v: number) => v.toLocaleString()} />
                    <Bar dataKey="Input" stackId="a" fill={hueVar("blue")} maxBarSize={32} />
                    <Bar dataKey="Cached" stackId="a" fill={hueVar("muted", 0.5)} maxBarSize={32} />
                    <Bar dataKey="Output" stackId="a" fill={hueVar("violet")} maxBarSize={32} radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer></div>
              </Panel>
              <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
                <Breakdown title="By agent" rows={data.by_agent.map((r) => ({ key: r.agent_role ?? "platform", label: roleName(r.agent_role), agg: r }))} />
                <Breakdown title="By model" rows={data.by_model.map((r) => ({ key: `${r.provider}:${r.model}`, label: r.model, mono: true, note: r.provider, unpriced: !r.priced, agg: r }))} />
                {!projectId && <Breakdown title="By project" rows={data.by_project.map((r) => ({ key: r.project_id ?? "none", label: r.project_name ?? "Deleted project", agg: r }))} />}
              </div>
            </>
          )}
          <p className="mt-3 max-w-[100ch] text-xs text-muted">{data.cost_note}</p>
        </>
      )}
    </>
  );
}

function Breakdown({ title, rows }: { title: string; rows: { key: string; label: string; note?: string; mono?: boolean; unpriced?: boolean; agg: Agg }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.agg.total_tokens));
  return (
    <Panel title={title} className="min-w-0" bodyClass="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead><tr className="border-b border-line"><th className="th">Name</th><th className="th text-right max-sm:hidden">Requests</th><th className="th text-right">Tokens</th><th className="th text-right">Est. cost</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line/60 last:border-0">
              <td className="td">
                <span className="flex items-center gap-2"><span className={r.mono ? "truncate font-mono text-xs" : "truncate font-medium"}>{r.label}</span>{r.note && <span className="text-2xs text-faint">{r.note}</span>}{r.unpriced && <Tag>no price</Tag>}</span>
                <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-raised"><span className="bar-grow block h-full rounded-full" style={{ width: `${Math.max(2, (r.agg.total_tokens / max) * 100)}%`, background: "rgb(var(--muted) / 0.55)" }} /></span>
              </td>
              <td className="td text-right text-muted max-sm:hidden">{r.agg.requests}{r.agg.failed > 0 && <span className="text-rose"> ({r.agg.failed} failed)</span>}</td>
              <td className="td text-right font-mono text-xs">{tokens(r.agg.total_tokens)}</td>
              <td className="td text-right font-mono text-xs text-muted">{cost(r.agg.cost_usd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}
