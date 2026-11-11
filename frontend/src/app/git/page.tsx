"use client";

import { GitPanel } from "@/components/git-panel";
import { NoProjects, ProjectPicker, useProjectPick } from "@/components/project-picker";
import { Loading, PageHeader } from "@/components/ui/primitives";

export default function GitPage() {
  const { projects, project, projectId, select, loading } = useProjectPick();
  return (
    <>
      <PageHeader title="Commits & reviews" description="Each project is a real Git repository. Agents commit on their own task branches; the Tech Lead reviews every branch before it is merged into main."
        actions={<ProjectPicker projects={projects} value={projectId} onChange={select} />} />
      {loading && <Loading />}
      {projects && !projects.length && <NoProjects />}
      {project && <GitPanel key={project.id} projectId={project.id} projectName={project.name} />}
    </>
  );
}
