"use client";

import * as React from "react";
import useSWR from "swr";

import { FileExplorer } from "@/components/file-explorer";
import { NoProjects, ProjectPicker, useProjectPick } from "@/components/project-picker";
import { Terminal } from "@/components/terminal";
import { Loading, PageHeader, Tabs } from "@/components/ui/primitives";

export default function WorkspacePage() {
  const { projects, project, projectId, select, loading } = useProjectPick();
  const [tab, setTab] = React.useState<"files" | "terminal">("files");
  const { data: worktrees } = useSWR<string[]>(project ? `/projects/${project.id}/worktrees` : null);
  return (
    <>
      <PageHeader title="Development workspace" description="Inspect exactly what the agents built: every file on main or on a task branch, with search, per-file history and agent attribution. The terminal runs inside the project's sandbox."
        actions={<ProjectPicker projects={projects} value={projectId} onChange={select} />} />
      {loading && <Loading />}
      {projects && !projects.length && <NoProjects />}
      {project && (
        <>
          <Tabs tabs={[{ id: "files", label: "Files" }, { id: "terminal", label: "Terminal" }]} value={tab} onChange={setTab} />
          <div className="pt-4">
            {tab === "files"
              ? <FileExplorer key={project.id} projectId={project.id} worktrees={worktrees ?? ["main"]} />
              : <div className="panel overflow-hidden"><div className="h-[calc(100vh-260px)] min-h-[420px]"><Terminal key={project.id} projectId={project.id} worktrees={worktrees ?? ["main"]} /></div></div>}
          </div>
        </>
      )}
    </>
  );
}
