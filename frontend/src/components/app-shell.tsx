"use client";

import {
  Activity, Bot, Check, ChevronsUpDown, LogOut, Menu, Palette, Plug, Search, ShieldCheck, SlidersHorizontal, UserRound, X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import useSWR, { SWRConfig, useSWRConfig } from "swr";

import { fetcher, setCsrf } from "@/lib/api";
import { AUTH_CHANNEL, signOut } from "@/lib/session";
import { cn } from "@/lib/cn";
import { purposeLabel, roleName } from "@/lib/format";
import { LiveProvider, useLive } from "@/lib/live";
import { NAV, SETTINGS_NAV, type NavItem } from "@/lib/nav";
import { DEFAULT_PREFS, type Me, formatKey, useApplyPrefs, useResolvedTheme } from "@/lib/prefs";
import { HUE_TEXT, ROLE_ORDER, hueVar, roleHue } from "@/lib/roles";
import { LIVE, tone } from "@/lib/status";
import type { AgentInfo, ProjectSummary, SystemStatus } from "@/lib/types";

import { CommandPalette, openSearch } from "./command-palette";
import { type GoogleProvider, Login, Mark } from "./login";
import { Notifications } from "./notifications";
import { Avatar, type AvatarUser, displayName } from "./ui/avatar";
import { Lamp, Loading, Tag } from "./ui/primitives";
import { MenuItem, Popover } from "./ui/popover";

const COLLAPSE_KEY = "devfactory:sidebar-collapsed";
type AuthStatus = {
  authenticated: boolean; providers: { google: GoogleProvider; github?: GoogleProvider; dev?: { configured: boolean } }; user: AvatarUser | null; csrf_token: string | null;
};

/** The landing-page preference applies once per page load, so clicking Dashboard later still goes to the dashboard. */
let landed = false;

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SWRConfig value={{ fetcher, revalidateOnFocus: true, dedupingInterval: 500, shouldRetryOnError: false }}>
      <AuthGate>{children}</AuthGate>
    </SWRConfig>
  );
}

function AuthGate({ children }: { children: React.ReactNode }) {
  const { data, error } = useSWR<AuthStatus>("/auth/status", { revalidateOnFocus: false });
  const authError = useAuthError();
  const authenticated = !!data?.authenticated;
  React.useEffect(() => {
    // The server says the session is gone (signed out elsewhere, revoked, expired). Reloading drops every byte of
    // cached data and every socket, and lands on the sign-in screen.
    const onUnauth = () => { if (authenticated) window.location.reload(); };
    window.addEventListener("devfactory:unauthenticated", onUnauth);
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel(AUTH_CHANNEL);
      bc.onmessage = (e) => { if (e.data === "signed-out" && authenticated) window.location.replace("/"); };
    } catch { /* unsupported */ }
    return () => { window.removeEventListener("devfactory:unauthenticated", onUnauth); bc?.close(); };
  }, [authenticated]);

  if (error) {
    return (
      <main className="canvas-grid flex min-h-screen items-center justify-center px-4">
        <div className="panel max-w-md p-6">
          <Mark />
          <h1 className="mt-4 font-display text-lg font-semibold">The DevFactory backend is not reachable</h1>
          <p className="mt-2 text-sm text-muted">
            Start the platform with <code className="font-mono text-ink">docker compose up -d</code> and reload this
            page. Details: {error instanceof Error ? error.message : String(error)}
          </p>
        </div>
      </main>
    );
  }
  if (!data) return <Loading label="Connecting" />;
  if (data.csrf_token) setCsrf(data.csrf_token);
  if (!data.authenticated || !data.user) {
    return <Login google={data.providers.google} github={data.providers.github} dev={!!data.providers.dev?.configured} error={authError} />;
  }
  return <SignedIn user={data.user}>{children}</SignedIn>;
}

