"use client";

import {
  BookOpen, CircleDot, Code2, FlaskConical, FolderGit2, Github, GitPullRequest, LayoutDashboard, MonitorPlay, PlayCircle, Settings, Users,
  type LucideIcon,
} from "lucide-react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import useSWR from "swr";

import { AgentsRoster } from "@/components/agents-grid";
import { PreviewPanel } from "@/components/preview-panel";
import { ActionsView } from "@/components/repo/actions";
import { CodeView } from "@/components/repo/code";
import { GitHubView } from "@/components/repo/github";
import { IssuesView } from "@/components/repo/issues";
import { DocsView, RepoOverview, SettingsView } from "@/components/repo/overview";
import { PullsView, toPRs, type Review } from "@/components/repo/pulls";
import { TestsPanel } from "@/components/tests-panel";
import { ErrorNote, Loading, Status } from "@/components/ui/primitives";
import { WorkflowControls } from "@/components/workflow-controls";
import { cn } from "@/lib/cn";
import { LIVE } from "@/lib/status";
import { PROJECT_TABS, resolveTab, type ProjectTab } from "@/lib/nav";
import type { AgentInfo, ProjectDetail, Task } from "@/lib/types";

const TAB_ICON: Record<ProjectTab, LucideIcon> = {
  overview: LayoutDashboard, code: Code2, issues: CircleDot, pulls: GitPullRequest, actions: PlayCircle, agents: Users,
  tests: FlaskConical, docs: BookOpen, preview: MonitorPlay, github: Github, settings: Settings,
};

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const params = useSearchParams();
  const tab = resolveTab(params.get("tab"));
  const { data: project, error } = useSWR<ProjectDetail>(`/projects/${id}`, { refreshInterval: 8000 });
  const { data: tasks } = useSWR<Task[]>(tab === "issues" ? `/tasks?project_id=${id}` : null, { refreshInterval: 8000 });
  const { data: reviews } = useSWR<Review[]>(`/projects/${id}/git/reviews`);
  const { data: gh } = useSWR<{ connection: { full_name: string } | null }>(`/projects/${id}/github`, { revalidateOnFocus: false });
  const { data: agents } = useSWR<AgentInfo[]>(`/agents?project_id=${id}`, { refreshInterval: 5000 });
  const tabBar = React.useRef<HTMLElement>(null);
  // Keep the selected tab visible in the strip on narrow screens. Only when the tab changes, and only sideways:
  // scrolling it into view on every render pulled the whole page back to the top whenever live data refreshed.
  React.useEffect(() => {
    const bar = tabBar.current;
    const on = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !on || bar.scrollWidth <= bar.clientWidth) return;
    bar.scrollTo({ left: on.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2, behavior: "smooth" });
  }, [tab, project != null]);

  if (error) return <ErrorNote error={error} />;
  if (!project) return <Loading />;
  const openIssues = project.tasks.total - (project.tasks.by_status?.done ?? project.tasks.done) - (project.tasks.by_status?.cancelled ?? 0);
  const openPRs = reviews ? toPRs(reviews).filter((p) => p.state === "open").length : null;
  const working = agents?.filter((a) => LIVE.has(a.status) || a.status === "waiting").length ?? 0;
  const counts: Partial<Record<ProjectTab, number | null>> = { issues: openIssues || null, pulls: openPRs || null, agents: working || null };
  const go = (t: ProjectTab) => router.replace(t === "overview" ? `/projects/${id}` : `/projects/${id}?tab=${t}`, { scroll: false });

  return (
    <div className="-mx-6 -mt-5 max-md:-mx-4 max-md:-mt-4">
      <div className="border-b border-line bg-surface/60 px-6 pt-4 max-md:px-4">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xl max-sm:text-lg">
              <FolderGit2 className="h-5 w-5 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 truncate font-semibold text-ink">{project.name}</span>
              <span className="rounded-full border border-line px-2 py-0.5 text-xs"><Status status={project.is_running ? "running" : project.status} /></span>
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 font-mono text-xs text-faint">
              {project.slug}
              {gh?.connection && (
                <button onClick={() => go("github")} className="flex items-center gap-1 text-muted hover:text-ink" title="Connected GitHub repository">
                  <Github className="h-3.5 w-3.5" aria-hidden />{gh.connection.full_name}
                </button>
              )}
            </p>
          </div>
          <WorkflowControls project={project} size="sm" />
        </div>
        <nav ref={tabBar} aria-label="Project" className="mx-auto mt-3 flex max-w-[1440px] gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist">
          {PROJECT_TABS.map((t) => {
            const Icon = TAB_ICON[t.id];
            const on = tab === t.id;
            const n = counts[t.id];
            return (
              <button key={t.id} role="tab" aria-selected={on} onClick={() => go(t.id)}
                className={cn("relative flex items-center gap-1.5 whitespace-nowrap rounded-t-md px-3 pb-2.5 pt-2 text-sm transition-colors",
                  on ? "font-semibold text-ink" : "text-muted hover:text-ink")}>
                <Icon className={cn("h-4 w-4", on ? "text-ink" : "text-faint")} aria-hidden />
                {t.label}
                {n != null && <span className="rounded-full bg-raised px-1.5 font-mono text-2xs leading-4 text-muted">{n}</span>}
                <span aria-hidden className={cn("absolute inset-x-1 -bottom-px h-0.5 rounded-full", on ? "bg-accent" : "bg-transparent")} />
              </button>
            );
          })}
        </nav>
      </div>
      <div className="mx-auto max-w-[1440px] px-6 py-5 max-md:px-4 max-md:py-4">
        {tab === "overview" && <RepoOverview project={project} />}
        {tab === "code" && <CodeView projectId={id} projectName={project.name} slug={project.slug} />}
        {tab === "issues" && (tasks ? <IssuesView tasks={tasks} /> : <Loading />)}
        {tab === "pulls" && <PullsView projectId={id} />}
        {tab === "actions" && <ActionsView project={project} />}
        {tab === "agents" && <AgentsRoster projectId={id} />}
        {tab === "tests" && <TestsPanel projectId={id} canRun />}
        {tab === "docs" && <DocsView project={project} />}
        {tab === "preview" && <PreviewPanel projectId={id} />}
        {tab === "github" && <GitHubView projectId={id} />}
        {tab === "settings" && <SettingsView project={project} />}
      </div>
    </div>
  );
}
