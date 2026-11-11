"use client";

import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { ROLE_NAMES, roleName } from "@/lib/format";
import { ROLE_ORDER } from "@/lib/roles";
import { CHART, LIVE, TONE_HEX, TONE_TEXT, tone } from "@/lib/status";

import { RoleBadge, RoleIcon } from "./role-icon";
import { Empty, ErrorNote, Lamp, Loading } from "./ui/primitives";

type Graph = {
  tasks: { id: string; key: string; title: string; status: string; agent_role: string; type: string; iterations: number }[];
  dependencies: { from: string; to: string }[];
  agents: { role: string; runs: number; status: string; purpose: string | null; task_id: string | null }[];
  communications: { from: string; to: string; count: number }[];
};
type AgentData = { role: string; status: string; runs: number; purpose: string | null };
type TaskData = { taskKey: string; title: string; status: string; role: string; iterations: number };

const ORDER = ROLE_ORDER;
const HANDLE = "!h-1.5 !w-1.5 !border-0 !bg-strong";

function AgentNode({ data }: NodeProps<Node<AgentData>>) {
  const live = LIVE.has(data.status) || data.status === "waiting";
  return (
    <div className="w-[196px] rounded-lg border bg-surface px-2.5 py-2 shadow-[0_6px_18px_-10px_rgb(0_0_0/0.7)] transition-colors"
      style={{ borderColor: live ? "rgb(var(--cyan) / 0.45)" : "rgb(var(--line))" }}>
      <div className="flex items-center gap-2">
        <RoleBadge role={data.role} size="sm" active={live} />
        <span className="truncate text-xs font-semibold text-ink">{roleName(data.role)}</span>
      </div>
      <div className={cn("mt-1 flex items-center gap-1.5 truncate text-2xs font-semibold", TONE_TEXT[tone(data.status === "completed" ? "idle" : data.status)])}>
        <Lamp status={data.status === "completed" ? "idle" : data.status} className="h-1.5 w-1.5" />
        <span className="truncate">{data.status.replace(/_/g, " ")}{live && data.purpose ? `: ${data.purpose}` : data.runs ? ` · ${data.runs} runs` : ""}</span>
      </div>
      <Handle type="source" position={Position.Right} className={HANDLE} />
      <Handle type="target" position={Position.Left} className={HANDLE} />
    </div>
  );
}

function TaskNode({ data }: NodeProps<Node<TaskData>>) {
  const t = tone(data.status);
  const hot = t !== "muted" && t !== "mint";
  return (
    <div className="relative w-[214px] overflow-hidden rounded-lg border bg-surface px-2.5 pb-2 pt-2.5 shadow-[0_6px_18px_-10px_rgb(0_0_0/0.7)]"
      style={{ borderColor: hot ? `${TONE_HEX[t]}66` : "rgb(var(--line))" }}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-2xs font-medium text-muted">{data.taskKey}</span>
        <span className={cn("flex items-center gap-1 text-2xs font-semibold", TONE_TEXT[t])}><Lamp status={data.status} className="h-1.5 w-1.5" />{data.status.replace(/_/g, " ")}</span>
      </div>
      <p className="mt-1 line-clamp-2 text-xs font-medium leading-[17px] text-ink">{data.title}</p>
      <p className="mt-1.5 flex items-center gap-1 text-2xs text-muted">
        <RoleIcon role={data.role} tinted className="h-3 w-3" />{ROLE_NAMES[data.role] ?? data.role}{data.iterations > 1 ? ` · attempt ${data.iterations}` : ""}
      </p>
      <Handle type="target" position={Position.Left} className={HANDLE} />
      <Handle type="source" position={Position.Right} className={HANDLE} />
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
    id: `agent:${role}`, type: "agent", position: { x: 0, y: i * 72 }, draggable: true,
    data: { role, status: agentStatus.get(role)?.status ?? "idle", runs: agentStatus.get(role)?.runs ?? 0,
      purpose: agentStatus.get(role)?.purpose ?? null },
  }));
  for (const t of graph.tasks) {
    const col = depthOf(t.id);
    const row = columns.get(col) ?? 0;
    columns.set(col, row + 1);
    nodes.push({ id: t.id, type: "task", position: { x: 300 + col * 274, y: row * 108 },
      data: { taskKey: t.key, title: t.title, status: t.status, role: t.agent_role, iterations: t.iterations } });
  }
  const byId = new Map(graph.tasks.map((t) => [t.id, t]));
  const edges: Edge[] = graph.dependencies.map((d) => {
    const done = byId.get(d.from)?.status === "done";
    return { id: `dep:${d.from}:${d.to}`, source: d.from, target: d.to, type: "smoothstep",
      style: { stroke: done ? TONE_HEX.mint : CHART.strong, strokeWidth: 1.25, opacity: done ? 0.7 : 1 },
      markerEnd: { type: MarkerType.ArrowClosed, color: done ? TONE_HEX.mint : CHART.strong, width: 14, height: 14 } };
  });
  for (const t of graph.tasks) {
    if (!["in_progress", "in_review", "changes_requested"].includes(t.status)) continue;
    const role = t.status === "in_review" ? "tech_lead" : t.agent_role;
    edges.push({ id: `work:${t.id}`, source: `agent:${role}`, target: t.id, animated: true,
      style: { stroke: t.status === "in_review" ? TONE_HEX.violet : TONE_HEX.cyan, strokeWidth: 1.75 } });
  }
  for (const c of graph.communications) {
    edges.push({ id: `comm:${c.from}:${c.to}`, source: `agent:${c.from}`, target: `agent:${c.to}`, type: "smoothstep",
      label: `${c.count} question${c.count === 1 ? "" : "s"}`, labelStyle: { fill: CHART.muted, fontSize: 10, fontWeight: 600 },
      labelBgStyle: { fill: CHART.surface }, labelBgPadding: [4, 2] as [number, number], style: { stroke: CHART.muted, strokeDasharray: "4 3", opacity: 0.7 } });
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
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-line px-3.5 py-2.5 text-xs font-medium text-muted">
        <Legend color={TONE_HEX.cyan} label="Agent working on a task" />
        <Legend color={TONE_HEX.violet} label="Tech Lead reviewing" />
        <Legend color={CHART.muted} label="Consultation" dashed />
        <Legend color={TONE_HEX.mint} label="Dependency satisfied" />
        <Legend color={CHART.strong} label="Dependency pending" />
      </div>
      <div className="h-[calc(100vh-345px)] min-h-[440px]">
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
          minZoom={0.2} proOptions={{ hideAttribution: true }} nodesConnectable={false} colorMode="dark"
          style={{ background: CHART.base }}>
          <Background color={CHART.strong} gap={22} size={1.2} />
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

function Legend({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="h-0.5 w-5 rounded-full" style={dashed ? { backgroundImage: `linear-gradient(90deg, ${color} 60%, transparent 60%)`, backgroundSize: "6px 2px" } : { background: color }} />
      {label}
    </span>
  );
}
