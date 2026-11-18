"use client";

import { Pause, PencilLine, Play, Square } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";
import type { ProjectSummary } from "@/lib/types";

import { AskForFix } from "./attention";
import { ModelPicker } from "./ui/model-picker";
import { Button, Field, Modal, Notice } from "./ui/primitives";

type Readiness = {
  ready: boolean; can_fix: boolean;
  problems: { kind: "no_model" | "no_provider" | "no_brief"; provider_id: string | null; provider_name: string | null; message: string; agents: string[] }[];
  /** The brief the agents would work from, and whether to ask the person to confirm it before starting. */
  brief: { text: string; missing: boolean; editable: boolean; confirm: boolean; repository: string | null };
};
const MIN_BRIEF = 10;

/** Start / pause / resume / cancel for one project's workflow. Each button calls the real control endpoint. */
export function WorkflowControls({ project, size = "md" }: { project: ProjectSummary; size?: "sm" | "md" }) {
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = React.useState(false);
  const wf = project.workflow;
  const [blocked, setBlocked] = React.useState<{ action: string; readiness: Readiness } | null>(null);
  const [chosen, setChosen] = React.useState<Record<string, string>>({});
  const [fixing, setFixing] = React.useState(false);
  const [fixError, setFixError] = React.useState<string | null>(null);
  const [brief, setBrief] = React.useState("");

  /** Start or resume, but first make sure every agent has a provider and a model. If not, ask here. */
  async function begin(action: string) {
    setBusy(action);
    setError(null);
    try {
      const got = await api.get<Readiness>(`/projects/${project.id}/workflow/readiness`);
      // A change request always asks: the request typed here is the brief for the new round.
      const readiness: Readiness = action === "change"
        ? { ...got, problems: got.problems.filter((p) => p.kind !== "no_brief"), brief: { ...got.brief, text: "", confirm: true } }
        : got;
      if (!readiness.ready || readiness.brief.confirm) {
        setFixError(null);
        setBrief(readiness.brief.text);
        setBlocked({ action, readiness });
        setBusy(null);
        return;
      }
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
      return;
    }
    await act(action);
  }

  async function fixAndBegin() {
    if (!blocked) return;
    setFixing(true);
    setFixError(null);
    try {
      const change = blocked.action === "change";
      if (!change && blocked.readiness.brief.confirm && brief.trim() !== blocked.readiness.brief.text) {
        await api.put(`/projects/${project.id}/brief`, { description: brief.trim() });
      }
      for (const p of blocked.readiness.problems) {
        if (p.kind === "no_model" && p.provider_id) await api.patch(`/providers/${p.provider_id}`, { default_model: chosen[p.provider_id].trim() });
      }
      const again = await api.get<Readiness>(`/projects/${project.id}/workflow/readiness`);
      // The brief was just confirmed in this dialog; only a remaining problem keeps it open.
      const left = again.problems.filter((p) => !(change && p.kind === "no_brief"));
      if (left.length) { setBlocked({ action: blocked.action, readiness: { ...again, problems: left, brief: { ...again.brief, confirm: change || again.brief.missing } } }); return; }
      if (change) {
        await api.post(`/projects/${project.id}/changes`, { request: brief.trim() });
        setBlocked(null);
        await mutate((key) => typeof key === "string" && key.startsWith("/"));
        return;
      }
      const action = blocked.action;
      setBlocked(null);
      await act(action);
    } catch (e) {
      setFixError(errorMessage(e));
    } finally {
      setFixing(false);
    }
  }

  async function act(action: string) {
    setBusy(action);
    setError(null);
    try {
      await api.post(`/projects/${project.id}/workflow/${action}`);
      await mutate((key) => typeof key === "string" && key.startsWith("/"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      setConfirmCancel(false);
    }
  }

  const finished = wf?.status === "completed" || wf?.status === "cancelled";
  const stopping = project.is_running && wf?.status === "running" && busy === null;
  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-1.5">
        {!wf && (
          <Button variant="primary" size={size} busy={busy === "start"} onClick={() => begin("start")}>
            <Play className="h-3.5 w-3.5" /> Start building
          </Button>
        )}
        {wf && !project.is_running && !finished && (
          <Button variant="primary" size={size} busy={busy === "resume"} onClick={() => begin("resume")}>
            <Play className="h-3.5 w-3.5" />
            {(wf.pause_reason ?? "").startsWith("Waiting for your approval") ? "Approve and continue"
              : wf.status === "failed" || wf.status === "interrupted" ? "Resume and fix what failed" : "Resume"}
          </Button>
        )}
        {wf && <AskForFix projectId={project.id} size={size} variant="ghost" />}
        {wf && finished && !project.is_running && (
          <Button variant="primary" size={size} busy={busy === "change"} onClick={() => begin("change")}>
            <PencilLine className="h-3.5 w-3.5" /> Request a change
          </Button>
        )}
        {project.is_running && (
          <Button size={size} busy={busy === "pause"} disabled={!stopping} onClick={() => act("pause")}>
            <Pause className="h-3.5 w-3.5" /> Pause
          </Button>
        )}
        {wf && !finished && (
          <Button variant="ghost" size={size} onClick={() => setConfirmCancel(true)}>
            <Square className="h-3.5 w-3.5" /> Cancel
          </Button>
        )}
      </div>
      {error && <Notice tone="rose" className="max-w-md">{error}</Notice>}
      {blocked && (() => {
        const { readiness, action } = blocked;
        const askBrief = readiness.brief.confirm;
        const models = readiness.problems.filter((p) => p.kind === "no_model");
        const others = readiness.problems.filter((p) => p.kind === "no_provider");
        const briefOk = !askBrief || brief.trim().length >= MIN_BRIEF;
        const modelsOk = models.every((p) => (chosen[p.provider_id ?? ""] ?? "").trim());
        const canGo = !others.length && briefOk && modelsOk && (readiness.can_fix || !models.length);
        return (
          <Modal open wide={askBrief} onOpenChange={(o) => { if (!o && !fixing) setBlocked(null); }}
            title={action === "change" ? "What should change?" : askBrief ? "What should the agents do?" : "One thing before the agents start"}
            description={action === "change"
              ? "Just say what you want. The Tech Lead sizes it and brings in only the agents it needs: a small change goes straight to an engineer, a larger one gets requirements, design or a security review as required."
              : askBrief
                ? `Nothing has started. The agents will work from exactly what you write here${readiness.brief.repository ? `, on the code from ${readiness.brief.repository}` : ""}.`
                : "Nothing has started yet. Sort this out here and the workflow begins straight away."}>
            <div className="space-y-4">
              {askBrief && (
                <Field label={action === "change" ? "The change you want" : "Your request"} hint={brief.trim().length > 0 && !briefOk ? <span className="text-rose">Say a little more: at least a sentence.</span>
                  : action === "change" ? "Say what should be different when they are done. They change only what this needs and keep the rest working. The result lands in the project's local main; nothing is pushed to GitHub without you."
                  : readiness.brief.repository ? "Describe the change you want: what should be different when they are done. They plan it, implement it on separate branches and tell you what they did. Nothing is pushed to GitHub without you." : "Describe what to build."}>
                  <textarea className="field min-h-36" autoFocus maxLength={20000} value={brief} onChange={(e) => setBrief(e.target.value)}
                    placeholder={action === "change" || readiness.brief.repository ? "For example: add a pause button that stops the game loop and shows a Paused overlay, with a test." : ""} />
                </Field>
              )}
              {models.map((p) => (
                <div key={p.provider_id}>
                  <p className="mb-1.5 text-sm text-ink/90">
                    <span className="font-semibold">{p.provider_name}</span> has no default model, and {p.agents.length === 10 ? "none of the agents" : `${p.agents.length} agent${p.agents.length === 1 ? "" : "s"}`} {p.agents.length === 1 ? "names" : "name"} one.
                  </p>
                  {readiness.can_fix ? (
                    <Field label={`Default model for ${p.provider_name}`} hint="Used by every agent without its own model. It sets what each call costs; you can change it later in Settings → AI & models.">
                      <ModelPicker providerId={p.provider_id} suggest value={chosen[p.provider_id as string] ?? ""} emptyLabel="Choose a model"
                        onChange={(m) => setChosen((c) => (c[p.provider_id as string] === m ? c : { ...c, [p.provider_id as string]: m }))} />
                    </Field>
                  ) : <Notice tone="amber">Only an administrator can choose it. Ask them to set a default model under Settings → AI &amp; models.</Notice>}
                </div>
              ))}
              {others.map((p) => (
                <Notice key={p.kind} tone="amber">
                  {p.message} <Link href="/settings?section=integrations" className="font-semibold text-ink underline decoration-faint hover:decoration-ink">Open model providers</Link>
                </Notice>
              ))}
              {fixError && <Notice tone="rose">{fixError}</Notice>}
              <div className="flex justify-end gap-2">
                <Button onClick={() => setBlocked(null)} disabled={fixing}>Not now</Button>
                {!others.length && (readiness.can_fix || !models.length) && (
                  <Button variant="primary" busy={fixing} disabled={!canGo} onClick={fixAndBegin}>
                    {action === "start" ? "Start building" : action === "change" ? "Start this change" : "Resume"}
                  </Button>
                )}
              </div>
            </div>
          </Modal>
        );
      })()}
      <Modal open={confirmCancel} onOpenChange={setConfirmCancel} title="Cancel this workflow?"
        description="Agents stop at their next step. Code already merged stays in the repository, but the workflow cannot be resumed afterwards.">
        <div className="flex justify-end gap-2">
          <Button onClick={() => setConfirmCancel(false)}>Keep running</Button>
          <Button variant="danger" busy={busy === "cancel"} onClick={() => act("cancel")}>Cancel workflow</Button>
        </div>
      </Modal>
    </div>
  );
}
