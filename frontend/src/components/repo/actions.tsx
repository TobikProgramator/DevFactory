"use client";

import { Bot, CheckCircle2, CircleDashed, FlaskConical, Loader2, ScrollText, ShieldCheck, Workflow, XCircle } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { between, dateTime, duration, humanize, purposeLabel, roleName, timeAgo } from "@/lib/format";
import { PHASE_LABEL } from "@/lib/status";
import type { AgentRun, ProjectDetail, Task, TestExecution } from "@/lib/types";
import { useQueryParam } from "@/lib/url";

import { LogsTab } from "../project-tabs";
import { RoleIcon } from "../role-icon";
import { Empty, ErrorNote, Loading, Pre, Status } from "../ui/primitives";

type Row =
  | { kind: "agent"; id: string; at: string; run: AgentRun; task?: Task }
  | { kind: "test"; id: string; at: string; test: TestExecution };

function RunIcon({ status }: { status: string }) {
  if (status === "running") return <Loader2 className="h-4 w-4 animate-spin text-cyan" aria-label="Running" />;
  if (["completed", "passed", "done"].includes(status)) return <CheckCircle2 className="h-4 w-4 text-mint" aria-label="Succeeded" />;
  if (["failed", "error", "interrupted"].includes(status)) return <XCircle className="h-4 w-4 text-rose" aria-label={humanize(status)} />;
  return <CircleDashed className="h-4 w-4 text-faint" aria-label={humanize(status)} />;
}

const VIEWS = [
  { id: "all", label: "All runs", icon: Workflow }, { id: "agents", label: "Agent runs", icon: Bot },
  { id: "tests", label: "Tests & builds", icon: FlaskConical },
  { id: "log", label: "Activity log", icon: ScrollText }, { id: "tools", label: "Tool audit log", icon: ShieldCheck },
] as const;

/** GitHub Actions-style execution history. Every row is a recorded agent run or sandbox execution. */
export function ActionsView({ project }: { project: ProjectDetail }) {
  const [viewParam, setView] = useQueryParam("view");
  const view = (VIEWS.find((v) => v.id === viewParam)?.id ?? "all") as (typeof VIEWS)[number]["id"];
  const { data: runs, error } = useSWR<AgentRun[]>(`/agent-runs?project_id=${project.id}&limit=300`, { refreshInterval: 6000 });
  const { data: tests } = useSWR<TestExecution[]>(`/tests?project_id=${project.id}`, { refreshInterval: 10_000 });
  const { data: tasks } = useSWR<Task[]>(`/tasks?project_id=${project.id}`);
  const w = project.workflow_detail;

  const rows = React.useMemo<Row[]>(() => {
    const byTask = new Map((tasks ?? []).map((t) => [t.id, t]));
    const a: Row[] = view === "tests" ? [] : (runs ?? []).map((r) => ({ kind: "agent", id: r.id, at: r.created_at, run: r, task: r.task_id ? byTask.get(r.task_id) : undefined }));
    const t: Row[] = view === "agents" ? [] : (tests ?? []).map((x) => ({ kind: "test", id: x.id, at: x.created_at, test: x }));
    return [...a, ...t].sort((x, y) => y.at.localeCompare(x.at));
  }, [runs, tests, tasks, view]);

  return (
    <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="space-y-4">
        <nav aria-label="Actions views" className="flex flex-col gap-px max-lg:flex-row max-lg:flex-wrap max-lg:gap-1">
          {VIEWS.map((v, i) => (
            <React.Fragment key={v.id}>
              {i === 3 && <div className="my-2 h-px bg-line max-lg:hidden" aria-hidden />}
              <button onClick={() => setView(v.id === "all" ? null : v.id)} aria-current={view === v.id ? "page" : undefined}
                className={cn("flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
                  view === v.id ? "bg-raised font-semibold text-ink" : "text-muted hover:bg-raised/60 hover:text-ink")}>
                <v.icon className="h-4 w-4 shrink-0 text-faint" aria-hidden />{v.label}
              </button>
            </React.Fragment>
          ))}
        </nav>
        <div className="panel px-3.5 py-3 text-sm max-lg:hidden">
          <p className="text-xs font-semibold text-muted">Workflow</p>
          {w ? (
            <dl className="mt-2 space-y-1.5">
              <div className="flex justify-between gap-2"><dt className="text-muted">Status</dt><dd><Status status={project.is_running ? "running" : w.status} /></dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Phase</dt><dd className="truncate">{PHASE_LABEL[w.phase] ?? w.phase}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Repair rounds</dt><dd className="font-mono text-xs">{w.repair_iteration}</dd></div>
            </dl>
          ) : <p className="mt-1 text-muted">Not started yet.</p>}
        </div>
      </aside>

      <div className="min-w-0">
        {view === "log" || view === "tools" ? <LogsTab projectId={project.id} only={view === "log" ? "events" : "tools"} />
          : error ? <ErrorNote error={error} /> : !runs || !tests ? <Loading /> : !rows.length ? (
            <div className="panel"><Empty title="No runs yet">Each agent run and every test, build or browser check executed in a sandbox is recorded here once the workflow starts.</Empty></div>
          ) : (
            <div className="panel overflow-hidden">
              <div className="flex items-center justify-between border-b border-line bg-raised/30 px-3.5 py-2.5 text-sm">
                <span className="font-semibold">{rows.length} {view === "tests" ? "executions" : "runs"}</span>
                <span className="text-xs text-muted">{rows.filter((r) => (r.kind === "agent" ? r.run.status === "failed" : !r.test.passed)).length} failed</span>
              </div>
              <ul className="divide-y divide-line/70">
                {rows.slice(0, 200).map((r) => r.kind === "agent" ? <AgentRow key={r.id} run={r.run} task={r.task} /> : <TestRow key={r.id} test={r.test} />)}
              </ul>
            </div>
          )}
      </div>
    </div>
  );
}

