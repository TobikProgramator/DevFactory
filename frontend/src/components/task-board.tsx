"use client";

import Link from "next/link";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { between, dateTime, humanize, purposeLabel, roleName } from "@/lib/format";
import { type Hue } from "@/lib/roles";
import type { AgentRun, Task } from "@/lib/types";

import { RoleIcon } from "./role-icon";
import { Button, Empty, ErrorNote, Loading, Modal, Notice, Station, Status, Tag } from "./ui/primitives";

const COLUMNS: { id: string; label: string; statuses: string[]; hue: Hue }[] = [
  { id: "queued", label: "Queued", statuses: ["pending", "ready"], hue: "blue" },
  { id: "progress", label: "In progress", statuses: ["in_progress", "changes_requested"], hue: "cyan" },
  { id: "review", label: "In review", statuses: ["in_review"], hue: "violet" },
  { id: "done", label: "Done", statuses: ["done"], hue: "mint" },
  { id: "stopped", label: "Failed or blocked", statuses: ["failed", "blocked", "cancelled"], hue: "rose" },
];

export function TaskBoard({ tasks, projectNames, onOpen }: { tasks: Task[]; projectNames?: Record<string, string>; onOpen?: (id: string) => void }) {
  const [openLocal, setOpenLocal] = React.useState<string | null>(null);
  const setOpen = onOpen ?? setOpenLocal;
  const open = onOpen ? null : openLocal;
  if (!tasks.length) {
    return (
      <div className="panel">
        <Empty title="No tasks yet">
          Tasks are created by the Tech Lead once the requirements and architecture are approved. Start a
          project&apos;s workflow to see the plan appear here.
        </Empty>
      </div>
    );
  }
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => col.statuses.includes(t.status));
          return (
            <section key={col.id} className="panel flex min-h-[120px] flex-col overflow-hidden">
              <header className="flex items-center justify-between border-b border-line px-3 py-2.5">
                <h2 className="flex items-center gap-2 text-sm font-semibold"><Station hue={col.hue} className="h-1.5 w-1.5 rounded-full" />{col.label}</h2>
                <span className="font-mono text-2xs text-muted">{items.length}</span>
              </header>
              <ul className="flex flex-col gap-1.5 p-1.5">
                {items.map((t) => (
                  <li key={t.id}>
                    <button onClick={() => setOpen(t.id)}
                      className="w-full rounded-md border border-line bg-canvas px-2.5 py-2 text-left transition-colors duration-150 hover:border-strong">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-2xs font-medium text-muted">{t.key}</span>
                        <Status status={t.status} className="text-2xs" />
                      </div>
                      <p className="mt-1 line-clamp-2 text-sm text-ink">{t.title}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted">
                        <span className="flex items-center gap-1"><RoleIcon role={t.agent_role} tinted className="h-3 w-3" />{roleName(t.agent_role)}</span>
                        {t.type !== "feature" && <Tag>{t.type}</Tag>}
                        {t.iterations > 1 && <Tag>attempt {t.iterations}</Tag>}
                        {t.depends_on.length > 0 && <span>after {t.depends_on.join(", ")}</span>}
                      </div>
                      {projectNames?.[t.project_id] && <p className="mt-1 truncate text-2xs text-faint">{projectNames[t.project_id]}</p>}
                    </button>
                  </li>
                ))}
                {!items.length && <li className="rounded-md border border-dashed border-line px-2 py-3 text-center text-xs text-faint">Nothing here</li>}
              </ul>
            </section>
          );
        })}
      </div>
      {!onOpen && <TaskDetail taskId={open} onClose={() => setOpenLocal(null)} />}
    </>
  );
}

type TaskDetailData = {
  task: Task; runs: AgentRun[];
  reviews: { id: string; decision: string | null; status: string; summary: string; created_at: string;
    issues: { file?: string; problem: string; required_change: string }[]; diff_stat: string }[];
};

