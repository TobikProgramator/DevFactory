"use client";

import { ArrowLeft, FileCode2, Folder, GitBranch, History, SquareTerminal } from "lucide-react";
import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { roleName, timeAgo } from "@/lib/format";
import type { Commit, FileEntry } from "@/lib/types";
import { useQueryParam } from "@/lib/url";

import { FileContent, FileHistory } from "../file-views";
import { CommitView, GitPanel } from "../git-panel";
import { Markdown } from "../markdown";
import { RoleIcon } from "../role-icon";
import { Terminal } from "../terminal";
import { Empty, ErrorNote, Loading } from "../ui/primitives";

type TreeData = { entries: FileEntry[]; truncated: boolean; status: { status: string; path: string }[]; branch: string | null; initialised: boolean };
type CommitsData = { commits: Commit[]; branches: { name: string }[]; initialised: boolean };

/** The project's repository, browsed the way GitHub does: Files, Commits and a sandbox Terminal. */
export function CodeView({ projectId, projectName, slug }: { projectId: string; projectName: string; slug: string }) {
  const [sub, setSub] = useQueryParam("code");
  const [commit, setCommit] = useQueryParam("commit");
  const { data: worktrees } = useSWR<string[]>(`/projects/${projectId}/worktrees`);
  const mode = commit ? "commit" : sub === "commits" ? "commits" : sub === "terminal" ? "terminal" : "files";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Repository views">
        {([["files", "Files", FileCode2], ["commits", "Commits", History], ["terminal", "Terminal", SquareTerminal]] as const).map(([id, label, Icon]) => (
          <button key={id} role="tab" aria-selected={mode === id || (id === "files" && mode === "commit")}
            onClick={() => setSub(id === "files" ? null : id, { commit: null })}
            className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm transition-colors",
              mode === id || (id === "files" && mode === "commit") ? "bg-raised font-semibold text-ink" : "text-muted hover:bg-raised/60 hover:text-ink")}>
            <Icon className="h-4 w-4 text-faint" aria-hidden />{label}
          </button>
        ))}
      </div>
      {mode === "commit" && commit && (
        <div className="panel overflow-hidden">
          <button onClick={() => setCommit(null)} className="flex items-center gap-1.5 border-b border-line px-3.5 py-2 text-xs text-muted hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" aria-hidden />Back to files</button>
          <CommitView projectId={projectId} projectName={projectName} sha={commit} onRolledBack={() => setCommit(null)} />
        </div>
      )}
      {mode === "files" && <FileBrowser projectId={projectId} slug={slug} worktrees={worktrees ?? ["main"]} />}
      {mode === "commits" && <GitPanel projectId={projectId} projectName={projectName} />}
      {mode === "terminal" && (
        <div className="panel overflow-hidden"><div className="h-[calc(100vh-300px)] min-h-[420px]"><Terminal projectId={projectId} worktrees={worktrees ?? ["main"]} /></div></div>
      )}
    </div>
  );
}

