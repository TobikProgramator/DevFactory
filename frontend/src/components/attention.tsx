"use client";

import { AlertTriangle, CheckCircle2, HelpCircle, Info, Play, Wrench } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { roleName } from "@/lib/format";

import { RoleIcon } from "./role-icon";
import { TaskActions } from "./task-actions";
import { Button, Empty, ErrorNote, Field, Loading, Modal, Notice } from "./ui/primitives";

export type AttentionItem = {
  id: string; kind: "task" | "workflow" | "verification" | "issue" | "approval" | "pricing"; severity: "action" | "info";
  title: string; headline: string; explanation: string; tried: string[]; actions: string[];
  task_id?: string; task_key?: string; status?: string; role?: string; question?: string | null; has_branch?: boolean;
  detail?: string; gate?: string; project_id?: string; project_name?: string;
};

const HEADLINE_TONE: Record<string, string> = {
  "Needs your decision": "text-amber", "Waiting for your OK to merge": "text-violet", "Waiting for your approval": "text-violet",
  Failed: "text-rose", Blocked: "text-rose", "Checks fail on main": "text-rose", "On hold": "text-amber",
};

/**
 * Everything that needs the person, each item saying what happened, what the platform already tried, and what can
 * be done about it, with the buttons right there.
 */
export function AttentionList({ projectId, emptyHidden, className }: { projectId?: string; emptyHidden?: boolean; className?: string }) {
  const key = projectId ? `/projects/${projectId}/attention` : "/attention";
  const { data, error } = useSWR<AttentionItem[]>(key, { refreshInterval: 15_000 });
  if (error) return <ErrorNote error={error} />;
  if (!data) return emptyHidden ? null : <Loading />;
  if (!data.length) {
    return emptyHidden ? null : <Empty title="Nothing needs you">Failed tasks, questions from the agents, approvals and open issues appear here with what you can do about them.</Empty>;
  }
  const action = data.filter((i) => i.severity === "action").length;
  return (
    <section className={className}>
      <h2 className="mb-2 flex items-center gap-2 font-semibold">
        {projectId ? "Needs your attention" : "Across your projects"}
        {action > 0 && <span className="rounded-full bg-amber/15 px-2 font-mono text-2xs leading-5 text-amber">{action}</span>}
      </h2>
      <ul className="space-y-2">
        {data.map((item) => <AttentionCard key={`${item.project_id ?? ""}${item.id}`} item={item} projectId={projectId ?? item.project_id} />)}
      </ul>
    </section>
  );
}

function AttentionCard({ item, projectId }: { item: AttentionItem; projectId?: string }) {
  const Icon = item.kind === "approval" ? CheckCircle2 : item.question ? HelpCircle : item.severity === "info" ? Info : AlertTriangle;
  return (
    <li className={cn("rounded-lg border bg-surface px-4 py-3", item.severity === "action" ? "border-line" : "border-line/60")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon className={cn("h-4 w-4 shrink-0", HEADLINE_TONE[item.headline] ?? "text-muted")} aria-hidden />
        <span className={cn("text-xs font-semibold", HEADLINE_TONE[item.headline] ?? "text-muted")}>{item.headline}</span>
        <span className="min-w-0 text-sm font-semibold text-ink">{item.title}</span>
        {item.role && <span className="flex items-center gap-1 text-xs text-muted"><RoleIcon role={item.role} tinted className="h-3 w-3" />{roleName(item.role)}</span>}
        {item.project_name && projectId && <Link href={`/projects/${projectId}`} className="ml-auto text-xs text-accent hover:underline">{item.project_name}</Link>}
      </div>
      {item.explanation && <p className="mt-1.5 whitespace-pre-wrap text-sm text-ink/85">{item.explanation}</p>}
      {item.tried.length > 0 && <p className="mt-1 text-xs text-muted">Already tried: {item.tried.join("; ")}.</p>}
      {item.detail && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-xs text-muted hover:text-ink">Details</summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-canvas p-2 font-mono text-2xs text-ink/80">{item.detail}</pre>
        </details>
      )}
      <div className="mt-2.5">
        {item.kind === "task" && item.task_id && item.task_key && item.status ? (
          <TaskActions task={{ id: item.task_id, key: item.task_key, title: item.title.replace(`${item.task_key} `, ""), status: item.status,
            question: item.question, has_branch: item.has_branch }} />
        ) : projectId ? (
          <div className="flex flex-wrap gap-1.5">
            {(item.actions.includes("resume") || item.actions.includes("approve_gate")) && <ResumeButton projectId={projectId} approve={item.actions.includes("approve_gate")} />}
            {item.actions.includes("fix") && <AskForFix projectId={projectId} preset={item.explanation} source={item.detail ?? item.title} label="Fix this…" />}
            {item.actions.includes("pricing") && <Link href="/settings?section=ai" className="text-sm font-semibold text-accent hover:underline">Set the price</Link>}
          </div>
        ) : null}
      </div>
    </li>
  );
}

