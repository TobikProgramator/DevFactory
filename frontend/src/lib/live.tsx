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

    const revalidate = () => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        void mutate((key) => typeof key === "string" && !key.startsWith("/auth"), undefined, { revalidate: true });
      }, 700);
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
          revalidate();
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
