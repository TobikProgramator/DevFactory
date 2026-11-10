"use client";

import { ChevronDown, ChevronRight, File, Folder, Search } from "lucide-react";
import * as React from "react";
import useSWR from "swr";

import { api, errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { dateTime, roleName } from "@/lib/format";
import type { Commit, Diff, FileEntry } from "@/lib/types";

import { CodeViewer } from "./code-viewer";
import { DiffView } from "./diff-view";
import { RoleIcon } from "./role-icon";
import { Empty, ErrorNote, Loading, Tabs } from "./ui/primitives";

type TreeData = { entries: FileEntry[]; truncated: boolean; status: { status: string; path: string }[]; branch: string | null; initialised: boolean };
type Node = { name: string; path: string; type: "file" | "dir"; children: Node[] };
type Match = { path: string; line: number; text: string };

function buildTree(entries: FileEntry[]): Node[] {
  const root: Node = { name: "", path: "", type: "dir", children: [] };
  const dirs = new Map<string, Node>([["", root]]);
  const ensure = (path: string): Node => {
    const hit = dirs.get(path);
    if (hit) return hit;
    const idx = path.lastIndexOf("/");
    const node: Node = { name: path.slice(idx + 1), path, type: "dir", children: [] };
    ensure(idx < 0 ? "" : path.slice(0, idx)).children.push(node);
    dirs.set(path, node);
    return node;
  };
  for (const e of entries) {
    if (e.type === "dir") { ensure(e.path); continue; }
    const idx = e.path.lastIndexOf("/");
    ensure(idx < 0 ? "" : e.path.slice(0, idx)).children.push({ name: e.path.slice(idx + 1), path: e.path, type: "file", children: [] });
  }
  const sort = (n: Node) => {
    n.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

export function FileExplorer({ projectId, worktrees }: { projectId: string; worktrees: string[] }) {
  const [worktree, setWorktree] = React.useState("main");
  const [selected, setSelected] = React.useState<string | null>(null);
  const [openDirs, setOpenDirs] = React.useState<Set<string>>(new Set(["docs"]));
  const [query, setQuery] = React.useState("");
  const [matches, setMatches] = React.useState<Match[] | null>(null);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<"code" | "history">("code");
  const { data: tree, error } = useSWR<TreeData>(`/projects/${projectId}/files/tree?worktree=${worktree}`);
  const nodes = React.useMemo(() => buildTree(tree?.entries ?? []), [tree]);
  const dirty = React.useMemo(() => new Map((tree?.status ?? []).map((s) => [s.path, s.status])), [tree]);
  React.useEffect(() => { if (worktrees.length && !worktrees.includes(worktree)) setWorktree("main"); }, [worktrees, worktree]);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setSearchError(null);
    if (!query.trim()) { setMatches(null); return; }
    try {
      const res = await api.post<{ matches: Match[] }>(`/projects/${projectId}/files/search`, { pattern: query, worktree });
      setMatches(res.matches);
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  const renderNodes = (list: Node[], depth: number): React.ReactNode => list.map((n) => {
    const open = openDirs.has(n.path);
    const mark = dirty.get(n.path);
    return (
      <li key={n.path}>
        <button
          onClick={() => {
            if (n.type === "dir") {
              setOpenDirs((s) => { const next = new Set(s); if (open) next.delete(n.path); else next.add(n.path); return next; });
            } else { setSelected(n.path); setTab("code"); }
          }}
          style={{ paddingLeft: 8 + depth * 12 }}
          className={cn("flex h-6 w-full items-center gap-1.5 pr-2 text-left text-sm hover:bg-raised",
            selected === n.path ? "bg-raised text-ink" : "text-ink/80")}
        >
          {n.type === "dir"
            ? (open ? <ChevronDown className="h-3 w-3 shrink-0 text-faint" /> : <ChevronRight className="h-3 w-3 shrink-0 text-faint" />)
            : <span className="w-3 shrink-0" />}
          {n.type === "dir" ? <Folder className="h-3.5 w-3.5 shrink-0 text-muted" /> : <File className="h-3.5 w-3.5 shrink-0 text-faint" />}
          <span className="truncate">{n.name}</span>
          {mark && <span className="ml-auto font-mono text-2xs text-amber" title="Uncommitted change">{mark}</span>}
        </button>
        {n.type === "dir" && open && <ul>{renderNodes(n.children, depth + 1)}</ul>}
      </li>
    );
  });

  return (
    <div className="grid h-[calc(100vh-230px)] min-h-[460px] grid-cols-[280px_minmax(0,1fr)] overflow-hidden rounded-md border border-line bg-surface max-md:grid-cols-1">
      <div className="flex min-h-0 flex-col border-r border-line">
        <div className="space-y-2 border-b border-line p-2">
          <select aria-label="Branch worktree" className="field h-7 py-0 font-mono text-xs" value={worktree}
            onChange={(e) => { setWorktree(e.target.value); setSelected(null); setMatches(null); }}>
            {(worktrees.length ? worktrees : ["main"]).map((w) => <option key={w}>{w}</option>)}
          </select>
          <form onSubmit={search} className="relative">
            <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-faint" aria-hidden />
            <input aria-label="Search file contents" className="field h-7 py-0 pl-7 text-xs" placeholder="Search contents (regex)"
              value={query} onChange={(e) => { setQuery(e.target.value); if (!e.target.value) setMatches(null); }} />
          </form>
          {tree?.branch && <p className="truncate font-mono text-2xs text-faint">on {tree.branch}</p>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {error && <div className="p-2"><ErrorNote error={error} /></div>}
          {!tree && !error && <Loading />}
          {searchError && <div className="p-2"><ErrorNote error={searchError} /></div>}
          {matches ? (
            matches.length ? (
              <ul>
                {matches.map((m, i) => (
                  <li key={i}>
                    <button onClick={() => { setSelected(m.path); setTab("code"); }} className="block w-full px-2 py-1 text-left hover:bg-raised">
                      <span className="block truncate font-mono text-2xs text-sky">{m.path}:{m.line}</span>
                      <span className="block truncate font-mono text-2xs text-muted">{m.text.trim()}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="px-3 py-2 text-xs text-muted">No matches for “{query}”.</p>
          ) : tree && !tree.entries.length ? (
            <p className="px-3 py-2 text-xs text-muted">
              {tree.initialised ? "The repository is empty. Files appear as agents write them." : "The repository is created when the workflow starts."}
            </p>
          ) : <ul>{renderNodes(nodes, 0)}</ul>}
        </div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-col">
        {selected ? (
          <>
            <div className="flex items-center justify-between gap-3 border-b border-line pl-3">
              <span className="truncate font-mono text-xs text-ink">{selected}</span>
              <Tabs tabs={[{ id: "code", label: "Code" }, { id: "history", label: "History" }]} value={tab} onChange={setTab} />
            </div>
            <div className="min-h-0 flex-1">
              {tab === "code"
                ? <FileContent projectId={projectId} worktree={worktree} path={selected} />
                : <FileHistory projectId={projectId} path={selected} />}
            </div>
          </>
        ) : (
          <Empty title="Select a file">Browse exactly what the agents have built. Open a file to read it and to see which agent changed it and why.</Empty>
        )}
      </div>
    </div>
  );
}

function FileContent({ projectId, worktree, path }: { projectId: string; worktree: string; path: string }) {
  const { data, error } = useSWR<{ content: string; binary: boolean; size: number; truncated?: boolean }>(
    `/projects/${projectId}/files/content?worktree=${worktree}&path=${encodeURIComponent(path)}`);
  if (error) return <div className="p-3"><ErrorNote error={error} /></div>;
  if (!data) return <Loading />;
  if (data.binary) return <Empty title="Binary file">{`${data.size.toLocaleString()} bytes; not shown.`}</Empty>;
  return (
    <div className="flex h-full flex-col">
      {data.truncated && <p className="border-b border-line px-3 py-1 text-xs text-amber">Large file: only the first 400 KB is shown.</p>}
      <div className="min-h-0 flex-1"><CodeViewer path={path} content={data.content} /></div>
    </div>
  );
}

function FileHistory({ projectId, path }: { projectId: string; path: string }) {
  const { data, error } = useSWR<{ commits: Commit[] }>(`/projects/${projectId}/files/history?path=${encodeURIComponent(path)}`);
  const [sha, setSha] = React.useState<string | null>(null);
  const { data: detail } = useSWR<{ diff: Diff }>(sha ? `/projects/${projectId}/git/commits/${sha}` : null);
  if (error) return <div className="p-3"><ErrorNote error={error} /></div>;
  if (!data) return <Loading />;
  if (!data.commits.length) return <Empty title="Not committed yet">This file has no commits on main. It may exist only on a task branch.</Empty>;
  const fileDiff = detail ? { ...detail.diff, files: detail.diff.files.filter((f) => f.path === path),
    patch: detail.diff.patch.split(/(?=^diff --git )/m).filter((p) => p.includes(` b/${path}\n`)).join("") } : null;
  return (
    <div className="grid h-full grid-cols-[minmax(240px,340px)_minmax(0,1fr)]">
      <ul className="overflow-y-auto border-r border-line">
        {data.commits.map((c) => (
          <li key={c.sha}>
            <button onClick={() => setSha(c.sha)} className={cn("block w-full border-b border-line/60 px-3 py-2 text-left hover:bg-raised", sha === c.sha && "bg-raised")}>
              <span className="block truncate text-sm">{c.subject}</span>
              <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted">
                <RoleIcon role={c.agent_role} className="h-3 w-3" />
                {c.agent_role ? roleName(c.agent_role) : c.author}
                {c.task_key && <span className="font-mono">{c.task_key}</span>}
                <span className="ml-auto">{dateTime(c.date)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="overflow-auto">
        {!sha ? <Empty title="Select a commit">See what changed in this file and which agent made the change.</Empty>
          : fileDiff ? <DiffView diff={fileDiff} /> : <Loading />}
      </div>
    </div>
  );
}
