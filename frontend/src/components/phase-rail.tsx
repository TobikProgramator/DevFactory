import { Check, Pause, X } from "lucide-react";

import { cn } from "@/lib/cn";
import { PHASES, PHASE_LABEL } from "@/lib/status";

/** The production line: where a project is in the pipeline, drawn as stations on a rail. */
export function PhaseRail({ phase, status, compact }: { phase?: string | null; status?: string | null; compact?: boolean }) {
  const current = phase === "done" ? PHASES.length : Math.max(0, PHASES.indexOf((phase ?? "requirements") as (typeof PHASES)[number]));
  const started = !!status && status !== "pending";
  return (
    <ol className={cn("flex w-full items-start", compact ? "gap-0" : "gap-0")} aria-label="Pipeline progress">
      {PHASES.map((p, i) => {
        const done = started && i < current;
        const here = started && i === current;
        const state = done ? "done" : here ? (status === "running" ? "running" : status === "failed" ? "failed" : "held") : "todo";
        return (
          <li key={p} className="flex min-w-0 flex-1 flex-col" aria-current={here ? "step" : undefined}>
            <div className="flex items-center">
              <span className={cn("flex shrink-0 items-center justify-center rounded-full border",
                compact ? "h-3 w-3" : "h-5 w-5",
                state === "done" && "border-teal bg-teal text-canvas",
                state === "running" && "lamp-live border-amber bg-amber/20",
                state === "failed" && "border-coral bg-coral/20 text-coral",
                state === "held" && "border-sky bg-sky/20 text-sky",
                state === "todo" && "border-strong bg-canvas")}>
                {!compact && state === "done" && <Check className="h-3 w-3" strokeWidth={3} aria-hidden />}
                {!compact && state === "failed" && <X className="h-3 w-3" strokeWidth={3} aria-hidden />}
                {!compact && state === "held" && <Pause className="h-2.5 w-2.5" strokeWidth={3} aria-hidden />}
                {!compact && state === "running" && <span className="h-1.5 w-1.5 rounded-full bg-amber" />}
              </span>
              {i < PHASES.length - 1 && (
                <span className={cn("h-px flex-1", done ? "bg-teal" : "bg-strong")} aria-hidden />
              )}
            </div>
            {!compact && (
              <span className={cn("mt-1.5 truncate pr-2 text-xs", here ? "font-medium text-ink" : done ? "text-muted" : "text-faint")}>
                {PHASE_LABEL[p]}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
