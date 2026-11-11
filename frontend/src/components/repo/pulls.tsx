"use client";

import { ArrowLeft, CheckCircle2, GitMerge, GitPullRequest, GitPullRequestClosed, MessageSquare, XCircle } from "lucide-react";
import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { dateTime, duration, humanize, roleName, timeAgo } from "@/lib/format";
import type { Commit, Diff, TestExecution } from "@/lib/types";
import { useQueryParam } from "@/lib/url";

import { DiffView } from "../diff-view";
import { RoleBadge } from "../role-icon";
import { Empty, ErrorNote, Loading, Pre, Status, Tabs } from "../ui/primitives";

export type Review = {
  id: string; branch: string; decision: string | null; status: string; summary: string; diff_stat: string;
  merge_sha: string | null; conflicts: string[]; created_at: string; task_key: string | null; task_title: string | null;
  task_id?: string | null; author_role: string | null; issues: { file?: string; problem: string; required_change: string }[];
};

/** A pull request is a task branch; every Tech Lead review of it is one entry on its timeline. */
export type PR = { id: string; branch: string; key: string | null; title: string; author: string | null; reviews: Review[]; latest: Review; state: "open" | "merged" | "closed" };

export function toPRs(reviews: Review[]): PR[] {
  const by = new Map<string, Review[]>();
  for (const r of reviews) by.set(r.branch, [...(by.get(r.branch) ?? []), r]);
  return [...by.entries()].map(([branch, rs]) => {
    const sorted = rs.slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
    const latest = sorted[sorted.length - 1];
    const state: PR["state"] = sorted.some((r) => r.merge_sha || r.status === "merged") ? "merged"
      : ["rejected", "conflict", "cancelled", "failed"].includes(latest.status) ? "closed" : "open";
    return { id: latest.id, branch, key: latest.task_key, title: latest.task_title ?? branch, author: latest.author_role, reviews: sorted, latest, state };
  }).sort((a, b) => b.latest.created_at.localeCompare(a.latest.created_at));
}

