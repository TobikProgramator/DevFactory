"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";
import { cost, dateTime, duration, humanize, roleName, tokens } from "@/lib/format";
import { PHASE_LABEL } from "@/lib/status";
import type { EventItem, ProjectConfig, ProjectDetail, Workflow } from "@/lib/types";

import { ActivityFeed, useFeed } from "./activity-feed";
import { Markdown } from "./markdown";
import { RoleIcon } from "./role-icon";
import { Button, Empty, ErrorNote, Field, Loading, Modal, Notice, Panel, Stat, StatStrip, Status, Tabs, Tag } from "./ui/primitives";

type Artifact = { id: string; kind: string; title: string; content: string; path: string | null; created_by_role: string | null; version: number; created_at: string };
type WorkflowData = { workflow: Workflow | null; checkpoints: { seq: number; phase: string; note: string; created_at: string }[]; is_running: boolean };
type ToolRow = { id: string; agent_role: string; tool: string; input: Record<string, unknown>; output_summary: string; status: string; duration_ms: number; created_at: string };

export function OverviewTab({ project }: { project: ProjectDetail }) {
  const { data: wf } = useSWR<WorkflowData>(`/projects/${project.id}/workflow`);
  const { data: history } = useSWR<EventItem[]>(`/projects/${project.id}/events?limit=150`);
  const feed = useFeed(history, project.id, 150);
  const w = project.workflow_detail;
  const verification = w?.state?.last_verification as { passed?: boolean } | undefined;
  return (
    <div className="space-y-4">
      {w?.status === "paused" && <Notice tone="sky"><strong className="font-medium">Paused.</strong> {w.pause_reason} Resume continues from the last checkpoint.</Notice>}
      {w?.status === "interrupted" && <Notice tone="sky"><strong className="font-medium">Interrupted.</strong> {w.pause_reason} Unfinished tasks were returned to the queue; resume to continue.</Notice>}
      {w?.status === "failed" && <Notice tone="coral"><strong className="font-medium">Workflow failed.</strong> {w.error}</Notice>}
      {project.status === "needs_attention" && <Notice tone="coral">The pipeline finished, but the project was not marked ready. See the delivery summary under Architecture &amp; docs for the open issues.</Notice>}
      {project.status === "delivered" && <Notice tone="teal">Delivered. Platform verification passed and the Tech Lead approved the handover.</Notice>}
      <StatStrip>
        <Stat label="Phase" value={w ? PHASE_LABEL[w.phase] ?? w.phase : "Not started"} sub={w ? humanize(project.is_running ? "running" : w.status) : "Start the workflow to begin"} />
        <Stat label="Tasks done" value={`${project.tasks.done}/${project.tasks.total}`} sub={`${project.tasks.active} in flight`} />
        <Stat label="Failed or blocked" value={project.tasks.failed} t={project.tasks.failed ? "coral" : undefined} />
        <Stat label="Verification on main" value={verification ? (verification.passed ? "Passing" : "Failing") : "Not run"} t={verification ? (verification.passed ? "teal" : "coral") : undefined}
          sub={w ? `${w.repair_iteration} repair round${w.repair_iteration === 1 ? "" : "s"} used` : undefined} />
        <Stat label="Tokens" value={project.usage.requests ? tokens(project.usage.tokens) : "–"} sub={`${project.usage.requests} model calls`} />
        <Stat label="Estimated cost" value={project.usage.requests ? cost(project.usage.cost_usd) : "–"}
          sub={project.config?.budget_usd != null ? `budget $${project.config.budget_usd.toFixed(2)}` : "no dollar budget set"} />
      </StatStrip>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Panel title="Live activity" bodyClass="max-h-[560px] overflow-y-auto"><ActivityFeed events={feed} /></Panel>
        <div className="space-y-4">
          <Panel title="Checkpoints" bodyClass="max-h-[260px] overflow-y-auto">
            {wf?.checkpoints.length ? (
              <ol className="divide-y divide-line/60">
                {wf.checkpoints.map((c) => (
                  <li key={c.seq} className="flex items-center justify-between gap-3 px-3 py-1.5 text-sm">
                    <span className="truncate">{c.note}</span>
                    <span className="whitespace-nowrap text-2xs text-faint">{dateTime(c.created_at)}</span>
                  </li>
                ))}
              </ol>
            ) : <Empty title="No checkpoints yet">The workflow saves a checkpoint after every phase and verification, and resumes from the latest one after a restart.</Empty>}
          </Panel>
          {project.config && <ConfigPanel projectId={project.id} config={project.config} />}
        </div>
      </div>
    </div>
  );
}

