"use client";

import Link from "next/link";
import * as React from "react";

import { cn } from "@/lib/cn";

/** A small anchored popover: click to toggle, closes on outside click and Escape, returns focus to the trigger. */
export function Popover({ trigger, children, align = "end", className, label }: {
  trigger: (p: { open: boolean; toggle: () => void; ref: React.Ref<HTMLButtonElement> }) => React.ReactNode;
  children: (close: () => void) => React.ReactNode; align?: "start" | "end"; className?: string; label: string;
}) {
  const [open, setOpen] = React.useState(false);
  const wrap = React.useRef<HTMLDivElement>(null);
  const btn = React.useRef<HTMLButtonElement>(null);
  const close = React.useCallback(() => { setOpen(false); btn.current?.focus(); }, []);
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close]);
  return (
    <div ref={wrap} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o), ref: btn })}
      {open && (
        <div role="dialog" aria-label={label}
          className={cn("dialog-content-pop absolute top-[calc(100%+6px)] z-50 rounded-lg border border-strong bg-surface shadow-[0_16px_40px_-12px_rgb(0_0_0/0.7)]",
            align === "end" ? "right-0" : "left-0", className)}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ children, onClick, href, className }: {
  children: React.ReactNode; onClick?: () => void; href?: string; className?: string;
}) {
  const cls = cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-ink/90 transition-colors hover:bg-raised hover:text-ink", className);
  if (href) return <Link href={href} onClick={onClick} className={cls}>{children}</Link>;
  return <button type="button" onClick={onClick} className={cls}>{children}</button>;
}
