"use client";

import * as React from "react";
import useSWR from "swr";

import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { dateTime, duration, roleName } from "@/lib/format";
import type { TestExecution } from "@/lib/types";

import { RoleIcon } from "./role-icon";
import { Button, Empty, ErrorNote, Loading, Modal, Notice, Pre, Stat, StatStrip, Status, Tag } from "./ui/primitives";

type Detail = { execution: TestExecution; results: { name: string; classname: string | null; outcome: string; duration_ms: number; message: string | null }[] };

export function TestsPanel({ projectId, projectNames, canRun }: { projectId?: string | null; projectNames?: Record<string, string>; canRun?: boolean }) {
  const { data, error } = useSWR<TestExecution[]>(`/tests${projectId ? `?project_id=${projectId}` : ""}`);
  const [open, setOpen] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<{ ok: boolean; text: string } | null>(null);

  async function runNow() {
    if (!projectId) return;
    setBusy(true);
    setNote(null);
    try {
      await api.post(`/projects/${projectId}/tests/run`);
      setNote({ ok: true, text: "Verification started on main. Results appear below as each command finishes." });
    } catch (e) {
      setNote({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const platform = data.filter((t) => t.trigger === "platform");
  const latest = new Map<string, TestExecution>();
  for (const t of platform) if (!latest.has(`${t.project_id}:${t.command}`)) latest.set(`${t.project_id}:${t.command}`, t);
  const verification = [...latest.values()];
  const verified = verification.length > 0 && verification.every((t) => t.passed);
  const tests = data.filter((t) => t.kind === "tests");
  return (
    <div className="space-y-4">
      <StatStrip>
        <Stat label="Platform verification" value={verification.length ? (verified ? "Passing" : "Failing") : "Not run"}
          t={verification.length ? (verified ? "mint" : "rose") : undefined} sub="latest result per manifest command" />
        <Stat label="Recorded executions" value={data.length} sub={`${data.filter((t) => t.passed).length} passed`} />
        <Stat label="Failed executions" value={data.filter((t) => !t.passed).length} t={data.some((t) => !t.passed) ? "rose" : undefined} />
        <Stat label="Test runs" value={tests.length} sub={`${tests.reduce((n, t) => n + (t.total ?? 0), 0)} test cases executed`} />
        <Stat label="Browser checks" value={data.filter((t) => t.kind === "browser").length} sub="headless Chromium" />
        <Stat label="Builds and setup" value={data.filter((t) => t.kind === "build" || t.kind === "setup").length} />
      </StatStrip>
      {canRun && projectId && (
        <div className="flex flex-wrap items-center gap-3">
          <Button busy={busy} onClick={runNow}>Run verification on main now</Button>
          <span className="text-xs text-muted">Runs the setup, test and build commands from the project&apos;s devfactory.json in the sandbox.</span>
        </div>
      )}
      {note && <Notice tone={note.ok ? "mint" : "rose"}>{note.text}</Notice>}
      <div className="panel overflow-x-auto">
        {!data.length ? (
          <Empty title="No test runs recorded">Every test, build and browser check that an agent or the platform runs in the sandbox is recorded here with its real output.</Empty>
        ) : (
          <table className="w-full min-w-[860px] border-collapse">
            <thead><tr className="border-b border-line">
              <th className="th">Result</th><th className="th">Command</th><th className="th">Kind</th><th className="th">Run by</th>
              <th className="th text-right">Tests</th><th className="th text-right">Failed</th><th className="th text-right">Duration</th><th className="th">When</th>
            </tr></thead>
            <tbody>
              {data.map((t) => (
                <tr key={t.id} onClick={() => setOpen(t.id)} className="row-hover cursor-pointer border-b border-line/60 last:border-0">
                  <td className="td"><Status status={t.passed ? "passed" : "failed"} /></td>
                  <td className="td max-w-[380px]">
                    <button className="block max-w-full truncate text-left font-mono text-xs hover:underline"><span className="text-faint">$</span> {t.command}</button>
                    {projectNames?.[t.project_id] && <span className="text-2xs text-faint">{projectNames[t.project_id]} · {t.worktree}</span>}
                  </td>
                  <td className="td"><Tag>{t.kind}</Tag></td>
                  <td className="td text-muted">{t.trigger === "platform" ? "Platform" : <span className="flex items-center gap-1.5"><RoleIcon role={String(t.data.agent_role ?? "user")} tinted className="h-3.5 w-3.5" />{roleName(String(t.data.agent_role ?? "user"))}</span>}</td>
                  <td className="td text-right font-mono text-xs">{t.total ?? <span className="text-faint">–</span>}</td>
                  <td className={cn("td text-right font-mono text-xs", t.failed ? "font-semibold text-rose" : "text-muted")}>{t.failed ?? <span className="text-faint">–</span>}</td>
                  <td className="td text-right font-mono text-xs text-muted">{duration(t.duration_ms / 1000)}</td>
                  <td className="td whitespace-nowrap text-muted">{dateTime(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <TestDetail id={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function TestDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, error } = useSWR<Detail>(id ? `/tests/${id}` : null);
  const ex = data?.execution;
  const shot = ex && typeof ex.data.screenshot === "string" ? ex.data.screenshot : null;
  return (
    <Modal open={!!id} onOpenChange={(o) => !o && onClose()} title="Test execution" wide>
      {error && <ErrorNote error={error} />}
      {!data && !error && <Loading />}
      {ex && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
            <Status status={ex.passed ? "passed" : "failed"} />
            <span>exit {ex.exit_code ?? "–"}</span><span>{duration(ex.duration_ms / 1000)}</span>
            <span>worktree {ex.worktree}</span><span>{dateTime(ex.created_at)}</span>
          </div>
          <Pre className="max-h-24">{ex.command}</Pre>
          {shot && (
            // eslint-disable-next-line @next/next/no-img-element
            <img alt="Browser screenshot captured during the check" className="max-h-80 w-full rounded border border-line object-contain object-left-top"
              src={`/api/projects/${ex.project_id}/artifact-file?path=${encodeURIComponent(shot)}`} />
          )}
          {data.results.length > 0 && (
            <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded border border-line">
              {data.results.map((r, i) => (
                <li key={i} className="px-3 py-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate font-mono text-xs">{r.classname ? `${r.classname}::` : ""}{r.name}</span>
                    <Status status={r.outcome === "error" ? "failed" : r.outcome === "skipped" ? "pending" : r.outcome} label={r.outcome} />
                  </div>
                  {r.message && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-2xs text-rose/90">{r.message}</pre>}
                </li>
              ))}
            </ul>
          )}
          <div>
            <h3 className="mb-1 text-xs font-medium text-muted">Output (last lines)</h3>
            <Pre className="max-h-72">{ex.output_tail || "(no output)"}</Pre>
          </div>
        </div>
      )}
    </Modal>
  );
}
