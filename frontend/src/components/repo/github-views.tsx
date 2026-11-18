"use client";

import { ArrowLeft, File, Folder } from "lucide-react";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { Markdown } from "@/components/markdown";
import { Button, Empty, Field, Loading, Notice, Pre, Tag } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { dateTime, timeAgo } from "@/lib/format";
import { useQueryParam } from "@/lib/url";

import {
  Card, ExternalLink, Freshness, GhError, Pager, StateBadge, runState, type Connection, type GhUser, type Paged, type Pending,
} from "./github-shared";

type Ask = (p: Pending) => void;
type Props = { base: string; conn: Connection; ask: Ask };

function Back({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} className="mb-3 flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="h-4 w-4" aria-hidden />{children}</button>;
}

function Who({ user }: { user: GhUser }) {
  return <span className="font-mono text-xs">{user?.login ?? "ghost"}</span>;
}

function Patch({ text }: { text: string }) {
  if (!text) return <p className="px-3 py-2 text-xs text-faint">No textual diff (binary, renamed or too large).</p>;
  return (
    <pre className="overflow-x-auto border-t border-line bg-canvas px-3 py-2 font-mono text-xs leading-5">
      {text.split("\n").map((ln, i) => (
        <span key={i} className={cn("block whitespace-pre", ln.startsWith("+") ? "text-mint" : ln.startsWith("-") ? "text-rose" : ln.startsWith("@@") ? "text-cyan" : "text-ink/80")}>{ln || " "}</span>
      ))}
    </pre>
  );
}

