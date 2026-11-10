"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Loader2, X } from "lucide-react";
import * as React from "react";

import { cn } from "@/lib/cn";
import { humanize } from "@/lib/format";
import { LIVE, TONE_BG, TONE_TEXT, tone, type Tone } from "@/lib/status";

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  busy?: boolean;
};

export function Button({ variant = "secondary", size = "md", busy, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      disabled={disabled || busy}
      className={cn(
        "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded font-medium transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3 text-sm",
        variant === "primary" && "bg-ink text-canvas hover:bg-white",
        variant === "secondary" && "border border-line bg-raised text-ink hover:border-strong hover:bg-strong/40",
        variant === "ghost" && "text-muted hover:bg-raised hover:text-ink",
        variant === "danger" && "border border-coral/40 bg-coral/10 text-coral hover:bg-coral/20",
        className,
      )}
      {...rest}
    >
      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Lamp({ status, t, className }: { status?: string | null; t?: Tone; className?: string }) {
  const color = t ?? tone(status);
  return (
    <span
      aria-hidden
      className={cn("inline-block h-2 w-2 shrink-0 rounded-full", TONE_BG[color],
        status && LIVE.has(status) && "lamp-live", className)}
    />
  );
}

export function Status({ status, label, className }: { status?: string | null; label?: string; className?: string }) {
  const t = tone(status);
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium", TONE_TEXT[t], className)}>
      <Lamp status={status} />
      {label ?? humanize(status ?? "unknown")}
    </span>
  );
}

export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center rounded-sm border border-line bg-raised px-1.5 py-px text-2xs text-muted", className)}>
      {children}
    </span>
  );
}

export function Panel({ title, actions, children, className, bodyClass }: {
  title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; bodyClass?: string;
}) {
  return (
    <section className={cn("panel flex min-h-0 flex-col", className)}>
      {(title || actions) && (
        <header className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-line px-3">
          <h2 className="truncate text-sm font-semibold text-ink">{title}</h2>
          <div className="flex items-center gap-1.5">{actions}</div>
        </header>
      )}
      <div className={cn("min-h-0 flex-1", bodyClass)}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, description, actions }: {
  title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
        {description && <p className="mt-0.5 max-w-[80ch] text-sm text-muted">{description}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-8">
      <p className="text-sm font-medium text-ink">{title}</p>
      {children && <p className="max-w-[64ch] text-sm text-muted">{children}</p>}
      {action}
    </div>
  );
}

export function Notice({ tone: t = "sky", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  const border = { amber: "border-amber/40", teal: "border-teal/40", coral: "border-coral/40", violet: "border-violet/40",
    sky: "border-sky/40", muted: "border-line" }[t];
  return (
    <div role="status" className={cn("flex gap-2.5 rounded border bg-surface px-3 py-2 text-sm text-ink/90", border, className)}>
      <Lamp t={t} className="mt-[7px]" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 px-4 py-6 text-sm text-muted">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {label}…
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <Notice tone="coral">{error instanceof Error ? error.message : String(error)}</Notice>;
}

export function Stat({ label, value, sub, t }: { label: string; value: React.ReactNode; sub?: React.ReactNode; t?: Tone }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={cn("mt-0.5 truncate text-2xl font-semibold tracking-tight", t ? TONE_TEXT[t] : "text-ink")}>{value}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-faint">{sub}</div>}
    </div>
  );
}

export function StatStrip({ children }: { children: React.ReactNode }) {
  return <div className="panel grid grid-cols-2 divide-x divide-y divide-line sm:grid-cols-3 lg:grid-cols-6 lg:divide-y-0 [&>*:first-child]:border-l-0">{children}</div>;
}

export function Modal({ open, onOpenChange, title, description, children, wide }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; children: React.ReactNode; wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content
          className={cn("fixed left-1/2 top-[12vh] z-50 max-h-[80vh] w-[calc(100vw-2rem)] -translate-x-1/2 overflow-y-auto rounded-lg border border-strong bg-surface p-5 shadow-2xl",
            wide ? "max-w-2xl" : "max-w-md")}
        >
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
              {description
                ? <Dialog.Description className="mt-1 text-sm text-muted">{description}</Dialog.Description>
                : <Dialog.Description className="sr-only">{title}</Dialog.Description>}
            </div>
            <Dialog.Close className="rounded p-1 text-muted hover:bg-raised hover:text-ink" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: {
  tabs: { id: T; label: string; count?: number | null }[]; value: T; onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" className="flex gap-0.5 overflow-x-auto border-b border-line">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          aria-selected={value === tab.id}
          onClick={() => onChange(tab.id)}
          className={cn("-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors",
            value === tab.id ? "border-amber font-medium text-ink" : "border-transparent text-muted hover:text-ink")}
        >
          {tab.label}
          {tab.count != null && <span className="rounded-sm bg-raised px-1 text-2xs text-muted">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-faint">{hint}</span>}
    </label>
  );
}

export function Pre({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <pre className={cn("overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-canvas p-3 font-mono text-xs leading-relaxed text-ink/90", className)}>
      {children}
    </pre>
  );
}
