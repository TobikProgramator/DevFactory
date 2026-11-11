"use client";

import { OrchestrationFlow } from "@/components/flow";
import { PhaseRail } from "@/components/phase-rail";
import { NoProjects, ProjectPicker, useProjectPick } from "@/components/project-picker";
import { Loading, PageHeader, Status } from "@/components/ui/primitives";
import { WorkflowControls } from "@/components/workflow-controls";

export default function OrchestrationPage() {
  const { projects, project, projectId, select, loading } = useProjectPick();
  return (
    <>
      <PageHeader title="Orchestration" description="The workflow as a graph: agents on the left, tasks ordered by dependency. Animated lines show who is working on what right now."
        actions={<>{project && <Status status={project.is_running ? "running" : project.status} />}<ProjectPicker projects={projects} value={projectId} onChange={select} />{project && <WorkflowControls project={project} size="sm" />}</>} />
      {loading && <Loading />}
      {projects && !projects.length && <NoProjects />}
      {project && (
        <>
          <div className="panel mb-4 px-5 py-4 max-sm:px-3"><PhaseRail phase={project.workflow?.phase} status={project.workflow?.status} /></div>
          <OrchestrationFlow projectId={project.id} />
        </>
      )}
    </>
  );
}