type FileChange = { filename: string; status: string; additions: number; deletions: number; patch: string };
function Files({ files }: { files: FileChange[] }) {
  return (
    <div className="space-y-2">
      {files.map((f) => (
        <details key={f.filename} className="overflow-hidden rounded-md border border-line bg-surface">
          <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{f.filename}</span>
            <Tag>{f.status}</Tag><span className="font-mono text-xs text-mint">+{f.additions}</span><span className="font-mono text-xs text-rose">−{f.deletions}</span>
          </summary>
          <Patch text={f.patch} />
        </details>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------- code */

type Commit = { sha: string; message: string; author: string | null; date: string | null; login: string | null; html_url: string };
type Contents = { type: "dir"; path: string; entries: { name: string; path: string; type: string; size: number }[] }
  | { type: "file"; path: string; size: number; html_url: string; content: string | null; binary_or_large: boolean };

export function CodeTab({ base, conn }: { base: string; conn: Connection }) {
  const [path, setPath] = useQueryParam("path");
  const [sha, setSha] = useQueryParam("sha");
  const [ref, setRef] = React.useState<string | null>(null);
  const { data: branches, error: bErr } = useSWR<Paged<{ name: string; sha: string; protected: boolean }>>(`${base}/branches`);
  const current = ref ?? conn.default_branch ?? branches?.items[0]?.name ?? null;
  const q = current ? `ref=${encodeURIComponent(current)}` : "";
  const { data: contents, error: cErr } = useSWR<Contents>(current && !sha ? `${base}/contents?path=${encodeURIComponent(path ?? "")}&${q}` : null);
  const { data: commits, error: lErr } = useSWR<Paged<Commit>>(current && !sha ? `${base}/commits?${q}` : null);
  const { data: detail, error: dErr } = useSWR<Commit & { files: FileChange[] }>(sha ? `${base}/commits/${sha}` : null);

  if (bErr) return <GhError error={bErr} />;
  if (!branches) return <Loading label="Asking GitHub" />;
  if (!branches.items.length) return <Empty title="The repository is empty">It has no branches yet. Publish a branch from the Connection tab to add the first one.</Empty>;

  if (sha) {
    return (
      <div>
        <Back onClick={() => setSha(null)}>Back to code</Back>
        {dErr ? <GhError error={dErr} /> : !detail ? <Loading /> : (
          <div className="space-y-3">
            <div className="rounded-lg border border-line bg-surface px-3.5 py-3">
              <p className="whitespace-pre-wrap text-sm font-semibold text-ink">{detail.message}</p>
              <p className="mt-1 text-xs text-muted">{detail.author} · {dateTime(detail.date)} · <ExternalLink href={detail.html_url} className="font-mono">{detail.sha.slice(0, 12)}</ExternalLink></p>
            </div>
            <Files files={detail.files} />
          </div>
        )}
      </div>
    );
  }
  const crumbs = (path ?? "").split("/").filter(Boolean);
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Card title={
        <span className="flex flex-wrap items-center gap-1 font-mono text-xs">
          <button className="text-accent hover:underline" onClick={() => setPath(null)}>{conn.name}</button>
          {crumbs.map((c, i) => <React.Fragment key={i}><span className="text-faint">/</span><button className="text-accent hover:underline" onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}>{c}</button></React.Fragment>)}
        </span>}
        actions={
          <select className="field w-52 font-mono text-xs" aria-label="Branch" value={current ?? ""} onChange={(e) => { setRef(e.target.value); setPath(null); }}>
            {branches.items.map((b) => <option key={b.name} value={b.name}>{b.name}{b.protected ? " (protected)" : ""}</option>)}
          </select>}>
        {cErr ? <div className="p-3"><GhError error={cErr} /></div> : !contents ? <Loading /> : contents.type === "dir" ? (
          <ul className="divide-y divide-line/60">
            {contents.entries.map((e) => (
              <li key={e.path}>
                <button onClick={() => setPath(e.path)} className="row-hover flex w-full items-center gap-2.5 px-3.5 py-1.5 text-left text-sm">
                  {e.type === "dir" ? <Folder className="h-4 w-4 text-accent" aria-hidden /> : <File className="h-4 w-4 text-faint" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{e.name}</span>
                  {e.type !== "dir" && <span className="font-mono text-2xs text-faint">{e.size.toLocaleString()} B</span>}
                </button>
              </li>
            ))}
            {!contents.entries.length && <li><Empty title="Empty directory" /></li>}
          </ul>
        ) : contents.content != null ? <Pre className="max-h-[70vh] rounded-none border-0">{contents.content}</Pre>
          : <Empty title="Not shown here">This file is binary or larger than 1 MB. <ExternalLink href={contents.html_url}>Open it on GitHub</ExternalLink>.</Empty>}
      </Card>
      <Card title={<>Commits on <span className="font-mono text-xs">{current}</span></>}>
        {lErr ? <div className="p-3"><GhError error={lErr} /></div> : !commits ? <Loading /> : (
          <ul className="max-h-[70vh] divide-y divide-line/60 overflow-auto">
            {commits.items.map((c) => (
              <li key={c.sha}>
                <button onClick={() => setSha(c.sha)} className="row-hover block w-full px-3.5 py-2 text-left">
                  <span className="block truncate text-sm text-ink">{c.message.split("\n")[0]}</span>
                  <span className="block text-xs text-muted"><span className="font-mono">{c.sha.slice(0, 7)}</span> · {c.login ?? c.author} · {timeAgo(c.date)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ issues */

type Issue = {
  number: number; title: string; state: string; user: GhUser; comments: number; labels: { name: string; color: string }[];
  assignees: GhUser[]; milestone: string | null; created_at: string; updated_at: string; html_url: string; body: string;
};
type Comment = { id: number; user: GhUser; body: string; created_at: string };

function Labels({ labels }: { labels: { name: string; color: string }[] }) {
  return <>{labels.map((l) => <span key={l.name} className="rounded-full border px-1.5 py-px text-2xs" style={{ borderColor: `#${l.color}88`, color: "rgb(var(--ink))" }}><span aria-hidden className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: `#${l.color}` }} />{l.name}</span>)}</>;
}

function StateFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select className="field w-28" aria-label="State" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="open">Open</option><option value="closed">Closed</option><option value="all">All</option>
    </select>
  );
}

function CommentBox({ onSubmit, label }: { onSubmit: (body: string, done: () => void) => void; label: string }) {
  const [body, setBody] = React.useState("");
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (body.trim()) onSubmit(body, () => setBody("")); }}>
      <Field label="Add a comment"><textarea className="field min-h-24" value={body} onChange={(e) => setBody(e.target.value)} maxLength={60000} /></Field>
      <Button type="submit" disabled={!body.trim()}>{label}</Button>
    </form>
  );
}

export function IssuesTab({ base, conn, ask }: Props) {
  const [n, setN] = useQueryParam("n");
  const [state, setState] = React.useState("open");
  const [page, setPage] = React.useState(1);
  const [creating, setCreating] = React.useState(false);
  const { data, error, mutate } = useSWR<Paged<Issue>>(!n ? `${base}/issues?state=${state}&page=${page}` : null);
  if (n) return <IssueDetail base={base} conn={conn} ask={ask} number={Number(n)} onBack={() => setN(null)} />;
  return (
    <div className="space-y-3">
      <Notice tone="blue">These are issues on GitHub. The project&apos;s own Issues tab shows DevFactory&apos;s internal tasks, which are separate.</Notice>
      <Card title="GitHub issues" actions={<><StateFilter value={state} onChange={(v) => { setState(v); setPage(1); }} /><Button size="sm" variant="primary" onClick={() => setCreating((c) => !c)}>{creating ? "Close" : "New issue"}</Button></>}>
        {creating && <NewIssue base={base} conn={conn} ask={ask} onCreated={(num) => { setCreating(false); void mutate(); setN(String(num)); }} />}
        {error ? <div className="p-3"><GhError error={error} /></div> : !data ? <Loading label="Asking GitHub" /> : !data.items.length ? <Empty title={`No ${state === "all" ? "" : state} issues`} /> : (
          <ul className="density-rows divide-y divide-line/60">
            {data.items.map((i) => (
              <li key={i.number}>
                <button onClick={() => setN(String(i.number))} className="row-hover flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-left">
                  <StateBadge state={i.state} />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{i.title}</span>
                  <Labels labels={i.labels} />
                  <span className="w-full text-xs text-muted">#{i.number} · opened {timeAgo(i.created_at)} by {i.user?.login ?? "ghost"} · {i.comments} comments{i.milestone ? ` · ${i.milestone}` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {data && <Pager page={data.page} hasNext={data.has_next} onPage={setPage} />}
      </Card>
    </div>
  );
}

function NewIssue({ base, conn, ask, onCreated }: Props & { onCreated: (n: number) => void }) {
  const { data: meta } = useSWR<{ labels: { name: string }[]; assignees: GhUser[]; milestones: { number: number; title: string }[] }>(`${base}/issues/meta`);
  const [form, setForm] = React.useState({ title: "", body: "", labels: [] as string[], milestone: "" });
  return (
    <form className="space-y-3 border-b border-line bg-canvas/40 px-3.5 py-3" onSubmit={(e) => {
      e.preventDefault();
      ask({
        title: "Create an issue on GitHub", label: "Create issue",
        target: [["Repository", conn.full_name], ["Title", form.title], ["Labels", form.labels.join(", ") || "none"], ["Body", `${form.body.length} characters`]],
        effect: `The issue is created under your GitHub account in ${conn.full_name}. ${conn.private ? "" : "The repository is public, so anyone can read it. "}People watching the repository are notified.`,
        run: async () => {
          const r = await api.post<{ number: number }>(`${base}/issues`, { title: form.title, body: form.body, labels: form.labels,
            milestone: form.milestone ? Number(form.milestone) : null, confirm: `create issue in ${conn.full_name}` });
          onCreated(r.number);
        },
      });
    }}>
      <Field label="Title"><input className="field" required maxLength={256} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} /></Field>
      <Field label="Description (Markdown)"><textarea className="field min-h-28" value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} /></Field>
      {!!meta?.labels.length && (
        <fieldset><legend className="label">Labels</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">{meta.labels.map((l) => (
            <label key={l.name} className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={form.labels.includes(l.name)}
              onChange={() => setForm((f) => ({ ...f, labels: f.labels.includes(l.name) ? f.labels.filter((x) => x !== l.name) : [...f.labels, l.name] }))} />{l.name}</label>))}
          </div>
        </fieldset>
      )}
      {!!meta?.milestones.length && (
        <Field label="Milestone"><select className="field w-64" value={form.milestone} onChange={(e) => setForm((f) => ({ ...f, milestone: e.target.value }))}>
          <option value="">None</option>{meta.milestones.map((m) => <option key={m.number} value={m.number}>{m.title}</option>)}</select></Field>
      )}
      <Button type="submit" variant="primary" disabled={!form.title.trim()}>Review and create…</Button>
    </form>
  );
}

function Conversation({ body, user, at, comments }: { body: string; user: GhUser; at: string; comments: Comment[] }) {
  const entries = [{ id: 0, user, body, created_at: at }, ...comments];
  return (
    <ul className="space-y-3">
      {entries.map((c) => (
        <li key={c.id} className="rounded-lg border border-line bg-surface">
          <p className="border-b border-line px-3.5 py-2 text-xs text-muted"><Who user={c.user} /> · {dateTime(c.created_at)}</p>
          <div className="px-3.5 py-2.5">{c.body.trim() ? <Markdown>{c.body}</Markdown> : <p className="text-sm text-faint">No description.</p>}</div>
        </li>
      ))}
    </ul>
  );
}

function IssueDetail({ base, conn, ask, number, onBack }: Props & { number: number; onBack: () => void }) {
  const { data, error, mutate } = useSWR<Issue & { comment_list: Comment[]; more_comments: boolean }>(`${base}/issues/${number}`);
  const { mutate: global } = useSWRConfig();
  const ref = `${conn.full_name}#${number}`;
  if (error) return <><Back onClick={onBack}>All issues</Back><GhError error={error} /></>;
  if (!data) return <Loading label="Asking GitHub" />;
  const closing = data.state === "open";
  return (
    <div>
      <Back onClick={onBack}>All issues</Back>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="font-display text-lg font-semibold text-ink">{data.title} <span className="font-normal text-faint">#{data.number}</span></h3>
        <StateBadge state={data.state} /><Labels labels={data.labels} />
        <ExternalLink href={data.html_url} className="ml-auto text-xs">View on GitHub</ExternalLink>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_240px]">
        <div className="space-y-4">
          <Conversation body={data.body} user={data.user} at={data.created_at} comments={data.comment_list} />
          {data.more_comments && <p className="text-xs text-muted">Older comments are on GitHub.</p>}
          <CommentBox label="Review and comment…" onSubmit={(body, done) => ask({
            title: "Post a comment", label: "Post comment", target: [["Issue", ref], ["Comment", `${body.length} characters`]],
            effect: "The comment is posted under your GitHub account and participants are notified.",
            run: async () => { await api.post(`${base}/issues/${number}/comments`, { body, confirm: `comment on ${ref}` }); done(); await mutate(); },
          })} />
        </div>
        <aside className="space-y-3 text-sm">
          <div><p className="label">Assignees</p>{data.assignees.length ? data.assignees.map((a) => <p key={a?.login}><Who user={a} /></p>) : <p className="text-faint">No one</p>}</div>
          <div><p className="label">Milestone</p><p className={data.milestone ? "" : "text-faint"}>{data.milestone ?? "None"}</p></div>
          <Button variant={closing ? "danger" : "secondary"} onClick={() => ask({
            title: closing ? "Close this issue" : "Reopen this issue", label: closing ? "Close issue" : "Reopen issue", danger: closing,
            target: [["Issue", ref], ["Title", data.title]],
            effect: closing ? "The issue is marked closed as completed on GitHub. It can be reopened later." : "The issue is opened again on GitHub.",
            run: async () => {
              await api.patch(`${base}/issues/${number}`, { state: closing ? "closed" : "open", reason: closing ? "completed" : null, confirm: `${closing ? "close" : "reopen"} ${ref}` });
              await mutate(); void global((k) => typeof k === "string" && k.startsWith(`${base}/issues?`));
            },
          })}>{closing ? "Close issue…" : "Reopen issue…"}</Button>
        </aside>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- pull requests */

type Pull = {
  number: number; title: string; state: string; draft: boolean; merged: boolean; user: GhUser; head: string; head_sha: string; base: string;
  created_at: string; html_url: string; body: string; mergeable: boolean | null; mergeable_state: string | null;
  commits: number; additions: number; deletions: number; changed_files: number;
};
type PullDetail = Pull & {
  fetched_at: string; commit_list: Commit[]; files: FileChange[]; more_files: boolean; combined_status: string | null;
  reviews: { user: GhUser; state: string; body: string; submitted_at: string }[];
  checks: { name: string; status: string; conclusion: string | null; html_url: string }[];
};
const prState = (p: Pull) => (p.merged ? "merged" : p.draft && p.state === "open" ? "draft" : p.state);

export function PullsTab({ base, conn, ask }: Props) {
  const [n, setN] = useQueryParam("n");
  const [state, setState] = React.useState("open");
  const [page, setPage] = React.useState(1);
  const [creating, setCreating] = React.useState(false);
  const { data, error, mutate } = useSWR<Paged<Pull>>(!n ? `${base}/pulls?state=${state}&page=${page}` : null);
  if (n) return <PullDetailView base={base} conn={conn} ask={ask} number={Number(n)} onBack={() => setN(null)} />;
  return (
    <div className="space-y-3">
      <Notice tone="blue">These are pull requests on GitHub. The project&apos;s own Pull requests tab shows the Tech Lead&apos;s reviews of agent branches inside DevFactory.</Notice>
      <Card title="GitHub pull requests" actions={<><StateFilter value={state} onChange={(v) => { setState(v); setPage(1); }} /><Button size="sm" variant="primary" onClick={() => setCreating((c) => !c)}>{creating ? "Close" : "New pull request"}</Button></>}>
        {creating && <NewPull base={base} conn={conn} ask={ask} onCreated={(num) => { setCreating(false); void mutate(); setN(String(num)); }} />}
        {error ? <div className="p-3"><GhError error={error} /></div> : !data ? <Loading label="Asking GitHub" /> : !data.items.length ? <Empty title={`No ${state === "all" ? "" : state} pull requests`} /> : (
          <ul className="density-rows divide-y divide-line/60">
            {data.items.map((p) => (
              <li key={p.number}>
                <button onClick={() => setN(String(p.number))} className="row-hover flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-left">
                  <StateBadge state={prState(p)} />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{p.title}</span>
                  <span className="w-full text-xs text-muted">#{p.number} · <span className="font-mono">{p.head} → {p.base}</span> · opened {timeAgo(p.created_at)} by {p.user?.login ?? "ghost"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {data && <Pager page={data.page} hasNext={data.has_next} onPage={setPage} />}
      </Card>
    </div>
  );
}

function NewPull({ base, conn, ask, onCreated }: Props & { onCreated: (n: number) => void }) {
  const { data: branches } = useSWR<Paged<{ name: string }>>(`${base}/branches`);
  const [form, setForm] = React.useState({ title: "", body: "", head: "", base: conn.default_branch ?? "", draft: false });
  const names = branches?.items.map((b) => b.name) ?? [];
  const ok = form.title.trim() && form.head && form.base && form.head !== form.base;
  return (
    <form className="space-y-3 border-b border-line bg-canvas/40 px-3.5 py-3" onSubmit={(e) => {
      e.preventDefault();
      if (!ok) return;
      ask({
        title: "Open a pull request", label: "Open pull request",
        target: [["Repository", conn.full_name], ["From", form.head], ["Into", form.base], ["Title", form.title], ["Draft", form.draft ? "yes" : "no"]],
        effect: "A pull request is opened on GitHub under your account and people watching the repository are notified. Nothing is merged.",
        run: async () => {
          const r = await api.post<{ number: number }>(`${base}/pulls`, { ...form, confirm: `open pull request ${conn.full_name} ${form.head} -> ${form.base}` });
          onCreated(r.number);
        },
      });
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From branch"><select className="field font-mono text-xs" required value={form.head} onChange={(e) => setForm((f) => ({ ...f, head: e.target.value }))}>
          <option value="">Choose a branch</option>{names.filter((b) => b !== form.base).map((b) => <option key={b}>{b}</option>)}</select></Field>
        <Field label="Into branch"><select className="field font-mono text-xs" required value={form.base} onChange={(e) => setForm((f) => ({ ...f, base: e.target.value }))}>
          {names.map((b) => <option key={b}>{b}</option>)}</select></Field>
      </div>
      <Field label="Title"><input className="field" required maxLength={256} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} /></Field>
      <Field label="Description (Markdown)"><textarea className="field min-h-24" value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.draft} onChange={(e) => setForm((f) => ({ ...f, draft: e.target.checked }))} /> Open as a draft</label>
      <Button type="submit" variant="primary" disabled={!ok}>Review and open…</Button>
    </form>
  );
}

function PullDetailView({ base, conn, ask, number, onBack }: Props & { number: number; onBack: () => void }) {
  const { data, error, mutate } = useSWR<PullDetail>(`${base}/pulls/${number}`);
  const [method, setMethod] = React.useState("merge");
  const [review, setReview] = React.useState({ event: "COMMENT", body: "" });
  const ref = `${conn.full_name}#${number}`;
  if (error) return <><Back onClick={onBack}>All pull requests</Back><GhError error={error} /></>;
  if (!data) return <Loading label="Asking GitHub" />;
  const open = data.state === "open" && !data.merged;
  const verb = review.event === "APPROVE" ? "approve" : review.event === "REQUEST_CHANGES" ? "request changes" : "comment";
  return (
    <div>
      <Back onClick={onBack}>All pull requests</Back>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="font-display text-lg font-semibold text-ink">{data.title} <span className="font-normal text-faint">#{data.number}</span></h3>
        <StateBadge state={prState(data)} />
        <span className="font-mono text-xs text-muted">{data.head} → {data.base}</span>
        <span className="ml-auto flex items-center gap-3"><Freshness at={data.fetched_at} onRefresh={() => void mutate()} /><ExternalLink href={data.html_url} className="text-xs">View on GitHub</ExternalLink></span>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4">
          <div className="rounded-lg border border-line bg-surface px-3.5 py-2.5">{data.body.trim() ? <Markdown>{data.body}</Markdown> : <p className="text-sm text-faint">No description.</p>}</div>
          <Card title={`Commits (${data.commit_list.length})`}>
            <ul className="divide-y divide-line/60">{data.commit_list.map((c) => <li key={c.sha} className="flex gap-2 px-3.5 py-1.5 text-sm"><span className="font-mono text-xs text-faint">{c.sha.slice(0, 7)}</span><span className="min-w-0 flex-1 truncate">{c.message.split("\n")[0]}</span></li>)}</ul>
          </Card>
          <div>
            <p className="label">Files changed ({data.changed_files}) <span className="font-mono text-mint">+{data.additions}</span> <span className="font-mono text-rose">−{data.deletions}</span></p>
            <Files files={data.files} />
            {data.more_files && <p className="mt-2 text-xs text-muted">Only the first 50 files are shown. The rest are on GitHub.</p>}
          </div>
        </div>
        <aside className="space-y-4">
          <Card title="Checks">
            {!data.checks.length && !data.combined_status ? <p className="px-3.5 py-3 text-sm text-muted">No checks reported for <span className="font-mono text-xs">{data.head_sha.slice(0, 7)}</span>.</p> : (
              <ul className="divide-y divide-line/60">
                {data.checks.map((c) => <li key={c.name} className="flex items-center gap-2 px-3.5 py-2 text-sm"><span className="min-w-0 flex-1 truncate">{c.name}</span><StateBadge state={runState(c)} /></li>)}
                {data.combined_status && data.combined_status !== "pending" && <li className="flex items-center gap-2 px-3.5 py-2 text-sm"><span className="flex-1 text-muted">Commit status</span><StateBadge state={data.combined_status} /></li>}
              </ul>
            )}
          </Card>
          <Card title="Reviews">
            {!data.reviews.length ? <p className="px-3.5 py-3 text-sm text-muted">No reviews yet.</p> : (
              <ul className="divide-y divide-line/60">{data.reviews.map((r, i) => <li key={i} className="px-3.5 py-2 text-sm"><span className="flex items-center gap-2"><Who user={r.user} /><StateBadge state={r.state} /></span>{r.body && <span className="mt-1 block text-xs text-muted">{r.body}</span>}</li>)}</ul>
            )}
          </Card>
          {open && (
            <Card title="Submit a review">
              <form className="space-y-2 px-3.5 py-3" onSubmit={(e) => {
                e.preventDefault();
                ask({
                  title: "Submit this review", label: "Submit review", target: [["Pull request", ref], ["Verdict", verb], ["Reviewed commit", data.head_sha.slice(0, 12)]],
                  effect: `Your review (${verb}) is posted under your GitHub account and the author is notified.`,
                  run: async () => { await api.post(`${base}/pulls/${number}/reviews`, { ...review, confirm: `${verb} ${ref}` }); setReview({ event: "COMMENT", body: "" }); await mutate(); },
                });
              }}>
                <select className="field" aria-label="Verdict" value={review.event} onChange={(e) => setReview((r) => ({ ...r, event: e.target.value }))}>
                  <option value="COMMENT">Comment</option><option value="APPROVE">Approve</option><option value="REQUEST_CHANGES">Request changes</option>
                </select>
                <textarea className="field min-h-20" aria-label="Review text" placeholder={review.event === "APPROVE" ? "Optional" : "Required"} value={review.body} onChange={(e) => setReview((r) => ({ ...r, body: e.target.value }))} />
                <Button type="submit" disabled={review.event !== "APPROVE" && !review.body.trim()}>Review and submit…</Button>
              </form>
            </Card>
          )}
          {open && (
            <Card title="Merge">
              <div className="space-y-2 px-3.5 py-3">
                <p className="text-sm text-muted">GitHub reports: <span className="font-semibold text-ink">{data.mergeable == null ? "still computing mergeability" : data.mergeable ? `mergeable (${data.mergeable_state})` : `not mergeable (${data.mergeable_state})`}</span>.</p>
                <select className="field" aria-label="Merge method" value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="merge">Merge commit</option><option value="squash">Squash and merge</option><option value="rebase">Rebase and merge</option>
                </select>
                <Button variant="danger" disabled={data.draft || data.mergeable === false} onClick={() => ask({
                  title: "Merge this pull request", label: `${method[0].toUpperCase()}${method.slice(1)} pull request`, danger: true,
                  target: [["Pull request", ref], ["Into", `${conn.full_name}:${data.base}`], ["Method", method], ["Head commit", data.head_sha.slice(0, 12)]],
                  effect: `The changes are merged into ${data.base} on GitHub. This cannot be undone from here. If the branch has changed since you loaded this page, GitHub will refuse and you can review again.`,
                  run: async () => { await api.put(`${base}/pulls/${number}/merge`, { method, sha: data.head_sha, confirm: `${method} ${ref}` }); await mutate(); },
                })}>Merge…</Button>
                {data.draft && <p className="text-xs text-muted">Draft pull requests cannot be merged.</p>}
              </div>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- actions */

type Run = {
  id: number; name: string | null; title: string | null; status: string | null; conclusion: string | null; event: string | null;
  branch: string | null; sha: string | null; run_number: number; attempt: number; actor: GhUser; created_at: string; updated_at: string; html_url: string;
};
type Job = { id: number; name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null; html_url: string;
  steps: { name: string; status: string; conclusion: string | null; number: number }[] };
type Workflow = { id: number; name: string; path: string; state: string; html_url: string };

export function ActionsTab({ base, conn, ask }: Props) {
  const [runId, setRunId] = useQueryParam("run");
  const [page, setPage] = React.useState(1);
  const { data: wf, error: wErr } = useSWR<Paged<Workflow>>(!runId ? `${base}/actions/workflows` : null);
  const { data, error, mutate } = useSWR<Paged<Run>>(!runId ? `${base}/actions/runs?page=${page}` : null, { refreshInterval: 30_000 });
  const [ref, setRef] = React.useState(conn.default_branch ?? "");
  if (runId) return <RunDetail base={base} conn={conn} ask={ask} id={Number(runId)} onBack={() => setRunId(null)} />;
  return (
    <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
      <Card title="Workflows">
        {wErr ? <div className="p-3"><GhError error={wErr} /></div> : !wf ? <Loading /> : !wf.items.length ? <Empty title="No workflows">This repository has no GitHub Actions workflow files.</Empty> : (
          <>
            <div className="border-b border-line px-3.5 py-2.5"><Field label="Branch or tag for manual runs"><input className="field font-mono text-xs" value={ref} onChange={(e) => setRef(e.target.value)} /></Field></div>
            <ul className="divide-y divide-line/60">
              {wf.items.map((w) => (
                <li key={w.id} className="flex items-center gap-2 px-3.5 py-2.5">
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{w.name}</p><p className="truncate font-mono text-2xs text-muted">{w.path}{w.state !== "active" ? ` · ${w.state}` : ""}</p></div>
                  <Button size="sm" disabled={!ref.trim() || w.state !== "active"} onClick={() => ask({
                    title: "Run this workflow", label: "Run workflow", target: [["Repository", conn.full_name], ["Workflow", `${w.name} (${w.path})`], ["On", ref]],
                    effect: "GitHub starts a new run of this workflow on that ref. It uses the repository's Actions minutes and does whatever the workflow does, which can include deploying. It only works if the workflow allows manual runs (workflow_dispatch).",
                    run: async () => { await api.post(`${base}/actions/workflows/${w.id}/dispatch`, { ref: ref.trim(), confirm: `run workflow ${w.id} on ${conn.full_name}@${ref.trim()}` }); setTimeout(() => void mutate(), 3000); },
                  })}>Run…</Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
      <Card title="Recent runs" actions={<Freshness at={data?.fetched_at} onRefresh={() => void mutate()} />}>
        {error ? <div className="p-3"><GhError error={error} /></div> : !data ? <Loading label="Asking GitHub" /> : !data.items.length ? <Empty title="No runs yet" /> : (
          <ul className="density-rows divide-y divide-line/60">
            {data.items.map((r) => (
              <li key={r.id}>
                <button onClick={() => setRunId(String(r.id))} className="row-hover flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-left">
                  <StateBadge state={runState(r)} />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{r.title ?? r.name}</span>
                  <span className="w-full text-xs text-muted">{r.name} #{r.run_number} · <span className="font-mono">{r.branch}</span> · <span className="font-mono">{r.sha?.slice(0, 7)}</span> · {r.event} · {timeAgo(r.created_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {data && <Pager page={data.page} hasNext={data.has_next} onPage={setPage} />}
      </Card>
    </div>
  );
}

function RunDetail({ base, conn, ask, id, onBack }: Props & { id: number; onBack: () => void }) {
  const { data, error, mutate } = useSWR<Run & { jobs: Job[]; fetched_at: string }>(`${base}/actions/runs/${id}`, { refreshInterval: 15_000 });
  const [logJob, setLogJob] = React.useState<number | null>(null);
  const { data: logs, error: logErr } = useSWR<{ available: boolean; text: string; truncated: boolean }>(logJob ? `${base}/actions/jobs/${logJob}/logs` : null, { revalidateOnFocus: false });
  if (error) return <><Back onClick={onBack}>All runs</Back><GhError error={error} /></>;
  if (!data) return <Loading label="Asking GitHub" />;
  const done = data.status === "completed";
  const target: [string, React.ReactNode][] = [["Repository", conn.full_name], ["Run", `${data.name} #${data.run_number} (id ${data.id})`], ["Branch", data.branch ?? "?"], ["Commit", data.sha?.slice(0, 12) ?? "?"]];
  const rerun = (failed_only: boolean) => ask({
    title: failed_only ? "Re-run the failed jobs" : "Re-run every job", label: failed_only ? "Re-run failed jobs" : "Re-run all jobs", target,
    effect: "GitHub runs the jobs again on the same commit. This uses Actions minutes and repeats whatever the workflow does, including any deployment step.",
    run: async () => { await api.post(`${base}/actions/runs/${id}/rerun`, { failed_only, confirm: `rerun ${conn.full_name} run ${id}` }); setTimeout(() => void mutate(), 3000); },
  });
  return (
    <div>
      <Back onClick={onBack}>All runs</Back>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="font-display text-lg font-semibold text-ink">{data.title ?? data.name}</h3>
        <StateBadge state={runState(data)} />
        <span className="ml-auto flex items-center gap-3"><Freshness at={data.fetched_at} onRefresh={() => void mutate()} /><ExternalLink href={data.html_url} className="text-xs">View on GitHub</ExternalLink></span>
      </div>
      <dl className="mb-4 grid max-w-2xl grid-cols-[130px_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted">Workflow</dt><dd>{data.name} #{data.run_number}{data.attempt > 1 ? ` (attempt ${data.attempt})` : ""}</dd>
        <dt className="text-muted">Triggered by</dt><dd>{data.event} · <Who user={data.actor} /></dd>
        <dt className="text-muted">Branch / commit</dt><dd className="font-mono text-xs leading-5">{data.branch} · {data.sha?.slice(0, 12)}</dd>
        <dt className="text-muted">Started</dt><dd>{dateTime(data.created_at)} · last update {timeAgo(data.updated_at)}</dd>
      </dl>
      <div className="mb-4 flex flex-wrap gap-2">
        {done && <Button onClick={() => rerun(false)}>Re-run all jobs…</Button>}
        {done && data.conclusion === "failure" && <Button onClick={() => rerun(true)}>Re-run failed jobs…</Button>}
        {!done && <Button variant="danger" onClick={() => ask({
          title: "Cancel this run", label: "Cancel run", danger: true, target,
          effect: "GitHub stops the run. Jobs in progress are interrupted, which can leave a deployment half-finished.",
          run: async () => { await api.post(`${base}/actions/runs/${id}/cancel`, { confirm: `cancel ${conn.full_name} run ${id}` }); setTimeout(() => void mutate(), 2000); },
        })}>Cancel run…</Button>}
      </div>
      <div className="space-y-3">
        {data.jobs.map((j) => (
          <Card key={j.id} title={<span className="flex items-center gap-2">{j.name} <StateBadge state={runState(j)} /></span>}
            actions={<><Button size="sm" onClick={() => setLogJob(logJob === j.id ? null : j.id)}>{logJob === j.id ? "Hide log" : "Show log"}</Button><ExternalLink href={j.html_url} className="text-xs">GitHub</ExternalLink></>}>
            <ul className="divide-y divide-line/60">
              {j.steps.map((s) => <li key={s.number} className="flex items-center gap-2 px-3.5 py-1.5 text-sm"><span className="w-5 font-mono text-2xs text-faint">{s.number}</span><span className="min-w-0 flex-1 truncate">{s.name}</span><StateBadge state={runState(s)} /></li>)}
            </ul>
            {logJob === j.id && (
              <div className="border-t border-line p-3">
                {logErr ? <GhError error={logErr} /> : !logs ? <Loading label="Fetching the log" /> : !logs.available ? <p className="text-sm text-muted">GitHub has no log for this job (it has not finished, or the log has expired).</p> : (
                  <>{logs.truncated && <p className="mb-2 text-xs text-muted">Showing the end of the log. The full log is on GitHub.</p>}<Pre className="max-h-[60vh] whitespace-pre">{logs.text}</Pre></>
                )}
              </div>
            )}
          </Card>
        ))}
        {!data.jobs.length && <Empty title="No jobs reported yet" />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- pages */

type PagesData = {
  enabled: boolean; fetched_at: string;
  site: { status: string | null; url: string; cname: string | null; https_enforced: boolean; build_type: string | null; source: { branch: string; path: string } | null; https_certificate: string | null } | null;
  builds: { status: string; commit: string; created_at: string; duration: number; error: string | null; pusher: GhUser }[];
  deployments: { id: number; sha: string; ref: string; created_at: string; creator: GhUser }[];
};

const PAGES_WORKFLOW = ".github/workflows/devfactory-pages.yml";

export function PagesTab({ base, conn, ask }: Props) {
  const { data, error, mutate } = useSWR<PagesData>(`${base}/pages`);
  const [branch, setBranch] = React.useState(conn.default_branch ?? "");
  const [path, setPath] = React.useState("/");
  const [mode, setMode] = React.useState<"workflow" | "legacy">("workflow");
  const [cname, setCname] = React.useState<string | null>(null);
  if (error) return <GhError error={error} />;
  if (!data) return <Loading label="Asking GitHub" />;
  const admin = !!conn.permissions.admin;
  if (!data.enabled || !data.site) {
    return (
      <Card title="GitHub Pages">
        <div className="space-y-3 px-3.5 py-3">
          <p className="text-sm text-muted">Pages is not enabled for <span className="font-mono text-ink">{conn.full_name}</span>. Enabling it publishes the project as a website{conn.private ? " (on most plans the site is public even though the repository is private)" : ""}.</p>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Source"><select className="field w-64" value={mode} onChange={(e) => setMode(e.target.value as "workflow" | "legacy")}>
              <option value="workflow">GitHub Actions (builds the app)</option><option value="legacy">A branch, served as-is</option></select></Field>
            {mode === "legacy" && <>
              <Field label="Branch"><input className="field w-56 font-mono text-xs" value={branch} onChange={(e) => setBranch(e.target.value)} /></Field>
              <Field label="Folder"><select className="field w-28" value={path} onChange={(e) => setPath(e.target.value)}><option value="/">/ (root)</option><option value="/docs">/docs</option></select></Field>
            </>}
            <Button variant="primary" disabled={!admin || (mode === "legacy" && !branch.trim())} onClick={() => ask(mode === "workflow" ? {
              title: "Enable GitHub Pages", label: "Enable Pages", target: [["Repository", conn.full_name], ["Publish from", "GitHub Actions workflow"]],
              effect: `GitHub publishes whatever the repository's Pages workflow deploys. DevFactory writes that workflow (${PAGES_WORKFLOW}) for apps that run in the browser; it builds and deploys on every push to the default branch.`,
              run: async () => { await api.post(`${base}/pages`, { build_type: "workflow", confirm: `enable pages for ${conn.full_name} from github actions` }); await mutate(); },
            } : {
              title: "Enable GitHub Pages", label: "Enable Pages", target: [["Repository", conn.full_name], ["Publish from", `${branch}:${path}`]],
              effect: "GitHub serves the files on that branch exactly as they are, on every push to it. Apps that need a build step (Vite, React, TypeScript) show a blank page this way; use GitHub Actions for those.",
              run: async () => { await api.post(`${base}/pages`, { build_type: "legacy", branch: branch.trim(), path, confirm: `enable pages for ${conn.full_name} from ${branch.trim()}:${path}` }); await mutate(); },
            })}>Review and enable…</Button>
          </div>
          {!admin && <p className="text-xs text-amber">Changing Pages needs admin access to the repository.</p>}
        </div>
      </Card>
    );
  }
  const site = data.site;
  const domain = cname ?? site.cname ?? "";
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="GitHub Pages" actions={<Freshness at={data.fetched_at} onRefresh={() => void mutate()} />}>
        <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-4 gap-y-2.5 px-3.5 py-3 text-sm">
          <dt className="text-muted">Status</dt><dd><StateBadge state={site.status ?? "unknown"} /></dd>
          <dt className="text-muted">Address</dt><dd><ExternalLink href={site.url} className="break-all font-mono text-xs">{site.url}</ExternalLink></dd>
          <dt className="text-muted">Source</dt><dd className="font-mono text-xs leading-5">{site.build_type === "workflow" ? "GitHub Actions workflow" : site.source ? `${site.source.branch}:${site.source.path}` : "?"}</dd>
          <dt className="text-muted">Custom domain</dt><dd>{site.cname ?? <span className="text-faint">None</span>}</dd>
          <dt className="text-muted">HTTPS</dt><dd>{site.https_enforced ? "Enforced" : "Not enforced"}{site.https_certificate ? ` · certificate ${site.https_certificate}` : ""}</dd>
        </dl>
        <div className="space-y-3 border-t border-line px-3.5 py-3">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Custom domain"><input className="field w-64 font-mono text-xs" placeholder="docs.example.com" value={domain} onChange={(e) => setCname(e.target.value)} /></Field>
            <Button disabled={!admin || domain.trim().toLowerCase() === (site.cname ?? "")} onClick={() => {
              const next = domain.trim().toLowerCase();
              ask({
                title: next ? "Change the custom domain" : "Remove the custom domain", label: next ? "Change domain" : "Remove domain", danger: true,
                target: [["Repository", conn.full_name], ["Domain now", site.cname ?? "none"], ["Domain after", next || "none"]],
                effect: "The site moves to the new address. Until DNS for that domain points at GitHub Pages, visitors may see errors, and the old address stops being the canonical one.",
                run: async () => { await api.put(`${base}/pages`, { cname: next, confirm: `update pages for ${conn.full_name}: domain=${next || "none"}` }); setCname(null); await mutate(); },
              });
            }}>Change…</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!admin} onClick={() => ask({
              title: site.https_enforced ? "Stop enforcing HTTPS" : "Enforce HTTPS", label: site.https_enforced ? "Stop enforcing" : "Enforce HTTPS", danger: site.https_enforced,
              target: [["Repository", conn.full_name], ["HTTPS", site.https_enforced ? "enforced → not enforced" : "not enforced → enforced"]],
              effect: site.https_enforced ? "Visitors will be able to load the site over unencrypted HTTP." : "Visitors using HTTP are redirected to HTTPS.",
              run: async () => { await api.put(`${base}/pages`, { https_enforced: !site.https_enforced, confirm: `update pages for ${conn.full_name}: https=${site.https_enforced ? "off" : "on"}` }); await mutate(); },
            })}>{site.https_enforced ? "Stop enforcing HTTPS…" : "Enforce HTTPS…"}</Button>
            {site.build_type !== "workflow" && <Button disabled={!admin} onClick={() => ask({
              title: "Publish with GitHub Actions", label: "Switch source",
              target: [["Repository", conn.full_name], ["Source now", site.source ? `${site.source.branch}:${site.source.path}` : "a branch"], ["Source after", "GitHub Actions workflow"]],
              effect: `GitHub stops serving the branch as-is and publishes what the Pages workflow builds instead. The live site stays as it is until that workflow (${PAGES_WORKFLOW}, which DevFactory writes for apps that run in the browser) runs on the default branch.`,
              run: async () => { await api.put(`${base}/pages`, { build_type: "workflow", confirm: `update pages for ${conn.full_name}: build=workflow` }); await mutate(); },
            })}>Build with GitHub Actions…</Button>}
            {site.build_type !== "workflow" && <Button disabled={!admin} onClick={() => ask({
              title: "Deploy the site now", label: "Deploy", target: [["Repository", conn.full_name], ["Site", site.url], ["From", site.source ? `${site.source.branch}:${site.source.path}` : "the configured source"]],
              effect: "GitHub rebuilds the site from the latest commit on the source branch and replaces what is live.",
              run: async () => { await api.post(`${base}/pages/builds`, { confirm: `deploy pages for ${conn.full_name}` }); setTimeout(() => void mutate(), 3000); },
            })}>Deploy now…</Button>}
            {site.build_type === "workflow" && <Button disabled={!admin} onClick={() => ask({
              title: "Deploy the site now", label: "Deploy", target: [["Repository", conn.full_name], ["Site", site.url], ["Runs", `${PAGES_WORKFLOW} on ${conn.default_branch ?? "the default branch"}`]],
              effect: "GitHub Actions builds the site from the latest commit on the default branch and replaces what is live. Progress shows under Actions.",
              run: async () => { await api.post(`${base}/pages/builds`, { confirm: `deploy pages for ${conn.full_name}` }); setTimeout(() => void mutate(), 3000); },
            })}>Deploy now…</Button>}
          </div>
          {!admin && <p className="text-xs text-amber">Changing Pages needs admin access to the repository.</p>}
        </div>
      </Card>
      <div className="space-y-4">
        <Card title="Builds">
          {!data.builds.length ? <p className="px-3.5 py-3 text-sm text-muted">No builds recorded{site.build_type === "workflow" ? " (this site is deployed by a workflow; see Actions)" : ""}.</p> : (
            <ul className="divide-y divide-line/60">{data.builds.map((b, i) => (
              <li key={i} className="px-3.5 py-2 text-sm"><span className="flex items-center gap-2"><StateBadge state={b.status} /><span className="font-mono text-xs">{b.commit?.slice(0, 7)}</span><span className="ml-auto text-xs text-muted">{dateTime(b.created_at)}</span></span>
                {b.error && <span className="mt-1 block text-xs text-rose">{b.error}</span>}</li>))}</ul>
          )}
        </Card>
        <Card title="Deployments">
          {!data.deployments.length ? <p className="px-3.5 py-3 text-sm text-muted">No deployments recorded.</p> : (
            <ul className="divide-y divide-line/60">{data.deployments.map((d) => <li key={d.id} className="flex items-center gap-2 px-3.5 py-2 text-sm"><span className="font-mono text-xs">{d.sha?.slice(0, 7)}</span><span className="font-mono text-xs text-muted">{d.ref}</span><Who user={d.creator} /><span className="ml-auto text-xs text-muted">{dateTime(d.created_at)}</span></li>)}</ul>
          )}
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- projects */

export function ProjectsTab({ base }: { base: string }) {
  const { data, error } = useSWR<{ items: { number: number; title: string; url: string; closed: boolean; description: string | null; updated_at: string; items: number }[] }>(`${base}/projects`);
  return (
    <div className="space-y-3">
      <Notice tone="blue">GitHub Projects are planning boards on github.com. They are not DevFactory&apos;s task board (the Issues tab of this project), and DevFactory only reads them.</Notice>
      {error ? <GhError error={error} /> : !data ? <Loading label="Asking GitHub" /> : !data.items.length ? <Empty title="No GitHub Projects are linked to this repository">Link a project to the repository on GitHub and it appears here.</Empty> : (
        <Card title="GitHub Projects">
          <ul className="divide-y divide-line/60">
            {data.items.map((p) => (
              <li key={p.number} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5">
                <StateBadge state={p.closed ? "closed" : "open"} />
                <ExternalLink href={p.url} className="text-sm font-semibold">{p.title}</ExternalLink>
                <span className="text-xs text-muted">#{p.number} · {p.items} items · updated {timeAgo(p.updated_at)}</span>
                {p.description && <span className="w-full text-xs text-muted">{p.description}</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
