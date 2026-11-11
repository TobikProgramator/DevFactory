/**
 * Every agent owns a hue, and that hue follows it everywhere: badges, the activity feed, the orchestration graph,
 * the task board and the workforce spectrum in the top bar.
 */
export type Hue = "violet" | "blue" | "pink" | "indigo" | "coral" | "cyan" | "amber" | "mint" | "rose" | "orange" | "muted";

export const ROLE_ORDER = ["project_manager", "software_architect", "ui_ux_designer", "tech_lead", "frontend_engineer",
  "backend_engineer", "database_engineer", "qa_engineer", "security_engineer", "devops_engineer"] as const;

const ROLE_HUE: Record<string, Hue> = {
  project_manager: "violet", software_architect: "blue", ui_ux_designer: "pink", tech_lead: "indigo",
  frontend_engineer: "coral", backend_engineer: "cyan", database_engineer: "amber", qa_engineer: "mint",
  security_engineer: "rose", devops_engineer: "orange",
};

export function roleHue(role?: string | null): Hue {
  return (role && ROLE_HUE[role]) || "muted";
}

/** CSS colour for a hue, usable in inline styles and SVG. */
export function hueVar(h: Hue, alpha = 1): string {
  const name = h === "muted" ? "faint" : h;
  return alpha === 1 ? `rgb(var(--${name}))` : `rgb(var(--${name}) / ${alpha})`;
}

/** Static class lists so Tailwind can see every combination. */
export const HUE_TEXT: Record<Hue, string> = {
  violet: "text-violet", blue: "text-blue", pink: "text-pink", indigo: "text-indigo", coral: "text-coral", cyan: "text-cyan",
  amber: "text-amber", mint: "text-mint", rose: "text-rose", orange: "text-orange", muted: "text-muted",
};
export const HUE_BG: Record<Hue, string> = {
  violet: "bg-violet", blue: "bg-blue", pink: "bg-pink", indigo: "bg-indigo", coral: "bg-coral", cyan: "bg-cyan",
  amber: "bg-amber", mint: "bg-mint", rose: "bg-rose", orange: "bg-orange", muted: "bg-faint",
};
/** Tinted tile: hue-washed ground with a hue border, for avatars and identity chips. */
export const HUE_TILE: Record<Hue, string> = {
  violet: "border-violet/20 bg-violet/[0.07] text-violet", blue: "border-blue/20 bg-blue/[0.07] text-blue",
  pink: "border-pink/20 bg-pink/[0.07] text-pink", indigo: "border-indigo/20 bg-indigo/[0.07] text-indigo",
  coral: "border-coral/20 bg-coral/[0.07] text-coral", cyan: "border-cyan/20 bg-cyan/[0.07] text-cyan",
  amber: "border-amber/20 bg-amber/[0.07] text-amber", mint: "border-mint/20 bg-mint/[0.07] text-mint",
  rose: "border-rose/20 bg-rose/[0.07] text-rose", orange: "border-orange/20 bg-orange/[0.07] text-orange",
  muted: "border-line bg-raised text-muted",
};
