import { Check, Pause, X } from "lucide-react";
import type * as React from "react";

import { cn } from "@/lib/cn";
import { PHASES, PHASE_LABEL } from "@/lib/status";

/**
 * The production line: where a project is in the pipeline, drawn as stations on a rail. Finished stages recede;
 * only the current stage takes colour, and that colour is its state (running, held, failed).
 */
export function PhaseRail({ phase, status, compact }: { phase?: string | null; status?: string | null; compact?: boolean }) {
  const current = phase === "done" ? PHASES.length : Math.max(0, PHASES.indexOf((phase ?? "requirements") as (typeof PHASES)[number]));
  const started = !!status && status !== "pending";
  const caption = phase === "done" ? "All stages complete"
    : started ? `Stage ${current + 1} of ${PHASES.length}: ${PHASE_LABEL[PHASES[current]]}` : "Not started";
  return (
    <div className="w-full">
    <ol className="flex w-full items-start" aria-label="Pipeline progress">
      {PHASES.map((p, i) => {
        const done = started && i < current;
        const here = started && i === current;
        const state = done ? "done" : here ? (status === "running" ? "running" : status === "failed" ? "failed" : "held") : "todo";
        const style = { "--hue": "var(--cyan)" } as React.CSSProperties;
        return (
          <li key={p} className="flex min-w-0 flex-1 flex-col" aria-current={here ? "step" : undefined}
            aria-label={`${PHASE_LABEL[p]}: ${state === "todo" ? "not reached" : state}`}>
            <div className="flex items-center">
              <span style={style}
                className={cn("flex shrink-0 items-center justify-center border transition-colors duration-300",
                  compact ? "h-2.5 w-2.5 rounded-[3px]" : "h-5 w-5 rounded-md",
                  state === "done" && "border-faint/60 bg-faint/40 text-ink/80",
                  state === "running" && "ring-live border-cyan bg-cyan/15 text-cyan",
                  state === "failed" && "border-rose bg-rose/20 text-rose",
                  state === "held" && "border-amber bg-amber/15 text-amber",
                  state === "todo" && "border-strong bg-canvas")}>
                {!compact && state === "done" && <Check className="h-3 w-3" strokeWidth={3} aria-hidden />}
                {!compact && state === "failed" && <X className="h-3 w-3" strokeWidth={3} aria-hidden />}
                {!compact && state === "held" && <Pause className="h-2.5 w-2.5" strokeWidth={3} aria-hidden />}
                {!compact && state === "running" && <span className="lamp-live h-1.5 w-1.5 rounded-[2px] bg-cyan" />}
              </span>
              {i < PHASES.length - 1 && (
                <span aria-hidden className={cn("flex-1", compact ? "h-px" : "mx-1 h-[2px] rounded-full")}
                  style={{ background: done ? "rgb(var(--faint) / 0.6)" : "rgb(var(--line))" }} />
              )}
            </div>
            {!compact && (
              <span className={cn("mt-2 truncate pr-2 text-xs max-sm:hidden", here ? "font-bold text-ink" : done ? "font-medium text-muted" : "text-faint")}>
                {PHASE_LABEL[p]}
              </span>
            )}
          </li>
        );
      })}
    </ol>
    {!compact && <p className="mt-2 text-xs font-bold text-ink sm:hidden">{caption}</p>}
    </div>
  );
}
