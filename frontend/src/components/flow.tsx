"use client";

import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { ROLE_NAMES, roleName } from "@/lib/format";
import { LIVE, TONE_HEX, TONE_TEXT, tone } from "@/lib/status";

import { RoleIcon } from "./role-icon";
import { Empty, ErrorNote, Lamp, Loading } from "./ui/primitives";

type Graph = {
  tasks: { id: string; key: string; title: string; status: string; agent_role: string; type: string; iterations: number }[];
  dependencies: { from: string; to: string }[];
  agents: { role: string; runs: number; status: string; purpose: string | null; task_id: string | null }[];
  communications: { from: string; to: string; count: number }[];
};
type AgentData = { role: string; status: string; runs: number; purpose: string | null };
type TaskData = { taskKey: string; title: string; status: string; role: string; iterations: number };

const ORDER = ["project_manager", "software_architect", "ui_ux_designer", "tech_lead", "frontend_engineer",
  "backend_engineer", "database_engineer", "qa_engineer", "devops_engineer", "security_engineer"];

function AgentNode({ data }: NodeProps<Node<AgentData>>) {
  const live = LIVE.has(data.status) || data.status === "waiting";
  return (
    <div className={cn("w-[190px] rounded border bg-surface px-2.5 py-1.5", live ? "border-amber/60" : "border-line")}>
      <div className="flex items-center gap-2">
        <RoleIcon role={data.role} className={cn("h-3.5 w-3.5", live ? "text-amber" : "text-muted")} />
        <span className="truncate text-xs font-medium text-ink">{roleName(data.role)}</span>
      </div>
      <div className={cn("mt-0.5 flex items-center gap-1.5 text-2xs", TONE_TEXT[tone(data.status)])}>
        <Lamp status={data.status} className="h-1.5 w-1.5" />
        {data.status}{live && data.purpose ? `: ${data.purpose}` : data.runs ? ` · ${data.runs} runs` : ""}
      </div>
      <Handle type="source" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-strong" />
      <Handle type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-strong" />
    </div>
  );
}

function TaskNode({ data }: NodeProps<Node<TaskData>>) {
  const t = tone(data.status);
  return (
    <div className="w-[210px] rounded border border-line bg-surface px-2.5 py-1.5" style={{ borderLeft: `3px solid ${TONE_HEX[t]}` }}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-2xs text-muted">{data.taskKey}</span>
        <span className={cn("flex items-center gap-1 text-2xs", TONE_TEXT[t])}><Lamp status={data.status} className="h-1.5 w-1.5" />{data.status.replace(/_/g, " ")}</span>
      </div>
      <p className="mt-0.5 line-clamp-2 text-xs text-ink">{data.title}</p>
      <p className="mt-0.5 flex items-center gap-1 text-2xs text-faint">
        <RoleIcon role={data.role} className="h-3 w-3" />{ROLE_NAMES[data.role] ?? data.role}{data.iterations > 1 ? ` · attempt ${data.iterations}` : ""}
      </p>
      <Handle type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-strong" />
      <Handle type="source" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-strong" />
    </div>
  );
}

const nodeTypes = { agent: AgentNode, task: TaskNode };

function layout(graph: Graph): { nodes: Node[]; edges: Edge[] } {
  const depth = new Map<string, number>();
  const parents = new Map<string, string[]>();
  for (const d of graph.dependencies) parents.set(d.to, [...(parents.get(d.to) ?? []), d.from]);
  const depthOf = (id: string, seen = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const v = Math.max(-1, ...(parents.get(id) ?? []).map((p) => depthOf(p, seen))) + 1;
    depth.set(id, v);
    return v;
  };
  const columns = new Map<number, number>();
  const agentStatus = new Map(graph.agents.map((a) => [a.role, a]));
  const nodes: Node[] = ORDER.map((role, i) => ({
    id: `agent:${role}`, type: "agent", position: { x: 0, y: i * 62 }, draggable: true,
    data: { role, status: agentStatus.get(role)?.status ?? "idle", runs: agentStatus.get(role)?.runs ?? 0,
      purpose: agentStatus.get(role)?.purpose ?? null },
  }));
  for (const t of graph.tasks) {
    const col = depthOf(t.id);
    const row = columns.get(col) ?? 0;
    columns.set(col, row + 1);
    nodes.push({ id: t.id, type: "task", position: { x: 300 + col * 270, y: row * 92 },
      data: { taskKey: t.key, title: t.title, status: t.status, role: t.agent_role, iterations: t.iterations } });
  }
  const byId = new Map(graph.tasks.map((t) => [t.id, t]));
  const edges: Edge[] = graph.dependencies.map((d) => {
    const done = byId.get(d.from)?.status === "done";
    return { id: `dep:${d.from}:${d.to}`, source: d.from, target: d.to, type: "smoothstep",
      style: { stroke: done ? TONE_HEX.teal : TONE_HEX.muted, strokeWidth: 1.25 },
      markerEnd: { type: MarkerType.ArrowClosed, color: done ? TONE_HEX.teal : TONE_HEX.muted, width: 14, height: 14 } };
  });
  for (const t of graph.tasks) {
    if (!["in_progress", "in_review", "changes_requested"].includes(t.status)) continue;
    const role = t.status === "in_review" ? "tech_lead" : t.agent_role;
    edges.push({ id: `work:${t.id}`, source: `agent:${role}`, target: t.id, animated: true,
      style: { stroke: t.status === "in_review" ? TONE_HEX.violet : TONE_HEX.amber, strokeWidth: 1.5 } });
  }
  for (const c of graph.communications) {
    edges.push({ id: `comm:${c.from}:${c.to}`, source: `agent:${c.from}`, target: `agent:${c.to}`, type: "smoothstep",
      label: `${c.count} question${c.count === 1 ? "" : "s"}`, labelStyle: { fill: "#8A94A3", fontSize: 10 },
      labelBgStyle: { fill: "#0E1116" }, style: { stroke: TONE_HEX.violet, strokeDasharray: "4 3" } });
  }
  return { nodes, edges };
}

/** Node graph of the workflow: who is working on what, what depends on what, and who asked whom. */
export function OrchestrationFlow({ projectId }: { projectId: string }) {
  const { data, error } = useSWR<Graph>(`/projects/${projectId}/graph`, { refreshInterval: 4000 });
  const { nodes, edges } = React.useMemo(() => (data ? layout(data) : { nodes: [], edges: [] }), [data]);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="panel overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-line px-3 py-2 text-xs text-muted">
        <Legend color={TONE_HEX.amber} label="Agent working on task" />
        <Legend color={TONE_HEX.violet} label="Tech Lead reviewing / consultation" />
        <Legend color={TONE_HEX.teal} label="Dependency satisfied" />
        <Legend color={TONE_HEX.muted} label="Dependency pending" />
      </div>
      <div className="h-[calc(100vh-345px)] min-h-[440px]">
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
          minZoom={0.2} proOptions={{ hideAttribution: true }} nodesConnectable={false} colorMode="dark"
          style={{ background: "rgb(14 17 22)" }}>
          <Background color="#252D38" gap={22} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      {!data.tasks.length && (
        <div className="border-t border-line">
          <Empty title="No task graph yet">The ten agents are shown above. Tasks and their dependencies appear once the Tech Lead has approved a plan.</Empty>
        </div>
      )}
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return <span className="flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: color }} />{label}</span>;
}