export function TaskDetail({ taskId, onClose }: { taskId: string | null; onClose: () => void }) {
  const { data, error } = useSWR<TaskDetailData>(taskId ? `/tasks/${taskId}` : null);
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  React.useEffect(() => setNote(null), [taskId]);
  const t = data?.task;

  async function retry() {
    if (!t) return;
    setBusy(true);
    try {
      await api.post(`/tasks/${t.id}/retry`);
      setNote("Task re-queued. It runs when the project's workflow is resumed.");
      await mutate((k) => typeof k === "string" && k.startsWith("/tasks"), undefined, { revalidate: true });
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!taskId} onOpenChange={(o) => !o && onClose()} title={t ? `${t.key}  ${t.title}` : "Task"} wide>
      {error && <ErrorNote error={error} />}
      {!data && !error && <Loading />}
      {t && (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <Status status={t.status} />
            <span className="flex items-center gap-1"><RoleIcon role={t.agent_role} tinted className="h-3 w-3" />{roleName(t.agent_role)}</span>
            <span>Complexity {t.complexity}</span>
            <span>{humanize(t.type)}</span>
            {t.branch && <span className="font-mono">{t.branch}</span>}
            <span>Attempts {t.iterations}</span>
            {t.started_at && <span>Worked {between(t.started_at, t.finished_at)}</span>}
          </div>
          {(t.status === "failed" || t.status === "blocked") && (
            <Notice tone="rose">
              <p>{t.error || "This task did not complete."}</p>
              <Button size="sm" className="mt-2" busy={busy} onClick={retry}>Give it a fresh retry budget</Button>
            </Notice>
          )}
          {note && <Notice>{note}</Notice>}
          <p className="whitespace-pre-wrap text-ink/90">{t.description}</p>
          <div>
            <h3 className="mb-1 text-xs font-medium text-muted">Acceptance criteria</h3>
            <ul className="list-disc space-y-0.5 pl-5">{t.acceptance_criteria.map((c, i) => <li key={i}>{c}</li>)}</ul>
          </div>
          {t.depends_on.length > 0 && <p className="text-xs text-muted">Depends on {t.depends_on.join(", ")}</p>}
          {t.relevant_files.length > 0 && (
            <p className="font-mono text-xs text-muted">{t.relevant_files.join("  ")}</p>
          )}
          {t.result_summary && (
            <div>
              <h3 className="mb-1 text-xs font-medium text-muted">Agent&apos;s report</h3>
              <p className="whitespace-pre-wrap text-ink/90">{t.result_summary}</p>
            </div>
          )}
          {t.review_feedback && t.status !== "done" && (
            <div>
              <h3 className="mb-1 text-xs font-medium text-muted">Latest review feedback</h3>
              <p className="whitespace-pre-wrap text-ink/90">{t.review_feedback}</p>
            </div>
          )}
          {data.reviews.length > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-medium text-muted">Tech Lead reviews</h3>
              <ul className="divide-y divide-line rounded border border-line">
                {data.reviews.map((r) => (
                  <li key={r.id} className="px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <Status status={r.status} />
                      <span className="text-2xs text-faint">{dateTime(r.created_at)}</span>
                    </div>
                    <p className="mt-1 text-ink/90">{r.summary}</p>
                    {r.issues.map((i, n) => (
                      <p key={n} className="mt-1 text-xs text-muted">
                        <span className="font-mono">{i.file || "general"}</span>: {i.problem} Required: {i.required_change}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.runs.length > 0 && (
            <div>
              <h3 className="mb-1 text-xs font-medium text-muted">Execution history</h3>
              <ul className="divide-y divide-line rounded border border-line">
                {data.runs.map((r) => (
                  <li key={r.id}>
                    <Link href={`/runs/${r.id}`} className={cn("row-hover flex items-center justify-between gap-3 px-3 py-1.5")}>
                      <span className="flex items-center gap-2">
                        <RoleIcon role={r.agent_role} tinted className="h-3.5 w-3.5" />
                        {roleName(r.agent_role)} <span className="text-muted">{purposeLabel(r.purpose).toLowerCase()}</span>
                      </span>
                      <span className="flex items-center gap-3 text-xs text-muted">
                        <span>{r.turns} model calls</span>
                        <span>{between(r.created_at, r.finished_at)}</span>
                        <Status status={r.status} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
