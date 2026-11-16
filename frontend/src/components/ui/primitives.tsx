"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, CheckCircle2, Info, Loader2, OctagonX, X, type LucideIcon } from "lucide-react";
import * as React from "react";

import { cn } from "@/lib/cn";
import { humanize } from "@/lib/format";
import { HUE_BG, type Hue } from "@/lib/roles";
import { LIVE, TONE_BG, TONE_SOFT, TONE_TEXT, tone, type Tone } from "@/lib/status";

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
        "inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium",
        "transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.97]",
        "disabled:pointer-events-none disabled:opacity-45",
        size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3.5 text-sm",
        variant === "primary" && "bg-accent text-canvas hover:brightness-110",
        variant === "secondary" && "border border-line bg-raised text-ink hover:border-strong hover:bg-strong/50",
        variant === "ghost" && "text-muted hover:bg-raised hover:text-ink",
        variant === "danger" && "border border-rose/40 bg-rose/10 text-rose hover:border-rose/60 hover:bg-rose/20",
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
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold", TONE_TEXT[t], className)}>
      <Lamp status={status} />
      {label ?? humanize(status ?? "unknown")}
    </span>
  );
}

export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center rounded border border-line bg-raised/80 px-1.5 py-px text-2xs font-medium text-muted", className)}>
      {children}
    </span>
  );
}

/** The station marker from the DevFactory rail: a small rounded square in a section's hue. */
export function Station({ hue = "muted", className }: { hue?: Hue; className?: string }) {
  return <span aria-hidden className={cn("inline-block h-2 w-2 shrink-0 rounded-[3px]", HUE_BG[hue], className)} />;
}

