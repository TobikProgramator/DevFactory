"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { RoleBadge } from "@/components/role-icon";
import { Button, Empty, ErrorNote, Field, Loading, Notice, Panel, Pre, Stat, StatStrip, Status, Tag } from "@/components/ui/primitives";
import { api, errorMessage } from "@/lib/api";
import { between, cost, dateTime, duration, purposeLabel, tokens } from "@/lib/format";
import type { AgentConfig, AgentRun, Provider } from "@/lib/types";

type AgentDetail = {
  role: string; name: string; description: string; tools: string[]; can_install: boolean; builder: boolean; system_prompt: string;
  config: AgentConfig; runs: AgentRun[]; tokens: number; cost_usd: number | null; requests: number; seconds: number;
};

export default function AgentPage() {
  const { role } = useParams<{ role: string }>();
  const projectId = useSearchParams().get("project");
  const q = projectId && projectId !== "all" ? `?project_id=${projectId}` : "";
  const { data, error } = useSWR<AgentDetail>(`/agents/${role}${q}`, { refreshInterval: 6000 });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <p className="text-xs text-muted"><Link href="/agents" className="hover:text-ink hover:underline">Agent workforce</Link> / {data.role}</p>
      <div className="mb-4 mt-1 flex items-center gap-3">
        <RoleBadge role={data.role} />
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{data.name}</h1>
          <p className="max-w-[90ch] text-sm text-muted">{data.description}</p>
        </div>
      </div>
      <StatStrip>
        <Stat label="Runs" value={data.runs.length >= 50 ? "50+" : data.runs.length} />
        <Stat label="Model calls" value={data.requests} />
        <Stat label="Tokens" value={data.requests ? tokens(data.tokens) : "–"} />
        <Stat label="Estimated cost" value={data.requests ? cost(data.cost_usd) : "–"} />
        <Stat label="Working time" value={data.seconds ? duration(data.seconds) : "–"} />
        <Stat label="Can assign tasks to" value={data.builder ? "Yes" : "No"} sub={data.can_install ? "may install packages" : "no network access"} />
      </StatStrip>
      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-4">
          <Panel title="Activity">
            {data.runs.length ? (
              <ul className="divide-y divide-line/60">
                {data.runs.map((r) => (
                  <li key={r.id}>
                    <Link href={`/runs/${r.id}`} className="row-hover grid grid-cols-[110px_minmax(0,1fr)_auto_auto_auto] items-center gap-3 px-3 py-2 text-sm">
                      <Status status={r.status === "running" ? r.activity : r.status} />
                      <span className="min-w-0"><span className="block truncate">{purposeLabel(r.purpose)}{r.error && <span className="text-coral"> · {r.error}</span>}</span>
                        <span className="block truncate font-mono text-2xs text-muted">{r.model} via {r.provider}</span></span>
                      <span className="text-xs text-muted">{r.turns} calls · {tokens(r.input_tokens + r.output_tokens)}</span>
                      <span className="text-xs text-muted">{between(r.created_at, r.finished_at)}</span>
                      <span className="whitespace-nowrap text-2xs text-faint">{dateTime(r.created_at)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <Empty title="No runs yet">This agent has not been called. Its runs appear here with every model call and tool execution once a workflow reaches its phase.</Empty>}
          </Panel>
          <Panel title="System prompt" bodyClass="p-3">
            <p className="mb-2 text-xs text-muted">Shown for a project with PostgreSQL and the default network policy. The final line names the result tool for each kind of run.</p>
            <Pre className="max-h-[420px]">{data.system_prompt}</Pre>
          </Panel>
        </div>
        <div className="space-y-4">
          <ConfigForm role={data.role} config={data.config} query={q} />
          <Panel title="Permitted tools" bodyClass="p-3">
            <p className="mb-2 text-xs text-muted">Enforced on the server for every call. A tool that is not listed is denied and the attempt is logged.</p>
            <div className="flex flex-wrap gap-1.5">{data.tools.map((t) => <Tag key={t} className="font-mono">{t}</Tag>)}</div>
          </Panel>
        </div>
      </div>
    </>
  );
}

function ConfigForm({ role, config, query }: { role: string; config: AgentConfig; query: string }) {
  const { mutate } = useSWRConfig();
  const { data: providers } = useSWR<Provider[]>("/providers");
  const [form, setForm] = React.useState(() => toForm(config));
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<{ ok: boolean; text: string } | null>(null);
  const providerId = form.provider_config_id || providers?.find((p) => p.is_default)?.id || "";
  const { data: models } = useSWR<{ models: string[]; live: boolean }>(providerId ? `/providers/${providerId}/models` : null, { revalidateOnFocus: false });
  const provider = providers?.find((p) => p.id === providerId);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      await api.put(`/agents/${role}/config${query}`, {
        provider_config_id: form.provider_config_id || null, model: form.model.trim() || null,
        temperature: form.temperature === "" ? null : Number(form.temperature), effort: form.effort || null,
        max_tokens: Number(form.max_tokens), max_turns: Number(form.max_turns),
        budget_usd: form.budget_usd === "" ? null : Number(form.budget_usd),
        budget_tokens: form.budget_tokens === "" ? null : Number(form.budget_tokens),
      });
      await mutate((k) => typeof k === "string" && k.startsWith("/agents"), undefined, { revalidate: true });
      setNote({ ok: true, text: "Saved. Applies to this agent's next run." });
    } catch (err) {
      setNote({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }
  const set = (k: keyof ReturnType<typeof toForm>) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Panel title={query ? "Configuration for this project" : "Configuration"} bodyClass="p-3">
      <form onSubmit={save} className="space-y-3">
        <Field label="Provider">
          <select className="field" value={form.provider_config_id} onChange={set("provider_config_id")}>
            <option value="">Default provider</option>
            {providers?.map((p) => <option key={p.id} value={p.id}>{p.name}{p.configured ? "" : " (not configured)"}</option>)}
          </select>
        </Field>
        <Field label="Model" hint={provider ? `Empty uses the provider default${provider.effective_default_model ? ` (${provider.effective_default_model})` : ": none set, so a model must be chosen"}.` : undefined}>
          <input className="field font-mono text-xs" list="model-options" placeholder={provider?.effective_default_model ?? "model id"} value={form.model} onChange={set("model")} />
          <datalist id="model-options">{models?.models.map((m) => <option key={m} value={m} />)}</datalist>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Reasoning effort" hint="Where the model supports it.">
            <select className="field" value={form.effort} onChange={set("effort")}>
              <option value="">Model default</option>{["low", "medium", "high", "xhigh", "max"].map((e) => <option key={e}>{e}</option>)}
            </select>
          </Field>
          <Field label="Temperature" hint="Sent only to models that accept it.">
            <input className="field" type="number" min={0} max={2} step={0.1} placeholder="Model default" value={form.temperature} onChange={set("temperature")} />
          </Field>
          <Field label="Max output tokens per call"><input className="field" type="number" min={256} max={128000} value={form.max_tokens} onChange={set("max_tokens")} /></Field>
          <Field label="Max model calls per run"><input className="field" type="number" min={1} max={300} value={form.max_turns} onChange={set("max_turns")} /></Field>
          <Field label="Budget per project ($)"><input className="field" type="number" min={0} step="0.01" placeholder="No limit" value={form.budget_usd} onChange={set("budget_usd")} /></Field>
          <Field label="Budget per project (tokens)"><input className="field" type="number" min={0} placeholder="No limit" value={form.budget_tokens} onChange={set("budget_tokens")} /></Field>
        </div>
        {note && <Notice tone={note.ok ? "teal" : "coral"}>{note.text}</Notice>}
        <Button type="submit" variant="primary" busy={busy}>Save configuration</Button>
      </form>
    </Panel>
  );
}

function toForm(c: AgentConfig) {
  return { provider_config_id: c.provider_config_id ?? "", model: c.model ?? "", temperature: c.temperature?.toString() ?? "",
    effort: c.effort ?? "", max_tokens: String(c.max_tokens), max_turns: String(c.max_turns),
    budget_usd: c.budget_usd?.toString() ?? "", budget_tokens: c.budget_tokens?.toString() ?? "" };
}
