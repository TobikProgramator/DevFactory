"use client";

import * as React from "react";
import { useSWRConfig } from "swr";

import type { EventItem } from "./types";

type LiveState = { connected: boolean; events: EventItem[] };
const LiveContext = React.createContext<LiveState>({ connected: false, events: [] });

function socketUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_WS_URL;
  if (explicit) return explicit;
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${window.location.hostname}:8000/ws`;
}

/**
 * One WebSocket for the whole app. Every event is real backend activity; on arrival we keep it for the
 * feeds and revalidate SWR caches (throttled) so every view reflects the new state.
 */
const STATIC_PREFIXES = ["/auth", "/me", "/settings", "/usage/pricing", "/providers"];

function refreshable(key: string, withGithub: boolean): boolean {
  if (STATIC_PREFIXES.some((p) => key.startsWith(p))) return false;
  if (key.includes("/github")) return withGithub;
  return true;
}

export function LiveProvider({ children }: { children: React.ReactNode }) {
  const { mutate } = useSWRConfig();
  const [state, setState] = React.useState<LiveState>({ connected: false, events: [] });

  React.useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    let attempt = 0;

    let github = false;

    /**
     * Refetch what a live event may have changed, in the background.
     *
     * The data on screen stays where it is until the fresh copy arrives: the one-argument form of mutate only
     * revalidates. (Passing `undefined` as data would empty every cache entry first, so each event would blank
     * the page to its loading state and replay its entrance animation.) Events arrive in bursts while agents
     * work, so refreshes are grouped into at most one per interval, and data that agent work cannot change
     * (the account, settings, model lists, and GitHub unless the event came from GitHub) is left alone.
     */
    const revalidate = (event?: EventItem) => {
      if (event?.type?.startsWith("github_")) github = true;
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        const withGithub = github;
        github = false;
        void mutate((key) => typeof key === "string" && refreshable(key, withGithub));
      }, 1200);
    };

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(socketUrl());
      ws.onopen = () => {
        attempt = 0;
        setState((s) => ({ ...s, connected: true }));
        revalidate();
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 25_000);
      };
      ws.onmessage = (msg) => {
        try {
          const event = JSON.parse(msg.data) as EventItem;
          if (!event.created_at) event.created_at = new Date().toISOString();
          if (event.type !== "agent_activity") {
            setState((s) => ({ ...s, events: [event, ...s.events].slice(0, 300) }));
          }
          revalidate(event);
        } catch { /* ignore malformed frames */ }
      };
      ws.onclose = (ev) => {
        if (ping) clearInterval(ping);
        setState((s) => ({ ...s, connected: false }));
        // 4401: the session ended (signed out here or elsewhere, revoked, expired). Stop and hand over to sign-in.
        if (ev.code === 4401) {
          closed = true;
          window.dispatchEvent(new Event("devfactory:unauthenticated"));
          return;
        }
        if (!closed) retry = setTimeout(connect, Math.min(15_000, 1000 * 2 ** attempt++));
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (pending) clearTimeout(pending);
      if (ping) clearInterval(ping);
      ws?.close();
    };
  }, [mutate]);

  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}

export function useLive() {
  return React.useContext(LiveContext);
}
