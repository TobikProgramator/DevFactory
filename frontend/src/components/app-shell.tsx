"use client";

import {
  Activity, Boxes, CircleDollarSign, FlaskConical, FolderKanban, GitBranch, LayoutDashboard, LogOut, Settings,
  SquareKanban, SquareTerminal, Users, Workflow,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as React from "react";
import useSWR, { SWRConfig } from "swr";

import { api, fetcher, setCsrf } from "@/lib/api";
import { cn } from "@/lib/cn";
import { LiveProvider, useLive } from "@/lib/live";
import type { SystemStatus } from "@/lib/types";

import { Login, Mark } from "./login";
import { Lamp, Loading } from "./ui/primitives";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/projects", label: "Projects", icon: FolderKanban },
  { href: "/agents", label: "Agent workforce", icon: Users },
  { href: "/tasks", label: "Task board", icon: SquareKanban },
  { href: "/orchestration", label: "Orchestration", icon: Workflow },
  { href: "/workspace", label: "Development workspace", icon: SquareTerminal },
  { href: "/testing", label: "Testing & QA", icon: FlaskConical },
  { href: "/git", label: "Git & changes", icon: GitBranch },
  { href: "/environments", label: "Execution environments", icon: Boxes },
  { href: "/usage", label: "Usage & costs", icon: CircleDollarSign },
  { href: "/settings", label: "Settings", icon: Settings },
];

type AuthStatus = {
  setup_required: boolean; authenticated: boolean; user: { id: string; username: string } | null;
  csrf_token: string | null;
};

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <SWRConfig value={{ fetcher, revalidateOnFocus: true, dedupingInterval: 500, shouldRetryOnError: false }}>
      <AuthGate>{children}</AuthGate>
    </SWRConfig>
  );
}

function AuthGate({ children }: { children: React.ReactNode }) {
  const { data, error, mutate } = useSWR<AuthStatus>("/auth/status", { revalidateOnFocus: false });
  React.useEffect(() => {
    const onUnauth = () => void mutate();
    window.addEventListener("devfactory:unauthenticated", onUnauth);
    return () => window.removeEventListener("devfactory:unauthenticated", onUnauth);
  }, [mutate]);

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="panel max-w-md p-6">
          <h1 className="text-base font-semibold">The DevFactory backend is not reachable</h1>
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
  if (data.setup_required || !data.authenticated) {
    return <Login setup={data.setup_required} onDone={() => void mutate()} />;
  }
  return (
    <LiveProvider>
      <div className="flex h-screen overflow-hidden">
        <Sidebar username={data.user?.username ?? ""} onLogout={async () => { await api.post("/auth/logout"); setCsrf(null); void mutate(); }} />
        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar />
          <main className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <React.Suspense fallback={<Loading />}>{children}</React.Suspense>
          </main>
        </div>
      </div>
    </LiveProvider>
  );
}

function Sidebar({ username, onLogout }: { username: string; onLogout: () => void }) {
  const pathname = usePathname();
  return (
    <aside className="flex w-[232px] shrink-0 flex-col border-r border-line bg-surface max-md:w-14">
      <Link href="/" className="flex h-12 items-center gap-2.5 border-b border-line px-4 max-md:justify-center max-md:px-0">
        <Mark />
        <span className="text-base font-semibold tracking-tight max-md:hidden">DevFactory</span>
      </Link>
      <nav className="flex-1 overflow-y-auto p-2" aria-label="Main">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <Link key={href} href={href} title={label} aria-current={active ? "page" : undefined}
              className={cn("relative mb-0.5 flex h-8 items-center gap-2.5 rounded px-2.5 text-sm transition-colors max-md:justify-center max-md:px-0",
                active ? "bg-raised font-medium text-ink" : "text-muted hover:bg-raised/60 hover:text-ink")}>
              {active && <span className="absolute left-0 top-1.5 h-5 w-0.5 rounded-full bg-amber" aria-hidden />}
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="truncate max-md:hidden">{label}</span>
            </Link>
          );
        })}
      </nav>
      <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2.5 max-md:justify-center">
        <span className="truncate text-xs text-muted max-md:hidden">Signed in as {username}</span>
        <button onClick={onLogout} title="Sign out" aria-label="Sign out"
          className="rounded p-1 text-muted hover:bg-raised hover:text-ink">
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </aside>
  );
}

function Topbar() {
  const { connected } = useLive();
  const { data } = useSWR<SystemStatus>("/system/status", { refreshInterval: 20_000 });
  const lamps: { label: string; status: string; title: string }[] = [
    { label: "Database", status: data?.database ?? "pending", title: "PostgreSQL" },
    { label: "Redis", status: data?.redis ?? "pending", title: "Redis" },
    { label: "Sandbox", status: !data ? "pending" : data.runner !== "ok" ? "error" : data.sandbox_image === "ready" ? "ok" : data.sandbox_image,
      title: data?.sandbox_detail || "Isolated Docker execution service" },
    { label: "Models", status: !data ? "pending" : data.llm_ready ? "ok" : "not_configured",
      title: data?.llm_ready ? `Configured: ${data.providers_configured.join(", ")}` : "No model provider has an API key yet" },
  ];
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-line bg-surface px-6">
      <div className="flex items-center gap-4 overflow-x-auto">
        {lamps.map((l) => (
          <span key={l.label} title={l.title} className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted">
            <Lamp status={l.status} />
            {l.label}
            {l.status !== "ok" && l.status !== "pending" && (
              <span className="text-faint">{l.status.replace(/_/g, " ")}</span>
            )}
          </span>
        ))}
        {data && !data.llm_ready && (
          <Link href="/settings" className="whitespace-nowrap text-xs text-amber underline underline-offset-2">
            Add a provider key to run agents
          </Link>
        )}
      </div>
      <span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted" title="WebSocket event stream">
        <Activity className={cn("h-3.5 w-3.5", connected ? "text-teal" : "text-coral")} aria-hidden />
        {connected ? "Live" : "Reconnecting"}
      </span>
    </header>
  );
}