function SignedIn({ user, children }: { user: AvatarUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const { data: me } = useSWR<Me>("/me", { revalidateOnFocus: false });
  const [drawer, setDrawer] = React.useState(false);
  const [collapsed, toggleCollapsed] = useCollapsed();
  const theme = useResolvedTheme();
  useApplyPrefs(me?.preferences);
  React.useEffect(() => setDrawer(false), [pathname]);
  React.useEffect(() => {
    if (landed || !me) return;
    landed = true;
    const target = me.preferences.landing_page;
    if (pathname === "/" && target !== "/" && !window.location.search) router.replace(target);
  }, [me, pathname, router]);

  const onSignOut = React.useCallback(() => signOut(mutate), [mutate]);

  const shown: AvatarUser = me ?? user;
  return (
    <LiveProvider>
      <div className="flex h-screen flex-col overflow-hidden">
        <Header user={shown} isAdmin={me?.is_admin ?? false} onSignOut={onSignOut}
          onMenu={() => (window.matchMedia("(min-width: 768px)").matches ? toggleCollapsed() : setDrawer(true))} />
        <div className="flex min-h-0 flex-1">
          <Sidebar collapsed={collapsed} drawerOpen={drawer} onCloseDrawer={() => setDrawer(false)} />
          <main className="app-main canvas-grid min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-6 py-5 max-md:px-4 max-md:py-4">
            {/* Re-mounts the page when the route or how dates and charts render changes. */}
            <div key={`${pathname}|${formatKey(me?.preferences ?? DEFAULT_PREFS)}|${theme}`} className="page-enter mx-auto max-w-[1440px]">
              <React.Suspense fallback={<Loading />}>{children}</React.Suspense>
            </div>
          </main>
        </div>
      </div>
    </LiveProvider>
  );
}

function useCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = React.useState(false);
  React.useEffect(() => {
    // An explicit choice wins; with none, narrow screens start with the compact rail.
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(COLLAPSE_KEY); } catch { /* storage unavailable */ }
    setCollapsed(stored != null ? stored === "1" : window.innerWidth < 1100);
  }, []);
  const toggle = React.useCallback(() => {
    setCollapsed((c) => {
      try { window.localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1"); } catch { /* ignore */ }
      return !c;
    });
  }, []);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "[" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.closest(".monaco-editor"))) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);
  return [collapsed, toggle];
}

/* ------------------------------------------------------------------ header */

function Header({ user, isAdmin, onSignOut, onMenu }: { user: AvatarUser; isAdmin: boolean; onSignOut: () => Promise<void>; onMenu: () => void }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 max-sm:px-2">
      <button onClick={onMenu} aria-label="Toggle navigation" title="Toggle navigation ( [ )"
        className="rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-ink">
        <Menu className="h-[18px] w-[18px]" />
      </button>
      <Link href="/" className="flex shrink-0 items-center gap-2 rounded-md px-1 py-1" aria-label="DevFactory dashboard">
        <Mark />
      </Link>
      <React.Suspense fallback={<span className="text-sm font-semibold">DevFactory</span>}>
        <ContextSwitcher />
      </React.Suspense>
      <div className="ml-auto flex items-center gap-1.5">
        <button onClick={openSearch}
          className="flex h-8 w-[280px] items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-left text-sm text-faint transition-colors hover:border-strong max-lg:w-[200px] max-md:w-8 max-md:justify-center max-md:border-0 max-md:bg-transparent max-md:px-0"
          aria-label="Search or jump to (press /)">
          <Search className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate max-md:hidden">Search or jump to…</span>
          <kbd className="rounded border border-line px-1.5 font-mono text-2xs max-md:hidden">/</kbd>
        </button>
        <span className="mx-1 h-5 w-px bg-line max-lg:hidden" aria-hidden />
        <WorkforceSpectrum />
        <SystemStatusMenu />
        <Notifications />
        <UserMenu user={user} isAdmin={isAdmin} onSignOut={onSignOut} />
      </div>
      <PaletteMount />
    </header>
  );
}

/** Which project the current page is about: the project route itself, or the ?project= of a cross-project page. */
function useProjectContext(): string | null {
  const pathname = usePathname();
  const params = useSearchParams();
  const m = pathname.match(/^\/projects\/([0-9a-f-]{36})/);
  return m?.[1] ?? params.get("project") ?? null;
}

function PaletteMount() {
  return <React.Suspense fallback={null}><PaletteWithContext /></React.Suspense>;
}
function PaletteWithContext() {
  const pid = useProjectContext();
  return <CommandPalette projectId={pid && pid !== "all" ? pid : null} />;
}