function AgentRow({ run, task }: { run: AgentRun; task?: Task }) {
  return (
    <li>
      <Link href={`/runs/${run.id}`} className="flex items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-raised/40">
        <span className="mt-0.5"><RunIcon status={run.status} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-ink">
            {task ? <>{task.title} <span className="font-mono text-xs font-normal text-faint">{task.key}</span></> : purposeLabel(run.purpose)}
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
            <RoleIcon role={run.agent_role} tinted className="h-3 w-3" />{roleName(run.agent_role)}
            <span>· {purposeLabel(run.purpose)}</span>
            {task?.branch && <span>· <span className="font-mono">{task.branch}</span></span>}
            {run.error && <span className="text-rose">· {run.error}</span>}
          </span>
        </span>
        <span className="hidden text-right sm:block">
          <span className="block font-mono text-xs text-muted">{between(run.created_at, run.finished_at)}</span>
          <span className="block text-2xs text-faint" title={dateTime(run.created_at)}>{timeAgo(run.created_at)}</span>
        </span>
      </Link>
    </li>
  );
}

type TestDetail = { results: { name: string; classname: string | null; outcome: string; duration_ms: number; message: string | null }[] };

function TestRow({ test }: { test: TestExecution }) {
  const [open, setOpen] = React.useState(false);
  const { data } = useSWR<TestDetail>(open ? `/tests/${test.id}` : null);
  const failures = data?.results.filter((r) => r.outcome === "failed" || r.outcome === "error") ?? [];
  return (
    <li>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-raised/40">
        <span className="mt-0.5"><RunIcon status={test.passed ? "passed" : "failed"} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-xs font-medium text-ink">{test.command}</span>
          <span className="mt-0.5 flex flex-wrap gap-x-1.5 text-xs text-muted">
            <span>{humanize(test.kind)}</span>
            <span>· triggered by {test.trigger === "platform" ? "the platform" : roleName(String(test.data.agent_role ?? "an agent"))}</span>
            <span>· <span className="font-mono">{test.worktree}</span></span>
            {test.total != null && <span>· {test.total} tests{test.failed ? <span className="text-rose">, {test.failed} failed</span> : ""}</span>}
            <span>· exit {test.exit_code ?? "–"}</span>
          </span>
        </span>
        <span className="hidden text-right sm:block">
          <span className="block font-mono text-xs text-muted">{duration(test.duration_ms / 1000)}</span>
          <span className="block text-2xs text-faint" title={dateTime(test.created_at)}>{timeAgo(test.created_at)}</span>
        </span>
      </button>
      {open && (
        <div className="space-y-2 px-3.5 pb-3 pl-10">
          {failures.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-semibold text-rose">Failed steps</p>
              <ul className="space-y-1">
                {failures.map((f, i) => (
                  <li key={i} className="rounded-md border border-rose/25 bg-rose/[0.04] px-2.5 py-1.5">
                    <p className="font-mono text-xs text-ink">{f.classname ? `${f.classname}::` : ""}{f.name}</p>
                    {f.message && <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-2xs text-rose/90">{f.message}</pre>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Pre className="max-h-72">{test.output_tail || "(no output)"}</Pre>
        </div>
      )}
    </li>
  );
}
