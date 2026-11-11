"use client";

import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { CircleDollarSign, Gauge, KeyRound, ScrollText, type LucideIcon } from "lucide-react";

import { Button, Empty, ErrorNote, Field, Loading, Modal, Notice, PageHeader, Panel, Status, Tag } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { useQueryParam } from "@/lib/url";
import { api, errorMessage } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { Provider, SystemStatus } from "@/lib/types";

type TabId = "providers" | "limits" | "pricing" | "audit";
type PlatformSettings = { max_concurrent_agents: number; pricing: Record<string, { input: number; output: number; cache_read?: number | null; cache_write?: number | null }> };
type PriceRow = { model: string; input: number; output: number; cache_read: number | null; cache_write: number | null; source: string };
type AuditRow = { id: string; action: string; target_type: string | null; target_id: string | null; detail: Record<string, unknown>; ip: string | null; username: string | null; created_at: string };

const SECTIONS: { id: TabId; label: string; icon: LucideIcon }[] = [
  { id: "providers", label: "Model providers", icon: KeyRound }, { id: "limits", label: "Limits", icon: Gauge },
  { id: "pricing", label: "Pricing", icon: CircleDollarSign }, { id: "audit", label: "Audit log", icon: ScrollText },
];

/** Settings, laid out like GitHub's: a section menu on the left, the section on the right. */
export default function SettingsPage() {
  const [param, setParam] = useQueryParam("section");
  const tab = (SECTIONS.find((x) => x.id === param)?.id ?? "providers") as TabId;
  return (
    <>
      <PageHeader title="Settings" description="Model providers, platform limits, pricing and the audit log. API keys are stored encrypted on the server and are never sent back to the browser." />
      <div className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="flex flex-col gap-px max-lg:flex-row max-lg:flex-wrap max-lg:gap-1">
          {SECTIONS.map((x) => (
            <button key={x.id} onClick={() => setParam(x.id === "providers" ? null : x.id)} aria-current={tab === x.id ? "page" : undefined}
              className={cn("relative flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
                tab === x.id ? "bg-raised font-semibold text-ink" : "text-muted hover:bg-raised/60 hover:text-ink")}>
              {tab === x.id && <span className="absolute -left-2 top-2 h-4 w-[3px] rounded-r-full bg-violet max-lg:hidden" aria-hidden />}
              <x.icon className="h-4 w-4 shrink-0 text-faint" aria-hidden />{x.label}
            </button>
          ))}
        </nav>
        <div className="min-w-0">
          {tab === "providers" && <Providers />}
          {tab === "limits" && <Limits />}
          {tab === "pricing" && <Pricing />}
          {tab === "audit" && <Audit />}
        </div>
      </div>
    </>
  );
}

const KIND_LABEL: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", openai_compatible: "OpenAI-compatible endpoint" };

