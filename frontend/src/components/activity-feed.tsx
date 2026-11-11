"use client";

import Link from "next/link";
import * as React from "react";

import { clock, roleName } from "@/lib/format";
import { useLive } from "@/lib/live";
import { cn } from "@/lib/cn";
import { HUE_TILE, roleHue } from "@/lib/roles";
import { type Tone } from "@/lib/status";
import type { EventItem } from "@/lib/types";

import { RoleIcon } from "./role-icon";
import { Empty } from "./ui/primitives";

const EVENT_TONE: [RegExp, Tone][] = [
  [/fail|denied|conflict|exceeded|unavailable|blocked|needs_attention|limit_reached/, "rose"],
  [/passed|completed|approved|delivered|merge_completed|created$/, "mint"],
  [/review|plan_/, "violet"],
  [/paused|interrupted|cancel|rollback/, "amber"],
  [/started|assigned|executed|modified|file_|checkpoint|phase_/, "muted"],
];

export function eventTone(type: string): Tone {
  return EVENT_TONE.find(([re]) => re.test(type))?.[1] ?? "muted";
}

/** Merge persisted history with events that arrived over the socket since, newest first, de-duplicated. */
export function useFeed(history: EventItem[] | undefined, projectId?: string | null, limit = 120): EventItem[] {
  const { events } = useLive();
  return React.useMemo(() => {
    const seen = new Set<string>();
    const out: EventItem[] = [];
    for (const e of [...events, ...(history ?? [])]) {
      if (projectId && e.project_id !== projectId) continue;
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      out.push(e);
    }
    out.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
    return out.slice(0, limit);
  }, [events, history, projectId, limit]);
}

export function ActivityFeed({ events, showProject, projectNames }: {
  events: EventItem[]; showProject?: boolean; projectNames?: Record<string, string>;
}) {
  if (!events.length) {
    return <Empty title="No activity yet">Events appear here the moment agents start working: files written, commands run, tests, commits and merges.</Empty>;
  }
  return (
    <ol className="relative py-1">
      {/* the timeline spine */}
      <span aria-hidden className="absolute bottom-0 left-[81px] top-0 w-px bg-line" />
      {events.map((e) => {
        const t = eventTone(e.type);
        const hue = roleHue(e.agent_role);
        return (
          <li key={e.id} className="relative grid grid-cols-[52px_20px_minmax(0,1fr)] items-start gap-2 px-3 py-1.5 transition-colors hover:bg-raised/40">
            <time className="pt-0.5 font-mono text-2xs text-faint">{clock(e.created_at)}</time>
            <span className={cn("relative z-10 mt-px flex h-5 w-5 items-center justify-center rounded-md border bg-surface", HUE_TILE[hue])}>
              <RoleIcon role={e.agent_role} className="h-3 w-3" />
            </span>
            <div className="min-w-0">
              <p className={cn("break-words text-sm leading-5", t === "rose" ? "text-rose" : "text-ink/90")}>
                {e.message || e.type.replace(/_/g, " ")}
              </p>
              <p className="text-2xs text-faint">
                <span className="font-medium text-muted">{roleName(e.agent_role)}</span>
                {showProject && e.project_id && projectNames?.[e.project_id] && (
                  <> in <Link className="hover:text-ink hover:underline" href={`/projects/${e.project_id}`}>{projectNames[e.project_id]}</Link></>
                )}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
