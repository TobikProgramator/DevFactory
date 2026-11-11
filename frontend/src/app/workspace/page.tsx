"use client";

import { CodeView } from "@/components/repo/code";
import { NoProjects, ProjectPicker, useProjectPick } from "@/components/project-picker";
import { Loading, PageHeader } from "@/components/ui/primitives";

export default function WorkspacePage() {
  const { projects, project, projectId, select, loading } = useProjectPick();
  return (
    <>
      <PageHeader title="Code & terminal" description="Browse exactly what the agents built on main or on a task branch, with per-file history and attribution. The terminal runs inside the project's sandbox."
        actions={<ProjectPicker projects={projects} value={projectId} onChange={select} />} />
      {loading && <Loading />}
      {projects && !projects.length && <NoProjects />}
      {project && <CodeView key={project.id} projectId={project.id} projectName={project.name} slug={project.slug} />}
    </>
  );
}