/** GitHub's "owner / repo" breadcrumb: the current project, switchable in place. */
function ContextSwitcher() {
  const pathname = usePathname();
  const params = useSearchParams();
  const pid = useProjectContext();
  const { data: projects } = useSWR<ProjectSummary[]>("/projects");
  const current = projects?.find((p) => p.id === pid);
  const section = [...NAV.flatMap((g) => g.items), SETTINGS_NAV].find((n) => n.href !== "/" && pathname.startsWith(n.href));
  const onProjectPage = pathname.startsWith("/projects/") && !!current;
  const hrefFor = (id: string) => {
    if (onProjectPage) return `/projects/${id}${params.get("tab") ? `?tab=${params.get("tab")}` : ""}`;
    const next = new URLSearchParams(params.toString());
    next.set("project", id);
    return `${pathname}?${next.toString()}`;
  };
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
      {section && !onProjectPage && (
        <Link href={section.href} className="truncate rounded-md px-1.5 py-1 font-semibold text-ink hover:bg-raised max-sm:hidden">{section.label}</Link>
      )}
      {!section && !onProjectPage && <span className="px-1 font-semibold text-ink max-sm:hidden">DevFactory</span>}
      {(onProjectPage || (current && section)) && projects && (
        <>
          {onProjectPage && <Link href="/projects" className="rounded-md px-1.5 py-1 text-muted hover:bg-raised hover:text-ink max-sm:hidden">Projects</Link>}
          <span className="text-faint max-sm:hidden" aria-hidden>/</span>
          <Popover label="Switch project" align="start" className="w-72 p-1"
            trigger={({ toggle, ref, open }) => (
              <button ref={ref} onClick={toggle} aria-expanded={open}
                className={cn("flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 font-semibold text-ink hover:bg-raised", open && "bg-raised")}>
                <span className="truncate max-w-[220px] max-sm:max-w-[120px]">{current?.name ?? "Select project"}</span>
                <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
              </button>
            )}>
            {(close) => (
              <div>
                <p className="px-2.5 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Switch project</p>
                {projects.map((p) => (
                  <Link key={p.id} href={hrefFor(p.id)} onClick={close}
                    className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-ink/90 hover:bg-raised hover:text-ink">
                    <Lamp status={p.is_running ? "running" : p.status} />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {p.id === pid && <Check className="h-3.5 w-3.5 text-accent" aria-hidden />}
                  </Link>
                ))}
                <div className="mt-1 border-t border-line pt-1">
                  <MenuItem href="/projects">All projects</MenuItem>
                </div>
              </div>
            )}
          </Popover>
        </>
      )}
    </nav>
  );
}

function SystemStatusMenu() {
  const { connected } = useLive();
  const { data } = useSWR<SystemStatus>("/system/status", { refreshInterval: 20_000 });
  const lamps: { label: string; status: string; title: string }[] = [
    { label: "Database", status: data?.database ?? "pending", title: "PostgreSQL" },
    { label: "Redis", status: data?.redis ?? "pending", title: "Event bus and queues" },
    { label: "Sandbox", status: !data ? "pending" : data.runner !== "ok" ? "error" : data.sandbox_image === "ready" ? "ok" : data.sandbox_image,
      title: data?.sandbox_detail || "Isolated Docker execution service" },
    { label: "Models", status: !data ? "pending" : data.llm_ready ? "ok" : "not_configured",
      title: data?.llm_ready ? `Configured: ${data.providers_configured.join(", ")}` : "No model provider has an API key yet" },
    { label: "Live updates", status: connected ? "ok" : "error", title: "WebSocket event stream" },
  ];
  const bad = lamps.filter((l) => l.status !== "ok" && l.status !== "pending");
  const worst = bad.some((l) => tone(l.status) === "rose") ? "rose" : bad.length ? "amber" : "mint";
  return (
    <>
      {data && !data.llm_ready && (
        <Link href="/settings?section=integrations" className="mr-1 whitespace-nowrap rounded-md border border-amber/30 bg-amber/[0.06] px-2 py-1 text-xs font-medium text-amber transition-colors hover:bg-amber/10 max-lg:hidden">
          Add a model key
        </Link>
      )}
      <Popover label="System status" className="w-72 p-1"
        trigger={({ toggle, ref, open }) => (
          <button ref={ref} onClick={toggle} aria-expanded={open}
            aria-label={bad.length ? `System status: ${bad.length} need attention` : "System status: all services healthy"}
            className={cn("relative rounded-md p-1.5 text-muted transition-colors hover:bg-raised hover:text-ink", open && "bg-raised text-ink")}>
            <Activity className="h-4 w-4" />
            <span className={cn("absolute right-1 top-1 h-2 w-2 rounded-full border-2 border-surface",
              worst === "rose" ? "bg-rose" : worst === "amber" ? "bg-amber" : "bg-mint")} aria-hidden />
          </button>
        )}>
        {() => (
          <div>
            <p className="px-2.5 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">System status</p>
            {lamps.map((l) => (
              <div key={l.label} className="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm" title={l.title}>
                <Lamp status={l.status} />
                <span className="flex-1 text-ink/90">{l.label}</span>
                <span className="text-xs text-muted">{l.status === "ok" ? "Healthy" : l.status.replace(/_/g, " ")}</span>
              </div>
            ))}
            {data && !data.llm_ready && (
              <div className="mt-1 border-t border-line pt-1"><MenuItem href="/settings?section=integrations">Add a model provider key</MenuItem></div>
            )}
          </div>
        )}
      </Popover>
    </>
  );
}

