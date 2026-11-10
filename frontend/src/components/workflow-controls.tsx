"use client";

import { Pause, Play, Square } from "lucide-react";
import * as React from "react";
import { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";
import type { ProjectSummary } from "@/lib/types";

import { Button, Modal, Notice } from "./ui/primitives";

/** Start / pause / resume / cancel for one project's workflow. Each button calls the real control endpoint. */
export function WorkflowControls({ project, size = "md" }: { project: ProjectSummary; size?: "sm" | "md" }) {
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = React.useState(false);
  const wf = project.workflow;

  async function act(action: string) {
    setBusy(action);
    setError(null);
    try {
      await api.post(`/projects/${project.id}/workflow/${action}`);
      await mutate((key) => typeof key === "string" && key.startsWith("/"), undefined, { revalidate: true });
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
          <Button variant="primary" size={size} busy={busy === "start"} onClick={() => act("start")}>
            <Play className="h-3.5 w-3.5" /> Start building
          </Button>
        )}
        {wf && !project.is_running && !finished && (
          <Button variant="primary" size={size} busy={busy === "resume"} onClick={() => act("resume")}>
            <Play className="h-3.5 w-3.5" /> {wf.status === "failed" ? "Retry from checkpoint" : "Resume"}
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
      {error && <Notice tone="coral" className="max-w-md">{error}</Notice>}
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