const worktreeOf = (pr: PR) => (pr.key ? pr.key.toLowerCase() : pr.branch.replace(/^task\//, ""));

function PRIcon({ state, className }: { state: PR["state"]; className?: string }) {
  if (state === "merged") return <GitMerge className={cn("h-4 w-4 text-violet", className)} aria-label="Merged" />;
  if (state === "closed") return <GitPullRequestClosed className={cn("h-4 w-4 text-rose", className)} aria-label="Closed" />;
  return <GitPullRequest className={cn("h-4 w-4 text-mint", className)} aria-label="Open" />;
}

function ChecksBadge({ tests }: { tests: TestExecution[] }) {
  if (!tests.length) return null;
  const failed = tests.filter((t) => !t.passed).length;
  return failed
    ? <span className="flex items-center gap-1 text-xs text-rose" title={`${failed} of ${tests.length} checks failed`}><XCircle className="h-3.5 w-3.5" aria-hidden />{tests.length - failed}/{tests.length}</span>
    : <span className="flex items-center gap-1 text-xs text-mint" title={`All ${tests.length} checks passed`}><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />{tests.length}/{tests.length}</span>;
}

export function PullsView({ projectId }: { projectId: string }) {
  const { data: reviews, error } = useSWR<Review[]>(`/projects/${projectId}/git/reviews`, { refreshInterval: 10_000 });
  const { data: tests } = useSWR<TestExecution[]>(`/tests?project_id=${projectId}`);
  const [prId, setPr] = useQueryParam("pr");
  const [picked, setState] = React.useState<PR["state"] | null>(null);
  if (error) return <ErrorNote error={error} />;
  if (!reviews) return <Loading />;
  const prs = toPRs(reviews);
  const testsFor = (pr: PR) => (tests ?? []).filter((t) => t.worktree === worktreeOf(pr));
  const selected = prId ? prs.find((p) => p.id === prId || p.reviews.some((r) => r.id === prId)) : null;
  if (selected) return <PRDetail pr={selected} projectId={projectId} tests={testsFor(selected)} onBack={() => setPr(null, { ptab: null })} />;

  const counts = { open: prs.filter((p) => p.state === "open").length, merged: prs.filter((p) => p.state === "merged").length, closed: prs.filter((p) => p.state === "closed").length };
  // Open first, as on GitHub; when nothing is open, land on the state that has something to show.
  const state: PR["state"] = picked ?? (counts.open || !prs.length ? "open" : counts.merged ? "merged" : "closed");
  const shown = prs.filter((p) => p.state === state);
  return (
    <div className="panel overflow-hidden">
      <div className="flex flex-wrap items-center gap-4 border-b border-line bg-raised/30 px-3.5 py-2.5 text-sm">
        {(["open", "merged", "closed"] as const).map((s) => (
          <button key={s} onClick={() => setState(s)} className={cn("flex items-center gap-1.5", state === s ? "font-semibold text-ink" : "text-muted hover:text-ink")}>
            <PRIcon state={s} className={state === s ? "" : "text-current"} />{counts[s]} {humanize(s)}
          </button>
        ))}
      </div>
      {shown.length ? (
        <ul className="divide-y divide-line/70">
          {shown.map((pr) => (
            <li key={pr.id} className="flex items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-raised/40">
              <PRIcon state={pr.state} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button onClick={() => setPr(pr.id)} className="text-left text-sm font-semibold text-ink hover:text-violet">{pr.title}</button>
                  {pr.latest.decision && <span className="rounded-full border border-line px-2 text-2xs leading-[18px] text-muted">{humanize(pr.latest.decision)}</span>}
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  {pr.key && <span className="font-mono">{pr.key}</span>} · {pr.state === "merged" ? "merged" : "opened"} {timeAgo(pr.latest.created_at)} by {roleName(pr.author)}
                  {" · "}<span className="font-mono">{pr.branch}</span>
                </p>
              </div>
              <ChecksBadge tests={testsFor(pr)} />
              {pr.reviews.length > 1 && <span className="flex items-center gap-1 text-xs text-muted" title={`${pr.reviews.length} reviews`}><MessageSquare className="h-3.5 w-3.5" aria-hidden />{pr.reviews.length}</span>}
              <RoleBadge role={pr.author} size="sm" />
            </li>
          ))}
        </ul>
      ) : (
        <Empty title={prs.length ? `No ${state} pull requests` : "No pull requests yet"}>
          {prs.length ? "Switch the state above to see the others."
            : "Every task is built on its own branch and reviewed by the Tech Lead before it is merged into main. Each branch appears here as a pull request."}
        </Empty>
      )}
    </div>
  );
}

function PRDetail({ pr, projectId, tests, onBack }: { pr: PR; projectId: string; tests: TestExecution[]; onBack: () => void }) {
  const [tab, setTab] = useQueryParam("ptab");
  const t = (tab as "conversation" | "files" | "checks" | null) ?? "conversation";
  const mergeSha = pr.reviews.find((r) => r.merge_sha)?.merge_sha ?? null;
  return (
    <div>
      <button onClick={onBack} className="mb-3 flex items-center gap-1.5 text-xs text-muted hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden />All pull requests</button>
      <h2 className="font-display text-xl font-semibold tracking-[-0.01em]">
        {pr.title} {pr.key && <span className="font-mono text-base font-normal text-faint">{pr.key}</span>}
      </h2>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
        <span className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold text-canvas",
          pr.state === "merged" ? "bg-violet" : pr.state === "closed" ? "bg-rose" : "bg-mint")}>
          <PRIcon state={pr.state} className="text-canvas" />{humanize(pr.state)}
        </span>
        <span><span className="font-medium text-ink">{roleName(pr.author)}</span> {pr.state === "merged" ? "merged" : "wants to merge"} into
          <code className="mx-1 rounded bg-raised px-1.5 py-0.5 font-mono text-xs text-ink/90">main</code>from
          <code className="ml-1 rounded bg-raised px-1.5 py-0.5 font-mono text-xs text-ink/90">{pr.branch}</code></span>
      </div>
      <div className="mt-4">
        <Tabs value={t} onChange={(v) => setTab(v === "conversation" ? null : v)} tabs={[
          { id: "conversation", label: "Conversation", count: pr.reviews.length },
          { id: "files", label: "Files changed" }, { id: "checks", label: "Checks", count: tests.length || null }]} />
      </div>
      <div className="pt-4">
        {t === "conversation" && <Conversation pr={pr} tests={tests} mergeSha={mergeSha} />}
        {t === "files" && <FilesChanged projectId={projectId} pr={pr} mergeSha={mergeSha} />}
        {t === "checks" && <Checks tests={tests} />}
      </div>
    </div>
  );
}

