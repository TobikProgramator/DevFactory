"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";

import { AgentsRoster } from "@/components/agents-grid";
import { FileExplorer } from "@/components/file-explorer";
import { GitPanel } from "@/components/git-panel";
import { PhaseRail } from "@/components/phase-rail";
import { PreviewPanel } from "@/components/preview-panel";
import { DeleteProject, DocsTab, LogsTab, OverviewTab, RequirementsTab } from "@/components/project-tabs";
import { TaskBoard } from "@/components/task-board";
import { Terminal } from "@/components/terminal";
import { TestsPanel } from "@/components/tests-panel";
import { ErrorNote, Loading, Status, Tabs } from "@/components/ui/primitives";
import { WorkflowControls } from "@/components/workflow-controls";
import type { ProjectDetail, Task } from "@/lib/types";

const TABS = [
  { id: "overview", label: "Overview" }, { id: "requirements", label: "Requirements" },
  { id: "architecture", label: "Architecture & docs" }, { id: "tasks", label: "Tasks" }, { id: "agents", label: "Agents" },
  { id: "files", label: "Files" }, { id: "terminal", label: "Terminal" }, { id: "git", label: "Git history" },
  { id: "tests", label: "Test results" }, { id: "preview", label: "Preview" }, { id: "logs", label: "Logs" },
] as const;
type TabId = (typeof TABS)[number]["id"];

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const params = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get("tab"))?.id ?? "overview") as TabId;
  const { data: project, error } = useSWR<ProjectDetail>(`/projects/${id}`, { refreshInterval: 8000 });
  const { data: tasks } = useSWR<Task[]>(tab === "tasks" ? `/tasks?project_id=${id}` : null);
  const { data: worktrees } = useSWR<string[]>(tab === "files" || tab === "terminal" ? `/projects/${id}/worktrees` : null);

  if (error) return <ErrorNote error={error} />;
  if (!project) return <Loading />;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs text-muted"><Link href="/projects" className="hover:text-ink hover:underline">Projects</Link> / {project.slug}</p>
          <h1 className="mt-0.5 flex items-center gap-3 text-xl font-semibold tracking-tight">
            {project.name} <Status status={project.is_running ? "running" : project.status} />
          </h1>
        </div>
        <div className="flex items-start gap-2"><DeleteProject project={project} /><WorkflowControls project={project} /></div>
      </div>
      <div className="panel mb-4 px-5 py-4"><PhaseRail phase={project.workflow?.phase} status={project.workflow?.status} /></div>
      <Tabs tabs={[...TABS].map((t) => ({ ...t, count: t.id === "tasks" && project.tasks.total ? project.tasks.total : null }))} value={tab}
        onChange={(t) => router.replace(`/projects/${id}?tab=${t}`)} />
      <div className="pt-4">
        {tab === "overview" && <OverviewTab project={project} />}
        {tab === "requirements" && <RequirementsTab project={project} />}
        {tab === "architecture" && <DocsTab projectId={id} />}
        {tab === "tasks" && (tasks ? <TaskBoard tasks={tasks} /> : <Loading />)}
        {tab === "agents" && <AgentsRoster projectId={id} />}
        {tab === "files" && <FileExplorer projectId={id} worktrees={worktrees ?? ["main"]} />}
        {tab === "terminal" && <div className="panel overflow-hidden"><div className="h-[calc(100vh-330px)] min-h-[420px]"><Terminal projectId={id} worktrees={worktrees ?? ["main"]} /></div></div>}
        {tab === "git" && <GitPanel projectId={id} projectName={project.name} />}
        {tab === "tests" && <TestsPanel projectId={id} canRun />}
        {tab === "preview" && <PreviewPanel projectId={id} />}
        {tab === "logs" && <LogsTab projectId={id} />}
      </div>
    </>
  );
}
