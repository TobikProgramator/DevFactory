"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import useSWR from "swr";

import { cn } from "@/lib/cn";
import { roleName, timeAgo } from "@/lib/format";
import { useLive } from "@/lib/live";
import { DEFAULT_PREFS, type Me, type NotificationPrefs } from "@/lib/prefs";
import { TONE_BG, type Tone } from "@/lib/status";
import type { EventItem, ProjectSummary } from "@/lib/types";

import { Popover } from "./ui/popover";

const SEEN_KEY = "devfactory:notifications-seen";

type Category = keyof NotificationPrefs;

/** Events worth interrupting you for, where each one leads, and which notification setting controls it.
 *  Everything else stays in the activity log. */
export const NOTIFY: Record<string, { tone: Tone; tab: string; category: Category }> = {
  project_delivered: { tone: "mint", tab: "overview", category: "agent_completion" },
  workflow_completed: { tone: "mint", tab: "overview", category: "agent_completion" },
  workflow_paused: { tone: "amber", tab: "overview", category: "failed_workflows" },
  provider_unavailable: { tone: "amber", tab: "overview", category: "failed_workflows" },
  workflow_failed: { tone: "rose", tab: "overview", category: "failed_workflows" },
  verification_failed: { tone: "rose", tab: "tests", category: "failed_workflows" },
  tests_failed: { tone: "rose", tab: "tests", category: "failed_workflows" },
  budget_exceeded: { tone: "rose", tab: "settings", category: "failed_workflows" },
  needs_attention: { tone: "rose", tab: "overview", category: "failed_workflows" },
  merge_conflict: { tone: "rose", tab: "pulls", category: "project_activity" },
  review_changes_requested: { tone: "violet", tab: "pulls", category: "project_activity" },
  tool_denied: { tone: "rose", tab: "actions", category: "project_activity" },
};
const ALERT_TONE: Record<string, Tone> = { "auth.login_failed": "rose", "auth.login": "amber" };
type Alert = { id: string; type: string; message: string; created_at: string };

function readSeen(): string {
  try { return window.localStorage.getItem(SEEN_KEY) ?? ""; } catch { return ""; }
}

export function Notifications() {
  const { data } = useSWR<EventItem[]>("/events?limit=150", { refreshInterval: 30_000 });
  const { data: projects } = useSWR<ProjectSummary[]>("/projects");
  const { events: live } = useLive();
  const { data: me } = useSWR<Me>("/me");
  const prefs = me?.preferences.notifications ?? DEFAULT_PREFS.notifications;
  const { data: alerts } = useSWR<Alert[]>(prefs.security_alerts ? "/me/alerts" : null, { refreshInterval: 60_000 });
  const [seen, setSeen] = React.useState("");
  React.useEffect(() => setSeen(readSeen()), []);

  // Repeats of the same event in the same project (a workflow pausing on every retry) collapse into one entry.
  const items = React.useMemo(() => {
    const ids = new Set<string>();
    const groups = new Map<string, EventItem & { repeats: number }>();
    const sorted = [...live, ...(data ?? [])]
      .filter((e) => NOTIFY[e.type] && prefs[NOTIFY[e.type].category] && !ids.has(e.id) && ids.add(e.id))
      .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
    for (const e of sorted) {
      const k = `${e.type}|${e.project_id}|${e.message}`;
      const g = groups.get(k);
      if (g) g.repeats += 1; else groups.set(k, { ...e, repeats: 1 });
    }
    const security = (prefs.security_alerts ? alerts ?? [] : []).map((a) => ({
      id: a.id, type: a.type, message: a.message, created_at: a.created_at, project_id: null, agent_role: null,
      repeats: 1, security: true,
    }) as unknown as EventItem & { repeats: number; security?: boolean });
    return [...groups.values(), ...security]
      .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? "")).slice(0, 30);
  }, [data, live, alerts, prefs]);
  const unread = items.filter((e) => (e.created_at ?? "") > seen).length;
  const names = Object.fromEntries((projects ?? []).map((p) => [p.id, p.name]));

  const markAll = () => {
    const now = items[0]?.created_at ?? new Date().toISOString();
    try { window.localStorage.setItem(SEEN_KEY, now); } catch { /* storage unavailable */ }
    setSeen(now);
  };

  return (
    <Popover label="Notifications" className="w-[380px] max-w-[calc(100vw-1.5rem)] max-sm:fixed max-sm:inset-x-3 max-sm:top-14 max-sm:w-auto"
      trigger={({ toggle, ref, open }) => (
        <button ref={ref} onClick={toggle} aria-expanded={open} aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
          className={cn("relative rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-ink", open && "bg-raised text-ink")}>
          <Bell className="h-4 w-4" />
          {unread > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full border-2 border-surface bg-accent" aria-hidden />}
        </button>
      )}>
      {(close) => (
        <div>
          <div className="flex items-center justify-between border-b border-line px-3.5 py-2.5">
            <p className="text-sm font-semibold">Notifications</p>
            {unread > 0 && <button onClick={markAll} className="text-xs text-muted hover:text-ink">Mark all as read</button>}
          </div>
          {items.length ? (
            <ul className="max-h-[420px] overflow-y-auto py-1">
              {items.map((e) => {
                const sec = (e as { security?: boolean }).security;
                const n = sec ? { tone: ALERT_TONE[e.type] ?? "blue", tab: "" } : NOTIFY[e.type];
                const isNew = (e.created_at ?? "") > seen;
                const body = (
                  <>
                    <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", TONE_BG[n.tone], !isNew && "opacity-40")} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className={cn("line-clamp-2 text-sm", isNew ? "text-ink" : "text-ink/70")}>{e.message || e.type.replace(/_/g, " ")}</span>
                      <span className="mt-0.5 block truncate text-2xs text-faint">
                        {sec ? "Security" : roleName(e.agent_role)}{e.project_id && names[e.project_id] ? ` · ${names[e.project_id]}` : ""} · {timeAgo(e.created_at)}{e.repeats > 1 ? ` · ${e.repeats} times` : ""}
                      </span>
                    </span>
                  </>
                );
                return (
                  <li key={e.id}>
                    {e.project_id ? (
                      <Link href={`/projects/${e.project_id}?tab=${n.tab}`} onClick={close} className="flex gap-2.5 px-3.5 py-2 transition-colors hover:bg-raised/70">{body}</Link>
                    ) : sec ? (
                      <Link href="/settings?section=security" onClick={close} className="flex gap-2.5 px-3.5 py-2 transition-colors hover:bg-raised/70">{body}</Link>
                    ) : <div className="flex gap-2.5 px-3.5 py-2">{body}</div>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-3.5 py-6 text-sm text-muted">
              Nothing needs your attention. Choose what appears here in{" "}
              <Link href="/settings?section=notifications" onClick={close} className="text-ink underline decoration-faint hover:decoration-ink">notification settings</Link>.
            </p>
          )}
        </div>
      )}
    </Popover>
  );
}
