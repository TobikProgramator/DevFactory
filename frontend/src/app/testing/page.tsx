"use client";

import { ProjectPicker, useProjectPick } from "@/components/project-picker";
import { TestsPanel } from "@/components/tests-panel";
import { PageHeader } from "@/components/ui/primitives";

export default function TestingPage() {
  const { projects, project, projectId, select } = useProjectPick(true);
  const names = Object.fromEntries((projects ?? []).map((p) => [p.id, p.name]));
  return (
    <>
      <PageHeader title="Testing & QA" description="Every test, build and browser check executed in a sandbox, by agents and by the platform's own verification. Results are recorded from real exit codes and test reports, never from an agent's claim."
        actions={<ProjectPicker projects={projects} value={projectId} onChange={select} allowAll />} />
      <TestsPanel projectId={projectId} projectNames={projectId ? undefined : names} canRun={!!project && !project.is_running} />
    </>
  );
}