function Providers() {
  const { data, error, mutate } = useSWR<Provider[]>("/providers");
  const { data: system } = useSWR<SystemStatus>("/system/status");
  const { mutate: globalMutate } = useSWRConfig();
  const [editing, setEditing] = React.useState<Provider | "new" | null>(null);
  const [checking, setChecking] = React.useState<string | null>(null);
  const [health, setHealth] = React.useState<Record<string, { status: string; detail: string }>>({});
  const [err, setErr] = React.useState<string | null>(null);
  const refresh = async () => { await mutate(); await globalMutate("/system/status"); };

  async function check(p: Provider) {
    setChecking(p.id);
    try {
      const res = await api.post<{ status: string; detail: string }>(`/providers/${p.id}/health`);
      setHealth((h) => ({ ...h, [p.id]: res }));
    } catch (e) {
      setHealth((h) => ({ ...h, [p.id]: { status: "error", detail: errorMessage(e) } }));
    } finally {
      setChecking(null);
    }
  }
  async function remove(p: Provider) {
    setErr(null);
    try { await api.del(`/providers/${p.id}`); await refresh(); } catch (e) { setErr(errorMessage(e)); }
  }

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="space-y-4">
      {system && !system.llm_ready && (
        <Notice tone="amber">
          No provider is configured, so agents cannot make model calls yet. Add an API key to a provider below, or set
          <code className="mx-1 font-mono">ANTHROPIC_API_KEY</code> / <code className="font-mono">OPENAI_API_KEY</code> in <code className="font-mono">.env</code> and restart the backend.
          Workflows pause with a clear message instead of pretending to run.
        </Notice>
      )}
      {err && <ErrorNote error={err} />}
      <Panel title="Providers" actions={<Button size="sm" variant="primary" onClick={() => setEditing("new")}>Add provider</Button>}>
        <ul className="divide-y divide-line/60">
          {data.map((p) => {
            const h = health[p.id] ?? (p.last_health as { status: string; detail: string } | null);
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3">
                <div className="min-w-[220px] flex-1">
                  <p className="flex items-center gap-2 text-sm font-bold">{p.name}{p.is_default && <Tag>default</Tag>}{!p.enabled && <Tag>disabled</Tag>}</p>
                  <p className="text-xs text-muted">{KIND_LABEL[p.kind]}{p.base_url ? ` · ${p.base_url}` : ""} · default model {p.effective_default_model ?? "not set"}</p>
                </div>
                <div className="w-52 text-xs">
                  <Status status={p.configured ? "configured" : "not_configured"} label={p.configured ? "Configured" : "Not configured"} />
                  <p className="mt-0.5 text-muted">
                    {p.key_source === "stored" ? `Key stored (${p.api_key_hint})` : p.key_source === "environment" ? "Key from environment variable" : p.kind === "openai_compatible" ? "No key (optional)" : "No API key"}
                  </p>
                </div>
                <div className="w-64 text-xs">
                  {h ? <><Status status={h.status} /><p className="mt-0.5 truncate text-muted" title={h.detail}>{h.detail}</p></> : <span className="text-faint">Not checked yet</span>}
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" busy={checking === p.id} onClick={() => check(p)}>Check connection</Button>
                  <Button size="sm" onClick={() => setEditing(p)}>Edit</Button>
                  <Button size="sm" variant="ghost" onClick={() => remove(p)}>Remove</Button>
                </div>
              </li>
            );
          })}
          {!data.length && <li><Empty title="No providers">Add Anthropic, OpenAI or any OpenAI-compatible endpoint.</Empty></li>}
        </ul>
      </Panel>
      <p className="max-w-[100ch] text-xs text-muted">
        “Check connection” makes a real request to the provider (it lists models, which costs nothing) and reports exactly what came back.
        Choose a different provider or model for each agent under Agent workforce.
      </p>
      {editing && <ProviderForm provider={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await refresh(); }} />}
    </div>
  );
}

