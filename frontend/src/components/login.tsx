"use client";

import * as React from "react";

import { api, errorMessage, setCsrf } from "@/lib/api";

import { Button, ErrorNote, Field } from "./ui/primitives";

export function Login({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [username, setUsername] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ csrf_token: string }>(setup ? "/auth/setup" : "/auth/login", { username, password });
      setCsrf(res.csrf_token);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="canvas-grid flex min-h-screen items-center justify-center px-4">
      <form onSubmit={submit} className="panel w-full max-w-sm p-6 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.6)]">
        <div className="mb-6 flex items-center gap-2.5">
          <Mark size={28} />
          <span className="font-display text-xl font-bold tracking-[-0.01em]">DevFactory</span>
        </div>
        <SpectrumRule />
        <h1 className="mt-5 font-display text-lg font-semibold tracking-tight">{setup ? "Create the administrator account" : "Sign in"}</h1>
        <p className="mb-4 mt-1 text-sm text-muted">
          {setup
            ? "This installation has no account yet. The account you create here is stored locally on this machine."
            : "Use the account created when this installation was set up."}
        </p>
        <div className="space-y-3">
          <Field label="Username">
            <input className="field" autoFocus autoComplete="username" value={username}
              onChange={(e) => setUsername(e.target.value)} required minLength={3} />
          </Field>
          <Field label="Password" hint={setup ? "At least 10 characters." : undefined}>
            <input className="field" type="password" autoComplete={setup ? "new-password" : "current-password"}
              value={password} onChange={(e) => setPassword(e.target.value)} required minLength={setup ? 10 : 1} />
          </Field>
          {error && <ErrorNote error={error} />}
          <Button type="submit" variant="primary" busy={busy} className="w-full">
            {setup ? "Create account" : "Sign in"}
          </Button>
        </div>
      </form>
    </main>
  );
}

export function Mark({ size = 22 }: { size?: number }) {
  // Three stations on a line: the factory's production rail, lit in the first three role hues.
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden className="shrink-0">
      <rect x="0.5" y="0.5" width="21" height="21" rx="6" fill="rgb(var(--raised))" stroke="rgb(var(--strong))" />
      <path d="M5 11h12" stroke="rgb(var(--strong))" strokeWidth="1.5" />
      <rect x="3" y="9" width="4" height="4" rx="1.3" fill="rgb(var(--violet))" />
      <rect x="9" y="9" width="4" height="4" rx="1.3" fill="rgb(var(--coral))" />
      <rect x="15" y="9" width="4" height="4" rx="1.3" fill="rgb(var(--cyan))" />
    </svg>
  );
}

/** The ten role hues as one quiet rule: the workforce, at rest. */
function SpectrumRule() {
  const hues = ["violet", "blue", "pink", "indigo", "coral", "cyan", "amber", "mint", "rose", "orange"];
  return (
    <div className="flex gap-[3px]" aria-hidden>
      {hues.map((h) => <span key={h} className="h-1 flex-1 rounded-full" style={{ background: `rgb(var(--${h}) / 0.35)` }} />)}
    </div>
  );
}
