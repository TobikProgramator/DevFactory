"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";
import { dateTime, duration, roleName } from "@/lib/format";
import type { EventItem, ProjectConfig, ProjectDetail } from "@/lib/types";

import { ActivityFeed, useFeed } from "./activity-feed";
import { RoleIcon } from "./role-icon";
import { Button, Empty, ErrorNote, Field, Loading, Modal, Notice, Panel, Status, Tabs, Tag } from "./ui/primitives";

export type Artifact = { id: string; kind: string; title: string; content: string; path: string | null; created_by_role: string | null; version: number; created_at: string };
type ToolRow = { id: string; agent_role: string; tool: string; input: Record<string, unknown>; output_summary: string; status: string; duration_ms: number; created_at: string };

export function ConfigPanel({ projectId, config }: { projectId: string; config: ProjectConfig }) {
  const { mutate } = useSWRConfig();
  const [edit, setEdit] = React.useState(false);
  const [form, setForm] = React.useState({ ...config, budget_usd: config.budget_usd?.toString() ?? "", budget_tokens: config.budget_tokens?.toString() ?? "" });
  const [confirmNet, setConfirmNet] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!edit) setForm({ ...config, budget_usd: config.budget_usd?.toString() ?? "", budget_tokens: config.budget_tokens?.toString() ?? "" });
  }, [config, edit]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/projects/${projectId}/config`, {
        network_policy: form.network_policy, max_task_iterations: form.max_task_iterations,
        max_repair_iterations: form.max_repair_iterations, max_concurrent_agents: form.max_concurrent_agents,
        max_execution_seconds: form.max_execution_seconds, cpu_limit: form.cpu_limit, memory_mb: form.memory_mb,
        budget_usd: form.budget_usd === "" ? null : Number(form.budget_usd), clear_budget_usd: form.budget_usd === "",
        budget_tokens: form.budget_tokens === "" ? null : Number(form.budget_tokens), clear_budget_tokens: form.budget_tokens === "",
        confirm_full_network: confirmNet,
      });
      await mutate(`/projects/${projectId}`);
      setEdit(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const num = (k: "max_task_iterations" | "max_repair_iterations" | "max_concurrent_agents" | "max_execution_seconds" | "cpu_limit" | "memory_mb") =>
    (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: Number(e.target.value) }));
  const rows: [string, string][] = [
    ["Network for generated code", { installs: "Package installs only", off: "Off", full: "Unrestricted outbound" }[config.network_policy] ?? config.network_policy],
    ["Sandbox services", config.services.join(", ") || "none"],
    ["Sandbox limits", `${config.cpu_limit} CPU, ${config.memory_mb} MB, ${duration(config.max_execution_seconds)} per command`],
    ["Agents in parallel", String(config.max_concurrent_agents)],
    ["Attempts per task / repair rounds", `${config.max_task_iterations} / ${config.max_repair_iterations}`],
    ["Budget", [config.budget_usd != null ? `$${config.budget_usd.toFixed(2)}` : null, config.budget_tokens != null ? `${config.budget_tokens.toLocaleString()} tokens` : null].filter(Boolean).join(", ") || "no limit"],
  ];
  return (
    <Panel title="Limits and budget" actions={<Button size="sm" variant="ghost" onClick={() => setEdit(true)}>Edit</Button>}>
      <dl className="divide-y divide-line/60">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3 px-3 py-1.5 text-sm">
            <dt className="text-muted">{k}</dt><dd className="text-right">{v}</dd>
          </div>
        ))}
      </dl>
      <Modal open={edit} onOpenChange={setEdit} title="Limits and budget" description="Changes apply to the next agent step. Raising a budget lets a paused workflow be resumed." wide>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Budget in US dollars" hint="Empty for no limit."><input className="field" type="number" min={0} step="0.01" value={form.budget_usd} onChange={(e) => setForm((f) => ({ ...f, budget_usd: e.target.value }))} /></Field>
          <Field label="Budget in tokens" hint="Empty for no limit."><input className="field" type="number" min={0} value={form.budget_tokens} onChange={(e) => setForm((f) => ({ ...f, budget_tokens: e.target.value }))} /></Field>
          <Field label="Agents in parallel"><input className="field" type="number" min={1} max={8} value={form.max_concurrent_agents} onChange={num("max_concurrent_agents")} /></Field>
          <Field label="Attempts per task"><input className="field" type="number" min={1} max={10} value={form.max_task_iterations} onChange={num("max_task_iterations")} /></Field>
          <Field label="Self-repair rounds"><input className="field" type="number" min={0} max={10} value={form.max_repair_iterations} onChange={num("max_repair_iterations")} /></Field>
          <Field label="Seconds per command"><input className="field" type="number" min={30} max={3600} value={form.max_execution_seconds} onChange={num("max_execution_seconds")} /></Field>
          <Field label="CPU limit per sandbox"><input className="field" type="number" min={0.5} max={8} step={0.5} value={form.cpu_limit} onChange={num("cpu_limit")} /></Field>
          <Field label="Memory per sandbox (MB)" hint="Applies to containers created after the change."><input className="field" type="number" min={512} max={8192} step={256} value={form.memory_mb} onChange={num("memory_mb")} /></Field>
          <Field label="Network for generated code">
            <select className="field" value={form.network_policy} onChange={(e) => setForm((f) => ({ ...f, network_policy: e.target.value }))}>
              <option value="installs">Package installs only</option><option value="off">Off</option><option value="full">Unrestricted outbound</option>
            </select>
          </Field>
        </div>
        {form.network_policy === "full" && config.network_policy !== "full" && (
          <label className="mt-3 flex items-start gap-2 text-sm text-amber">
            <input type="checkbox" className="mt-1" checked={confirmNet} onChange={(e) => setConfirmNet(e.target.checked)} />
            I understand that untrusted generated code will have outbound internet access.
          </label>
        )}
        {error && <div className="mt-3"><ErrorNote error={error} /></div>}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setEdit(false)}>Discard</Button>
          <Button variant="primary" busy={busy} onClick={save}>Save limits</Button>
        </div>
      </Modal>
    </Panel>
  );
}

const GATES: { id: "plan" | "merge" | "delivery"; label: string; hint: string }[] = [
  { id: "plan", label: "Approve the plan before building", hint: "The workflow stops once the tasks are planned. Edit, skip or reword them, then approve." },
  { id: "merge", label: "Approve each merge into main", hint: "Work the Tech Lead approved waits for your OK, or for you to send it back with a note." },
  { id: "delivery", label: "Approve before delivery", hint: "The workflow stops after verification, before the delivery summary is written." },
];

/** How much the person wants to be involved: questions, approval gates, and a per-round budget. */
export function OversightPanel({ projectId, config }: { projectId: string; config: ProjectConfig }) {
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [usd, setUsd] = React.useState(config.round_budget_usd?.toString() ?? "");
  const [minutes, setMinutes] = React.useState(config.round_minutes?.toString() ?? "");
  React.useEffect(() => { setUsd(config.round_budget_usd?.toString() ?? ""); setMinutes(config.round_minutes?.toString() ?? ""); },
    [config.round_budget_usd, config.round_minutes]);
  const approvals = config.approvals ?? {};

  async function save(key: string, body: Record<string, unknown>) {
    setBusy(key);
    setError(null);
    try {
      await api.patch(`/projects/${projectId}/config`, body);
      await mutate(`/projects/${projectId}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  const budgetChanged = usd !== (config.round_budget_usd?.toString() ?? "") || minutes !== (config.round_minutes?.toString() ?? "");
  return (
    <Panel title="Your involvement">
      <div className="space-y-4 px-3 py-3 text-sm">
        <div>
          <p className="label">When an agent is stuck on something only you can decide</p>
          <div className="mt-1.5 flex flex-wrap gap-4">
            {([["blockers", "Ask me"], ["never", "Never ask; the Tech Lead decides"]] as const).map(([v, label]) => (
              <label key={v} className="flex items-center gap-2">
                <input type="radio" name="ask_policy" checked={(config.ask_policy ?? "blockers") === v} disabled={busy !== null}
                  onChange={() => void save("ask", { ask_policy: v })} />{label}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted">Questions appear under Needs you, and the task waits for your answer while the rest of the work continues.</p>
        </div>
        <div className="space-y-2">
          <p className="label">Stop for my approval</p>
          {GATES.map((g) => (
            <label key={g.id} className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={!!approvals[g.id]} disabled={busy !== null}
                onChange={(e) => void save(g.id, { approvals: { [g.id]: e.target.checked } })} />
              <span><span className="text-ink">{g.label}</span><span className="block text-xs text-muted">{g.hint}</span></span>
            </label>
          ))}
        </div>
        <div>
          <p className="label">Check in with me during a round</p>
          <div className="mt-1.5 grid gap-3 sm:grid-cols-2">
            <Field label="After it has cost (US dollars)" hint="Empty for no limit. Resuming allows the same again.">
              <input className="field" type="number" min={0.01} step="0.01" value={usd} onChange={(e) => setUsd(e.target.value)} />
            </Field>
            <Field label="After it has run (minutes)" hint="Empty for no limit. Counted from each start or resume.">
              <input className="field" type="number" min={5} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
            </Field>
          </div>
          <Button size="sm" className="mt-2" busy={busy === "round"} disabled={!budgetChanged} onClick={() => void save("round", {
            round_budget_usd: usd === "" ? null : Number(usd), clear_round_budget_usd: usd === "",
            round_minutes: minutes === "" ? null : Number(minutes), clear_round_minutes: minutes === "",
          })}>Save</Button>
        </div>
        {error && <ErrorNote error={error} />}
      </div>
    </Panel>
  );
}

export const DOC_LABEL: Record<string, string> = {
  prd: "Product requirements", architecture: "Architecture", design_spec: "UI/UX specification", plan: "Implementation plan",
  security_report: "Security report", test_report: "Test report", delivery_summary: "Delivery summary",
};

export function DocMeta({ doc }: { doc: Artifact }) {
  return (
    <span className="flex items-center gap-2 text-xs text-muted">
      <RoleIcon role={doc.created_by_role} tinted className="h-3 w-3" />{roleName(doc.created_by_role)}
      <Tag>v{doc.version}</Tag>{doc.path && <span className="font-mono">{doc.path}</span>}
    </span>
  );
}

export function LogsTab({ projectId, only }: { projectId: string; only?: "events" | "tools" }) {
  const [picked, setView] = React.useState<"events" | "tools">("events");
  const view = only ?? picked;
  const { data: history } = useSWR<EventItem[]>(`/projects/${projectId}/events?limit=600`);
  const { data: tools } = useSWR<ToolRow[]>(view === "tools" ? `/tool-executions?project_id=${projectId}&limit=400` : null);
  const feed = useFeed(history, projectId, 600);
  return (
    <div className="panel">
      {!only && <Tabs tabs={[{ id: "events", label: "Activity log", count: feed.length }, { id: "tools", label: "Tool audit log" }]} value={view} onChange={setView} />}
      {view === "events" ? <div className="max-h-[calc(100vh-290px)] overflow-y-auto"><ActivityFeed events={feed} /></div>
        : !tools ? <Loading /> : !tools.length ? <Empty title="No tool calls yet">Every tool an agent invokes is recorded here, including calls the permission system denied.</Empty> : (
          <div className="max-h-[calc(100vh-290px)] overflow-auto">
            <table className="w-full min-w-[820px] border-collapse">
              <thead className="sticky top-0 bg-surface"><tr className="border-b border-line">
                <th className="th">Time</th><th className="th">Agent</th><th className="th">Tool</th><th className="th">Input</th><th className="th">Result</th><th className="th text-right">Duration</th>
              </tr></thead>
              <tbody>
                {tools.map((t) => (
                  <tr key={t.id} className="border-b border-line/60 last:border-0">
                    <td className="td whitespace-nowrap font-mono text-2xs text-faint">{dateTime(t.created_at)}</td>
                    <td className="td whitespace-nowrap"><span className="flex items-center gap-1.5"><RoleIcon role={t.agent_role} tinted className="h-3.5 w-3.5" />{roleName(t.agent_role)}</span></td>
                    <td className="td font-mono text-xs">{t.tool}</td>
                    <td className="td max-w-[320px]"><span className="block truncate font-mono text-2xs text-muted" title={JSON.stringify(t.input)}>{String(t.input.path ?? t.input.command ?? t.input.pattern ?? t.input.name ?? JSON.stringify(t.input))}</span></td>
                    <td className="td"><Status status={t.status} /></td>
                    <td className="td text-right font-mono text-xs text-muted">{duration(t.duration_ms / 1000)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </div>
  );
}

export function DeleteProject({ project, variant = "ghost" }: { project: ProjectDetail; variant?: "ghost" | "danger" }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [confirm, setConfirm] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.del(`/projects/${project.id}?confirm=${encodeURIComponent(confirm)}`);
      router.push("/projects");
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant={variant} size="sm" onClick={() => { setConfirm(""); setError(null); setOpen(true); }}>Delete project</Button>
      <Modal open={open} onOpenChange={setOpen} title="Delete this project?"
        description="This permanently removes the repository, every sandbox container and volume, and all recorded history for this project.">
        <Field label={`Type the project name (${project.name}) to confirm`}><input className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        {error && <div className="mt-3"><ErrorNote error={error} /></div>}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setOpen(false)}>Keep project</Button>
          <Button variant="danger" busy={busy} disabled={confirm !== project.name} onClick={remove}>Delete project</Button>
        </div>
      </Modal>
    </>
  );
}

export function ProjectNotices({ project }: { project: ProjectDetail }) {
  const w = project.workflow_detail;
  return (
    <>
      {w?.status === "paused" && <Notice tone="amber"><strong className="font-medium">Paused.</strong> {w.pause_reason} Resume continues from the last checkpoint.</Notice>}
      {w?.status === "interrupted" && <Notice tone="amber"><strong className="font-medium">Interrupted.</strong> {w.pause_reason} Unfinished tasks were returned to the queue; resume to continue.</Notice>}
      {w?.status === "failed" && <Notice tone="rose"><strong className="font-medium">Workflow failed.</strong> {w.error}</Notice>}
      {project.status === "needs_attention" && <Notice tone="rose">The pipeline finished, but the project was not marked ready. See the delivery summary under Architecture &amp; docs for the open issues.</Notice>}
      {project.status === "delivered" && <Notice tone="mint">Delivered. Platform verification passed and the Tech Lead approved the handover.</Notice>}
    </>
  );
}
