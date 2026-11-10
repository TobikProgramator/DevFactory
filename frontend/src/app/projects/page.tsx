"use client";

import Link from "next/link";
import useSWR from "swr";

import { PhaseRail } from "@/components/phase-rail";
import { NoProjects } from "@/components/project-picker";
import { Button, ErrorNote, Loading, PageHeader, Status } from "@/components/ui/primitives";
import { WorkflowControls } from "@/components/workflow-controls";
import { cost, dateTime, tokens } from "@/lib/format";
import { PHASE_LABEL } from "@/lib/status";
import type { ProjectSummary } from "@/lib/types";

export default function ProjectsPage() {
  const { data, error } = useSWR<ProjectSummary[]>("/projects");
  return (
    <>
      <PageHeader title="Projects" description="Each project has its own Git repository, sandbox containers, task plan and budget."
        actions={<Link href="/projects/new"><Button variant="primary">New project</Button></Link>} />
      {error && <ErrorNote error={error} />}
      {!data && !error && <Loading />}
      {data && !data.length && <NoProjects />}
      {data && data.length > 0 && (
        <div className="panel overflow-x-auto">
          <table className="w-full min-w-[980px] border-collapse">
            <thead><tr className="border-b border-line">
              <th className="th">Project</th><th className="th w-[230px]">Pipeline</th><th className="th">Status</th>
              <th className="th text-right">Tasks</th><th className="th text-right">Tokens</th><th className="th text-right">Est. cost</th>
              <th className="th">Created</th><th className="th" />
            </tr></thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.id} className="border-b border-line/60 last:border-0">
                  <td className="td max-w-[320px]">
                    <Link href={`/projects/${p.id}`} className="font-medium hover:underline">{p.name}</Link>
                    <p className="truncate text-xs text-muted">{p.description}</p>
                  </td>
                  <td className="td">
                    <PhaseRail phase={p.workflow?.phase} status={p.workflow?.status} compact />
                    <p className="mt-1 text-2xs text-faint">{p.workflow ? PHASE_LABEL[p.workflow.phase] ?? p.workflow.phase : "Not started"}</p>
                  </td>
                  <td className="td"><Status status={p.is_running ? "running" : p.status} /></td>
                  <td className="td text-right">{p.tasks.done}/{p.tasks.total}{p.tasks.failed > 0 && <span className="text-coral"> ({p.tasks.failed} failed)</span>}</td>
                  <td className="td text-right text-muted">{p.usage.requests ? tokens(p.usage.tokens) : "–"}</td>
                  <td className="td text-right text-muted">{p.usage.requests ? cost(p.usage.cost_usd) : "–"}</td>
                  <td className="td whitespace-nowrap text-muted">{dateTime(p.created_at)}</td>
                  <td className="td"><WorkflowControls project={p} size="sm" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
