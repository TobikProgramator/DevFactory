"use client";

import { AgentsRoster } from "@/components/agents-grid";
import { ProjectPicker, useProjectPick } from "@/components/project-picker";
import { PageHeader } from "@/components/ui/primitives";

export default function AgentsPage() {
  const { projects, projectId, select } = useProjectPick(true);
  return (
    <>
      <PageHeader title="Agent workforce" description="Ten specialist agents. Each has its own role, model, tool permissions and budget. Open one to see its real model calls and tool executions."
        actions={<ProjectPicker projects={projects} value={projectId} onChange={select} allowAll />} />
      <AgentsRoster projectId={projectId} />
    </>
  );
}
