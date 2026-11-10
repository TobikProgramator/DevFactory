import {
  ClipboardList, Container, Crown, Database, FlaskConical, Monitor, Network, Palette, Server, Shield, User, Cpu,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/cn";

const ICONS: Record<string, LucideIcon> = {
  project_manager: ClipboardList, software_architect: Network, ui_ux_designer: Palette,
  frontend_engineer: Monitor, backend_engineer: Server, database_engineer: Database, qa_engineer: FlaskConical,
  security_engineer: Shield, devops_engineer: Container, tech_lead: Crown, user: User, platform: Cpu,
};

export function RoleIcon({ role, className }: { role?: string | null; className?: string }) {
  const Icon = ICONS[role ?? "platform"] ?? Cpu;
  return <Icon className={cn("h-4 w-4 shrink-0", className)} aria-hidden />;
}

export function RoleBadge({ role, active }: { role?: string | null; active?: boolean }) {
  return (
    <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded border",
      active ? "border-amber/50 bg-amber/10 text-amber" : "border-line bg-raised text-muted")}>
      <RoleIcon role={role} className="h-3.5 w-3.5" />
    </span>
  );
}