function ConfigPanel({ projectId, config }: { projectId: string; config: ProjectConfig }) {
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

const DOC_LABEL: Record<string, string> = {
  prd: "Product requirements", architecture: "Architecture", design_spec: "UI/UX specification", plan: "Implementation plan",
  security_report: "Security report", test_report: "Test report", delivery_summary: "Delivery summary",
};

export function RequirementsTab({ project }: { project: ProjectDetail }) {
  const { data } = useSWR<Artifact[]>(`/projects/${project.id}/artifacts`);
  const prd = data?.find((a) => a.kind === "prd");
  const kinds: Record<string, string> = { requirements: "Requirements", tech_stack: "Preferred technology stack", design_reference: "Design references", constraints: "Constraints" };
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <Panel title="What you asked for" bodyClass="space-y-4 p-4">
        <div><h3 className="label">Description</h3><p className="whitespace-pre-wrap text-sm">{project.description}</p></div>
        {project.requirements.map((r) => (
          <div key={r.id}><h3 className="label">{kinds[r.kind] ?? humanize(r.kind)}</h3><p className="whitespace-pre-wrap text-sm">{r.content}</p></div>
        ))}
      </Panel>
      <Panel title="Product requirements document" actions={prd && <DocMeta doc={prd} />} bodyClass="p-4">
        {!data ? <Loading /> : prd ? <Markdown>{prd.content}</Markdown>
          : <Empty title="Not written yet">The Project Manager writes the PRD, with user stories and acceptance criteria, as the first step of the workflow.</Empty>}
      </Panel>
    </div>
  );
}

function DocMeta({ doc }: { doc: Artifact }) {
  return (
    <span className="flex items-center gap-2 text-xs text-muted">
      <RoleIcon role={doc.created_by_role} className="h-3 w-3" />{roleName(doc.created_by_role)}
      <Tag>v{doc.version}</Tag>{doc.path && <span className="font-mono">{doc.path}</span>}
    </span>
  );
}

export function DocsTab({ projectId }: { projectId: string }) {
  const { data, error } = useSWR<Artifact[]>(`/projects/${projectId}/artifacts`);
  const order = ["architecture", "design_spec", "plan", "security_report", "test_report", "delivery_summary"];
  const docs = order.map((k) => data?.find((a) => a.kind === k)).filter((d): d is Artifact => !!d);
  const [kind, setKind] = React.useState<string>("architecture");
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  if (!docs.length) {
    return <div className="panel"><Empty title="No documents yet">The Architect, the UI/UX Designer and the Tech Lead write the architecture, design specification and implementation plan before any code is written. Later phases add the security report, test report and delivery summary.</Empty></div>;
  }
  const doc = docs.find((d) => d.kind === kind) ?? docs[0];
  return (
    <div className="panel">
      <div className="flex items-center justify-between gap-3 pr-3">
        <Tabs tabs={docs.map((d) => ({ id: d.kind, label: DOC_LABEL[d.kind] ?? d.title }))} value={doc.kind} onChange={setKind} />
        <DocMeta doc={doc} />
      </div>
      <div className="p-5"><Markdown>{doc.content}</Markdown></div>
    </div>
  );
}

export function LogsTab({ projectId }: { projectId: string }) {
  const [view, setView] = React.useState<"events" | "tools">("events");
  const { data: history } = useSWR<EventItem[]>(`/projects/${projectId}/events?limit=600`);
  const { data: tools } = useSWR<ToolRow[]>(view === "tools" ? `/tool-executions?project_id=${projectId}&limit=400` : null);
  const feed = useFeed(history, projectId, 600);
  return (
    <div className="panel">
      <Tabs tabs={[{ id: "events", label: "Activity log", count: feed.length }, { id: "tools", label: "Tool audit log" }]} value={view} onChange={setView} />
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
                    <td className="td whitespace-nowrap text-2xs text-faint">{dateTime(t.created_at)}</td>
                    <td className="td whitespace-nowrap">{roleName(t.agent_role)}</td>
                    <td className="td font-mono text-xs">{t.tool}</td>
                    <td className="td max-w-[320px]"><span className="block truncate font-mono text-2xs text-muted" title={JSON.stringify(t.input)}>{String(t.input.path ?? t.input.command ?? t.input.pattern ?? t.input.name ?? JSON.stringify(t.input))}</span></td>
                    <td className="td"><Status status={t.status} /></td>
                    <td className="td text-right text-muted">{duration(t.duration_ms / 1000)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </div>
  );
}

export function DeleteProject({ project }: { project: ProjectDetail }) {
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
      <Button variant="ghost" size="sm" onClick={() => { setConfirm(""); setError(null); setOpen(true); }}>Delete project</Button>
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
