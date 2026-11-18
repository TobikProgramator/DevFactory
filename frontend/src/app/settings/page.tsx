"use client";

import * as React from "react";
import Link from "next/link";
import useSWR, { useSWRConfig } from "swr";

import {
  Bot, Check, CircleUserRound, Github, Laptop, Monitor, Moon, Palette, Plug, ScrollText, ShieldCheck, SlidersHorizontal,
  Smartphone, Sun, Bell, type LucideIcon,
} from "lucide-react";

import { useConfirm } from "@/components/repo/github-shared";
import { Avatar, displayName } from "@/components/ui/avatar";
import { ModelPicker, type ModelList } from "@/components/ui/model-picker";
import { Button, Empty, ErrorNote, Field, Loading, Modal, Notice, Panel, Status, Tag } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { useQueryParam } from "@/lib/url";
import { api, errorMessage } from "@/lib/api";
import { cost, dateOnly, dateTime, formatDateTime, roleName, timeAgo, tokens } from "@/lib/format";
import { NAV } from "@/lib/nav";
import { type Accent, type DateFormat, type Me, type Preferences, type Theme } from "@/lib/prefs";
import { signOut } from "@/lib/session";
import type { AgentInfo, Provider, SystemStatus } from "@/lib/types";

type SectionId = "profile" | "preferences" | "appearance" | "notifications" | "ai" | "integrations" | "security" | "audit";
type PlatformSettings = { max_concurrent_agents: number; pricing: Record<string, { input: number; output: number; cache_read?: number | null; cache_write?: number | null }> };
type PriceRow = { model: string; input: number; output: number; cache_read: number | null; cache_write: number | null; source: string };
type AuditRow = { id: string; action: string; target_type: string | null; target_id: string | null; detail: Record<string, unknown>; ip: string | null; username: string | null; created_at: string };
type SessionRow = { id: string; created_at: string; expires_at: string; ip: string | null; user_agent: string | null; current: boolean };
type Alert = { id: string; type: string; message: string; created_at: string };

const GROUPS: { label: string; items: { id: SectionId; label: string; icon: LucideIcon; adminOnly?: boolean }[] }[] = [
  { label: "Account", items: [
    { id: "profile", label: "Public profile", icon: CircleUserRound },
    { id: "preferences", label: "Preferences", icon: SlidersHorizontal },
    { id: "appearance", label: "Appearance", icon: Palette },
    { id: "notifications", label: "Notifications", icon: Bell },
  ] },
  { label: "Platform", items: [
    { id: "ai", label: "AI & models", icon: Bot },
    { id: "integrations", label: "Integrations", icon: Plug },
  ] },
  { label: "Security", items: [
    { id: "security", label: "Sessions & security", icon: ShieldCheck },
    { id: "audit", label: "Audit log", icon: ScrollText, adminOnly: true },
  ] },
];
/** Section ids from before the account settings existed, so old links keep working. */
const ALIASES: Record<string, SectionId> = { providers: "integrations", limits: "ai", pricing: "ai" };

