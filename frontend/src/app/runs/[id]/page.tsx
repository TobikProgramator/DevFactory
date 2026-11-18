"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";

import { RoleBadge } from "@/components/role-icon";
import { MessageAgent } from "@/components/task-actions";
import { ErrorNote, Loading, Notice, Panel, Pre, Stat, StatStrip, Status, Tag } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { between, clock, cost, dateTime, duration, purposeLabel, roleName, tokens } from "@/lib/format";
import type { AgentRun } from "@/lib/types";

type Message = { seq: number; role: string; kind: string; from_role: string | null; to_role: string | null; content: string;
  data: { tool?: string; input?: Record<string, unknown>; is_error?: boolean; stop_reason?: string }; created_at: string };
type RunDetail = {
  run: AgentRun & { result: Record<string, unknown> | null; task_key: string | null; task_title: string | null };
  messages: Message[];
  api_calls: { model: string; provider: string; input_tokens: number; output_tokens: number; cache_read_tokens: number;
    cache_write_tokens: number; cost_usd: number | null; latency_ms: number; success: boolean; error_type: string | null; created_at: string }[];
};

export default function RunPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error } = useSWR<RunDetail>(`/agent-runs/${id}`, { refreshInterval: (d) => (d?.run.status === "running" ? 3000 : 0) });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const { run } = data;
  const cached = data.api_calls.reduce((n, c) => n + c.cache_read_tokens, 0);
  return (
    <>
      <p className="text-xs text-muted">
        <Link href="/agents" className="hover:text-ink hover:underline">Agents</Link> /{" "}
        <Link href={`/agents/${run.agent_role}`} className="font-mono hover:text-ink hover:underline">{run.agent_role}</Link> / run <span className="font-mono text-faint">{run.id.slice(0, 8)}</span>
      </p>
      <div className="mb-4 mt-1 flex flex-wrap items-center gap-3">
        <RoleBadge role={run.agent_role} size="lg" active={run.status === "running"} />
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-[-0.02em]">
            {roleName(run.agent_role)}{" "}
            {run.task_key ? <><span className="font-mono text-lg text-muted">{run.task_key}</span> {run.task_title}</> : purposeLabel(run.purpose)}
          </h1>
          <p className="text-sm text-muted">
            {purposeLabel(run.purpose)} · started {dateTime(run.created_at)} ·{" "}
            <Link href={`/projects/${run.project_id}`} className="hover:text-ink hover:underline">open project</Link>
          </p>
        </div>
        <Status status={run.status === "running" ? run.activity : run.status} className="ml-auto" />
      </div>
      {run.error && <Notice tone="rose" className="mb-4">{run.error}</Notice>}
      {run.status === "running" && <div className="mb-4 max-w-2xl"><MessageAgent runId={run.id} role={roleName(run.agent_role)} /></div>}
      <StatStrip>
        <Stat label="Model" value={<span className="font-mono text-base">{run.model ?? "–"}</span>} sub={`via ${run.provider ?? "–"}`} />
        <Stat label="Model calls" value={run.turns} sub={`${data.api_calls.filter((c) => !c.success).length} failed`} />
        <Stat label="Input tokens" value={<span className="font-mono text-[22px]">{tokens(run.input_tokens)}</span>} sub={cached ? `${tokens(cached)} read from cache` : undefined} />
        <Stat label="Output tokens" value={<span className="font-mono text-[22px]">{tokens(run.output_tokens)}</span>} />
        <Stat label="Estimated cost" value={run.turns ? cost(run.cost_usd) : "–"} />
        <Stat label="Duration" value={between(run.created_at, run.finished_at)} />
      </StatStrip>
      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Panel title="Transcript" actions={<span className="text-xs text-muted">Sanitised: long inputs are shortened, secrets are redacted</span>}>
          <ol className="divide-y divide-line/60">
            {data.messages.map((m) => <TranscriptRow key={m.seq} m={m} agent={run.agent_role} />)}
            {!data.messages.length && <li className="px-3 py-4 text-sm text-muted">No messages recorded yet.</li>}
          </ol>
        </Panel>
        <div className="space-y-4">
          {run.result && (
            <Panel title="Structured result" bodyClass="p-3"><Pre className="max-h-[360px]">{JSON.stringify(run.result, null, 2)}</Pre></Panel>
          )}
          <Panel title="API calls" bodyClass="max-h-[420px] overflow-y-auto">
            <table className="w-full border-collapse">
              <thead><tr className="border-b border-line"><th className="th">Time</th><th className="th text-right">In</th><th className="th text-right">Out</th><th className="th text-right">Latency</th></tr></thead>
              <tbody>
                {data.api_calls.map((c, i) => (
                  <tr key={i} className="border-b border-line/60 last:border-0">
                    <td className="td font-mono text-2xs text-muted">{clock(c.created_at)}</td>
                    {c.success ? (
                      <>
                        <td className="td text-right font-mono text-xs">{tokens(c.input_tokens + c.cache_read_tokens + c.cache_write_tokens)}</td>
                        <td className="td text-right font-mono text-xs">{tokens(c.output_tokens)}</td>
                        <td className="td text-right font-mono text-xs text-muted">{duration(c.latency_ms / 1000)}</td>
                      </>
                    ) : <td className="td text-rose" colSpan={3}>failed: {c.error_type}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        </div>
      </div>
    </>
  );
}

function TranscriptRow({ m, agent }: { m: Message; agent: string }) {
  const isCall = m.kind === "tool_call";
  const isResult = m.kind === "tool_result";
  const label = isCall ? `calls ${m.data.tool}` : isResult ? `${m.data.tool} returned` : m.role === "user" ? `${roleName(m.from_role)} → ${roleName(agent)}` : roleName(agent);
  return (
    <li className="grid grid-cols-[62px_minmax(0,1fr)] gap-2 px-3 py-2">
      <time className="pt-0.5 font-mono text-2xs text-faint">{clock(m.created_at)}</time>
      <div className="min-w-0">
        <p className={cn("flex items-center gap-2 text-xs font-semibold", isCall ? "font-mono text-muted" : isResult ? (m.data.is_error ? "font-mono text-rose" : "font-mono text-muted") : "text-ink")}>
          {label}
          {m.kind === "consult" && <Tag>consultation</Tag>}
          {isResult && m.data.is_error && <Tag className="border-rose/40 text-rose">error</Tag>}
        </p>
        {isCall
          ? <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-2xs text-muted">{JSON.stringify(m.data.input ?? {}, null, 1)}</pre>
          : (
            <details className="mt-1" open={!isResult && m.content.length < 1200}>
              <summary className="cursor-pointer truncate text-xs text-muted">{m.content.slice(0, 140).replace(/\s+/g, " ") || "(empty)"}</summary>
              <pre className={cn("mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs text-ink/85", isResult && "font-mono text-2xs")}>{m.content}</pre>
            </details>
          )}
      </div>
    </li>
  );
}
