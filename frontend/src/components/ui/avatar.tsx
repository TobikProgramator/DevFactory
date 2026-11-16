"use client";

import * as React from "react";

import { cn } from "@/lib/cn";

const HUES = ["violet", "coral", "cyan", "mint"] as const;

export type AvatarUser = { id: string; username: string; name: string | null; email: string | null; avatar_url: string | null };

export function displayName(u: Pick<AvatarUser, "name" | "username">): string {
  return u.name?.trim() || u.username;
}

function initials(label: string): string {
  const words = label.split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
}

function hueFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

/** The person's Google picture, or their initials on a hue picked from their id when there is no picture or it fails. */
export function Avatar({ user, size = 28, className }: { user: AvatarUser | null | undefined; size?: number; className?: string }) {
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [user?.avatar_url]);
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)) };
  if (!user) {
    return <span aria-hidden style={style} className={cn("block shrink-0 animate-pulse rounded-full bg-raised", className)} />;
  }
  const label = displayName(user);
  if (user.avatar_url && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={user.avatar_url} alt="" width={size} height={size} referrerPolicy="no-referrer" onError={() => setFailed(true)}
        style={style} className={cn("block shrink-0 rounded-full border border-line object-cover", className)} />
    );
  }
  const hue = hueFor(user.id);
  return (
    <span aria-hidden style={{ ...style, background: `rgb(var(--${hue}) / 0.16)`, color: `rgb(var(--${hue}))`, borderColor: `rgb(var(--${hue}) / 0.35)` }}
      className={cn("flex shrink-0 select-none items-center justify-center rounded-full border font-display font-semibold", className)}>
      {initials(label)}
    </span>
  );
}