export function Panel({ title, actions, children, className, bodyClass }: {
  title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; bodyClass?: string;
}) {
  return (
    <section className={cn("panel flex min-h-0 flex-col", className)}>
      {(title || actions) && (
        <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-line px-3.5">
          <h2 className="min-w-0 truncate text-sm font-semibold text-ink">{title}</h2>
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
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 max-md:mb-4">
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-semibold tracking-[-0.02em] text-ink max-sm:text-xl">{title}</h1>
        {description && <p className="mt-1 max-w-[82ch] text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>select]:flex-1">{actions}</div>}
    </div>
  );
}

/** Three stations on a rail, unlit: the empty-state motif. */
function RailGlyph() {
  return (
    <svg width="36" height="12" viewBox="0 0 36 12" aria-hidden className="shrink-0">
      <path d="M4 6h28" stroke="rgb(var(--strong))" strokeWidth="1.5" strokeDasharray="2 3" />
      <rect x="1" y="3" width="6" height="6" rx="2" fill="rgb(var(--faint))" />
      <rect x="15" y="3" width="6" height="6" rx="2" fill="rgb(var(--strong))" />
      <rect x="29" y="3" width="6" height="6" rx="2" fill="rgb(var(--strong))" />
    </svg>
  );
}

export function Empty({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-7">
      <RailGlyph />
      <p className="mt-1 text-sm font-semibold text-ink">{title}</p>
      {children && <p className="max-w-[64ch] text-sm text-muted">{children}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

const NOTICE_ICON: Record<Tone, LucideIcon> = {
  cyan: Loader2, violet: Info, mint: CheckCircle2, rose: OctagonX, amber: AlertTriangle, blue: Info, muted: Info,
};

export function Notice({ tone: t = "blue", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  const Icon = NOTICE_ICON[t];
  return (
    <div role="status" className={cn("flex gap-2.5 rounded-md border px-3 py-2 text-sm text-ink/90", TONE_SOFT[t], className)}>
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", TONE_TEXT[t], t === "cyan" && "animate-spin")} aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex flex-col gap-2 px-4 py-6" role="status" aria-live="polite">
      <span className="spectrum-sweep h-[3px] w-28 rounded-full opacity-80" aria-hidden />
      <span className="text-sm text-muted">{label}…</span>
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <Notice tone="rose">{error instanceof Error ? error.message : String(error)}</Notice>;
}

export function Stat({ label, value, sub, t, meter }: {
  label: string; value: React.ReactNode; sub?: React.ReactNode; t?: Tone; meter?: React.ReactNode;
}) {
  return (
    <div className="min-w-0 bg-surface px-4 py-3 max-sm:px-3">
      <div className="truncate text-xs font-semibold text-muted" title={label}>{label}</div>
      <div className={cn("num mt-1 truncate text-2xl font-semibold leading-8", t ? TONE_TEXT[t] : "text-ink")}>{value}</div>
      {meter && <div className="mt-1.5">{meter}</div>}
      {sub && <div className="mt-0.5 truncate text-xs text-faint">{sub}</div>}
    </div>
  );
}

export function StatStrip({ children }: { children: React.ReactNode }) {
  // gap-px over a line-coloured ground draws the dividers, so they stay correct at every column count.
  return <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3 xl:grid-cols-6">{children}</div>;
}

/** A segmented bar. Each segment is a real count; the remainder stays as track. */
export function Meter({ parts, total, className, label }: {
  parts: { value: number; hue: Hue; label: string }[]; total: number; className?: string; label?: string;
}) {
  const sum = Math.max(total, parts.reduce((n, p) => n + p.value, 0), 1);
  const title = label ?? parts.filter((p) => p.value).map((p) => `${p.value} ${p.label}`).join(", ");
  return (
    <div className={cn("flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-raised", className)} role="img" aria-label={title || "No data"} title={title}>
      {parts.filter((p) => p.value > 0).map((p) => (
        <span key={p.label} className={cn("bar-grow h-full first:rounded-l-full last:rounded-r-full", HUE_BG[p.hue])}
          style={{ width: `${(p.value / sum) * 100}%` }} />
      ))}
    </div>
  );
}

export function Modal({ open, onOpenChange, title, description, children, wide }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; children: React.ReactNode; wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-40 bg-[#07080F]/70 backdrop-blur-[2px]" />
        <Dialog.Content
          className={cn("dialog-content fixed left-1/2 top-[11vh] z-50 max-h-[80vh] w-[calc(100vw-2rem)] max-sm:top-4 max-sm:max-h-[calc(100dvh-2rem)] max-sm:p-4 -translate-x-1/2 overflow-y-auto rounded-xl border border-strong bg-surface p-5",
            "shadow-[0_24px_60px_-12px_rgb(0_0_0/0.7)]",
            wide ? "max-w-2xl" : "max-w-md")}
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <Dialog.Title className="font-display text-lg font-semibold tracking-tight">{title}</Dialog.Title>
              {description
                ? <Dialog.Description className="mt-1 text-sm text-muted">{description}</Dialog.Description>
                : <Dialog.Description className="sr-only">{title}</Dialog.Description>}
            </div>
            <Dialog.Close className="rounded-md p-1 text-muted transition-colors hover:bg-raised hover:text-ink" aria-label="Close">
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
  const list = React.useRef<HTMLDivElement>(null);
  // Keep the selected tab visible when the bar overflows (narrow screens, many tabs).
  React.useEffect(() => {
    const bar = list.current;
    const on = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !on || bar.scrollWidth <= bar.clientWidth) return;
    bar.scrollTo({ left: on.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2, behavior: "smooth" });
  }, [value]);
  return (
    <div ref={list} role="tablist" className="flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
      {tabs.map((tab) => {
        const on = value === tab.id;
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={on}
            onClick={() => onChange(tab.id)}
            className={cn("group relative flex items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-sm transition-colors duration-150",
              on ? "font-semibold text-ink" : "font-medium text-muted hover:text-ink")}
          >
            {tab.label}
            {tab.count != null && (
              <span className="rounded bg-raised px-1 font-mono text-2xs text-muted">{tab.count}</span>
            )}
            <span aria-hidden className={cn("absolute inset-x-2 -bottom-px h-0.5 rounded-full transition-all duration-200 ease-out",
              on ? "bg-accent opacity-100" : "scale-x-50 bg-strong opacity-0 group-hover:scale-x-100 group-hover:opacity-100")} />
          </button>
        );
      })}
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
    <pre className={cn("overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-canvas p-3 font-mono text-xs leading-relaxed text-ink/90", className)}>
      {children}
    </pre>
  );
}

