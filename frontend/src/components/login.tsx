"use client";

import { Github } from "lucide-react";
import * as React from "react";

import { ErrorNote } from "./ui/primitives";

const AUTH_ERRORS: Record<string, string> = {
  not_allowed: "That Google account is not on this installation's allowlist. Ask the owner to add it to ALLOWED_EMAILS.",
  unverified_email: "Google has not verified that account's email address, so it can't be used to sign in.",
  cancelled: "Sign-in was cancelled.",
  state_mismatch: "The sign-in attempt expired or did not start here. Try again.",
  google_failed: "Google sign-in failed. Try again; if it keeps happening, check the backend logs.",
  not_configured: "Google sign-in is not configured on this installation yet.",
  github_not_configured: "GitHub sign-in is not configured on this installation yet.",
  github_failed: "GitHub sign-in failed. Try again; if it keeps happening, check the backend logs.",
  github_email_unverified: "Your GitHub account has no verified primary email address, so it can't be used to sign in. Verify one on GitHub first.",
  account_link_required: "An account with that email address already exists here. Sign in to it the way you normally do, then link GitHub under Settings → Integrations.",
  disabled: "This account has been disabled.",
};

export type GoogleProvider = { configured: boolean; allowlist_configured: boolean; redirect_uri: string };

export function Login({ google, github, dev = false, error }: { google: GoogleProvider; github?: GoogleProvider; dev?: boolean; error: string | null }) {
  const ready = google.configured && google.allowlist_configured;
  const githubReady = !!github?.configured && github.allowlist_configured;
  return (
    <main className="canvas-grid flex min-h-screen items-center justify-center px-4">
      <div className="panel w-full max-w-sm p-6 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.6)]">
        <div className="mb-6 flex items-center gap-2.5">
          <Mark size={28} />
          <span className="font-display text-xl font-bold tracking-[-0.01em]">DevFactory</span>
        </div>
        <SpectrumRule />
        <h1 className="mt-5 font-display text-lg font-semibold tracking-tight">Sign in</h1>
        {ready ? (
          <>
            <p className="mb-4 mt-1 text-sm text-muted">Only accounts on this installation&apos;s allowlist can sign in.</p>
            {error && <div className="mb-3"><ErrorNote error={AUTH_ERRORS[error] ?? "Sign-in failed. Try again."} /></div>}
            <a href="/api/auth/google/start"
              className="flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-line bg-raised text-sm font-semibold text-ink transition-colors hover:border-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
              <GoogleG />
              Continue with Google
            </a>
            {githubReady && (
              <a href="/api/auth/github/start"
                className="mt-2 flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-line bg-raised text-sm font-semibold text-ink transition-colors hover:border-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
                <Github className="h-[18px] w-[18px]" aria-hidden />
                Continue with GitHub
              </a>
            )}
          </>
        ) : (
          <SetupSteps google={google} />
        )}
        {dev && <DevSignIn />}
      </div>
    </main>
  );
}

/** Shown only when the backend runs with DEV_LOGIN=true (local development). */
function DevSignIn() {
  return (
    <form method="post" action="/api/auth/dev/login" className="mt-5 border-t border-line pt-4">
      <button type="submit"
        className="flex h-10 w-full items-center justify-center rounded-md border border-dashed border-strong bg-raised text-sm font-semibold text-ink transition-colors hover:border-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
        Sign in as dev
      </button>
      <p className="mt-2 text-xs text-muted">Development mode (DEV_LOGIN=true): signs in as the local administrator without Google.</p>
    </form>
  );
}

function SetupSteps({ google }: { google: GoogleProvider }) {
  return (
    <div className="mt-1 space-y-3 text-sm text-muted">
      <p>Sign-in uses Google, and it isn&apos;t set up on this installation yet.</p>
      <ol className="list-decimal space-y-2 pl-5">
        {!google.configured && (
          <li>
            Create an OAuth client (type <span className="text-ink">Web application</span>) in the Google Cloud console
            with this authorised redirect URI:
            <code className="mt-1 block break-all rounded bg-raised px-2 py-1 font-mono text-xs text-ink">{google.redirect_uri}</code>
          </li>
        )}
        <li>
          In <code className="font-mono text-ink">.env</code>, set
          {!google.configured && <> <code className="font-mono text-ink">GOOGLE_CLIENT_ID</code>, <code className="font-mono text-ink">GOOGLE_CLIENT_SECRET</code> and</>}
          {" "}<code className="font-mono text-ink">ALLOWED_EMAILS</code> (your Google address).
        </li>
        <li>Run <code className="font-mono text-ink">docker compose up -d backend</code> and reload this page.</li>
      </ol>
    </div>
  );
}

function GoogleG() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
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