function ResumeButton({ projectId, approve }: { projectId: string; approve: boolean }) {
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <>
      <Button variant="primary" size="sm" busy={busy} onClick={async () => {
        setBusy(true);
        setError(null);
        try {
          await api.post(`/projects/${projectId}/workflow/resume`);
          await mutate((k) => typeof k === "string" && (k.startsWith("/projects") || k.startsWith("/attention")));
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}><Play className="h-3.5 w-3.5" /> {approve ? "Approve and continue" : "Resume and fix what failed"}</Button>
      {error && <Notice tone="rose">{error}</Notice>}
    </>
  );
}

/**
 * Ask for one specific problem to be fixed. While a round is running it becomes a repair task the Tech Lead plans;
 * after a round it starts a small change round of its own.
 */
export function AskForFix({ projectId, preset = "", source, label = "Ask for a fix…", size = "sm", variant = "secondary" }: {
  projectId: string; preset?: string; source?: string; label?: string; size?: "sm" | "md"; variant?: "secondary" | "ghost";
}) {
  const { mutate } = useSWRConfig();
  const [open, setOpen] = React.useState(false);
  const [problem, setProblem] = React.useState(preset);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  React.useEffect(() => { if (open) { setProblem(preset); setResult(null); } }, [open, preset]);
  async function send() {
    setBusy(true);
    setResult(null);
    try {
      const res = await api.post<{ message: string }>(`/projects/${projectId}/fix`, { problem: problem.trim(), source: source?.slice(0, 6000) || null });
      setResult({ ok: true, text: res.message });
      await mutate((k) => typeof k === "string" && (k.startsWith("/projects") || k.startsWith("/attention") || k.startsWith("/tasks")));
    } catch (e) {
      setResult({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button size={size} variant={variant} onClick={() => setOpen(true)}><Wrench className="h-3.5 w-3.5" /> {label}</Button>
      <Modal open={open} onOpenChange={setOpen} title="Fix one problem"
        description="Describe what is wrong. The Tech Lead investigates it and plans a focused repair; nothing else is changed. While a round is running it joins that round, otherwise it starts a small round of its own.">
        <Field label="What is wrong">
          <textarea className="field min-h-28" autoFocus value={problem} maxLength={8000} onChange={(e) => setProblem(e.target.value)}
            placeholder="For example: the monthly total ignores refunds; the chart overflows on a phone." />
        </Field>
        {result && <div className="mt-3"><Notice tone={result.ok ? "mint" : "rose"}>{result.text}</Notice></div>}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setOpen(false)}>{result?.ok ? "Close" : "Cancel"}</Button>
          {!result?.ok && <Button variant="primary" busy={busy} disabled={problem.trim().length < 5} onClick={send}>Fix it</Button>}
        </div>
      </Modal>
    </>
  );
}
