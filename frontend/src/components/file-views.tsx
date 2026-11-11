"use client";

import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { dateTime, roleName } from "@/lib/format";
import type { Commit, Diff } from "@/lib/types";

import { CodeViewer } from "./code-viewer";
import { DiffView } from "./diff-view";
import { RoleIcon } from "./role-icon";
import { Empty, ErrorNote, Loading } from "./ui/primitives";

export function FileContent({ projectId, worktree, path }: { projectId: string; worktree: string; path: string }) {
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

export function FileHistory({ projectId, path }: { projectId: string; path: string }) {
  const { data, error } = useSWR<{ commits: Commit[] }>(`/projects/${projectId}/files/history?path=${encodeURIComponent(path)}`);
  const [sha, setSha] = React.useState<string | null>(null);
  const { data: detail } = useSWR<{ diff: Diff }>(sha ? `/projects/${projectId}/git/commits/${sha}` : null);
  if (error) return <div className="p-3"><ErrorNote error={error} /></div>;
  if (!data) return <Loading />;
  if (!data.commits.length) return <Empty title="Not committed yet">This file has no commits on main. It may exist only on a task branch.</Empty>;
  const fileDiff = detail ? { ...detail.diff, files: detail.diff.files.filter((f) => f.path === path),
    patch: detail.diff.patch.split(/(?=^diff --git )/m).filter((p) => p.includes(` b/${path}\n`)).join("") } : null;
  return (
    <div className="grid h-full grid-rows-[minmax(0,40%)_minmax(0,1fr)] md:grid-cols-[minmax(220px,340px)_minmax(0,1fr)] md:grid-rows-1">
      <ul className="overflow-y-auto border-line max-md:border-b md:border-r">
        {data.commits.map((c) => (
          <li key={c.sha}>
            <button onClick={() => setSha(c.sha)} className={cn("block w-full border-b border-line/60 px-3 py-2 text-left transition-colors hover:bg-raised/70", sha === c.sha && "bg-raised")}>
              <span className="block truncate text-sm">{c.subject}</span>
              <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted">
                <RoleIcon role={c.agent_role} tinted className="h-3 w-3" />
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