function ProviderForm({ provider, onClose, onSaved }: { provider: Provider | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = React.useState({
    name: provider?.name ?? "", kind: provider?.kind ?? "anthropic", base_url: provider?.base_url ?? "", api_key: "",
    default_model: provider?.default_model ?? "", timeout_seconds: provider?.timeout_seconds ?? 600, max_retries: provider?.max_retries ?? 4,
    is_default: provider?.is_default ?? false, enabled: provider?.enabled ?? true, confirm_external: false, clear_api_key: false,
  });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.type === "number" ? Number(e.target.value) : e.target.value }));
  const urlChanged = (form.base_url || "") !== (provider?.base_url ?? "");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      name: form.name, base_url: form.base_url || null, default_model: form.default_model || null,
      timeout_seconds: form.timeout_seconds, max_retries: form.max_retries, is_default: form.is_default, enabled: form.enabled,
      confirm_external: form.confirm_external,
    };
    if (form.api_key) body.api_key = form.api_key;
    try {
      if (provider) await api.patch(`/providers/${provider.id}`, { ...body, clear_api_key: form.clear_api_key });
      else await api.post("/providers", { ...body, kind: form.kind });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={provider ? `Edit ${provider.name}` : "Add provider"} wide>
      <form onSubmit={save} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><input className="field" required minLength={2} value={form.name} onChange={set("name")} /></Field>
          <Field label="Type">
            <select className="field" value={form.kind} onChange={set("kind")} disabled={!!provider}>
              <option value="anthropic">Anthropic</option><option value="openai">OpenAI</option><option value="openai_compatible">OpenAI-compatible endpoint</option>
            </select>
          </Field>
        </div>
        <Field label="API key" hint={provider?.has_stored_key ? `A key is stored (${provider.api_key_hint}). Leave empty to keep it.` : "Encrypted before it is stored. It is never shown again."}>
          <input className="field font-mono" type="password" autoComplete="off" placeholder={form.kind === "openai_compatible" ? "Optional for local servers" : "sk-…"} value={form.api_key} onChange={set("api_key")} />
        </Field>
        {provider?.has_stored_key && (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.clear_api_key} onChange={set("clear_api_key")} /> Remove the stored key</label>
        )}
        <Field label="Base URL" hint={form.kind === "openai_compatible" ? "Required, e.g. http://host.docker.internal:11434/v1 for a server on this machine." : "Leave empty for the provider's official endpoint."}>
          <input className="field font-mono text-xs" placeholder="https://…/v1" value={form.base_url} onChange={set("base_url")} required={form.kind === "openai_compatible"} />
        </Field>
        {form.base_url && urlChanged && (
          <label className="flex items-start gap-2 text-sm text-amber">
            <input type="checkbox" className="mt-1" checked={form.confirm_external} onChange={set("confirm_external")} />
            I approve sending prompts, project content and this provider&apos;s credentials to this address.
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Default model" hint={form.kind === "anthropic" ? "Empty uses claude-opus-5-5." : "Required unless every agent names a model."}>
            <input className="field font-mono text-xs" value={form.default_model} onChange={set("default_model")} />
          </Field>
          <Field label="Request timeout (s)"><input className="field" type="number" min={10} max={3600} value={form.timeout_seconds} onChange={set("timeout_seconds")} /></Field>
          <Field label="Retries on transient errors" hint="Exponential backoff; honours retry-after."><input className="field" type="number" min={0} max={10} value={form.max_retries} onChange={set("max_retries")} /></Field>
        </div>
        <div className="flex gap-5 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.is_default} onChange={set("is_default")} /> Default provider</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.enabled} onChange={set("enabled")} /> Enabled</label>
        </div>
        {error && <ErrorNote error={error} />}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" onClick={onClose}>Discard</Button>
          <Button type="submit" variant="primary" busy={busy}>{provider ? "Save provider" : "Add provider"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function Limits() {
  const { data, mutate } = useSWR<PlatformSettings>("/settings");
  const [value, setValue] = React.useState<number | null>(null);
  const [note, setNote] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  if (!data) return <Loading />;
  const current = value ?? data.max_concurrent_agents;
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.put("/settings", { max_concurrent_agents: current });
      await mutate();
      setNote({ ok: true, text: "Saved." });
    } catch (err) {
      setNote({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="Platform limits" className="max-w-xl" bodyClass="p-4">
      <form onSubmit={save} className="space-y-3">
        <Field label="Agents running at the same time, across all projects" hint="Each project also has its own limit. Lower this if the machine or your provider rate limit is under pressure.">
          <input className="field w-32" type="number" min={1} max={16} value={current} onChange={(e) => setValue(Number(e.target.value))} />
        </Field>
        {note && <Notice tone={note.ok ? "mint" : "rose"}>{note.text}</Notice>}
        <Button type="submit" variant="primary" busy={busy}>Save limits</Button>
      </form>
      <p className="mt-4 text-xs text-muted">Budgets, attempts per task, self-repair rounds and sandbox limits are set per project, on the project&apos;s Overview tab. Budgets per agent are set on each agent&apos;s page.</p>
    </Panel>
  );
}

function Pricing() {
  const { data: table, mutate: mutateTable } = useSWR<PriceRow[]>("/usage/pricing");
  const { data: settings, mutate } = useSWR<PlatformSettings>("/settings");
  const [form, setForm] = React.useState({ model: "", input: "", output: "" });
  const [error, setError] = React.useState<string | null>(null);
  if (!table || !settings) return <Loading />;
  async function save(pricing: PlatformSettings["pricing"]) {
    setError(null);
    try { await api.put("/settings", { pricing }); await mutate(); await mutateTable(); } catch (e) { setError(errorMessage(e)); }
  }
  async function add(e: React.FormEvent) {
    e.preventDefault();
    await save({ ...settings!.pricing, [form.model.trim()]: { input: Number(form.input), output: Number(form.output) } });
    setForm({ model: "", input: "", output: "" });
  }
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
      <Panel title="Prices in US dollars per million tokens">
        <table className="w-full border-collapse">
          <thead><tr className="border-b border-line"><th className="th">Model</th><th className="th text-right">Input</th><th className="th text-right">Output</th><th className="th text-right">Cache read</th><th className="th">Source</th><th className="th" /></tr></thead>
          <tbody>
            {table.map((r) => (
              <tr key={r.model} className="border-b border-line/60 last:border-0">
                <td className="td font-mono text-xs">{r.model}</td>
                <td className="td text-right">${r.input.toFixed(2)}</td><td className="td text-right">${r.output.toFixed(2)}</td>
                <td className="td text-right text-muted">{r.cache_read != null ? `$${r.cache_read.toFixed(2)}` : "10% of input"}</td>
                <td className="td"><Tag>{r.source === "custom" ? "entered by you" : "Anthropic list price"}</Tag></td>
                <td className="td text-right">{r.source === "custom" && (
                  <Button size="sm" variant="ghost" onClick={() => { const next = { ...settings.pricing }; delete next[r.model]; void save(next); }}>Remove</Button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      <Panel title="Add or override a price" bodyClass="p-3">
        <p className="mb-3 text-xs text-muted">Built-in prices are Anthropic list prices as of October 2026. No price is built in for OpenAI or other models: add the ones you use so their cost can be estimated. Until then their usage is shown in tokens only.</p>
        <form onSubmit={add} className="space-y-3">
          <Field label="Model id"><input className="field font-mono text-xs" required value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Input $ / 1M tokens"><input className="field" type="number" min={0} step="0.0001" required value={form.input} onChange={(e) => setForm((f) => ({ ...f, input: e.target.value }))} /></Field>
            <Field label="Output $ / 1M tokens"><input className="field" type="number" min={0} step="0.0001" required value={form.output} onChange={(e) => setForm((f) => ({ ...f, output: e.target.value }))} /></Field>
          </div>
          {error && <ErrorNote error={error} />}
          <Button type="submit" variant="primary">Save price</Button>
        </form>
      </Panel>
    </div>
  );
}

function Audit() {
  const { data, error } = useSWR<AuditRow[]>("/audit");
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  return (
    <Panel title="Audit log">
      {!data.length ? <Empty title="Nothing recorded yet" /> : (
        <div className="max-h-[calc(100vh-290px)] overflow-auto">
          <table className="w-full min-w-[760px] border-collapse">
            <thead className="sticky top-0 bg-surface"><tr className="border-b border-line"><th className="th">Time</th><th className="th">User</th><th className="th">Action</th><th className="th">Target</th><th className="th">Detail</th></tr></thead>
            <tbody>
              {data.map((a) => (
                <tr key={a.id} className="border-b border-line/60 last:border-0">
                  <td className="td whitespace-nowrap text-2xs text-faint">{dateTime(a.created_at)}</td>
                  <td className="td">{a.username ?? "–"}</td>
                  <td className="td font-mono text-xs">{a.action}</td>
                  <td className="td text-xs text-muted">{a.target_type}{a.target_id ? ` ${a.target_id.slice(0, 8)}` : ""}</td>
                  <td className="td max-w-[420px]"><span className="block truncate font-mono text-2xs text-muted" title={JSON.stringify(a.detail)}>{Object.keys(a.detail).length ? JSON.stringify(a.detail) : ""}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
