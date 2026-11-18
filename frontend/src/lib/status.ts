/** One vocabulary of status colours used everywhere. Colour is always paired with a label or icon. */
export type Tone = "cyan" | "violet" | "mint" | "rose" | "amber" | "blue" | "muted";

const TONES: Record<string, Tone> = {
  // work in progress: electric cyan
  running: "cyan", in_progress: "cyan", thinking: "cyan", executing: "cyan", starting: "cyan",
  building: "cyan", merging: "cyan",
  // review: violet
  in_review: "violet", reviewing: "violet", changes_requested: "violet", open: "violet",
  // good: mint
  done: "mint", completed: "mint", delivered: "mint", passed: "mint", ok: "mint", approved: "mint",
  merged: "mint", healthy: "mint", configured: "mint",
  ready: "blue",
  // bad: rose
  failed: "rose", error: "rose", failing: "rose", denied: "rose", conflict: "rose",
  needs_attention: "rose", budget_exceeded: "rose", exited: "rose", blocked: "rose",
  // waiting: amber
  paused: "amber", interrupted: "amber", waiting: "amber", attention: "amber",
  pending: "muted", dropped: "muted", idle: "muted", draft: "muted", cancelled: "muted", removed: "muted", absent: "muted",
  not_configured: "muted",
};

export function tone(status?: string | null): Tone {
  return (status && TONES[status]) || "muted";
}

export const TONE_TEXT: Record<Tone, string> = {
  cyan: "text-cyan", violet: "text-violet", mint: "text-mint", rose: "text-rose", amber: "text-amber", blue: "text-blue",
  muted: "text-muted",
};
export const TONE_BG: Record<Tone, string> = {
  cyan: "bg-cyan", violet: "bg-violet", mint: "bg-mint", rose: "bg-rose", amber: "bg-amber", blue: "bg-blue", muted: "bg-faint",
};
export const TONE_SOFT: Record<Tone, string> = {
  cyan: "border-cyan/20 bg-cyan/[0.05]", violet: "border-violet/20 bg-violet/[0.05]", mint: "border-mint/20 bg-mint/[0.05]",
  rose: "border-rose/30 bg-rose/[0.06]", amber: "border-amber/25 bg-amber/[0.05]", blue: "border-line bg-raised/40",
  muted: "border-line bg-raised/50",
};
export const TONE_HEX: Record<Tone, string> = {
  cyan: "#68C4D6", violet: "#9D8CE8", mint: "#68C09E", rose: "#E07084", amber: "#DAAE4E", blue: "#789AE0", muted: "#767B92",
};

/** Neutral chart and graph colours, matching the CSS tokens. */
/** Read a theme token as a colour string. SVG attributes (charts) cannot use CSS variables, so they read the value. */
function token(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  return v ? `rgb(${v.split(/\s+/).join(", ")})` : fallback;
}

/** Chart colours for the theme on screen (pages re-render when the theme changes). */
export const CHART = {
  get grid() { return token("line", "#20222E"); }, get axis() { return token("faint", "#767B92"); },
  get surface() { return token("surface", "#101118"); }, get raised() { return token("raised", "#171922"); },
  get strong() { return token("strong", "#303344"); }, get base() { return token("base", "#0A0B10"); },
  get ink() { return token("ink", "#E4E6EE"); }, get muted() { return token("muted", "#969AAE"); },
};

export const LIVE = new Set(["running", "in_progress", "thinking", "executing", "reviewing", "starting", "building"]);

export const PHASES = ["requirements", "design", "planning", "implementation", "qa", "delivery"] as const;
export const PHASE_LABEL: Record<string, string> = {
  requirements: "Requirements", design: "Architecture & design", planning: "Plan review",
  implementation: "Implementation", qa: "QA & repair", delivery: "Delivery", done: "Done",
};