/** The ?auth_error= code the sign-in callback redirects back with, read once and removed from the address bar. */
function useAuthError(): string | null {
  const [code, setCode] = React.useState<string | null>(null);
  React.useEffect(() => {
    const url = new URL(window.location.href);
    const err = url.searchParams.get("auth_error");
    if (!err) return;
    setCode(err);
    url.searchParams.delete("auth_error");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, []);
  return code;
}

const ACCOUNT_LINKS = [
  { section: "profile", label: "Your profile", icon: UserRound },
  { section: "preferences", label: "Preferences", icon: SlidersHorizontal },
  { section: "appearance", label: "Appearance", icon: Palette },
  { section: "ai", label: "AI & models", icon: Bot },
  { section: "integrations", label: "Integrations", icon: Plug },
  { section: "security", label: "Sessions & security", icon: ShieldCheck },
] as const;

/** GitHub's account menu: who you are, your settings, and sign out. */
function UserMenu({ user, isAdmin, onSignOut }: { user: AvatarUser; isAdmin: boolean; onSignOut: () => Promise<void> }) {
  const [signingOut, setSigningOut] = React.useState(false);
  const name = displayName(user);
  return (
    <Popover label="Account" className="w-72 p-1 max-sm:fixed max-sm:inset-x-3 max-sm:top-14 max-sm:w-auto"
      trigger={({ toggle, ref, open }) => (
        <button ref={ref} onClick={toggle} aria-expanded={open} aria-haspopup="dialog" aria-label={`Account menu for ${name}`}
          className={cn("ml-0.5 rounded-full ring-offset-2 ring-offset-surface transition-shadow hover:ring-2 hover:ring-strong", open && "ring-2 ring-accent/60")}>
          <Avatar user={user} size={28} />
        </button>
      )}>
      {(close) => (
        <div>
          <div className="flex items-center gap-3 px-2.5 pb-2.5 pt-2">
            <Avatar user={user} size={40} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate font-display text-[15px] font-semibold text-ink">
                <span className="truncate">{name}</span>{isAdmin && <Tag className="shrink-0">Admin</Tag>}
              </p>
              {user.email && <p className="truncate font-mono text-2xs text-muted">{user.email}</p>}
            </div>
          </div>
          <div className="border-t border-line py-1">
            {ACCOUNT_LINKS.map(({ section, label, icon: Icon }) => (
              <MenuItem key={section} href={`/settings?section=${section}`} onClick={close}>
                <Icon className="h-4 w-4 text-faint" aria-hidden />{label}
              </MenuItem>
            ))}
          </div>
          <div className="border-t border-line pt-1">
            <MenuItem className="hover:!bg-rose/10 hover:!text-rose"
              onClick={() => { if (signingOut) return; setSigningOut(true); void onSignOut(); }}>
              <LogOut className="h-4 w-4 text-faint" aria-hidden />{signingOut ? "Signing out…" : "Sign out"}
            </MenuItem>
          </div>
        </div>
      )}
    </Popover>
  );
}

/** The signature strip: one segment per agent, in its own hue, lit while that agent is working. */
function WorkforceSpectrum() {
  const { data } = useSWR<AgentInfo[]>("/agents", { refreshInterval: 5000 });
  const byRole = new Map((data ?? []).map((a) => [a.role, a]));
  const working = (data ?? []).filter((a) => LIVE.has(a.status) || a.status === "waiting").length;
  return (
    <Link href="/agents" className="group mr-1 flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-raised max-lg:hidden"
      aria-label={data ? `Agents: ${working} of ${ROLE_ORDER.length} working` : "Agents"}>
      <span className="flex items-center gap-[3px]" aria-hidden>
        {ROLE_ORDER.map((role) => {
          const a = byRole.get(role);
          const on = !!a && (LIVE.has(a.status) || a.status === "waiting");
          const title = `${roleName(role)}: ${on ? (a?.current ? (a.current.task_key ? `${a.current.task_key} ${a.current.task_title}` : purposeLabel(a.current.purpose)) : a?.status) : "idle"}`;
          return (
            <span key={role} title={title} className={cn("block h-4 w-[6px] rounded-[2px]", on && "seg-live")}
              style={{ background: on ? hueVar(roleHue(role)) : "rgb(var(--strong) / 0.7)" }} />
          );
        })}
      </span>
      <span className="whitespace-nowrap text-xs text-muted group-hover:text-ink">
        {data ? (working ? <><span className="font-semibold text-ink">{working}</span> working</> : "All idle") : "Agents"}
      </span>
    </Link>
  );
}

/* ----------------------------------------------------------------- sidebar */

function Sidebar({ collapsed, drawerOpen, onCloseDrawer }: { collapsed: boolean; drawerOpen: boolean; onCloseDrawer: () => void }) {
  const pathname = usePathname();
  // Below md the sidebar is an off-canvas drawer and always shows labels; from md up it is a rail the user can collapse.
  const c = collapsed;
  React.useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCloseDrawer(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen, onCloseDrawer]);
  return (
    <>
      <div aria-hidden onClick={onCloseDrawer}
        className={cn("fixed inset-0 z-40 bg-[#05060A]/70 transition-opacity duration-200 md:hidden",
          drawerOpen ? "opacity-100" : "pointer-events-none opacity-0")} />
      <aside aria-label="Navigation"
        className={cn("flex shrink-0 flex-col border-r border-line bg-surface",
          "max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:w-[264px] max-md:shadow-[16px_0_40px_-12px_rgb(0_0_0/0.6)]",
          "max-md:transition-transform max-md:duration-200 max-md:ease-out",
          drawerOpen ? "max-md:translate-x-0" : "max-md:-translate-x-full",
          "md:transition-[width] md:duration-200 md:ease-out", c ? "md:w-[56px]" : "md:w-[220px]")}>
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3.5 md:hidden">
          <Mark />
          <span className="font-display text-[15px] font-semibold">DevFactory</span>
          <button onClick={onCloseDrawer} aria-label="Close navigation" className="ml-auto rounded-md p-1.5 text-muted hover:bg-raised hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-3" aria-label="Main">
          {NAV.map(({ group, items }, gi) => (
            <div key={group} className={cn(gi > 0 && "mt-4")}>
              <p className={cn("mb-1 px-2.5 text-2xs font-semibold uppercase tracking-[0.07em] text-faint/80", c && "md:sr-only")}>{group}</p>
              {gi > 0 && c && <div aria-hidden className="mx-2 mb-2 hidden h-px bg-line md:block" />}
              {items.map((item) => <NavLink key={item.href} item={item} pathname={pathname} collapsed={c} />)}
            </div>
          ))}
        </nav>
        <div className="border-t border-line p-2">
          <NavLink item={SETTINGS_NAV} pathname={pathname} collapsed={c} />
        </div>
      </aside>
    </>
  );
}

