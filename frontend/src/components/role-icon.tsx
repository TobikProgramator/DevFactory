import {
  ClipboardList, Container, Crown, Database, FlaskConical, Monitor, Network, Palette, Server, Shield, User, Cpu,
  type LucideIcon,
} from "lucide-react";
import type * as React from "react";

import { cn } from "@/lib/cn";
import { HUE_TEXT, HUE_TILE, roleHue } from "@/lib/roles";

const ICONS: Record<string, LucideIcon> = {
  project_manager: ClipboardList, software_architect: Network, ui_ux_designer: Palette,
  frontend_engineer: Monitor, backend_engineer: Server, database_engineer: Database, qa_engineer: FlaskConical,
  security_engineer: Shield, devops_engineer: Container, tech_lead: Crown, user: User, platform: Cpu,
};

/** The role's icon. `tinted` paints it in the role's own hue. */
export function RoleIcon({ role, className, tinted }: { role?: string | null; className?: string; tinted?: boolean }) {
  const Icon = ICONS[role ?? "platform"] ?? Cpu;
  return <Icon className={cn("h-4 w-4 shrink-0", tinted && HUE_TEXT[roleHue(role)], className)} aria-hidden />;
}

/** The agent's identity tile: its icon on a wash of its hue. A ring pulses outward while the agent works. */
export function RoleBadge({ role, active, size = "md" }: { role?: string | null; active?: boolean; size?: "sm" | "md" | "lg" | "xl" }) {
  const hue = roleHue(role);
  const style = { "--hue": `var(--${hue === "muted" ? "faint" : hue})` } as React.CSSProperties;
  return (
    <span style={style}
      className={cn("flex shrink-0 items-center justify-center rounded-md border", HUE_TILE[hue], active && "ring-live",
        size === "sm" ? "h-6 w-6" : size === "lg" ? "h-10 w-10 rounded-lg" : size === "xl" ? "h-20 w-20 rounded-2xl" : "h-7 w-7")}>
      <RoleIcon role={role} className={size === "xl" ? "h-9 w-9" : size === "lg" ? "h-5 w-5" : size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5"} />
    </span>
  );
}
