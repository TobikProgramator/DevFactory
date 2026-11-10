/** One vocabulary of status colours used everywhere. */
export type Tone = "amber" | "teal" | "coral" | "violet" | "sky" | "muted";

const TONES: Record<string, Tone> = {
  // work in progress
  running: "amber", in_progress: "amber", thinking: "amber", executing: "amber", starting: "amber",
  building: "amber", merging: "amber",
  // review
  in_review: "violet", reviewing: "violet", changes_requested: "violet", open: "violet",
  // good
  done: "teal", completed: "teal", delivered: "teal", passed: "teal", ok: "teal", approved: "teal",
  merged: "teal", healthy: "teal", ready: "sky", configured: "teal",
  // bad
  failed: "coral", error: "coral", failing: "coral", denied: "coral", conflict: "coral",
  needs_attention: "coral", budget_exceeded: "coral", exited: "coral",
  // waiting
  paused: "sky", interrupted: "sky", waiting: "sky", blocked: "coral", attention: "sky",
  pending: "muted", idle: "muted", draft: "muted", cancelled: "muted", removed: "muted", absent: "muted",
  not_configured: "muted",
};

export function tone(status?: string | null): Tone {
  return (status && TONES[status]) || "muted";
}

export const TONE_TEXT: Record<Tone, string> = {
  amber: "text-amber", teal: "text-teal", coral: "text-coral", violet: "text-violet", sky: "text-sky",
  muted: "text-muted",
};
export const TONE_BG: Record<Tone, string> = {
  amber: "bg-amber", teal: "bg-teal", coral: "bg-coral", violet: "bg-violet", sky: "bg-sky", muted: "bg-faint",
};
export const TONE_HEX: Record<Tone, string> = {
  amber: "#E8A23D", teal: "#4CB58A", coral: "#E5645A", violet: "#9C8CF0", sky: "#60A5DE", muted: "#5B6573",
};

export const LIVE = new Set(["running", "in_progress", "thinking", "executing", "reviewing", "starting", "building"]);

export const PHASES = ["requirements", "design", "planning", "implementation", "qa", "delivery"] as const;
export const PHASE_LABEL: Record<string, string> = {
  requirements: "Requirements", design: "Architecture & design", planning: "Plan review",
  implementation: "Implementation", qa: "QA & repair", delivery: "Delivery", done: "Done",
};