export function FileBrowser({ projectId, slug, worktrees }: { projectId: string; slug: string; worktrees: string[] }) {
  const [refParam, setRef] = useQueryParam("ref");
  const [pathParam, setPath] = useQueryParam("path");
  const [, setCommit] = useQueryParam("commit");
  const ref = refParam && worktrees.includes(refParam) ? refParam : "main";
  const path = pathParam ?? "";
  const { data: tree, error } = useSWR<TreeData>(`/projects/${projectId}/files/tree?worktree=${ref}`);
  const { data: commits } = useSWR<CommitsData>(ref === "main" ? `/projects/${projectId}/git/commits?ref=main` : null);

  if (error) return <ErrorNote error={error} />;
  if (!tree) return <Loading />;
  if (!tree.initialised || !tree.entries.length) {
    return <div className="panel"><Empty title={tree.initialised ? "This repository is empty" : "No repository yet"}>
      {tree.initialised ? "Files appear here as soon as an agent writes and commits them." : "The project's Git repository is created when its workflow starts."}
    </Empty></div>;
  }

  const entry = tree.entries.find((e) => e.path === path);
  const isFile = entry?.type === "file";
  const dir = isFile ? path.split("/").slice(0, -1).join("/") : path;
  const prefix = dir ? `${dir}/` : "";
  const children = tree.entries
    .filter((e) => e.path.startsWith(prefix) && e.path !== dir && !e.path.slice(prefix.length).includes("/"))
    .sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === "dir" ? -1 : 1));
  const dirty = new Map(tree.status.map((s) => [s.path, s.status]));
  const readme = !isFile ? children.find((c) => /^readme(\.md)?$/i.test(c.path.slice(prefix.length))) : undefined;
  const latest = commits?.commits[0];
  const crumbs = path ? path.split("/") : [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative">
          <GitBranch className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-faint" aria-hidden />
          <select aria-label="Branch worktree" value={ref} onChange={(e) => setRef(e.target.value === "main" ? null : e.target.value, { path: null })}
            className="field h-8 w-auto pl-8 font-mono text-xs">
            {worktrees.map((w) => <option key={w} value={w}>{w}</option>)}
          </select>
        </label>
        <nav aria-label="File path" className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-sm">
          <button onClick={() => setPath(null)} className={cn("font-semibold", crumbs.length ? "text-violet hover:underline" : "text-ink")}>{slug}</button>
          {crumbs.map((c, i) => (
            <React.Fragment key={i}>
              <span className="text-faint">/</span>
              {i === crumbs.length - 1 ? <span className="font-semibold text-ink">{c}</span>
                : <button onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))} className="text-violet hover:underline">{c}</button>}
            </React.Fragment>
          ))}
        </nav>
        {commits && ref === "main" && (
          <span className="ml-auto flex items-center gap-1 text-xs text-muted"><History className="h-3.5 w-3.5" aria-hidden />{commits.commits.length} commits · {commits.branches.length} branches</span>
        )}
      </div>

      {isFile ? (
        <FilePane projectId={projectId} worktree={ref} path={path} />
      ) : (
        <div className="panel overflow-hidden">
          {latest && !path && (
            <button onClick={() => setCommit(latest.sha)} className="flex w-full items-center gap-2.5 border-b border-line bg-raised/40 px-3.5 py-2.5 text-left text-sm hover:bg-raised/70">
              <RoleIcon role={latest.agent_role} tinted className="h-4 w-4" />
              <span className="font-semibold">{latest.agent_role ? roleName(latest.agent_role) : latest.author}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{latest.subject}</span>
              <span className="font-mono text-xs text-faint">{latest.sha.slice(0, 7)}</span>
              <span className="whitespace-nowrap text-xs text-faint">{timeAgo(latest.date)}</span>
            </button>
          )}
          {ref !== "main" && tree.branch && <p className="border-b border-line bg-raised/40 px-3.5 py-2 text-xs text-muted">Working tree on branch <span className="font-mono text-ink">{tree.branch}</span></p>}
          <table className="w-full border-collapse text-sm">
            <tbody>
              {dir && (
                <tr className="border-b border-line/70">
                  <td colSpan={3} className="px-3.5 py-1.5"><button onClick={() => setPath(dir.split("/").slice(0, -1).join("/") || null)} className="font-mono text-muted hover:text-violet">..</button></td>
                </tr>
              )}
              {children.map((c) => {
                const name = c.path.slice(prefix.length);
                return (
                  <tr key={c.path} className="border-b border-line/70 last:border-0 hover:bg-raised/40">
                    <td className="w-[40%] px-3.5 py-1.5">
                      <button onClick={() => setPath(c.path)} className="flex max-w-full items-center gap-2 text-left hover:text-violet hover:underline">
                        {c.type === "dir" ? <Folder className="h-4 w-4 shrink-0 fill-blue/20 text-blue/80" aria-hidden /> : <FileCode2 className="h-4 w-4 shrink-0 text-faint" aria-hidden />}
                        <span className="truncate">{name}</span>
                        {dirty.get(c.path) && <span className="rounded bg-amber/10 px-1 font-mono text-2xs text-amber" title="Uncommitted change">{dirty.get(c.path)}</span>}
                      </button>
                    </td>
                    {ref === "main" && children.length <= 60
                      ? <LastCommitCells projectId={projectId} path={c.path} onOpen={(sha) => setCommit(sha)} />
                      : <><td className="px-3.5 py-1.5 text-muted max-sm:hidden" /><td className="px-3.5 py-1.5" /></>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {readme && (
        <div className="panel overflow-hidden">
          <p className="flex items-center gap-2 border-b border-line px-3.5 py-2.5 text-sm font-semibold"><FileCode2 className="h-4 w-4 text-faint" aria-hidden />{readme.path.slice(prefix.length)}</p>
          <ReadmeBody projectId={projectId} worktree={ref} path={readme.path} />
        </div>
      )}
    </div>
  );
}

function LastCommitCells({ projectId, path, onOpen }: { projectId: string; path: string; onOpen: (sha: string) => void }) {
  const { data } = useSWR<{ commits: Commit[] }>(`/projects/${projectId}/files/history?path=${encodeURIComponent(path)}`, { revalidateOnFocus: false });
  const c = data?.commits[0];
  return (
    <>
      <td className="max-w-0 px-3.5 py-1.5 max-sm:hidden">
        {c ? <button onClick={() => onOpen(c.sha)} className="block max-w-full truncate text-left text-muted hover:text-violet hover:underline">{c.subject}</button>
          : <span className="text-faint">{data ? "Not committed on main" : ""}</span>}
      </td>
      <td className="whitespace-nowrap px-3.5 py-1.5 text-right text-xs text-faint">{c ? timeAgo(c.date) : ""}</td>
    </>
  );
}

function ReadmeBody({ projectId, worktree, path }: { projectId: string; worktree: string; path: string }) {
  const { data } = useSWR<{ content: string; binary: boolean }>(`/projects/${projectId}/files/content?worktree=${worktree}&path=${encodeURIComponent(path)}`);
  if (!data) return <Loading />;
  return <div className="px-6 py-5 max-sm:px-4"><Markdown>{data.content}</Markdown></div>;
}

function FilePane({ projectId, worktree, path }: { projectId: string; worktree: string; path: string }) {
  const [view, setView] = useQueryParam("fview");
  const [, setCommit] = useQueryParam("commit");
  const { data: hist } = useSWR<{ commits: Commit[] }>(`/projects/${projectId}/files/history?path=${encodeURIComponent(path)}`);
  const last = hist?.commits[0];
  const history = view === "history";
  return (
    <div className="panel overflow-hidden">
      {last && (
        <button onClick={() => setCommit(last.sha)} className="flex w-full items-center gap-2.5 border-b border-line bg-raised/40 px-3.5 py-2.5 text-left text-sm hover:bg-raised/70">
          <RoleIcon role={last.agent_role} tinted className="h-4 w-4" />
          <span className="font-semibold">{last.agent_role ? roleName(last.agent_role) : last.author}</span>
          <span className="min-w-0 flex-1 truncate text-muted">{last.subject}</span>
          <span className="font-mono text-xs text-faint">{last.sha.slice(0, 7)}</span>
          <span className="whitespace-nowrap text-xs text-faint">{timeAgo(last.date)}</span>
        </button>
      )}
      <div className="flex items-center justify-between gap-3 border-b border-line px-2 py-1.5">
        <div className="flex rounded-md border border-line p-0.5" role="group" aria-label="File view">
          <button onClick={() => setView(null)} aria-pressed={!history} className={cn("rounded px-2.5 py-1 text-xs font-medium", !history ? "bg-raised text-ink" : "text-muted hover:text-ink")}>Code</button>
          <button onClick={() => setView("history")} aria-pressed={history} className={cn("rounded px-2.5 py-1 text-xs font-medium", history ? "bg-raised text-ink" : "text-muted hover:text-ink")}>
            History{hist ? ` (${hist.commits.length})` : ""}
          </button>
        </div>
        <span className="truncate font-mono text-xs text-faint">{path}</span>
      </div>
      <div className="h-[calc(100vh-340px)] min-h-[420px]">
        {history ? <FileHistory projectId={projectId} path={path} /> : <FileContent projectId={projectId} worktree={worktree} path={path} />}
      </div>
    </div>
  );
}
