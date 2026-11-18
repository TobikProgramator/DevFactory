"use client";

import { Check, CornerUpLeft, GitMerge, Pause, PencilLine, RotateCcw, SkipForward, Undo2 } from "lucide-react";
import * as React from "react";
import { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";

import { Button, Field, Modal, Notice } from "./ui/primitives";

/** What the actions need to know about a task; both the task detail and an attention item provide it. */
export type ActionableTask = {
  id: string; key: string; title: string; status: string; question?: string | null; has_branch?: boolean;
  description?: string; acceptance_criteria?: string[];
};

const ACTIVE = ["in_progress", "in_review", "waiting"];

/** Which actions make sense for a task in each state. */
export function actionsFor(t: ActionableTask): string[] {
  if (ACTIVE.includes(t.status)) return ["hold", "skip"];
  switch (t.status) {
    case "pending": case "ready": return ["hold", "skip", "edit"];
    case "changes_requested": return ["hold", "skip"];
    case "failed": case "blocked": return ["retry", "edit", "skip", ...(t.has_branch ? ["accept"] : [])];
    case "held": return ["retry", "edit", "skip", ...(t.has_branch ? ["accept"] : [])];
    case "needs_input": return ["answer", "edit", "skip"];
    case "awaiting_merge": return ["approve_merge", "reject_merge"];
    case "dropped": return ["retry"];
    case "done": return ["revert"];
    default: return [];
  }
}

type Dialog = "retry" | "edit" | "skip" | "accept" | "revert" | "reject_merge" | null;

/**
 * The person's controls for one task. Every button calls a real endpoint and reports what the platform did with it
 * (for example "the workflow has continued"), so it is never unclear whether anything happened.
 */
export function TaskActions({ task, only, size = "sm" }: { task: ActionableTask; only?: string[]; size?: "sm" | "md" }) {
  const { mutate } = useSWRConfig();
  const [dialog, setDialog] = React.useState<Dialog>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = React.useState("");
  const [answer, setAnswer] = React.useState("");
  const [edit, setEdit] = React.useState({ title: "", description: "", criteria: "" });
  React.useEffect(() => { setMessage(null); setNote(""); setAnswer(""); }, [task.id]);
  const actions = (only ?? actionsFor(task)).filter((a) => actionsFor(task).includes(a));

  async function run(name: string, call: () => Promise<{ message?: string } | unknown>, done: string) {
    setBusy(name);
    setMessage(null);
    try {
      const res = (await call()) as { message?: string } | undefined;
      setMessage({ ok: true, text: [done, res?.message].filter(Boolean).join(" ") });
      setDialog(null);
      setNote("");
      await mutate((k) => typeof k === "string" && (k.startsWith("/tasks") || k.startsWith("/projects") || k.startsWith("/attention")));
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  const openEdit = () => {
    setEdit({ title: task.title, description: task.description ?? "", criteria: (task.acceptance_criteria ?? []).join("\n") });
    setDialog("edit");
  };

  return (
    <div className="space-y-2">
      {actions.includes("answer") && (
        <div className="space-y-2">
          {task.question && <p className="whitespace-pre-wrap rounded-md border border-line bg-canvas px-3 py-2 text-sm text-ink">{task.question}</p>}
          <textarea className="field min-h-20" placeholder="Your answer" value={answer} maxLength={8000} onChange={(e) => setAnswer(e.target.value)} />
          <Button variant="primary" size={size} busy={busy === "answer"} disabled={!answer.trim()}
            onClick={() => run("answer", () => api.post(`/tasks/${task.id}/answer`, { answer: answer.trim() }), "Answer sent.")}>
            <Check className="h-3.5 w-3.5" /> Send answer
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {actions.includes("approve_merge") && (
          <Button variant="primary" size={size} busy={busy === "approve"}
            onClick={() => run("approve", () => api.post(`/tasks/${task.id}/merge`, { approve: true }), "Merged into main.")}>
            <GitMerge className="h-3.5 w-3.5" /> Approve and merge
          </Button>
        )}
        {actions.includes("reject_merge") && <Button size={size} onClick={() => setDialog("reject_merge")}><CornerUpLeft className="h-3.5 w-3.5" /> Send back…</Button>}
        {actions.includes("retry") && (
          <Button variant="primary" size={size} onClick={() => setDialog("retry")}>
            <RotateCcw className="h-3.5 w-3.5" /> {task.status === "held" ? "Resume…" : "Retry…"}
          </Button>
        )}
        {actions.includes("hold") && (
          <Button size={size} busy={busy === "hold"} onClick={() => run("hold", () => api.post(`/tasks/${task.id}/stop`, { mode: "hold" }), "On hold.")}>
            <Pause className="h-3.5 w-3.5" /> Hold
          </Button>
        )}
        {actions.includes("edit") && <Button size={size} onClick={openEdit}><PencilLine className="h-3.5 w-3.5" /> Edit…</Button>}
        {actions.includes("skip") && <Button size={size} variant="ghost" onClick={() => setDialog("skip")}><SkipForward className="h-3.5 w-3.5" /> Skip…</Button>}
        {actions.includes("accept") && <Button size={size} variant="ghost" onClick={() => setDialog("accept")}><Check className="h-3.5 w-3.5" /> Accept as is…</Button>}
        {actions.includes("revert") && <Button size={size} variant="ghost" onClick={() => setDialog("revert")}><Undo2 className="h-3.5 w-3.5" /> Revert merge…</Button>}
      </div>
      {message && <Notice tone={message.ok ? "mint" : "rose"}>{message.text}</Notice>}

      <Modal open={dialog === "retry"} onOpenChange={(o) => !o && setDialog(null)} title={`${task.status === "held" ? "Resume" : "Retry"} ${task.key}`}
        description="It gets a fresh set of attempts, starting from the work already on its branch. Anything blocked behind it waits for it again.">
        <Field label="A note for the engineer (optional)" hint="For example: use the existing chart library; skip the Docker part; the totals must include refunds.">
          <textarea className="field min-h-24" value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="primary" busy={busy === "retry"}
            onClick={() => run("retry", () => api.post(`/tasks/${task.id}/retry`, { note: note.trim() || null }), "Queued.")}>
            {task.status === "held" ? "Resume" : "Retry"}
          </Button>
        </div>
      </Modal>

      <Modal open={dialog === "reject_merge"} onOpenChange={(o) => !o && setDialog(null)} title={`Send ${task.key} back`}
        description="It is not merged. The engineer gets your note and works on it again; it comes back for your approval.">
        <Field label="What should change">
          <textarea className="field min-h-24" autoFocus value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="primary" busy={busy === "reject"} disabled={!note.trim()}
            onClick={() => run("reject", () => api.post(`/tasks/${task.id}/merge`, { approve: false, note: note.trim() }), "Sent back.")}>Send back</Button>
        </div>
      </Modal>

      <Modal open={dialog === "skip"} onOpenChange={(o) => !o && setDialog(null)} title={`Skip ${task.key}?`}
        description="It will not be done. The tasks that build on it go ahead without it and are told it does not exist. You can retry it later.">
        <div className="flex justify-end gap-2">
          <Button onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="danger" busy={busy === "skip"}
            onClick={() => run("skip", () => api.post(`/tasks/${task.id}/stop`, { mode: "skip" }), "Skipped.")}>Skip it</Button>
        </div>
      </Modal>

      <Modal open={dialog === "accept"} onOpenChange={(o) => !o && setDialog(null)} title={`Accept ${task.key} as it is?`}
        description="Its branch is merged into main as it stands now, without another review. Use this when you have looked at the work and are happy with it.">
        <div className="flex justify-end gap-2">
          <Button onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="danger" busy={busy === "accept"}
            onClick={() => run("accept", () => api.post(`/tasks/${task.id}/accept`, { confirm: `accept ${task.key}` }), "Merged into main.")}>Merge it</Button>
        </div>
      </Modal>

      <Modal open={dialog === "revert"} onOpenChange={(o) => !o && setDialog(null)} title={`Revert ${task.key}?`}
        description="A new commit on main undoes this task's merge. History is kept, so it can be redone. Pause the workflow first if it is running.">
        <div className="flex justify-end gap-2">
          <Button onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="danger" busy={busy === "revert"}
            onClick={() => run("revert", () => api.post(`/tasks/${task.id}/revert`, { confirm: `revert ${task.key}` }), "Reverted on main.")}>Revert</Button>
        </div>
      </Modal>

      <Modal open={dialog === "edit"} onOpenChange={(o) => !o && setDialog(null)} title={`Edit ${task.key}`} wide
        description="The engineer works from exactly this the next time the task runs.">
        <div className="space-y-3">
          <Field label="Title"><input className="field" value={edit.title} maxLength={240} onChange={(e) => setEdit((s) => ({ ...s, title: e.target.value }))} /></Field>
          <Field label="Description"><textarea className="field min-h-32" value={edit.description} maxLength={20000} onChange={(e) => setEdit((s) => ({ ...s, description: e.target.value }))} /></Field>
          <Field label="Acceptance criteria" hint="One per line. Remove anything the work does not need.">
            <textarea className="field min-h-24 font-mono text-xs" value={edit.criteria} onChange={(e) => setEdit((s) => ({ ...s, criteria: e.target.value }))} />
          </Field>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="primary" busy={busy === "edit"}
            disabled={edit.title.trim().length < 5 || edit.description.trim().length < 20 || !edit.criteria.trim()}
            onClick={() => run("edit", () => api.put(`/tasks/${task.id}`, {
              title: edit.title.trim(), description: edit.description.trim(),
              acceptance_criteria: edit.criteria.split("\n").map((c) => c.trim()).filter(Boolean),
            }), "Saved.")}>Save</Button>
        </div>
      </Modal>
    </div>
  );
}

/** A box to say something to an agent while it works; it reads it before its next step. */
export function MessageAgent({ runId, role }: { runId: string; role: string }) {
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  async function send() {
    setBusy(true);
    setMessage(null);
    try {
      await api.post(`/agent-runs/${runId}/message`, { text: text.trim() });
      setText("");
      setMessage({ ok: true, text: "Sent. The agent reads it before its next step." });
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <input className="field flex-1" placeholder={`Tell the ${role} something while it works`} value={text} maxLength={4000}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && text.trim() && !busy) void send(); }} />
        <Button busy={busy} disabled={!text.trim()} onClick={send}>Send</Button>
      </div>
      {message && <p className={message.ok ? "text-xs text-mint" : "text-xs text-rose"}>{message.text}</p>}
    </div>
  );
}
