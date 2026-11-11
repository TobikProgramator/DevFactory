"use client";

import Link from "next/link";
import * as React from "react";
import useSWR from "swr";

import { Button, Empty, ErrorNote, Loading, Notice, PageHeader, Stat, StatStrip, Status, Tag } from "@/components/ui/primitives";
import { api, errorMessage } from "@/lib/api";
import { duration, timeAgo } from "@/lib/format";

type Env = {
  container: string; image?: string; state: string; status: string; project_id: string | null; project_name: string | null;
  worktree: string | null; kind: string; host_port: number | null; exec_count: number; exec_seconds: number;
  limits: { cpus: number; memory_mb: number } | null; last_used_at: string | null;
  stats: { cpu: string; memory: string; memory_pct: string; pids: string } | null;
};
type EnvData = { environments: Env[]; runner: { reachable: boolean; sandbox_image?: { status: string; detail: string }; image?: string; error?: string } };

export default function EnvironmentsPage() {
  const { data, error, mutate } = useSWR<EnvData>("/environments", { refreshInterval: 6000 });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);

  async function remove(e: Env) {
    if (!e.project_id || !e.worktree) return;
    setBusy(e.container);
    setErr(null);
    try {
      if (e.kind === "preview") await api.post(`/projects/${e.project_id}/preview/stop`);
      else await api.del(`/projects/${e.project_id}/environments/${e.worktree}`);
      await mutate();
    } catch (ex) {
      setErr(errorMessage(ex));
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const live = data.environments.filter((e) => e.state === "running");
  const image = data.runner.sandbox_image;
  return (
    <>
      <PageHeader title="Environments" description="Generated code only ever runs in these containers, inside a separate Docker daemon that has no access to the host's Docker socket, files or credentials." />
      {!data.runner.reachable && <Notice tone="rose" className="mb-4">The execution service is not reachable: {data.runner.error}. Check that the runner and dind containers are up.</Notice>}
      {image && image.status !== "ready" && (
        <Notice tone={image.status === "error" ? "rose" : "amber"} className="mb-4">
          Sandbox image is {image.status.replace(/_/g, " ")}. {image.detail} Agents can run commands once it is ready.
        </Notice>
      )}
      <StatStrip>
        <Stat label="Running containers" value={live.length} t={live.length ? "cyan" : undefined} />
        <Stat label="Sandboxes" value={live.filter((e) => e.kind === "sandbox").length} sub="one per active branch" />
        <Stat label="Previews" value={live.filter((e) => e.kind === "preview").length} sub="published on localhost only" />
        <Stat label="Project databases" value={live.filter((e) => e.kind === "service").length} />
        <Stat label="Commands executed" value={data.environments.reduce((n, e) => n + e.exec_count, 0)} />
        <Stat label="Execution time" value={duration(data.environments.reduce((n, e) => n + e.exec_seconds, 0))} sub={`image ${data.runner.image ?? "–"}`} />
      </StatStrip>
      {err && <div className="mt-4"><ErrorNote error={err} /></div>}
      <div className="panel mt-4 overflow-x-auto">
        {!data.environments.length ? (
          <Empty title="No environments yet">A sandbox container is created the first time an agent, the platform or you run a command for a project. It keeps the project's files and installed dependencies between runs.</Empty>
        ) : (
          <table className="w-full min-w-[980px] border-collapse">
            <thead><tr className="border-b border-line">
              <th className="th">Container</th><th className="th">Project</th><th className="th">Kind</th><th className="th">State</th>
              <th className="th">CPU / memory</th><th className="th">Limits</th><th className="th text-right">Commands</th><th className="th text-right">Exec time</th><th className="th">Last used</th><th className="th" />
            </tr></thead>
            <tbody>
              {data.environments.map((e) => (
                <tr key={e.container} className="border-b border-line/60 last:border-0">
                  <td className="td"><span className="font-mono text-xs">{e.container}</span>{e.worktree && <span className="block text-2xs text-faint">branch worktree: {e.worktree}</span>}</td>
                  <td className="td">{e.project_id ? <Link className="hover:underline" href={`/projects/${e.project_id}`}>{e.project_name ?? "deleted project"}</Link> : "–"}</td>
                  <td className="td"><Tag>{e.kind}</Tag>{e.host_port && <a className="ml-2 font-mono text-xs text-ink underline decoration-faint hover:decoration-ink" href={`http://localhost:${e.host_port}`} target="_blank" rel="noreferrer">:{e.host_port}</a>}</td>
                  <td className="td"><Status status={e.state === "running" ? "running" : e.state} label={e.state === "running" ? e.status : e.state} /></td>
                  <td className="td font-mono text-xs text-muted">{e.stats ? `${e.stats.cpu} / ${e.stats.memory}` : "–"}</td>
                  <td className="td text-xs text-muted">{e.limits ? `${e.limits.cpus} CPU, ${e.limits.memory_mb} MB` : "–"}</td>
                  <td className="td text-right font-mono text-xs">{e.exec_count || "–"}</td>
                  <td className="td text-right font-mono text-xs text-muted">{e.exec_seconds ? duration(e.exec_seconds) : "–"}</td>
                  <td className="td whitespace-nowrap text-muted">{e.last_used_at ? timeAgo(e.last_used_at) : "–"}</td>
                  <td className="td text-right">
                    {e.state !== "removed" && e.kind !== "service" && (
                      <Button size="sm" variant="ghost" busy={busy === e.container} onClick={() => remove(e)}>{e.kind === "preview" ? "Stop" : "Remove"}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="mt-3 max-w-[100ch] text-xs text-muted">
        Removing a sandbox stops its container only. The branch&apos;s files and the project&apos;s installed dependencies are kept, and the container is recreated on next use. Each container runs as a non-root user with all Linux capabilities dropped and with CPU, memory and process limits.
      </p>
    </>
  );
}
