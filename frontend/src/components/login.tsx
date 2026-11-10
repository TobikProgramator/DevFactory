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
    <main className="flex min-h-screen items-center justify-center px-4">
      <form onSubmit={submit} className="panel w-full max-w-sm p-6">
        <div className="mb-5 flex items-center gap-2.5">
          <Mark />
          <span className="text-lg font-semibold tracking-tight">DevFactory</span>
        </div>
        <h1 className="text-base font-semibold">{setup ? "Create the administrator account" : "Sign in"}</h1>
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

export function Mark() {
  // Three stations on a line: the factory's production rail.
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <rect x="1" y="1" width="20" height="20" rx="4" fill="rgb(var(--raised))" stroke="rgb(var(--strong))" />
      <path d="M5 11h12" stroke="rgb(var(--faint))" strokeWidth="1.5" />
      <circle cx="5.5" cy="11" r="2" fill="rgb(var(--teal))" />
      <circle cx="11" cy="11" r="2" fill="rgb(var(--amber))" />
      <circle cx="16.5" cy="11" r="2" fill="rgb(var(--faint))" />
    </svg>
  );
}
