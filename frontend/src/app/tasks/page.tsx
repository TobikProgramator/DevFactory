"use client";

import useSWR from "swr";

import { ProjectPicker, useProjectPick } from "@/components/project-picker";
import { TaskBoard } from "@/components/task-board";
import { ErrorNote, Loading, PageHeader } from "@/components/ui/primitives";
import type { Task } from "@/lib/types";

export default function TasksPage() {
  const { projects, projectId, select } = useProjectPick(true);
  const { data, error } = useSWR<Task[]>(`/tasks${projectId ? `?project_id=${projectId}` : ""}`, { refreshInterval: 8000 });
  const names = Object.fromEntries((projects ?? []).map((p) => [p.id, p.name]));
  return (
    <>
      <PageHeader title="Task board" description="Tasks planned by the Tech Lead, with their owner, dependencies, attempts and review outcome. Open a task for its acceptance criteria and execution history."
        actions={<ProjectPicker projects={projects} value={projectId} onChange={select} allowAll />} />
      {error && <ErrorNote error={error} />}
      {!data && !error && <Loading />}
      {data && <TaskBoard tasks={data} projectNames={projectId ? undefined : names} />}
    </>
  );
}