/** Settings, laid out like GitHub's: who you are at the top of a grouped section menu, the section on the right. */
export default function SettingsPage() {
  const [param, setParam] = useQueryParam("section");
  const { data: me, error } = useSWR<Me>("/me");
  const all = GROUPS.flatMap((g) => g.items);
  const wanted = (param && (ALIASES[param] ?? param)) as SectionId | null;
  const section = all.find((x) => x.id === wanted && (!x.adminOnly || me?.is_admin))?.id ?? "profile";

  if (error) return <ErrorNote error={error} />;
  if (!me) return <Loading />;
  return (
    <>
      <div className="mb-6 flex items-center gap-3">
        <Avatar user={me} size={48} />
        <div className="min-w-0">
          <h1 className="truncate font-display text-xl font-semibold tracking-[-0.01em] text-ink">{displayName(me)}</h1>
          <p className="truncate text-sm text-muted">Your personal account{me.is_admin ? " · Administrator" : ""}</p>
        </div>
      </div>
      <div className="grid gap-8 lg:grid-cols-[232px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="max-lg:-mx-1 max-lg:flex max-lg:gap-1 max-lg:overflow-x-auto max-lg:pb-1">
          {GROUPS.map((g, gi) => {
            const items = g.items.filter((x) => !x.adminOnly || me.is_admin);
            return (
              <div key={g.label} className={cn("max-lg:contents", gi > 0 && "lg:mt-3 lg:border-t lg:border-line lg:pt-3")}>
                <p className="mb-1 px-2.5 text-2xs font-semibold uppercase tracking-[0.07em] text-faint max-lg:hidden">{g.label}</p>
                {items.map((x) => (
                  <button key={x.id} onClick={() => setParam(x.id === "profile" ? null : x.id)} aria-current={section === x.id ? "page" : undefined}
                    className={cn("relative mb-px flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm transition-colors max-lg:w-auto",
                      section === x.id ? "bg-raised font-semibold text-ink" : "text-muted hover:bg-raised/60 hover:text-ink")}>
                    {section === x.id && <span className="absolute -left-2 top-2 h-4 w-[3px] rounded-r-full bg-accent max-lg:hidden" aria-hidden />}
                    <x.icon className="h-4 w-4 shrink-0 text-faint" aria-hidden />{x.label}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="min-w-0 max-w-[960px]">
          {section === "profile" && <Profile me={me} />}
          {section === "preferences" && <PreferencesSection me={me} />}
          {section === "appearance" && <Appearance me={me} />}
          {section === "notifications" && <NotificationsSection me={me} />}
          {section === "ai" && <AiModels admin={me.is_admin} />}
          {section === "integrations" && <Integrations me={me} />}
          {section === "security" && <Security me={me} />}
          {section === "audit" && me.is_admin && <Audit />}
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ shared */

function SectionTitle({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3 border-b border-line pb-3">
      <div className="min-w-0">
        <h2 className="font-display text-xl font-semibold tracking-[-0.01em] text-ink">{title}</h2>
        {description && <p className="mt-1 max-w-[80ch] text-sm text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

function SubTitle({ children, className }: { children: React.ReactNode; className?: string }) {
  return <h3 className={cn("mb-3 mt-8 border-b border-line pb-2 font-display text-[15px] font-semibold text-ink first:mt-0", className)}>{children}</h3>;
}

type SaveState = { status: "idle" | "saving" | "saved" | "error"; message?: string };

function SaveStatus({ state }: { state: SaveState }) {
  return (
    <span role="status" aria-live="polite" className="inline-flex min-h-5 items-center text-xs">
      {state.status === "saving" && <span className="text-muted">Saving…</span>}
      {state.status === "saved" && <span className="inline-flex items-center gap-1 text-mint"><Check className="h-3.5 w-3.5" aria-hidden />Saved</span>}
      {state.status === "error" && <span className="text-rose">{state.message}</span>}
    </span>
  );
}

/** Save part of the preferences: applied at once (optimistically), persisted on the server, rolled back on failure. */
function usePrefsSaver() {
  const { data: me, mutate } = useSWR<Me>("/me");
  const [state, setState] = React.useState<SaveState>({ status: "idle" });
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(timer.current), []);
  const save = React.useCallback(async (patch: Partial<Preferences>) => {
    if (!me) return false;
    clearTimeout(timer.current);
    setState({ status: "saving" });
    const optimistic = { ...me.preferences, ...patch, notifications: { ...me.preferences.notifications, ...(patch.notifications ?? {}) } };
    await mutate({ ...me, preferences: optimistic }, { revalidate: false });
    try {
      const saved = await api.put<Preferences>("/me/preferences", patch);
      await mutate({ ...me, preferences: saved }, { revalidate: false });
      setState({ status: "saved" });
      timer.current = setTimeout(() => setState({ status: "idle" }), 2500);
      return true;
    } catch (e) {
      await mutate();
      setState({ status: "error", message: errorMessage(e) });
      return false;
    }
  }, [me, mutate]);
  return { save, state };
}

function ReadOnlyNote() {
  return <Notice tone="blue" className="mb-4">Only an administrator can change these platform settings. You can see them, but not edit them.</Notice>;
}

/* ----------------------------------------------------------------- profile */

function Profile({ me }: { me: Me }) {
  const { mutate } = useSWRConfig();
  const [name, setName] = React.useState(me.name ?? "");
  const [state, setState] = React.useState<SaveState>({ status: "idle" });
  const trimmed = name.replace(/\s+/g, " ").trim();
  const invalid = !trimmed ? "Enter a name." : trimmed.length > 80 ? "Use 80 characters or fewer." : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (invalid) return;
    setState({ status: "saving" });
    try {
      const updated = await api.patch<Me>("/me", { display_name: trimmed });
      setName(updated.name ?? "");
      await mutate("/me", updated, { revalidate: false });
      await mutate("/auth/status");
      setState({ status: "saved" });
    } catch (err) {
      setState({ status: "error", message: errorMessage(err) });
    }
  }

  return (
    <>
      <SectionTitle title="Public profile" description="How you appear across DevFactory: in the account menu, on your actions in the audit log, and next to anything you approve." />
      <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_200px]">
        <div className="space-y-5">
          <form onSubmit={save} className="space-y-2" noValidate>
            <Field label="Name" hint={invalid && name !== (me.name ?? "") ? <span className="text-rose">{invalid}</span> : "Up to 80 characters. Your Google name was used to start with; it is yours to change."}>
              <input className="field max-w-md" value={name} maxLength={120} onChange={(e) => { setName(e.target.value); setState({ status: "idle" }); }}
                aria-invalid={!!invalid} autoComplete="name" />
            </Field>
            <div className="flex items-center gap-3">
              <Button type="submit" variant="primary" busy={state.status === "saving"} disabled={!!invalid || trimmed === (me.name ?? "")}>Update profile</Button>
              <SaveStatus state={state} />
            </div>
          </form>
          <Field label="Email" hint="Managed by your Google account. To sign in with another address, it must be on this installation's allowlist.">
            <div className="flex max-w-md items-center gap-2">
              <input className="field font-mono text-xs" value={me.email ?? ""} readOnly aria-readonly />
              <Tag className="shrink-0">Google</Tag>
            </div>
          </Field>
          <dl className="grid max-w-md grid-cols-[140px_minmax(0,1fr)] gap-x-4 gap-y-2.5 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
            <dt className="text-muted">Username</dt><dd className="truncate font-mono text-xs leading-5 text-ink">{me.username}</dd>
            <dt className="text-muted">Role</dt><dd>{me.is_admin ? "Administrator" : "Member"}</dd>
            <dt className="text-muted">Member since</dt><dd>{dateOnly(me.created_at)}</dd>
            <dt className="text-muted">Signs in with</dt><dd>{me.identities.map((i) => PROVIDER_NAME[i.provider] ?? i.provider).join(", ") || "No linked account"}</dd>
          </dl>
        </div>
        <div className="max-md:order-first">
          <p className="label">Profile picture</p>
          <Avatar user={me} size={160} className="max-md:!h-24 max-md:!w-24" />
          <p className="mt-2 text-xs text-muted">
            {me.avatar_url ? "From your Google account. Change it there; it updates here the next time you sign in." : "Your Google account has no picture, so your initials are shown."}
          </p>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------- preferences */

const DATE_FORMATS: { id: DateFormat; label: string }[] = [
  { id: "short", label: "Short" }, { id: "iso", label: "ISO 8601" }, { id: "eu", label: "Day.Month.Year" }, { id: "us", label: "US" },
];

function timeZones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  try { return intl.supportedValuesOf?.("timeZone") ?? []; } catch { return []; }
}

function PreferencesSection({ me }: { me: Me }) {
  const { save, state } = usePrefsSaver();
  const p = me.preferences;
  const [form, setForm] = React.useState({ time_zone: p.time_zone, date_format: p.date_format, landing_page: p.landing_page });
  const zones = React.useMemo(timeZones, []);
  const browserZone = React.useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const now = React.useMemo(() => new Date().toISOString(), []);
  const dirty = form.time_zone !== p.time_zone || form.date_format !== p.date_format || form.landing_page !== p.landing_page;
  const previewZone = form.time_zone === "auto" ? undefined : form.time_zone;
  const pages = NAV.flatMap((g) => g.items);

  return (
    <>
      <SectionTitle title="Preferences" description="How times are shown and where DevFactory opens. These apply wherever you sign in." />
      <form className="max-w-xl space-y-5" onSubmit={(e) => { e.preventDefault(); void save(form); }}>
        <Field label="Time zone" hint="Every time in DevFactory is shown in this zone.">
          <select className="field" value={form.time_zone} onChange={(e) => setForm((f) => ({ ...f, time_zone: e.target.value }))}>
            <option value="auto">Automatic: this browser ({browserZone})</option>
            {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
          </select>
        </Field>
        <fieldset>
          <legend className="label">Date format</legend>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
            {DATE_FORMATS.map((f) => (
              <label key={f.id} className={cn("flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
                form.date_format === f.id ? "border-accent/60 bg-accent/[0.06]" : "border-line bg-surface hover:border-strong")}>
                <input type="radio" name="date_format" className="mt-1" checked={form.date_format === f.id} onChange={() => setForm((x) => ({ ...x, date_format: f.id }))} />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ink">{f.label}</span>
                  <span className="block truncate font-mono text-xs text-muted">{formatDateTime(now, { dateFormat: f.id, timeZone: previewZone })}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Default landing page" hint="Where you arrive after signing in or opening DevFactory.">
          <select className="field" value={form.landing_page} onChange={(e) => setForm((f) => ({ ...f, landing_page: e.target.value }))}>
            {pages.map((x) => <option key={x.href} value={x.href}>{x.label}</option>)}
          </select>
        </Field>
        <div className="flex items-center gap-3 border-t border-line pt-4">
          <Button type="submit" variant="primary" busy={state.status === "saving"} disabled={!dirty}>Save preferences</Button>
          {dirty && <Button type="button" variant="ghost" onClick={() => setForm({ time_zone: p.time_zone, date_format: p.date_format, landing_page: p.landing_page })}>Discard</Button>}
          <SaveStatus state={state} />
        </div>
      </form>
    </>
  );
}

/* -------------------------------------------------------------- appearance */

const THEMES: { id: Theme; label: string; icon: LucideIcon; hint: string }[] = [
  { id: "dark", label: "Dark", icon: Moon, hint: "The default: easy on the eyes for long sessions." },
  { id: "light", label: "Light", icon: Sun, hint: "For bright rooms and daylight." },
  { id: "system", label: "Sync with system", icon: Monitor, hint: "Follows your operating system." },
];
const ACCENTS: { id: Accent; label: string }[] = [
  { id: "violet", label: "Violet" }, { id: "coral", label: "Coral" }, { id: "cyan", label: "Cyan" }, { id: "mint", label: "Mint" },
];

function ThemePreview({ theme }: { theme: "dark" | "light" }) {
  const c = theme === "dark"
    ? { bg: "#0A0B10", panel: "#101118", line: "#20222E", ink: "#E4E6EE", faint: "#303344" }
    : { bg: "#F5F6FA", panel: "#FFFFFF", line: "#DFE1E9", ink: "#181A24", faint: "#C4C8D6" };
  return (
    <svg viewBox="0 0 120 64" className="h-full w-full" aria-hidden>
      <rect width="120" height="64" fill={c.bg} />
      <rect x="0" y="0" width="120" height="10" fill={c.panel} /><rect x="0" y="10" width="120" height="0.8" fill={c.line} />
      <rect x="0" y="10" width="26" height="54" fill={c.panel} /><rect x="26" y="10" width="0.8" height="54" fill={c.line} />
      <rect x="5" y="16" width="16" height="3" rx="1.5" fill="rgb(var(--accent))" />
      <rect x="5" y="23" width="14" height="3" rx="1.5" fill={c.faint} /><rect x="5" y="30" width="12" height="3" rx="1.5" fill={c.faint} />
      <rect x="33" y="17" width="44" height="4" rx="2" fill={c.ink} />
      <rect x="33" y="26" width="80" height="30" rx="3" fill={c.panel} stroke={c.line} strokeWidth="0.8" />
      <rect x="38" y="32" width="40" height="3" rx="1.5" fill={c.faint} /><rect x="38" y="39" width="56" height="3" rx="1.5" fill={c.faint} />
      <rect x="92" y="46" width="16" height="6" rx="2" fill="rgb(var(--accent))" />
    </svg>
  );
}

function Appearance({ me }: { me: Me }) {
  const { save, state } = usePrefsSaver();
  const p = me.preferences;
  return (
    <>
      <SectionTitle title="Appearance" description="Changes apply immediately and are saved to your account." actions={<SaveStatus state={state} />} />
      <SubTitle>Theme</SubTitle>
      <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
        {THEMES.map((t) => {
          const on = p.theme === t.id;
          return (
            <button key={t.id} role="radio" aria-checked={on} onClick={() => !on && void save({ theme: t.id })}
              className={cn("overflow-hidden rounded-lg border text-left transition-colors", on ? "border-accent ring-1 ring-accent/50" : "border-line hover:border-strong")}>
              <div className="relative h-20 border-b border-line">
                {t.id === "system" ? (
                  <div className="grid h-full grid-cols-2"><ThemePreview theme="dark" /><ThemePreview theme="light" /></div>
                ) : <ThemePreview theme={t.id} />}
              </div>
              <div className="flex items-start gap-2 bg-surface px-3 py-2.5">
                <t.icon className={cn("mt-0.5 h-4 w-4 shrink-0", on ? "text-accent" : "text-faint")} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ink">{t.label}</span>
                  <span className="block text-xs text-muted">{t.hint}</span>
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <SubTitle>Accent colour</SubTitle>
      <p className="-mt-1 mb-3 text-sm text-muted">Used for primary buttons, links, focus rings and the active item in menus. Status colours (running, passed, failed) do not change.</p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Accent colour">
        {ACCENTS.map((a) => {
          const on = p.accent === a.id;
          return (
            <button key={a.id} role="radio" aria-checked={on} onClick={() => !on && void save({ accent: a.id })}
              className={cn("flex items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3.5 text-sm transition-colors", on ? "border-strong bg-raised font-semibold text-ink" : "border-line text-muted hover:border-strong hover:text-ink")}>
              <span className="flex h-5 w-5 items-center justify-center rounded-full" style={{ background: `rgb(var(--${a.id}))` }}>
                {on && <Check className="h-3 w-3 text-canvas" strokeWidth={3} aria-hidden />}
              </span>
              {a.label}
            </button>
          );
        })}
      </div>

      <SubTitle>Density</SubTitle>
      <Choice name="density" value={p.density} onChange={(v) => void save({ density: v as Preferences["density"] })} options={[
        { id: "comfortable", label: "Comfortable", hint: "Room to breathe; the default." },
        { id: "compact", label: "Compact", hint: "Tighter tables, fields and navigation: more rows on screen." },
      ]} />

      <SubTitle>Motion</SubTitle>
      <Choice name="motion" value={p.reduced_motion} onChange={(v) => void save({ reduced_motion: v as Preferences["reduced_motion"] })} options={[
        { id: "system", label: "Follow system setting", hint: "Animations play unless your operating system asks for reduced motion." },
        { id: "reduce", label: "Reduce motion", hint: "No pulsing lamps, sliding panels or animated edges, whatever the system says." },
      ]} />
    </>
  );
}

function Choice({ name, value, options, onChange }: {
  name: string; value: string; options: { id: string; label: string; hint: string }[]; onChange: (v: string) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
      {options.map((o) => (
        <label key={o.id} className={cn("flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
          value === o.id ? "border-accent/60 bg-accent/[0.06]" : "border-line bg-surface hover:border-strong")}>
          <input type="radio" name={name} className="mt-1" checked={value === o.id} onChange={() => onChange(o.id)} />
          <span><span className="block text-sm font-semibold text-ink">{o.label}</span><span className="block text-xs text-muted">{o.hint}</span></span>
        </label>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------- notifications */

const NOTIFICATION_KINDS: { id: keyof Preferences["notifications"]; label: string; hint: string }[] = [
  { id: "agent_completion", label: "Agent completion", hint: "A workflow finished or a project was delivered." },
  { id: "failed_workflows", label: "Failed and paused workflows", hint: "A workflow failed or paused, tests or verification failed, a budget ran out, or a provider was unavailable." },
  { id: "project_activity", label: "Project activity", hint: "Merge conflicts, changes requested in review, and tool calls the permission system denied." },
  { id: "security_alerts", label: "Security alerts", hint: "New sign-ins to your account and signed-out sessions; for administrators, sign-in attempts that were turned away." },
];

function NotificationsSection({ me }: { me: Me }) {
  const { save, state } = usePrefsSaver();
  const n = me.preferences.notifications;
  return (
    <>
      <SectionTitle title="Notifications" description="Choose what appears in the bell in the top bar. DevFactory does not send email; everything stays on this installation."
        actions={<SaveStatus state={state} />} />
      <ul className="density-rows divide-y divide-line rounded-lg border border-line bg-surface">
        {NOTIFICATION_KINDS.map((k) => (
          <li key={k.id} className="flex items-start gap-4 px-4 py-3.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">{k.label}</p>
              <p className="mt-0.5 text-xs text-muted">{k.hint}</p>
            </div>
            <Switch label={k.label} checked={n[k.id]} onChange={(v) => void save({ notifications: { ...n, [k.id]: v } })} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={cn("relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors",
        checked ? "border-accent bg-accent" : "border-strong bg-raised")}>
      <span className={cn("block h-3.5 w-3.5 rounded-full shadow transition-transform", checked ? "translate-x-[18px] bg-canvas" : "translate-x-[2px] bg-muted")} />
    </button>
  );
}

/* ------------------------------------------------------------- AI & models */

function AiModels({ admin }: { admin: boolean }) {
  return (
    <>
      <SectionTitle title="AI & models" description="Which provider and model the agents use, how many run at once, and what usage costs. These are platform settings, shared by everyone on this installation." />
      {!admin && <ReadOnlyNote />}
      <SubTitle>Default provider and model</SubTitle>
      <DefaultModel admin={admin} />
      <SubTitle>Models per agent</SubTitle>
      <AgentModels />
      <SubTitle>Concurrency</SubTitle>
      <Limits admin={admin} />
      <SubTitle>Pricing</SubTitle>
      <Pricing admin={admin} />
    </>
  );
}

function DefaultModel({ admin }: { admin: boolean }) {
  const { data: providers, mutate } = useSWR<Provider[]>("/providers");
  const current = providers?.find((p) => p.is_default) ?? null;
  const [model, setModel] = React.useState<string | null>(null);
  const [state, setState] = React.useState<SaveState>({ status: "idle" });
  React.useEffect(() => setModel(null), [current?.id]);
  if (!providers) return <Loading />;
  const enabled = providers.filter((p) => p.enabled);
  if (!enabled.length) {
    return <Empty title="No model provider yet">Add one under <Link className="text-accent hover:underline" href="/settings?section=integrations">Integrations</Link>.</Empty>;
  }
  const value = model ?? current?.default_model ?? "";

  async function run(fn: () => Promise<unknown>) {
    setState({ status: "saving" });
    try { await fn(); await mutate(); setState({ status: "saved" }); } catch (e) { setState({ status: "error", message: errorMessage(e) }); }
  }
  return (
    <div className="max-w-xl space-y-4">
      <Field label="Default provider" hint="Used by every agent that does not name its own provider.">
        <select className="field" value={current?.id ?? ""} disabled={!admin}
          onChange={(e) => void run(() => api.patch(`/providers/${e.target.value}`, { is_default: true }))}>
          {!current && <option value="">Choose a provider</option>}
          {enabled.map((p) => <option key={p.id} value={p.id}>{p.name}{p.configured ? "" : " (no API key)"}</option>)}
        </select>
      </Field>
      {current && (
        <form onSubmit={(e) => { e.preventDefault(); void run(() => api.patch(`/providers/${current.id}`, { default_model: value.trim() || null })); setModel(null); }}>
          <Field label={`Default model for ${current.name}`} hint="Used by every agent that does not choose its own model. The list comes from the provider.">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <ModelPicker providerId={current.id} value={value} disabled={!admin} onChange={setModel} suggest={admin}
                  emptyLabel={current.kind === "anthropic" ? "Built-in default (claude-opus-5-5)" : "None: each agent must choose a model"} />
              </div>
              {admin && <Button type="submit" variant="primary" disabled={model === null || value === (current.default_model ?? "")}>Save</Button>}
            </div>
          </Field>
          {!current.effective_default_model && !value && <p className="mt-1.5 text-xs text-amber">No default model is set, so agents without their own model cannot run. Choose one and press Save.</p>}
        </form>
      )}
      <SaveStatus state={state} />
    </div>
  );
}

function AgentModels() {
  const { data: agents } = useSWR<AgentInfo[]>("/agents");
  const { data: providers } = useSWR<Provider[]>("/providers");
  if (!agents || !providers) return <Loading />;
  const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
  const fallback = providers.find((p) => p.is_default);
  return (
    <>
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full min-w-[640px] border-collapse">
          <thead><tr className="border-b border-line"><th className="th">Agent</th><th className="th">Provider</th><th className="th">Model</th><th className="th">Budget</th><th className="th" /></tr></thead>
          <tbody>
            {agents.map((a) => {
              const prov = a.config.provider_config_id ? byId[a.config.provider_config_id] : fallback;
              const b = [a.config.budget_usd != null ? cost(a.config.budget_usd) : null, a.config.budget_tokens != null ? `${tokens(a.config.budget_tokens)} tokens` : null].filter(Boolean).join(" · ");
              return (
                <tr key={a.role} className="border-b border-line/60 last:border-0">
                  <td className="td font-semibold">{roleName(a.role)}</td>
                  <td className="td text-muted">{prov?.name ?? "None"}{!a.config.provider_config_id && <span className="text-faint"> (default)</span>}</td>
                  <td className="td font-mono text-xs">{a.config.model ?? <span className="text-faint">{prov?.effective_default_model ?? "provider default"}</span>}</td>
                  <td className="td text-muted">{b || "No limit"}</td>
                  <td className="td text-right"><Link href={`/agents/${a.role}`} className="text-sm text-accent hover:underline">Configure</Link></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted">Each agent&apos;s provider, model, effort and budget are set on its page. A project can override them in its own settings.</p>
    </>
  );
}

function Limits({ admin }: { admin: boolean }) {
  const { data, mutate } = useSWR<PlatformSettings>("/settings");
  const [value, setValue] = React.useState<number | null>(null);
  const [state, setState] = React.useState<SaveState>({ status: "idle" });
  if (!data) return <Loading />;
  const current = value ?? data.max_concurrent_agents;
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setState({ status: "saving" });
    try {
      await api.put("/settings", { max_concurrent_agents: current });
      await mutate();
      setValue(null);
      setState({ status: "saved" });
    } catch (err) {
      setState({ status: "error", message: errorMessage(err) });
    }
  }
  return (
    <form onSubmit={save} className="max-w-xl space-y-3">
      <Field label="Agents running at the same time, across all projects" hint="Each project also has its own limit. Lower this if the machine or your provider's rate limit is under pressure. Budgets are set per project and per agent.">
        <input className="field w-32" type="number" min={1} max={16} value={current} disabled={!admin} onChange={(e) => setValue(Number(e.target.value))} />
      </Field>
      {admin && <div className="flex items-center gap-3"><Button type="submit" variant="primary" busy={state.status === "saving"} disabled={value === null || value === data.max_concurrent_agents}>Save limit</Button><SaveStatus state={state} /></div>}
    </form>
  );
}

function Pricing({ admin }: { admin: boolean }) {
  const { data: table, mutate: mutateTable } = useSWR<PriceRow[]>("/usage/pricing");
  const { data: settings, mutate } = useSWR<PlatformSettings>("/settings");
  const [form, setForm] = React.useState({ model: "", input: "", output: "" });
  const [error, setError] = React.useState<string | null>(null);
  if (!table || !settings) return <Loading />;
  async function save(pricing: PlatformSettings["pricing"]) {
    setError(null);
    try { await api.put("/settings", { pricing }); await mutate(); await mutateTable(); return true; } catch (e) { setError(errorMessage(e)); return false; }
  }
  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (await save({ ...settings!.pricing, [form.model.trim()]: { input: Number(form.input), output: Number(form.output) } })) setForm({ model: "", input: "", output: "" });
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">US dollars per million tokens, used to estimate costs on the <Link href="/usage" className="text-accent hover:underline">Usage</Link> page. Built-in prices are Anthropic list prices as of October 2026; add any other model you use, or its usage is shown in tokens only.</p>
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full min-w-[620px] border-collapse">
          <thead><tr className="border-b border-line"><th className="th">Model</th><th className="th text-right">Input</th><th className="th text-right">Output</th><th className="th text-right">Cache read</th><th className="th">Source</th><th className="th" /></tr></thead>
          <tbody>
            {table.map((r) => (
              <tr key={r.model} className="border-b border-line/60 last:border-0">
                <td className="td font-mono text-xs">{r.model}</td>
                <td className="td text-right">${r.input.toFixed(2)}</td><td className="td text-right">${r.output.toFixed(2)}</td>
                <td className="td text-right text-muted">{r.cache_read != null ? `$${r.cache_read.toFixed(2)}` : "10% of input"}</td>
                <td className="td"><Tag>{r.source === "custom" ? "entered by you" : "Anthropic list price"}</Tag></td>
                <td className="td text-right">{admin && r.source === "custom" && (
                  <Button size="sm" variant="ghost" onClick={() => { const next = { ...settings.pricing }; delete next[r.model]; void save(next); }}>Remove</Button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {admin && (
        <form onSubmit={add} className="grid max-w-2xl items-end gap-3 sm:grid-cols-[minmax(0,1fr)_120px_120px_auto]">
          <Field label="Model id"><input className="field font-mono text-xs" required value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} /></Field>
          <Field label="Input $ / 1M"><input className="field" type="number" min={0} step="0.0001" required value={form.input} onChange={(e) => setForm((f) => ({ ...f, input: e.target.value }))} /></Field>
          <Field label="Output $ / 1M"><input className="field" type="number" min={0} step="0.0001" required value={form.output} onChange={(e) => setForm((f) => ({ ...f, output: e.target.value }))} /></Field>
          <Button type="submit" variant="primary">Add price</Button>
        </form>
      )}
      {error && <ErrorNote error={error} />}
    </div>
  );
}

/* ------------------------------------------------------------ integrations */

function GoogleMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function Integrations({ me }: { me: Me }) {
  const google = me.identities.find((i) => i.provider === "google");
  return (
    <>
      <SectionTitle title="Integrations" description="The accounts and services DevFactory is connected to." />
      <SubTitle>Sign-in</SubTitle>
      <div className="flex flex-wrap items-start gap-4 rounded-lg border border-line bg-surface px-4 py-3.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-md border border-line bg-raised"><GoogleMark /></span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-semibold text-ink">Google <Status status={google ? "ok" : "not_configured"} label={google ? "Connected" : "Not connected"} /></p>
          {google && <p className="mt-0.5 font-mono text-xs text-muted">{google.email}</p>}
          {google && <p className="mt-1 text-xs text-muted">Linked {dateOnly(google.linked_at)} · last sign-in {google.last_login_at ? timeAgo(google.last_login_at) : "never"}</p>}
        </div>
        <p className="w-full text-xs text-muted sm:w-64">
          Google is how you sign in, so it cannot be disconnected here. Who may sign in is controlled by <code className="font-mono text-ink">ALLOWED_EMAILS</code> on the server.
        </p>
      </div>
      <SubTitle>GitHub</SubTitle>
      <GitHubAccount me={me} />
      <SubTitle>Model providers</SubTitle>
      <Providers admin={me.is_admin} />
    </>
  );
}

const PROVIDER_NAME: Record<string, string> = { google: "Google", github: "GitHub" };
const SCOPE_HELP: Record<string, string> = {
  "read:user": "Read your GitHub profile (name and picture).",
  "user:email": "Read your verified email addresses, to check the sign-in allowlist.",
  repo: "Read and write every repository your account can reach, public and private: code, issues, pull requests, Actions, Pages and webhooks. GitHub does not let an OAuth app be limited to chosen repositories.",
  "read:project": "Read GitHub Projects, to display them.",
  workflow: "Push changes to GitHub Actions workflow files, such as the workflow that publishes a site to GitHub Pages.",
};
const GITHUB_ERRORS: Record<string, string> = {
  cancelled: "You cancelled on GitHub. Nothing was changed.",
  state_mismatch: "That attempt expired or did not start here. Try again.",
  github_failed: "GitHub did not complete the request. Try again.",
  link_session_expired: "Your DevFactory session changed while you were on GitHub. Sign in and start again.",
  github_already_linked: "That GitHub account is already linked to a different DevFactory account. Unlink it there first.",
  github_other_linked: "A different GitHub account is already linked to your account. Unlink it before linking another.",
};
type GitHubStatus = {
  configured: boolean; linked: boolean; login: string | null; has_credential: boolean; scopes: string[]; credential_error: string | null;
  scopes_requested: { identity: string[]; repositories: string[] };
};

function ScopeList({ scopes }: { scopes: string[] }) {
  return (
    <ul className="space-y-1.5">
      {scopes.map((s) => <li key={s} className="flex gap-2 text-xs"><code className="shrink-0 font-mono text-ink">{s}</code><span className="text-muted">{SCOPE_HELP[s] ?? "Granted to DevFactory."}</span></li>)}
    </ul>
  );
}

function GitHubAccount({ me }: { me: Me }) {
  const { mutate: globalMutate } = useSWRConfig();
  const { data: gh, error, mutate } = useSWR<GitHubStatus>("/github/status");
  const [outcome, setOutcome] = useQueryParam("github");
  const [failure, setFailure] = useQueryParam("github_error");
  const [ask, dialog] = useConfirm();
  const [note, setNote] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const ident = me.identities.find((i) => i.provider === "github");
  const onlyIdentity = me.identities.length <= 1;
  const refresh = async () => { await mutate(); await globalMutate("/me"); };

  if (error) return <ErrorNote error={error} />;
  if (!gh) return <Loading />;
  if (!gh.configured) {
    return (
      <div className="rounded-lg border border-line bg-surface px-4 py-3.5 text-sm text-muted">
        GitHub is not set up on this installation. An administrator creates a GitHub OAuth app with the callback URL{" "}
        <code className="break-all font-mono text-xs text-ink">{typeof window !== "undefined" ? window.location.origin : ""}/api/auth/github/callback</code> and sets{" "}
        <code className="font-mono text-ink">GITHUB_CLIENT_ID</code> and <code className="font-mono text-ink">GITHUB_CLIENT_SECRET</code> in <code className="font-mono text-ink">.env</code>.
      </div>
    );
  }

  const start = (access: "identity" | "repositories") => ask({
    title: access === "repositories" ? "Grant repository access" : "Link your GitHub account",
    label: "Continue to GitHub",
    target: [["DevFactory account", me.email ?? me.username], ["GitHub asks you to approve", <ScopeList key="s" scopes={gh.scopes_requested[access]} />]],
    effect: access === "repositories"
      ? "GitHub shows you these permissions to approve. DevFactory then stores an access token, encrypted, and uses it only when you browse or act on a repository here. You can remove it at any time."
      : "GitHub confirms which account is yours. DevFactory stores no access token: you can sign in with GitHub, and nothing else.",
    run: async () => {
      const r = await api.post<{ authorize_url: string }>("/auth/github/link", { access });
      window.location.assign(r.authorize_url);
      await new Promise(() => undefined);  // keep the dialog busy until the browser leaves
    },
  });

  async function check() {
    setBusy(true); setNote(null);
    try { const r = await api.post<{ login: string }>("/github/verify"); setNote({ ok: true, text: `GitHub accepts the credential (signed in there as ${r.login}).` }); }
    catch (e) { setNote({ ok: false, text: errorMessage(e) }); }
    finally { setBusy(false); await refresh(); }
  }

  return (
    <div className="space-y-3">
      {dialog}
      {outcome === "linked" && <Notice tone="mint">GitHub is linked. <button className="underline" onClick={() => setOutcome(null)}>Dismiss</button></Notice>}
      {failure && <Notice tone="rose">{GITHUB_ERRORS[failure] ?? "Linking GitHub failed."} <button className="underline" onClick={() => setFailure(null)}>Dismiss</button></Notice>}
      {note && <Notice tone={note.ok ? "mint" : "rose"}>{note.text}</Notice>}
      <div className="rounded-lg border border-line bg-surface">
        <div className="flex flex-wrap items-start gap-4 px-4 py-3.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-md border border-line bg-raised"><Github className="h-5 w-5 text-ink" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">GitHub
              <Status status={!ident ? "not_configured" : gh.credential_error ? "error" : "ok"}
                label={!ident ? "Not linked" : gh.credential_error ? "Needs reconnecting" : gh.has_credential ? "Linked, with repository access" : "Linked for sign-in only"} />
            </p>
            {ident && <p className="mt-0.5 font-mono text-xs text-muted">{ident.login}{ident.email ? ` · ${ident.email}` : ""}</p>}
            {ident && <p className="mt-1 text-xs text-muted">Linked {dateOnly(ident.linked_at)}{ident.credential_granted_at ? ` · access granted ${dateTime(ident.credential_granted_at)}` : ""}{ident.credential_checked_at ? ` · last confirmed by GitHub ${timeAgo(ident.credential_checked_at)}` : ""}</p>}
            {gh.credential_error && <p className="mt-1 text-xs text-rose">{gh.credential_error} Reconnect to continue using repositories.</p>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {!ident && <Button size="sm" onClick={() => start("identity")}>Link for sign-in only…</Button>}
            {!ident && <Button size="sm" variant="primary" onClick={() => start("repositories")}>Link with repository access…</Button>}
            {ident && !gh.has_credential && <Button size="sm" variant="primary" onClick={() => start("repositories")}>Grant repository access…</Button>}
            {ident && gh.has_credential && <Button size="sm" busy={busy} onClick={check}>Check connection</Button>}
            {ident && gh.has_credential && <Button size="sm" onClick={() => start("repositories")}>Reconnect…</Button>}
          </div>
        </div>
        {ident && gh.has_credential && (
          <div className="border-t border-line px-4 py-3">
            <p className="label">Permissions granted to DevFactory</p>
            <ScopeList scopes={gh.scopes} />
            {gh.scopes.length > 0 && gh.scopes_requested.repositories.some((x) => !gh.scopes.includes(x)) && (
              <p className="mt-2 text-xs text-amber">
                DevFactory now also asks for {gh.scopes_requested.repositories.filter((x) => !gh.scopes.includes(x)).map((x) => <code key={x} className="font-mono text-ink">{x} </code>)}
                ({gh.scopes_requested.repositories.filter((x) => !gh.scopes.includes(x)).map((x) => SCOPE_HELP[x] ?? x).join(" ")}) Use Reconnect to grant it.
              </p>
            )}
            <p className="mt-2 text-xs text-muted">The token is stored encrypted, is never shown again and never reaches agents or their sandboxes. Every change DevFactory makes on GitHub asks for your confirmation first.</p>
          </div>
        )}
        {ident && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
            {gh.has_credential && <Button size="sm" variant="ghost" onClick={() => ask({
              title: "Remove repository access", label: "Remove access", danger: true,
              target: [["GitHub account", ident.login ?? ""], ["Stays linked", "yes, for sign-in"]],
              effect: "The stored token is deleted and revoked at GitHub, and webhooks you registered are removed. Connected projects stay connected, but you cannot browse or act on their repositories until you grant access again.",
              run: async () => { await api.del(`/github/access?confirm=${encodeURIComponent("remove repository access")}`); await refresh(); },
            })}>Remove repository access…</Button>}
            <Button size="sm" variant="ghost" disabled={onlyIdentity} onClick={() => ask({
              title: "Unlink GitHub", label: "Unlink GitHub", danger: true,
              target: [["GitHub account", ident.login ?? ""], ["DevFactory account", me.email ?? me.username]],
              effect: "The link is removed, any stored token is deleted and DevFactory's authorisation is revoked at GitHub. You can no longer sign in with this GitHub account until you link it again.",
              run: async () => { await api.del(`/github/link?confirm=${encodeURIComponent("unlink github")}`); await refresh(); },
            })}>Unlink GitHub…</Button>
            {onlyIdentity && <span className="text-xs text-muted">GitHub is the only way you sign in, so it cannot be unlinked.</span>}
          </div>
        )}
      </div>
      <p className="text-xs text-muted">Connect a repository to a project from the project&apos;s GitHub tab. A GitHub App with per-repository permissions would be narrower than an OAuth token; DevFactory does not support that yet.</p>
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", openai_compatible: "OpenAI-compatible endpoint" };

function Providers({ admin }: { admin: boolean }) {
  const { data, error, mutate } = useSWR<Provider[]>("/providers");
  const { data: system } = useSWR<SystemStatus>("/system/status");
  const { mutate: globalMutate } = useSWRConfig();
  const [editing, setEditing] = React.useState<Provider | "new" | null>(null);
  const [removing, setRemoving] = React.useState<Provider | null>(null);
  const [checking, setChecking] = React.useState<string | null>(null);
  const [health, setHealth] = React.useState<Record<string, { status: string; detail: string }>>({});
  const [err, setErr] = React.useState<string | null>(null);
  const refresh = async () => { await mutate(); await globalMutate("/system/status"); };

  async function check(p: Provider) {
    setChecking(p.id);
    try {
      const res = await api.post<{ status: string; detail: string }>(`/providers/${p.id}/health`);
      setHealth((h) => ({ ...h, [p.id]: res }));
    } catch (e) {
      setHealth((h) => ({ ...h, [p.id]: { status: "error", detail: errorMessage(e) } }));
    } finally {
      setChecking(null);
    }
  }

  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="space-y-3">
      {system && !system.llm_ready && (
        <Notice tone="amber">
          No provider has an API key, so agents cannot make model calls yet. {admin ? "Add a key to a provider below, or set" : "An administrator can add one, or set"}
          <code className="mx-1 font-mono">ANTHROPIC_API_KEY</code> / <code className="font-mono">OPENAI_API_KEY</code> in <code className="font-mono">.env</code> and restart the backend.
        </Notice>
      )}
      {err && <ErrorNote error={err} />}
      <Panel title="Providers" actions={admin && <Button size="sm" variant="primary" onClick={() => setEditing("new")}>Add provider</Button>}>
        <ul className="density-rows divide-y divide-line/60">
          {data.map((p) => {
            const h = health[p.id] ?? (p.last_health as { status: string; detail: string } | null);
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-3">
                <div className="min-w-[200px] flex-1">
                  <p className="flex items-center gap-2 text-sm font-semibold">{p.name}{p.is_default && <Tag>default</Tag>}{!p.enabled && <Tag>disabled</Tag>}</p>
                  <p className="text-xs text-muted">{KIND_LABEL[p.kind]}{p.base_url ? <> · <span className="font-mono">{p.base_url}</span></> : ""} · <span className="font-mono">{p.effective_default_model ?? "no default model"}</span></p>
                </div>
                <div className="w-48 text-xs">
                  <Status status={p.configured ? "configured" : "not_configured"} label={p.configured ? "Connected" : "Not connected"} />
                  <p className="mt-0.5 text-muted">
                    {p.key_source === "stored" ? <>Key stored <span className="font-mono">{p.api_key_hint}</span></> : p.key_source === "environment" ? "Key from environment" : p.kind === "openai_compatible" ? "No key (optional)" : "No API key"}
                  </p>
                </div>
                <div className="w-56 text-xs">
                  {h ? <><Status status={h.status} /><p className="mt-0.5 truncate text-muted" title={h.detail}>{h.detail}</p></> : <span className="text-faint">Not checked yet</span>}
                </div>
                <div className="flex gap-1.5">
                  <Button size="sm" busy={checking === p.id} onClick={() => check(p)}>Check connection</Button>
                  {admin && <Button size="sm" onClick={() => setEditing(p)}>Edit</Button>}
                  {admin && <Button size="sm" variant="ghost" onClick={() => setRemoving(p)}>Disconnect</Button>}
                </div>
              </li>
            );
          })}
          {!data.length && <li><Empty title="No providers">Add Anthropic, OpenAI or any OpenAI-compatible endpoint.</Empty></li>}
        </ul>
      </Panel>
      <p className="text-xs text-muted">“Check connection” makes a real request to the provider (it lists models, which costs nothing) and reports exactly what came back.</p>
      {editing && <ProviderForm provider={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await refresh(); }} />}
      {removing && (
        <Modal open onOpenChange={(o) => !o && setRemoving(null)} title={`Disconnect ${removing.name}?`}
          description="The provider and its stored API key are deleted. Agents that use it fall back to the default provider.">
          <div className="flex justify-end gap-2">
            <Button onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="danger" onClick={async () => {
              setErr(null);
              try { await api.del(`/providers/${removing.id}`); await refresh(); } catch (e) { setErr(errorMessage(e)); }
              setRemoving(null);
            }}>Disconnect</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ProviderForm({ provider, onClose, onSaved }: { provider: Provider | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = React.useState({
    name: provider?.name ?? "", kind: provider?.kind ?? "anthropic", base_url: provider?.base_url ?? "", api_key: "",
    default_model: provider?.default_model ?? "", timeout_seconds: provider?.timeout_seconds ?? 600, max_retries: provider?.max_retries ?? 4,
    is_default: provider?.is_default ?? false, enabled: provider?.enabled ?? true, confirm_external: false, clear_api_key: false,
  });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.type === "number" ? Number(e.target.value) : e.target.value }));
  const urlChanged = (form.base_url || "") !== (provider?.base_url ?? "");
  // The model list comes from the saved provider, or from a preview when the key or address is new.
  const [preview, setPreview] = React.useState<ModelList | null>(null);
  const [loadingModels, setLoadingModels] = React.useState(false);
  const usesSaved = !!provider && !form.api_key && !urlChanged && provider.configured;
  const canPreview = form.kind === "openai_compatible" ? !!form.base_url : !!form.api_key || (!!provider?.configured && !usesSaved);
  const setModel = React.useCallback((default_model: string) => setForm((f) => ({ ...f, default_model })), []);
  const needsModel = form.kind === "openai" && !form.default_model.trim() && (!!form.api_key || !!provider?.configured);

  async function loadModels() {
    if (!canPreview || loadingModels) return;
    setLoadingModels(true);
    try {
      setPreview(await api.post<ModelList>("/providers/preview-models", { kind: form.kind, api_key: form.api_key || null,
        base_url: form.base_url || null, confirm_external: form.confirm_external }));
    } catch (err) {
      setPreview({ models: [], live: false, detail: errorMessage(err) });
    } finally {
      setLoadingModels(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (needsModel) { setError("Choose a default model. OpenAI has no built-in default, and without one the agents cannot run."); return; }
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      name: form.name, base_url: form.base_url || null, default_model: form.default_model || null,
      timeout_seconds: form.timeout_seconds, max_retries: form.max_retries, is_default: form.is_default, enabled: form.enabled,
      confirm_external: form.confirm_external,
    };
    if (form.api_key) body.api_key = form.api_key;
    try {
      if (provider) await api.patch(`/providers/${provider.id}`, { ...body, clear_api_key: form.clear_api_key });
      else await api.post("/providers", { ...body, kind: form.kind });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={provider ? `Edit ${provider.name}` : "Add provider"} wide>
      <form onSubmit={save} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><input className="field" required minLength={2} value={form.name} onChange={set("name")} /></Field>
          <Field label="Type">
            <select className="field" value={form.kind} onChange={set("kind")} disabled={!!provider}>
              <option value="anthropic">Anthropic</option><option value="openai">OpenAI</option><option value="openai_compatible">OpenAI-compatible endpoint</option>
            </select>
          </Field>
        </div>
        <Field label="API key" hint={provider?.has_stored_key ? `A key is stored (${provider.api_key_hint}). Leave empty to keep it.` : "Encrypted before it is stored. It is never shown again."}>
          <input className="field font-mono" type="password" autoComplete="off" placeholder={form.kind === "openai_compatible" ? "Optional for local servers" : "sk-…"} value={form.api_key}
            onChange={(e) => { setPreview(null); set("api_key")(e); }} onBlur={() => { if (form.api_key.length >= 20) void loadModels(); }} />
        </Field>
        {provider?.has_stored_key && (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.clear_api_key} onChange={set("clear_api_key")} /> Remove the stored key</label>
        )}
        <Field label="Base URL" hint={form.kind === "openai_compatible" ? "Required, e.g. http://host.docker.internal:11434/v1 for a server on this machine." : "Leave empty for the provider's official endpoint."}>
          <input className="field font-mono text-xs" placeholder="https://…/v1" value={form.base_url} onChange={set("base_url")} required={form.kind === "openai_compatible"} />
        </Field>
        {form.base_url && urlChanged && (
          <label className="flex items-start gap-2 text-sm text-amber">
            <input type="checkbox" className="mt-1" checked={form.confirm_external} onChange={set("confirm_external")} />
            I approve sending prompts, project content and this provider&apos;s credentials to this address.
          </label>
        )}
        <Field label="Default model" hint={form.kind === "anthropic" ? "Used by every agent that does not choose its own. Empty uses claude-opus-5-5."
          : form.kind === "openai" ? "Required. Used by every agent that does not choose its own; it sets what each call costs." : "Used by every agent that does not choose its own."}>
          {usesSaved || preview || loadingModels ? (
            <ModelPicker providerId={usesSaved ? provider?.id : null} source={usesSaved ? undefined : preview} loading={loadingModels} suggest
              value={form.default_model} onChange={setModel} emptyLabel={form.kind === "anthropic" ? "Built-in default (claude-opus-5-5)" : "Choose a model"} />
          ) : (
            <div className="flex gap-2">
              <input className="field font-mono text-xs" placeholder={canPreview ? "Load the list, or type a model id" : form.kind === "openai_compatible" ? "Enter the base URL to list models" : "Enter the API key to list models"}
                value={form.default_model} onChange={set("default_model")} />
              <Button type="button" disabled={!canPreview} onClick={() => void loadModels()}>List models</Button>
            </div>
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Request timeout (s)"><input className="field" type="number" min={10} max={3600} value={form.timeout_seconds} onChange={set("timeout_seconds")} /></Field>
          <Field label="Retries on transient errors" hint="Exponential backoff; honours retry-after."><input className="field" type="number" min={0} max={10} value={form.max_retries} onChange={set("max_retries")} /></Field>
        </div>
        <div className="flex gap-5 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.is_default} onChange={set("is_default")} /> Default provider</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.enabled} onChange={set("enabled")} /> Enabled</label>
        </div>
        {error && <ErrorNote error={error} />}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" onClick={onClose}>Discard</Button>
          <Button type="submit" variant="primary" busy={busy}>{provider ? "Save provider" : "Add provider"}</Button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- security */

/** A readable device label from a user agent string. Good enough to recognise your own devices; not fingerprinting. */
function device(ua: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: "Unknown device", mobile: false };
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /curl|python|httpx/i.test(ua) ? "Script" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "macOS"
    : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  return { label: os ? `${browser} on ${os}` : browser, mobile: /Mobile|iPhone|Android/.test(ua) };
}

function Security({ me }: { me: Me }) {
  const { mutate: globalMutate } = useSWRConfig();
  const { data: sessions, error, mutate } = useSWR<SessionRow[]>("/me/sessions");
  const { data: alerts } = useSWR<Alert[]>("/me/alerts");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const others = (sessions ?? []).filter((s) => !s.current);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setErr(null);
    try { await fn(); await mutate(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(null); }
  }

  return (
    <>
      <SectionTitle title="Sessions & security" description="How you sign in, where you are signed in, and recent security events on your account." />
      <SubTitle>Authentication</SubTitle>
      <dl className="grid max-w-xl grid-cols-[160px_minmax(0,1fr)] gap-x-4 gap-y-2.5 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
        {me.identities.map((i) => (
          <React.Fragment key={i.provider}>
            <dt className="flex items-center gap-2 text-muted">{i.provider === "google" ? <GoogleMark /> : <Github className="h-5 w-5" aria-hidden />}{PROVIDER_NAME[i.provider] ?? i.provider}</dt>
            <dd className="min-w-0"><span className="block truncate font-mono text-xs leading-5">{i.login ?? i.email ?? me.email}</span>
              <span className="block text-xs text-muted">Last sign-in {i.last_login_at ? dateTime(i.last_login_at) : "never"}</span></dd>
          </React.Fragment>
        ))}
        <dt className="text-muted">Password</dt><dd className="text-muted">None. DevFactory never stores a password; your identity provider handles sign-in, including 2-step verification.</dd>
      </dl>

      <SubTitle className="flex items-center justify-between gap-3">
        <span>Sessions</span>
        {others.length > 0 && (
          <Button size="sm" variant="danger" busy={busy === "others"} onClick={() => void act("others", () => api.post("/me/sessions/revoke-others"))}>
            Sign out all other sessions
          </Button>
        )}
      </SubTitle>
      <p className="-mt-1 mb-3 text-sm text-muted">Every browser signed in to your account. Signing a session out ends it immediately, including its live updates.</p>
      {err && <div className="mb-3"><ErrorNote error={err} /></div>}
      {error ? <ErrorNote error={error} /> : !sessions ? <Loading /> : (
        <ul className="density-rows divide-y divide-line rounded-lg border border-line bg-surface">
          {sessions.map((s) => {
            const d = device(s.user_agent);
            const Icon = d.mobile ? Smartphone : Laptop;
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <Icon className={cn("h-5 w-5 shrink-0", s.current ? "text-mint" : "text-faint")} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-semibold text-ink">{d.label}{s.current && <Tag className="border-mint/40 text-mint">This device</Tag>}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {s.ip && <><span className="font-mono">{s.ip}</span> · </>}Signed in {dateTime(s.created_at)} · expires {dateOnly(s.expires_at)}
                  </p>
                </div>
                {s.current ? (
                  <Button size="sm" busy={busy === s.id} onClick={() => { setBusy(s.id); void signOut(globalMutate); }}>Sign out</Button>
                ) : (
                  <Button size="sm" variant="ghost" busy={busy === s.id} onClick={() => void act(s.id, () => api.del(`/me/sessions/${s.id}`))}>Revoke</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <SubTitle>Recent security events</SubTitle>
      {!alerts ? <Loading /> : !alerts.length ? (
        <p className="text-sm text-muted">Nothing in the last 30 days apart from the sign-in you are using now.</p>
      ) : (
        <ul className="density-rows divide-y divide-line rounded-lg border border-line bg-surface">
          {alerts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <span className={cn("h-2 w-2 shrink-0 rounded-full", a.type === "auth.login_failed" ? "bg-rose" : a.type === "auth.login" ? "bg-amber" : "bg-blue")} aria-hidden />
              <span className="min-w-0 flex-1 text-ink/90">{a.message}</span>
              <span className="shrink-0 text-xs text-faint">{dateTime(a.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/* ------------------------------------------------------------------- audit */

function Audit() {
  const { data, error } = useSWR<AuditRow[]>("/audit");
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <SectionTitle title="Audit log" description="Every sign-in, settings change and approval on this installation, newest first. Secrets are redacted before they are recorded." />
      {!data.length ? <Empty title="Nothing recorded yet" /> : (
        <div className="max-h-[calc(100vh-300px)] overflow-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[760px] border-collapse">
            <thead className="sticky top-0 bg-surface"><tr className="border-b border-line"><th className="th">Time</th><th className="th">User</th><th className="th">Action</th><th className="th">Target</th><th className="th">Detail</th></tr></thead>
            <tbody>
              {data.map((a) => (
                <tr key={a.id} className="border-b border-line/60 last:border-0">
                  <td className="td whitespace-nowrap text-2xs text-faint">{dateTime(a.created_at)}</td>
                  <td className="td">{a.username ?? "–"}</td>
                  <td className="td font-mono text-xs">{a.action}</td>
                  <td className="td text-xs text-muted">{a.target_type}{a.target_id ? ` ${a.target_id.slice(0, 8)}` : ""}</td>
                  <td className="td max-w-[420px]"><span className="block truncate font-mono text-2xs text-muted" title={JSON.stringify(a.detail)}>{Object.keys(a.detail).length ? JSON.stringify(a.detail) : ""}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
