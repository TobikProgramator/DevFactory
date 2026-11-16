"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import useSWR from "swr";

import { RepoBrowser, access } from "@/components/repo/github";
import { ExternalLink, GhError, useConfirm, type Repo } from "@/components/repo/github-shared";
import { Button, Empty, Field, Loading, Notice, PageHeader, Tag } from "@/components/ui/primitives";
import { api } from "@/lib/api";

type Status = { configured: boolean; linked: boolean; login: string | null; has_credential: boolean; credential_error: string | null };
type Picked = Pick<Repo, "owner" | "name" | "full_name"> & Partial<Repo>;
type Result = { id: string; repo: string; imported: boolean; branch: string | null; sha: string | null; problem: string | null };

/** Start a DevFactory project from a GitHub repository: choose it, say what should be done, review, import. */
export default function ImportProjectPage() {
  return <React.Suspense fallback={<Loading />}><ImportProject /></React.Suspense>;
}

function ImportProject() {
  const router = useRouter();
  const preset = useSearchParams().get("repo");
  const { data: status, error } = useSWR<Status>("/github/status");
  const [ask, dialog] = useConfirm();
  const [repo, setRepo] = React.useState<Picked | null>(() => {
    const m = preset?.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/);
    return m ? { owner: m[1], name: m[2], full_name: `${m[1]}/${m[2]}` } : null;
  });
  const [name, setName] = React.useState("");
  const [task, setTask] = React.useState("");
  const [result, setResult] = React.useState<Result | null>(null);
  React.useEffect(() => { if (repo) setName((n) => n || repo.name); }, [repo]);

  const header = <PageHeader title="Start a project from GitHub" description="Bring a repository's code into DevFactory so agents can work on it and the result can go back as a pull request. Nothing changes on GitHub when you import." />;
  if (error) return <>{header}<GhError error={error} /></>;
  if (!status) return <>{header}<Loading /></>;
  if (!status.configured || !status.linked || !status.has_credential || status.credential_error) {
    return (
      <>{header}
        <Empty title={!status.configured ? "GitHub is not set up on this installation" : "Link GitHub with repository access first"}
          action={<Link href="/settings?section=integrations" className="inline-flex h-8 items-center rounded-md bg-accent px-3.5 text-sm font-medium text-canvas hover:brightness-110">Open GitHub settings</Link>}>
          DevFactory reads the repository as you, with your own GitHub permissions. Link your account and grant repository access in Settings → Integrations, then come back.
        </Empty>
      </>
    );
  }
  if (result) {
    return (
      <>{header}
        <div className="max-w-2xl space-y-3">
          <Notice tone={result.imported ? "mint" : "amber"}>
            {result.imported
              ? <>The project was created from <span className="font-mono">{result.repo}</span> at commit <span className="font-mono">{result.sha?.slice(0, 12)}</span> of <span className="font-mono">{result.branch}</span>. Its local main now shares history with GitHub.</>
              : <>The project was created and connected to <span className="font-mono">{result.repo}</span>. {result.problem}</>}
          </Notice>
          <p className="text-sm text-muted">Nothing runs yet. Open the project and press <span className="font-semibold text-ink">Start building</span>: you are shown the request the agents will work from, and can write or change it, before anything starts.</p>
          <Button variant="primary" onClick={() => router.push(`/projects/${result.id}?tab=github`)}>Open the project</Button>
        </div>
      </>
    );
  }

  return (
    <>{header}{dialog}
      {!repo ? (
        <RepoBrowser login={status.login} ask={ask} pickLabel="Choose" onPick={setRepo}
          intro={<p className="text-sm text-muted">Choose the repository to work on, or create one. You can review everything before anything is imported.</p>} />
      ) : (
        <form className="max-w-2xl space-y-4" onSubmit={(e) => {
          e.preventDefault();
          ask({
            title: "Import this repository as a new project", label: "Create project and import",
            target: [["Repository", repo.full_name], ["Branch", repo.default_branch ?? "the default branch"], ["New project", name], ["Task for agents", task.trim() ? `${task.trim().length} characters` : "not set yet"]],
            effect: "A new DevFactory project is created and connected to the repository, and the default branch is downloaded into the project's local workspace. Nothing is changed on GitHub, and no agent starts until you press Start building.",
            run: async () => setResult(await api.post<Result>("/github/import", { owner: repo.owner, name: repo.name, project_name: name, task, confirm: `import ${repo.full_name} as a new project` })),
          });
        }}>
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                {repo.html_url ? <ExternalLink href={repo.html_url} className="font-mono font-semibold !text-ink">{repo.full_name}</ExternalLink> : <span className="font-mono font-semibold">{repo.full_name}</span>}
                {repo.private != null && <Tag>{repo.private ? "Private" : "Public"}</Tag>}
              </p>
              <p className="text-xs text-muted">
                {[repo.default_branch ? `default branch ${repo.default_branch}` : repo.html_url ? "empty repository" : null, repo.permissions && `you can ${access(repo.permissions)}`].filter(Boolean).join(" · ") || "Details are checked with GitHub when you import."}
              </p>
            </div>
            <Button type="button" size="sm" onClick={() => setRepo(null)}>Choose another</Button>
          </div>
          {repo.permissions && !repo.permissions.push && <Notice tone="amber">You can read this repository but not write to it. You can import it and let agents work, but you will not be able to push the result back from this account.</Notice>}
          <Field label="Project name"><input className="field" required minLength={2} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="What should the agents do?" hint="The change you want, in your own words. This is the brief the agents work from. You can leave it empty now: nothing starts without it, and you are asked again when you press Start building.">
            <textarea className="field min-h-32" maxLength={20000} value={task} onChange={(e) => setTask(e.target.value)} placeholder="For example: add a /health endpoint that returns the app version, with a test." />
          </Field>
          <p className="text-xs text-faint">Agents work on separate branches in isolated sandboxes and never receive your GitHub credential. A project runs one agent workflow; for a second change to the same repository, start another project from it.</p>
          <div className="flex gap-2"><Button type="submit" variant="primary" disabled={name.trim().length < 2}>Review and import…</Button><Link href="/projects" className="inline-flex h-8 items-center px-3 text-sm text-muted hover:text-ink">Cancel</Link></div>
        </form>
      )}
    </>
  );
}
