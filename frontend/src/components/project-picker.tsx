"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import useSWR from "swr";

import type { ProjectSummary } from "@/lib/types";

import { Button, Empty } from "./ui/primitives";

const KEY = "devfactory:last-project";

/** Project selection for the cross-project pages. The choice lives in the URL (?project=) and is remembered. */
export function useProjectPick(allowAll = false) {
  const { data: projects, error } = useSWR<ProjectSummary[]>("/projects");
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const fromUrl = params.get("project");
  const [remembered, setRemembered] = React.useState<string | null>(null);
  React.useEffect(() => {
    try { setRemembered(window.localStorage.getItem(KEY)); } catch { /* storage unavailable */ }
  }, []);

  const valid = (id: string | null) => (id && projects?.some((p) => p.id === id) ? id : null);
  const projectId = fromUrl === "all" && allowAll ? null
    : valid(fromUrl) ?? (allowAll ? null : valid(remembered) ?? projects?.[0]?.id ?? null);
  const project = projects?.find((p) => p.id === projectId) ?? null;

  const select = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set("project", id);
    if (id !== "all") {
      try { window.localStorage.setItem(KEY, id); } catch { /* ignore */ }
    }
    router.replace(`${pathname}?${next.toString()}`);
  };
  return { projects, project, projectId, select, error, loading: !projects && !error };
}

export function ProjectPicker({ projects, value, onChange, allowAll }: {
  projects?: ProjectSummary[]; value: string | null; onChange: (id: string) => void; allowAll?: boolean;
}) {
  return (
    <select aria-label="Project" className="field h-8 w-56 py-0 max-sm:w-full max-sm:flex-1" value={value ?? (allowAll ? "all" : "")}
      onChange={(e) => onChange(e.target.value)}>
      {allowAll && <option value="all">All projects</option>}
      {!allowAll && !value && <option value="">Select a project</option>}
      {projects?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

export function NoProjects() {
  return (
    <div className="panel">
      <Empty title="No projects yet"
        action={<Link href="/projects/new"><Button variant="primary">Create a project</Button></Link>}>
        Describe a software idea and the agents will plan, build, test and deliver it. This page fills in as soon
        as a project exists.
      </Empty>
    </div>
  );
}
