"use client";

import useSWR from "swr";

import { ProjectPicker, useProjectPick } from "@/components/project-picker";
import { IssuesView } from "@/components/repo/issues";
import { ErrorNote, Loading, PageHeader } from "@/components/ui/primitives";
import type { Task } from "@/lib/types";

export default function IssuesPage() {
  const { projects, projectId, select } = useProjectPick(true);
  const { data, error } = useSWR<Task[]>(`/tasks${projectId ? `?project_id=${projectId}` : ""}`, { refreshInterval: 8000 });
  const names = Object.fromEntries((projects ?? []).map((p) => [p.id, p.name]));
  return (
    <>
      <PageHeader title="Issues" description="Every task the Tech Lead has planned, across projects: its owner, size, dependencies, attempts and review outcome."
        actions={<ProjectPicker projects={projects} value={projectId} onChange={select} allowAll />} />
      {error && <ErrorNote error={error} />}
      {!data && !error && <Loading />}
      {data && <IssuesView tasks={data} projectNames={projectId ? undefined : names} />}
    </>
  );
}
