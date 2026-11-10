"use client";

import Link from "next/link";
import * as React from "react";

import { clock, roleName } from "@/lib/format";
import { useLive } from "@/lib/live";
import { TONE_TEXT, type Tone } from "@/lib/status";
import type { EventItem } from "@/lib/types";

import { RoleIcon } from "./role-icon";
import { Empty } from "./ui/primitives";

const EVENT_TONE: [RegExp, Tone][] = [
  [/fail|denied|conflict|exceeded|unavailable|blocked|needs_attention|limit_reached/, "coral"],
  [/passed|completed|approved|delivered|merge_completed|created$/, "teal"],
  [/review|plan_/, "violet"],
  [/paused|interrupted|cancel|rollback/, "sky"],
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
    <ol className="divide-y divide-line/60">
      {events.map((e) => (
        <li key={e.id} className="flex items-start gap-2.5 px-3 py-1.5">
          <time className="w-[58px] shrink-0 pt-px font-mono text-2xs text-faint">{clock(e.created_at)}</time>
          <RoleIcon role={e.agent_role} className={`mt-0.5 h-3.5 w-3.5 ${TONE_TEXT[eventTone(e.type)]}`} />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm leading-5 text-ink/90">{e.message || e.type.replace(/_/g, " ")}</p>
            <p className="text-2xs text-faint">
              {roleName(e.agent_role)}
              {showProject && e.project_id && projectNames?.[e.project_id] && (
                <> in <Link className="hover:text-ink hover:underline" href={`/projects/${e.project_id}`}>{projectNames[e.project_id]}</Link></>
              )}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
