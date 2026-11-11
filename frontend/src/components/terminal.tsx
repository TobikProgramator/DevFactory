"use client";

import * as React from "react";

import { api, errorMessage } from "@/lib/api";
import { duration } from "@/lib/format";

import { Button } from "./ui/primitives";

type Entry = { command: string; worktree: string; exit?: number; out: string; err: string; seconds?: number; failed?: string };
type ExecResult = { exit_code: number; stdout: string; stderr: string; duration: number; timed_out: boolean };

/** Runs commands in the project's sandbox container (never on the host). Each call is audited. */
export function Terminal({ projectId, worktrees }: { projectId: string; worktrees: string[] }) {
  const [history, setHistory] = React.useState<Entry[]>([]);
  const [command, setCommand] = React.useState("");
  const [worktree, setWorktree] = React.useState("main");
  const [install, setInstall] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const end = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [history, busy]);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    const cmd = command.trim();
    if (!cmd || busy) return;
    setBusy(true);
    setCommand("");
    const entry: Entry = { command: cmd, worktree, out: "", err: "" };
    try {
      const res = await api.post<ExecResult>(`/projects/${projectId}/terminal`, { command: cmd, worktree, install, timeout_seconds: 300 });
      Object.assign(entry, { exit: res.exit_code, out: res.stdout, err: res.stderr, seconds: res.duration,
        failed: res.timed_out ? "Timed out" : undefined });
    } catch (err) {
      entry.failed = errorMessage(err);
    }
    setHistory((h) => [...h.slice(-49), entry]);
    setBusy(false);
  }

  return (
    <div className="flex h-full min-h-[420px] flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4 font-mono text-[12.5px] leading-[1.65]">
        {!history.length && !busy && (
          <p className="max-w-[70ch] font-sans text-sm text-muted">
            Commands run as a non-root user inside this project&apos;s isolated container at /workspace, with no
            network access. Tick “Allow package downloads” for a plain install command such as
            <span className="font-mono text-ink"> pip install -r requirements.txt</span>.
          </p>
        )}
        {history.map((h, i) => (
          <div key={i} className="mb-4">
            <div className="font-medium text-ink"><span className="text-muted">{h.worktree}</span> <span className="text-faint">$</span> {h.command}</div>
            {h.out && <pre className="mt-0.5 whitespace-pre-wrap break-words text-ink/75">{h.out}</pre>}
            {h.err && <pre className="mt-0.5 whitespace-pre-wrap break-words text-amber/90">{h.err}</pre>}
            {h.failed
              ? <div className="mt-1 text-rose">{h.failed}</div>
              : <div className="mt-1 flex items-center gap-2 text-2xs">
                  <span className={h.exit === 0 ? "rounded bg-mint/10 px-1.5 font-semibold text-mint" : "rounded bg-rose/10 px-1.5 font-semibold text-rose"}>exit {h.exit}</span>
                  <span className="text-faint">{duration(h.seconds)}</span>
                </div>}
          </div>
        ))}
        {busy && <div className="flex items-center gap-2 text-muted"><span className="lamp-live inline-block h-3 w-1.5 bg-cyan" aria-hidden />running</div>}
        <div ref={end} />
      </div>
      <form onSubmit={run} className="flex flex-wrap items-center gap-2 border-t border-line bg-surface p-2">
        <select aria-label="Worktree" className="field h-8 w-36 py-0 font-mono text-xs" value={worktree} onChange={(e) => setWorktree(e.target.value)}>
          {(worktrees.length ? worktrees : ["main"]).map((w) => <option key={w}>{w}</option>)}
        </select>
        <span className="relative flex min-w-[200px] flex-1 items-center">
        <span className="pointer-events-none absolute left-2.5 font-mono text-xs text-faint" aria-hidden>$</span>
        <input aria-label="Command" className="field h-8 pl-6 font-mono text-xs" placeholder="ls -la" value={command}
          onChange={(e) => setCommand(e.target.value)} spellCheck={false} autoComplete="off" />
        </span>
        <label className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted">
          <input type="checkbox" checked={install} onChange={(e) => setInstall(e.target.checked)} /> Allow package downloads
        </label>
        <Button type="submit" variant="primary" busy={busy} disabled={!command.trim()}>Run</Button>
      </form>
    </div>
  );
}