function Conversation({ pr, tests, mergeSha }: { pr: PR; tests: TestExecution[]; mergeSha: string | null }) {
  const failed = tests.filter((x) => !x.passed).length;
  const conflicts = pr.latest.conflicts;
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_240px]">
      <ol className="relative space-y-4">
        <span aria-hidden className="absolute bottom-0 left-[15px] top-0 w-px bg-line" />
        {pr.reviews.map((r) => (
          <li key={r.id} className="relative flex gap-3">
            <span className="relative z-10 bg-canvas"><RoleBadge role="tech_lead" /></span>
            <div className="panel min-w-0 flex-1 overflow-hidden">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-raised/40 px-3.5 py-2 text-xs text-muted">
                <span className="font-semibold text-ink">Tech Lead</span>
                <span>{r.decision === "approved" ? "approved these changes" : r.decision === "changes_requested" ? "requested changes" : "reviewed"}</span>
                <span>{timeAgo(r.created_at)}</span>
                <span className="ml-auto"><Status status={r.status} /></span>
              </div>
              <div className="space-y-2 px-3.5 py-3 text-sm">
                <p className="whitespace-pre-wrap text-ink/90">{r.summary || "No summary recorded."}</p>
                {r.issues.length > 0 && (
                  <ul className="space-y-2">
                    {r.issues.map((i, n) => (
                      <li key={n} className="rounded-md border border-line">
                        <p className="border-b border-line bg-raised/40 px-3 py-1.5 font-mono text-xs text-muted">{i.file || "general"}</p>
                        <p className="px-3 pt-2 text-ink/90">{i.problem}</p>
                        <p className="px-3 pb-2 pt-1 text-xs text-muted"><span className="font-semibold text-ink/80">Required change:</span> {i.required_change}</p>
                      </li>
                    ))}
                  </ul>
                )}
                {r.diff_stat && <Pre className="max-h-40 border-0 bg-canvas/60 p-2">{r.diff_stat.trim()}</Pre>}
              </div>
            </div>
          </li>
        ))}
        <li className="relative flex gap-3">
          <span className={cn("relative z-10 flex h-7 w-7 items-center justify-center rounded-full",
            mergeSha ? "bg-violet text-canvas" : conflicts.length ? "bg-rose text-canvas" : "bg-raised text-muted")}>
            {mergeSha ? <GitMerge className="h-3.5 w-3.5" /> : conflicts.length ? <XCircle className="h-3.5 w-3.5" /> : <GitPullRequest className="h-3.5 w-3.5" />}
          </span>
          <div className="panel min-w-0 flex-1 px-3.5 py-3 text-sm">
            {mergeSha ? <p>Merged into <span className="font-mono">main</span> as <span className="font-mono text-ink">{mergeSha.slice(0, 10)}</span>.</p>
              : conflicts.length ? <p className="text-rose">This branch has conflicts with main: <span className="font-mono">{conflicts.join(", ")}</span></p>
                : <p className="text-muted">Not merged yet. The Tech Lead merges the branch once the review passes.</p>}
            {tests.length > 0 && <p className={cn("mt-1 text-xs", failed ? "text-rose" : "text-mint")}>{failed ? `${failed} of ${tests.length} checks failed` : `All ${tests.length} checks passed`} on this branch.</p>}
          </div>
        </li>
      </ol>
      <aside className="space-y-4 text-sm">
        <div><p className="mb-1.5 text-xs font-semibold text-muted">Author</p><p className="flex items-center gap-2"><RoleBadge role={pr.author} size="sm" />{roleName(pr.author)}</p></div>
        <div><p className="mb-1.5 text-xs font-semibold text-muted">Reviewer</p><p className="flex items-center gap-2"><RoleBadge role="tech_lead" size="sm" />Tech Lead</p></div>
        <div><p className="mb-1.5 text-xs font-semibold text-muted">Opened</p><p className="text-ink/90">{dateTime(pr.reviews[0].created_at)}</p></div>
      </aside>
    </div>
  );
}

function FilesChanged({ projectId, pr, mergeSha }: { projectId: string; pr: PR; mergeSha: string | null }) {
  // Once merged, the merge commit carries the change; before that, compare the branch with main.
  const { data: merged, error: e1 } = useSWR<{ diff: Diff; parents: string[] } & Partial<Commit>>(mergeSha ? `/projects/${projectId}/git/commits/${mergeSha}` : null);
  const { data: open, error: e2 } = useSWR<Diff>(!mergeSha ? `/projects/${projectId}/git/diff?base=main&head=${encodeURIComponent(pr.branch)}` : null);
  const err = e1 ?? e2;
  if (err) return <div className="panel p-3"><ErrorNote error={err} /><p className="mt-2 text-xs text-muted">The branch may have been removed after it was closed.</p></div>;
  const diff = merged?.diff ?? open;
  if (!diff) return <Loading />;
  return <div className="panel overflow-hidden"><DiffView diff={diff} /></div>;
}

function Checks({ tests }: { tests: TestExecution[] }) {
  const [openId, setOpenId] = React.useState<string | null>(null);
  if (!tests.length) return <div className="panel"><Empty title="No checks ran on this branch">Tests, builds and browser checks run in the branch&apos;s sandbox appear here with their real exit codes.</Empty></div>;
  return (
    <ul className="panel divide-y divide-line/70 overflow-hidden">
      {tests.map((t) => (
        <li key={t.id}>
          <button onClick={() => setOpenId(openId === t.id ? null : t.id)} aria-expanded={openId === t.id}
            className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-raised/40">
            {t.passed ? <CheckCircle2 className="h-4 w-4 shrink-0 text-mint" aria-label="Passed" /> : <XCircle className="h-4 w-4 shrink-0 text-rose" aria-label="Failed" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono text-xs text-ink">{t.command}</span>
              <span className="text-2xs text-muted">{humanize(t.kind)} · {t.trigger === "platform" ? "Platform" : "Agent"}{t.total != null ? ` · ${t.total} tests, ${t.failed ?? 0} failed` : ""}</span>
            </span>
            <span className="font-mono text-xs text-muted">{duration(t.duration_ms / 1000)}</span>
          </button>
          {openId === t.id && <Pre className="mx-3.5 mb-3 max-h-72">{t.output_tail || "(no output)"}</Pre>}
        </li>
      ))}
    </ul>
  );
}
