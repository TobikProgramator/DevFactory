"use client";

import { GitBranch, GitCommitHorizontal, GitMerge } from "lucide-react";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { dateTime, roleName } from "@/lib/format";
import type { Commit, Diff } from "@/lib/types";

import { DiffView } from "./diff-view";
import { RoleIcon } from "./role-icon";
import { Button, Empty, ErrorNote, Field, Loading, Modal, Status, Tabs } from "./ui/primitives";

type CommitsData = { commits: Commit[]; branches: { name: string; sha: string; date: string; subject: string }[]; initialised: boolean };
type Review = { id: string; branch: string; decision: string | null; status: string; summary: string; diff_stat: string;
  merge_sha: string | null; conflicts: string[]; created_at: string; task_key: string | null; task_title: string | null;
  author_role: string | null; issues: { file?: string; problem: string; required_change: string }[] };
type CommitDetail = { sha: string; author: string; date: string; message: string; parents: string[]; diff: Diff; agent_role: string | null };

export function GitPanel({ projectId, projectName }: { projectId: string; projectName: string }) {
  const [tab, setTab] = React.useState<"commits" | "reviews" | "branches">("commits");
  const [ref, setRef] = React.useState("main");
  const [sha, setSha] = React.useState<string | null>(null);
  const { data, error } = useSWR<CommitsData>(`/projects/${projectId}/git/commits?ref=${encodeURIComponent(ref)}`);
  const { data: reviews } = useSWR<Review[]>(`/projects/${projectId}/git/reviews`);

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  if (!data.initialised) {
    return <div className="panel"><Empty title="No repository yet">The project&apos;s Git repository is created when its workflow starts.</Empty></div>;
  }
  return (
    <div className="panel overflow-hidden">
      <div className="flex items-center justify-between gap-3 pr-2 max-md:flex-col max-md:items-stretch max-md:gap-2 max-md:pb-2 max-md:pr-0">
        <Tabs value={tab} onChange={setTab} tabs={[
          { id: "commits", label: "Commits", count: data.commits.length },
          { id: "reviews", label: "Merge reviews", count: reviews?.length ?? null },
          { id: "branches", label: "Branches", count: data.branches.length }]} />
        {tab === "commits" && (
          <select aria-label="Branch" className="field h-7 w-64 py-0 font-mono text-xs max-md:mx-3 max-md:w-auto" value={ref}
            onChange={(e) => { setRef(e.target.value); setSha(null); }}>
            {data.branches.map((b) => <option key={b.name}>{b.name}</option>)}
          </select>
        )}
      </div>
      {tab === "commits" && (
        <div className="grid md:h-[calc(100vh-270px)] md:min-h-[420px] md:grid-cols-[minmax(260px,400px)_minmax(0,1fr)]">
          <ul className="overflow-y-auto border-line max-md:max-h-[40vh] max-md:border-b md:border-r">
            {data.commits.map((c) => (
              <li key={c.sha}>
                <button onClick={() => setSha(c.sha)}
                  className={cn("relative flex w-full items-start gap-2 border-b border-line/60 px-3 py-2 text-left transition-colors hover:bg-raised/70", sha === c.sha && "bg-raised")}>
                  {sha === c.sha && <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-r-full bg-violet" aria-hidden />}
                  {c.is_merge ? <GitMerge className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet" aria-label="Merge" />
                    : <GitCommitHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{c.subject}</span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted">
                      <RoleIcon role={c.agent_role} tinted className="h-3 w-3" />
                      <span className="truncate">{c.agent_role ? roleName(c.agent_role) : c.author}</span>
                      {c.task_key && <span className="font-mono">{c.task_key}</span>}
                      <span className="ml-auto whitespace-nowrap font-mono">{c.sha.slice(0, 8)} · {dateTime(c.date)}</span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="overflow-auto">
            {sha ? <CommitView projectId={projectId} projectName={projectName} sha={sha} onRolledBack={() => setSha(null)} />
              : <Empty title="Select a commit">Every change is attributed to the agent that made it. Merge commits are the Tech Lead&apos;s reviewed integrations.</Empty>}
          </div>
        </div>
      )}
      {tab === "reviews" && (
        !reviews ? <Loading /> : !reviews.length
          ? <Empty title="No reviews yet">Each task branch is reviewed by the Tech Lead before it is merged into main. Reviews appear here.</Empty>
          : (
            <ul className="divide-y divide-line">
              {reviews.map((r) => (
                <li key={r.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Status status={r.status} />
                    <span className="text-sm font-medium">{r.task_key} {r.task_title}</span>
                    <span className="text-xs text-muted">by {roleName(r.author_role)}</span>
                    <span className="ml-auto font-mono text-2xs text-faint">{r.branch} · {dateTime(r.created_at)}</span>
                  </div>
                  <p className="mt-1 max-w-[100ch] text-sm text-ink/90">{r.summary}</p>
                  {r.issues.map((i, n) => (
                    <p key={n} className="mt-1 text-xs text-muted"><span className="font-mono">{i.file || "general"}</span>: {i.problem} Required: {i.required_change}</p>
                  ))}
                  {r.conflicts.length > 0 && <p className="mt-1 text-xs text-rose">Conflicting files: {r.conflicts.join(", ")}</p>}
                  {r.merge_sha && <p className="mt-1 font-mono text-2xs text-faint">merged as {r.merge_sha.slice(0, 10)}</p>}
                </li>
              ))}
            </ul>
          )
      )}
      {tab === "branches" && (
        <div className="overflow-x-auto"><table className="w-full min-w-[560px] border-collapse">
          <thead><tr className="border-b border-line"><th className="th">Branch</th><th className="th">Head</th><th className="th">Last commit</th><th className="th">Updated</th></tr></thead>
          <tbody>
            {data.branches.map((b) => (
              <tr key={b.name} className="border-b border-line/60 last:border-0">
                <td className="td"><span className="inline-flex items-center gap-1.5 font-mono text-xs"><GitBranch className={cn("h-3.5 w-3.5", b.name === "main" ? "text-ink" : "text-faint")} aria-hidden />{b.name}</span></td>
                <td className="td font-mono text-xs text-muted">{b.sha.slice(0, 10)}</td>
                <td className="td">{b.subject}</td>
                <td className="td text-muted">{dateTime(b.date)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

export function CommitView({ projectId, projectName, sha, onRolledBack }: { projectId: string; projectName: string; sha: string; onRolledBack: () => void }) {
  const { data, error } = useSWR<CommitDetail>(`/projects/${projectId}/git/commits/${sha}`);
  const { mutate } = useSWRConfig();
  const [open, setOpen] = React.useState(false);
  const [confirm, setConfirm] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  if (error) return <div className="p-3"><ErrorNote error={error} /></div>;
  if (!data) return <Loading />;

  async function rollback() {
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/projects/${projectId}/git/rollback`, { sha, confirm });
      setOpen(false);
      await mutate((k) => typeof k === "string" && k.includes("/git/"), undefined, { revalidate: true });
      onRolledBack();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="border-b border-line px-3 py-2.5">
        <div className="flex items-start justify-between gap-3">
          <p className="whitespace-pre-wrap text-sm font-medium">{data.message}</p>
          <Button size="sm" variant="ghost" onClick={() => { setConfirm(""); setErr(null); setOpen(true); }}>Roll main back to here</Button>
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <RoleIcon role={data.agent_role} tinted className="h-3 w-3" />
          <span>{data.agent_role ? roleName(data.agent_role) : data.author}</span>
          <span className="rounded bg-raised px-1 font-mono text-ink/80">{data.sha.slice(0, 12)}</span>
          <span>{dateTime(data.date)}</span>
        </p>
      </div>
      <DiffView diff={data.diff} />
      <Modal open={open} onOpenChange={setOpen} title="Roll main back to this commit?"
        description="This discards every commit on main after this one. It cannot be undone from here. The workflow must be paused.">
        <Field label={`Type the project name (${projectName}) to confirm`}>
          <input className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {err && <div className="mt-3"><ErrorNote error={err} /></div>}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setOpen(false)}>Keep history</Button>
          <Button variant="danger" busy={busy} disabled={confirm !== projectName} onClick={rollback}>Roll back main</Button>
        </div>
      </Modal>
    </div>
  );
}
