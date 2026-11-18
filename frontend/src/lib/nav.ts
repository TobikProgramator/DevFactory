import {
  Boxes, CircleDollarSign, CircleDot, FlaskConical, FolderGit2, GitCommitHorizontal, Inbox, LayoutDashboard, Settings,
  SquareTerminal, Users, Workflow, type LucideIcon,
} from "lucide-react";

import type { Hue } from "./roles";

export type NavItem = { href: string; label: string; icon: LucideIcon; hue: Hue; keywords?: string };

/** Global navigation. Project-specific views live in the project's own tabs, as on GitHub. */
export const NAV: { group: string; items: NavItem[] }[] = [
  { group: "Workspace", items: [
    { href: "/", label: "Dashboard", icon: LayoutDashboard, hue: "violet", keywords: "overview home command centre" },
    { href: "/projects", label: "Projects", icon: FolderGit2, hue: "coral", keywords: "repositories repos" },
    { href: "/attention", label: "Needs you", icon: Inbox, hue: "amber", keywords: "attention inbox questions approvals failures" },
    { href: "/agents", label: "Agents", icon: Users, hue: "pink", keywords: "workforce people" },
    { href: "/orchestration", label: "Orchestration", icon: Workflow, hue: "cyan", keywords: "graph flow" },
  ] },
  { group: "Across projects", items: [
    { href: "/tasks", label: "Issues", icon: CircleDot, hue: "mint", keywords: "tasks board kanban" },
    { href: "/git", label: "Commits & reviews", icon: GitCommitHorizontal, hue: "orange", keywords: "git pull requests merges" },
    { href: "/testing", label: "Tests", icon: FlaskConical, hue: "mint", keywords: "qa checks verification" },
    { href: "/workspace", label: "Code & terminal", icon: SquareTerminal, hue: "blue", keywords: "files workspace shell" },
  ] },
  { group: "Operate", items: [
    { href: "/environments", label: "Environments", icon: Boxes, hue: "indigo", keywords: "containers sandboxes docker" },
    { href: "/usage", label: "Usage & costs", icon: CircleDollarSign, hue: "amber", keywords: "tokens billing spend" },
  ] },
];
export const SETTINGS_NAV: NavItem = { href: "/settings", label: "Settings", icon: Settings, hue: "muted", keywords: "providers keys pricing audit" };

/** Project ("repository") tabs. Old tab ids map to their new home so existing links keep working. */
export const PROJECT_TABS = [
  { id: "overview", label: "Overview" }, { id: "code", label: "Code" }, { id: "issues", label: "Issues" },
  { id: "pulls", label: "Pull requests" }, { id: "actions", label: "Actions" }, { id: "agents", label: "Agents" },
  { id: "tests", label: "Tests" }, { id: "docs", label: "Docs" }, { id: "preview", label: "Preview" },
  { id: "github", label: "GitHub" },
  { id: "settings", label: "Settings" },
] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number]["id"];
export const TAB_ALIASES: Record<string, ProjectTab> = {
  files: "code", terminal: "code", git: "code", tasks: "issues", logs: "actions", requirements: "docs", architecture: "docs",
};
export function resolveTab(t: string | null): ProjectTab {
  if (!t) return "overview";
  if (PROJECT_TABS.some((x) => x.id === t)) return t as ProjectTab;
  return TAB_ALIASES[t] ?? "overview";
}
