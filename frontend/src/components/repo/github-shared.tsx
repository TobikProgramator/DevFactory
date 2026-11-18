"use client";

import Link from "next/link";
import * as React from "react";

import { Button, ErrorNote, Modal, Notice } from "@/components/ui/primitives";
import { ApiError, errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";

/* ------------------------------------------------------------------ types */

export type Paged<T> = { items: T[]; page: number; has_next: boolean; fetched_at?: string };
export type GhUser = { login: string | null; avatar_url: string | null } | null;
export type Connection = {
  id: string; repo_id: number; owner: string; name: string; full_name: string; private: boolean;
  default_branch: string | null; html_url: string; description: string | null; permissions: Record<string, boolean>;
  synced_at: string | null; connected_at: string;
};
export type Webhook = {
  id: string; hook_id: number; events: string[]; callback_url: string; created_at: string; deliveries: number;
  last_event: string | null; last_delivery_at: string | null; last_error: string | null;
};
export type Viewer = { linked: boolean; login: string | null; has_credential: boolean; scopes: string[]; credential_error: string | null };
/** How local `main` relates to the last fetch of GitHub's default branch. */
export type LocalState = {
  mirror_branch: string | null; fetched_sha: string | null; main_sha: string | null; ahead: number; behind: number;
  relation: "not_fetched" | "empty_remote" | "unavailable" | "unrelated" | "in_sync" | "local_ahead" | "behind" | "diverged";
};
export type ProjectGitHub = {
  configured: boolean; connection: Connection | null; local: LocalState | null; workflow_running: boolean;
  webhook: Webhook | null; webhooks_available: boolean; webhook_events: string[]; viewer: Viewer;
};
export type Repo = {
  id: number; owner: string; name: string; full_name: string; private: boolean; description: string | null;
  default_branch: string | null; html_url: string; archived: boolean; fork: boolean; language: string | null;
  pushed_at: string | null; permissions: Record<string, boolean>; connected_project_id?: string | null; initialised?: boolean;
};

/* --------------------------------------------------------- confirmations */

export type Pending = {
  /** What is about to happen, as a sentence: "Merge pull request #12". */
  title: string;
  /** The exact target, shown as label/value rows so nothing is left to a vague button label. */
  target: [string, React.ReactNode][];
  /** The consequence, in plain words. */
  effect: string;
  label: string;
  danger?: boolean;
  run: () => Promise<unknown>;
};

/**
 * Every action that changes something on GitHub goes through this dialog. It names the repository, the target and
 * the effect, and only its confirm button sends the request (with the matching confirmation value the server
 * requires). Success is reported only after GitHub has answered.
 */
export function useConfirm(): [(p: Pending) => void, React.ReactNode] {
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ask = React.useCallback((p: Pending) => { setError(null); setBusy(false); setPending(p); }, []);
  const close = () => { if (!busy) setPending(null); };
  const dialog = pending && (
    <Modal open onOpenChange={(o) => !o && close()} title={pending.title}>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-md border border-line bg-canvas px-3 py-2.5 text-sm">
        {pending.target.map(([k, v]) => (
          <React.Fragment key={k}><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words font-mono text-xs leading-5 text-ink">{v}</dd></React.Fragment>
        ))}
      </dl>
      <p className="mt-3 text-sm text-ink/90">{pending.effect}</p>
      {error && <div className="mt-3"><ErrorNote error={error} /></div>}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={close} disabled={busy}>Cancel</Button>
        <Button variant={pending.danger ? "danger" : "primary"} busy={busy} onClick={async () => {
          setBusy(true);
          setError(null);
          try { await pending.run(); setPending(null); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
        }}>{pending.label}</Button>
      </div>
    </Modal>
  );
  return [ask, dialog];
}

/* ------------------------------------------------------------------ errors */

const SETTINGS = "/settings?section=integrations";

/** A GitHub failure with what to do about it, rather than a bare message. */
export function GhError({ error }: { error: unknown }) {
  if (!error) return null;
  const code = error instanceof ApiError ? error.code : null;
  const account = code === "not_linked" || code === "no_repository_access" || code === "credential_invalid" || code === "missing_workflow_scope";
  return (
    <Notice tone={account || code === "forbidden" ? "amber" : "rose"}>
      {errorMessage(error)}
      {account && <> <Link href={SETTINGS} className="font-semibold text-ink underline decoration-faint hover:decoration-ink">Open GitHub settings</Link></>}
      {code === "forbidden" && <span className="mt-1 block text-xs text-muted">Your role on the repository, or the permissions granted to DevFactory, do not cover this. A repository admin can change your role; you can re-grant access in <Link href={SETTINGS} className="underline">Settings</Link>.</span>}
    </Notice>
  );
}

/* ------------------------------------------------------------------ pieces */

const STATE_TONE: Record<string, string> = {
  open: "text-mint border-mint/40", closed: "text-rose border-rose/40", merged: "text-violet border-violet/40",
  draft: "text-muted border-line", success: "text-mint border-mint/40", failure: "text-rose border-rose/40",
  timed_out: "text-rose border-rose/40", cancelled: "text-muted border-line", skipped: "text-muted border-line",
  neutral: "text-muted border-line", in_progress: "text-cyan border-cyan/40", queued: "text-amber border-amber/40",
  pending: "text-amber border-amber/40", waiting: "text-amber border-amber/40", action_required: "text-amber border-amber/40",
  built: "text-mint border-mint/40", building: "text-cyan border-cyan/40", errored: "text-rose border-rose/40",
  approved: "text-mint border-mint/40", changes_requested: "text-rose border-rose/40", commented: "text-muted border-line",
};

/** GitHub's own state word, coloured. For runs and checks pass the conclusion when there is one. */
export function StateBadge({ state, className }: { state: string | null | undefined; className?: string }) {
  const s = (state ?? "unknown").toLowerCase();
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-full border px-2 py-px text-2xs font-semibold", STATE_TONE[s] ?? "border-line text-muted", className)}>
      {s.replace(/_/g, " ")}
    </span>
  );
}

export function runState(r: { status: string | null; conclusion: string | null }): string {
  return r.status === "completed" ? r.conclusion ?? "completed" : r.status ?? "unknown";
}

export function Pager({ page, hasNext, onPage }: { page: number; hasNext: boolean; onPage: (p: number) => void }) {
  if (page <= 1 && !hasNext) return null;
  return (
    <div className="flex items-center justify-end gap-2 border-t border-line px-3 py-2 text-xs text-muted">
      <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <span>Page {page}</span>
      <Button size="sm" disabled={!hasNext} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

export function ExternalLink({ href, children, className }: { href: string | null | undefined; children: React.ReactNode; className?: string }) {
  if (!href) return null;
  return <a href={href} target="_blank" rel="noreferrer noopener" className={cn("text-accent hover:underline", className)}>{children}<span className="sr-only"> (opens GitHub in a new tab)</span></a>;
}

export function Card({ title, actions, children, className }: { title: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border border-line bg-surface", className)}>
      <header className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-line px-3.5 py-2">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">{actions}</div>
      </header>
      {children}
    </section>
  );
}

/** Reads are live, but a tab left open goes stale: say when the data was fetched and offer a refresh. */
export function Freshness({ at, onRefresh }: { at: string | undefined; onRefresh: () => void }) {
  return (
    <span className="flex items-center gap-2 text-xs text-faint">
      {at && <>From GitHub at {new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</>}
      <Button size="sm" variant="ghost" onClick={onRefresh}>Refresh</Button>
    </span>
  );
}
