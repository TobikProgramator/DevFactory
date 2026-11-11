"use client";

import { ExternalLink } from "lucide-react";
import * as React from "react";
import useSWR from "swr";

import { api, errorMessage } from "@/lib/api";

import { Button, Empty, ErrorNote, Loading, Notice, Pre, Status } from "./ui/primitives";

type Preview = { status: string; host_port?: number | null; url: string | null; logs?: string; exit_code?: number;
  manifest: { command: string; port: number } | null; manifest_problem: string | null; error?: string };

/** The delivered app running from main in its own network-restricted container. */
export function PreviewPanel({ projectId }: { projectId: string }) {
  const { data, error, mutate } = useSWR<Preview>(`/projects/${projectId}/preview`, { refreshInterval: 5000 });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [frame, setFrame] = React.useState(0);

  async function act(action: "start" | "stop") {
    setBusy(action);
    setErr(null);
    try {
      await api.post(`/projects/${projectId}/preview/${action}`);
      await mutate();
      setFrame((n) => n + 1);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  const running = data.status === "running";
  return (
    <div className="space-y-3">
      <div className="panel flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <Status status={running ? "running" : data.status === "absent" ? "idle" : data.status} label={running ? "Running" : data.status === "absent" ? "Not running" : data.status} />
          {data.manifest && <span className="font-mono text-xs text-muted">{data.manifest.command} (port {data.manifest.port})</span>}
          {running && data.url && (
            <a href={data.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-ink underline decoration-faint hover:decoration-ink">
              {data.url} <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
          )}
        </div>
        <div className="flex gap-1.5">
          {running && <Button size="sm" onClick={() => setFrame((n) => n + 1)}>Reload</Button>}
          <Button size="sm" variant={running ? "secondary" : "primary"} busy={busy === "start"} disabled={!data.manifest} onClick={() => act("start")}>
            {running ? "Restart preview" : "Start preview"}
          </Button>
          {data.status !== "absent" && <Button size="sm" variant="ghost" busy={busy === "stop"} onClick={() => act("stop")}>Stop</Button>}
        </div>
      </div>
      {err && <ErrorNote error={err} />}
      {data.manifest_problem && (
        <Notice tone="blue">
          No preview is available yet: {data.manifest_problem} The DevOps Engineer writes this manifest during implementation.
        </Notice>
      )}
      {data.status === "exited" && <Notice tone="rose">The preview process exited with code {data.exit_code}. Its output is below.</Notice>}
      {running && data.url ? (
        <iframe key={frame} title="Application preview" src={data.url} sandbox="allow-scripts allow-forms allow-same-origin"
          className="h-[calc(100vh-330px)] min-h-[420px] w-full rounded-md border border-line bg-white" />
      ) : !data.manifest_problem && data.status === "absent" ? (
        <div className="panel"><Empty title="Preview is stopped">Start it to run the app from the main branch in an isolated container and open it here.</Empty></div>
      ) : null}
      {data.logs && (
        <details className="panel" open={!running}>
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Preview process output</summary>
          <Pre className="max-h-72 rounded-none border-0 border-t">{data.logs}</Pre>
        </details>
      )}
    </div>
  );
}