function NavLink({ item, pathname, collapsed }: { item: NavItem; pathname: string; collapsed: boolean }) {
  const { href, label, icon: Icon, hue } = item;
  const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
  return (
    <Link href={href} title={label} aria-current={active ? "page" : undefined}
      className={cn("nav-link group relative mb-px flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150 md:h-8",
        collapsed && "md:justify-center md:px-0",
        active ? "bg-raised font-semibold text-ink" : "font-medium text-muted hover:bg-raised/60 hover:text-ink")}>
      {active && <span className="absolute -left-2 top-2 h-4 w-[3px] rounded-r-full bg-accent" aria-hidden />}
      <Icon className={cn("h-4 w-4 shrink-0 transition-colors duration-150", active ? HUE_TEXT[hue] : "text-faint group-hover:text-muted")} aria-hidden />
      <span className={cn("truncate", collapsed && "md:hidden")}>{label}</span>
      {href === "/attention" && <NeedsYouCount collapsed={collapsed} />}
    </Link>
  );
}

/** How many things wait for the person, on the "Needs you" link. Only items that need an action count. */
function NeedsYouCount({ collapsed }: { collapsed: boolean }) {
  const { data } = useSWR<{ severity: string }[]>("/attention", { refreshInterval: 20_000 });
  const n = (data ?? []).filter((i) => i.severity === "action").length;
  if (!n) return null;
  return (
    <span className={cn("ml-auto rounded-full bg-amber/15 px-1.5 font-mono text-2xs leading-4 text-amber",
      collapsed && "md:absolute md:right-0.5 md:top-0.5 md:ml-0")} aria-label={`${n} need you`}>{n}</span>
  );
}
