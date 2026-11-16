"use client";

import type { ScopedMutator } from "swr";

import { api, setCsrf } from "./api";

export const AUTH_CHANNEL = "devfactory-auth";

/** Tell other open tabs that this browser signed out, so they drop their data too. */
export function broadcastSignedOut() {
  try {
    const bc = new BroadcastChannel(AUTH_CHANNEL);
    bc.postMessage("signed-out");
    bc.close();
  } catch { /* BroadcastChannel unavailable: other tabs find out on their next request or socket check */ }
}

/**
 * Sign out of this browser: end the server session, drop the CSRF token and every cached response, tell the other
 * tabs, then reload onto the sign-in screen so no data, socket or timer survives.
 */
export async function signOut(mutate: ScopedMutator): Promise<void> {
  try { await api.post("/auth/logout"); } catch { /* already signed out on the server */ }
  setCsrf(null);
  await mutate(() => true, undefined, { revalidate: false });
  broadcastSignedOut();
  window.location.replace("/");
}
