"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { RoleBadge } from "@/components/role-icon";
import { Button, Empty, ErrorNote, Field, Loading, Notice, Panel, Pre, Status, Tag } from "@/components/ui/primitives";
import { api, errorMessage } from "@/lib/api";
import { between, cost, dateTime, duration, humanize, purposeLabel, timeAgo, tokens } from "@/lib/format";
import type { AgentConfig, AgentRun, ProjectSummary, Provider } from "@/lib/types";

type AgentDetail = {
  role: string; name: string; description: string; tools: string[]; can_install: boolean; builder: boolean; system_prompt: string;
  config: AgentConfig; runs: AgentRun[] | number; run_count?: number; tokens: number; cost_usd: number | null; requests: number; seconds: number;
};

export default function AgentPage() {
  const { role } = useParams<{ role: string }>();
  const projectId = useSearchParams().get("project");
  const q = projectId && projectId !== "all" ? `?project_id=${projectId}` : "";
  const { data, error } = useSWR<AgentDetail>(`/agents/${role}${q}`, { refreshInterval: 6000 });
  const { data: projects } = useSWR<ProjectSummary[]>("/projects");
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  // Older backends sent the run count under "runs" instead of the run list; treat that as "no list available".
  const runs = Array.isArray(data.runs) ? data.runs : [];
  const runCount = data.run_count ?? (typeof data.runs === "number" ? data.runs : runs.length);
  const live = runs.some((r) => r.status === "running");
  const current = runs.find((r) => r.status === "running");
  const projectIds = [...new Set(runs.map((r) => r.project_id))];
  const names = Object.fromEntries((projects ?? []).map((p) => [p.id, p.name]));
  const maxRunTokens = Math.max(1, ...runs.map((r) => r.input_tokens + r.output_tokens));
  return (
    <div className="grid gap-8 lg:grid-cols-[264px_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-5">
        <div>
          <RoleBadge role={data.role} size="xl" active={live} />
          <h1 className="mt-4 font-display text-2xl font-semibold tracking-[-0.02em]">{data.name}</h1>
          <p className="font-mono text-sm text-faint">{data.role}</p>
          <p className="mt-3 text-sm text-ink/85">{data.description}</p>
          <div className="mt-3"><Status status={live ? "running" : "idle"} label={live ? `Working: ${current ? purposeLabel(current.purpose) : "busy"}` : "Idle"} /></div>
        </div>
        <dl className="space-y-1.5 border-t border-line pt-4 text-sm">
          <ProfileRow k="Model" v={<span className="font-mono text-xs">{data.config.model || "provider default"}</span>} />
          <ProfileRow k="Runs" v={<span className="font-mono">{runCount}</span>} />
          <ProfileRow k="Model calls" v={<span className="font-mono">{data.requests}</span>} />
          <ProfileRow k="Tokens" v={<span className="font-mono">{data.requests ? tokens(data.tokens) : "–"}</span>} />
          <ProfileRow k="Estimated cost" v={<span className="font-mono">{data.requests ? cost(data.cost_usd) : "–"}</span>} />
          <ProfileRow k="Working time" v={<span className="font-mono">{data.seconds ? duration(data.seconds) : "–"}</span>} />
          <ProfileRow k="Builds code" v={data.builder ? "Yes" : "No"} />
          <ProfileRow k="Network" v={data.can_install ? "Package installs" : "None"} />
        </dl>
        {projectIds.length > 0 && (
          <div className="border-t border-line pt-4">
            <p className="mb-2 text-sm font-semibold">Projects</p>
            <ul className="space-y-1">
              {projectIds.map((id) => (
                <li key={id}><Link href={`/projects/${id}`} className="block truncate text-sm text-violet hover:underline">{names[id] ?? "Deleted project"}</Link></li>
              ))}
            </ul>
          </div>
        )}
        <div className="border-t border-line pt-4">
          <p className="mb-1 text-sm font-semibold">Permitted tools</p>
          <p className="mb-2 text-xs text-muted">Enforced on the server for every call; anything else is denied and logged.</p>
          <div className="flex flex-wrap gap-1.5">{data.tools.map((t) => <Tag key={t} className="font-mono">{t}</Tag>)}</div>
        </div>
      </aside>

      <div className="min-w-0 space-y-5">
        <p className="text-xs text-muted"><Link href="/agents" className="hover:text-ink hover:underline">Agents</Link> / <span className="font-mono">{data.role}</span></p>
        <Panel title={`Recent executions${runs.length >= 50 ? " (latest 50)" : ""}`}>
          {runs.length ? (
            <ul className="divide-y divide-line/60">
              {runs.map((r) => {
                const tk = r.input_tokens + r.output_tokens;
                return (
                  <li key={r.id}>
                    <Link href={`/runs/${r.id}`} className="row-hover grid grid-cols-[110px_minmax(0,1fr)_140px_auto] items-center gap-3 px-3.5 py-2 text-sm max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-1">
                      <Status status={r.status === "running" ? r.activity : r.status === "completed" ? "idle" : r.status} label={r.status === "running" ? undefined : humanize(r.status)} />
                      <span className="min-w-0">
                        <span className="block truncate">{purposeLabel(r.purpose)}{r.error && <span className="text-rose"> · {r.error}</span>}</span>
                        <span className="block truncate text-2xs text-muted">{names[r.project_id] ?? ""} · <span className="font-mono">{r.model}</span></span>
                      </span>
                      <span className="flex items-center gap-2 max-md:hidden" title={`${tk.toLocaleString()} tokens in ${r.turns} calls`}>
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-raised"><span className="block h-full rounded-full bg-muted/55" style={{ width: `${Math.max(3, (tk / maxRunTokens) * 100)}%` }} /></span>
                        <span className="w-11 text-right font-mono text-xs text-muted">{tokens(tk)}</span>
                      </span>
                      <span className="text-right">
                        <span className="block font-mono text-xs text-muted">{between(r.created_at, r.finished_at)}</span>
                        <span className="block text-2xs text-faint" title={dateTime(r.created_at)}>{timeAgo(r.created_at)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : <Empty title="No runs yet">This agent has not been called. Its runs appear here with every model call and tool execution once a workflow reaches its phase.</Empty>}
        </Panel>
        <ConfigForm role={data.role} config={data.config} query={q} />
        <details className="panel group">
          <summary className="cursor-pointer list-none px-3.5 py-3 text-sm font-semibold marker:hidden">
            System prompt <span className="ml-1 text-xs font-normal text-muted group-open:hidden">(show)</span>
          </summary>
          <div className="border-t border-line p-3.5">
            <p className="mb-2 text-xs text-muted">Shown for a project with PostgreSQL and the default network policy. The final line names the result tool for each kind of run.</p>
            <Pre className="max-h-[420px]">{data.system_prompt}</Pre>
          </div>
        </details>
      </div>
    </div>
  );
}

function ProfileRow({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="min-w-0 truncate text-right">{v}</dd></div>;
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
        {note && <Notice tone={note.ok ? "mint" : "rose"}>{note.text}</Notice>}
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
