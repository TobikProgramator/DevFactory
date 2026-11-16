"use client";

/**
 * Per-user preferences. The server (/api/me) is the source of truth; a copy of the appearance settings is kept in
 * localStorage only so the first paint after a reload uses the right theme (see the inline script in layout.tsx).
 */
import * as React from "react";

export type Theme = "dark" | "light" | "system";
export type Accent = "violet" | "coral" | "cyan" | "mint";
export type DateFormat = "short" | "iso" | "eu" | "us";
export type NotificationPrefs = {
  agent_completion: boolean; failed_workflows: boolean; project_activity: boolean; security_alerts: boolean;
};
export type Preferences = {
  time_zone: string; date_format: DateFormat; landing_page: string; theme: Theme; accent: Accent;
  density: "comfortable" | "compact"; reduced_motion: "system" | "reduce"; notifications: NotificationPrefs;
};

export type Identity = {
  provider: string; email: string | null; login: string | null; linked_at: string; last_login_at: string | null;
  has_credential: boolean; scopes: string[]; credential_granted_at: string | null; credential_checked_at: string | null;
  credential_error: string | null;
};
export type Me = {
  id: string; username: string; email: string | null; name: string | null; avatar_url: string | null;
  is_admin: boolean; created_at: string; identities: Identity[]; preferences: Preferences;
};

export const DEFAULT_PREFS: Preferences = {
  time_zone: "auto", date_format: "short", landing_page: "/", theme: "dark", accent: "violet",
  density: "comfortable", reduced_motion: "system",
  notifications: { agent_completion: true, failed_workflows: true, project_activity: true, security_alerts: true },
};

export const APPEARANCE_KEY = "devfactory:appearance";

/* ---------------------------------------------------------------- formatting */

let format: { timeZone?: string; dateFormat: DateFormat } = { dateFormat: "short" };

export function formatPrefs() {
  return format;
}

/** A key that changes whenever formatting changes, so pages that format dates re-render. */
export function formatKey(p: Preferences): string {
  return `${p.time_zone}|${p.date_format}`;
}

/* ---------------------------------------------------------------- appearance */

function systemTheme(): "dark" | "light" {
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function resolvedTheme(theme: Theme): "dark" | "light" {
  return theme === "system" ? systemTheme() : theme;
}

/** Apply preferences to the document and remember the appearance part for the next first paint. */
export function applyPrefs(p: Preferences) {
  format = { timeZone: p.time_zone === "auto" ? undefined : p.time_zone, dateFormat: p.date_format };
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme(p.theme);
  root.dataset.accent = p.accent;
  root.dataset.density = p.density;
  if (p.reduced_motion === "reduce") root.dataset.motion = "reduce"; else delete root.dataset.motion;
  try {
    window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify({
      theme: p.theme, accent: p.accent, density: p.density, motion: p.reduced_motion,
    }));
  } catch { /* storage unavailable: the server copy still applies after load */ }
}

/** Keep the document in step with the preferences, following the OS when the theme is "system". */
export function useApplyPrefs(p: Preferences | undefined) {
  React.useEffect(() => {
    if (!p) return;
    applyPrefs(p);
    if (p.theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const on = () => applyPrefs(p);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [p]);
}

/** The theme actually on screen, for components (the code editor) that cannot use CSS variables. */
export function useResolvedTheme(): "dark" | "light" {
  const [theme, setTheme] = React.useState<"dark" | "light">("dark");
  React.useEffect(() => {
    const root = document.documentElement;
    const read = () => setTheme(root.dataset.theme === "light" ? "light" : "dark");
    read();
    const obs = new MutationObserver(read);
    obs.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

/** The pre-paint script: applies the cached appearance before React loads. Kept tiny and dependency-free. */
export const PREPAINT_SCRIPT = `(function(){try{var a=JSON.parse(localStorage.getItem(${JSON.stringify(APPEARANCE_KEY)})||"{}");var r=document.documentElement;var t=a.theme||"dark";if(t==="system"){t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}r.dataset.theme=t;if(a.accent)r.dataset.accent=a.accent;if(a.density)r.dataset.density=a.density;if(a.motion==="reduce")r.dataset.motion="reduce"}catch(e){}})();`;

/** Forget the cached appearance (on sign-out, so the next person starts from the defaults). */
export function clearCachedPrefs() {
  try { window.localStorage.removeItem(APPEARANCE_KEY); } catch { /* ignore */ }
}
