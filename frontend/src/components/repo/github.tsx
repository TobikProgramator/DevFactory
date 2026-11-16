"use client";

import { Github, Lock, Globe } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import useSWR, { useSWRConfig } from "swr";

import { Button, Empty, Field, Loading, Notice, Pre, Tabs, Tag } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { dateTime, timeAgo } from "@/lib/format";
import { useQueryParam } from "@/lib/url";

import {
  Card, ExternalLink, GhError, Pager, useConfirm, type Connection, type Paged, type Pending, type ProjectGitHub, type Repo,
} from "./github-shared";
import { ActionsTab, CodeTab, IssuesTab, PagesTab, ProjectsTab, PullsTab } from "./github-views";

type SubTab = "overview" | "code" | "issues" | "pulls" | "actions" | "pages" | "projects";
const SUBTABS: { id: SubTab; label: string }[] = [
  { id: "overview", label: "Connection" }, { id: "code", label: "Code" }, { id: "issues", label: "Issues" },
  { id: "pulls", label: "Pull requests" }, { id: "actions", label: "Actions" }, { id: "pages", label: "Pages" },
  { id: "projects", label: "Projects" },
];

/**
 * A project's GitHub side. The project's own repository (Code, Issues, Pull requests in the main tabs) is local to
 * DevFactory; everything here is the connected repository on github.com, fetched live.
 */
export function GitHubView({ projectId }: { projectId: string }) {
  const base = `/projects/${projectId}/github`;
  const { data, error, mutate } = useSWR<ProjectGitHub>(base);
  const [sub, setSub] = useQueryParam("gh");
  const [ask, dialog] = useConfirm();
  if (error) return <GhError error={error} />;
  if (!data) return <Loading />;

  if (!data.configured) {
    return (
      <Empty title="GitHub is not set up on this installation">
        An administrator needs to create a GitHub OAuth app and set <code className="font-mono text-ink">GITHUB_CLIENT_ID</code> and{" "}
        <code className="font-mono text-ink">GITHUB_CLIENT_SECRET</code> in <code className="font-mono text-ink">.env</code>. The README has the steps.
      </Empty>
    );
  }
  if (!data.viewer.linked || !data.viewer.has_credential || data.viewer.credential_error) {
    return (
      <div className="space-y-3">
        {data.connection && <Notice tone="blue">This project is connected to <span className="font-mono">{data.connection.full_name}</span>. To see it you need your own GitHub access.</Notice>}
        <Empty title={data.viewer.credential_error ? "GitHub no longer accepts your stored credential" : data.viewer.linked ? "Repository access has not been granted" : "Your GitHub account is not linked"}
          action={<Link href="/settings?section=integrations" className="inline-flex h-8 items-center rounded-md bg-accent px-3.5 text-sm font-medium text-canvas hover:brightness-110">Open GitHub settings</Link>}>
          {data.viewer.credential_error
            ? "It was revoked or expired. Reconnect GitHub in Settings → Integrations."
            : "DevFactory talks to GitHub as you, with your own permissions. Link your GitHub account and grant repository access in Settings → Integrations."}
        </Empty>
      </div>
    );
  }
  if (!data.connection) return <>{dialog}<RepoBrowser projectId={projectId} login={data.viewer.login} ask={ask} onChange={() => void mutate()} /></>;

  const conn = data.connection;
  const tab = (SUBTABS.find((t) => t.id === sub)?.id ?? "overview") as SubTab;
  return (
    <div>
      {dialog}
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Github className="h-5 w-5 text-faint" aria-hidden />
        <ExternalLink href={conn.html_url} className="font-mono text-sm font-semibold !text-ink">{conn.full_name}</ExternalLink>
        <Tag>{conn.private ? "Private" : "Public"}</Tag>
        {conn.default_branch && <span className="text-xs text-muted">default branch <span className="font-mono text-ink">{conn.default_branch}</span></span>}
        <span className="ml-auto text-xs text-faint">On github.com · separate from this project&apos;s local repository</span>
      </div>
      <Tabs tabs={SUBTABS} value={tab} onChange={(t) => setSub(t === "overview" ? null : t, { n: null, run: null, path: null, sha: null })} />
      <div className="pt-4">
        {tab === "overview" && <Overview projectId={projectId} data={data} ask={ask} onChange={() => void mutate()} />}
        {tab === "code" && <CodeTab base={base} conn={conn} />}
        {tab === "issues" && <IssuesTab base={base} conn={conn} ask={ask} />}
        {tab === "pulls" && <PullsTab base={base} conn={conn} ask={ask} />}
        {tab === "actions" && <ActionsTab base={base} conn={conn} ask={ask} />}
        {tab === "pages" && <PagesTab base={base} conn={conn} ask={ask} />}
        {tab === "projects" && <ProjectsTab base={base} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------- repository browser */

function RepoBrowser({ projectId, login, ask, onChange }: { projectId: string; login: string | null; ask: (p: Pending) => void; onChange: () => void }) {
  const [q, setQ] = React.useState("");
  const [term, setTerm] = React.useState("");
  const [visibility, setVisibility] = React.useState("all");
  const [page, setPage] = React.useState(1);
  const [creating, setCreating] = React.useState(false);
  const key = `/github/repos?page=${page}&visibility=${visibility}${term ? `&q=${encodeURIComponent(term)}` : ""}`;
  const { data, error, isLoading, mutate } = useSWR<Paged<Repo>>(key, { revalidateOnFocus: false });

  const connect = (r: Repo) => ask({
    title: "Connect this repository", label: "Connect repository",
    target: [["Repository", r.full_name], ["Visibility", r.private ? "private" : "public"], ["Your access", access(r.permissions)]],
    effect: "DevFactory records a link between this project and the repository. Nothing is imported, published or changed on GitHub. The project's local repository stays as it is.",
    run: async () => { await api.put(`/projects/${projectId}/github`, { owner: r.owner, name: r.name, confirm: `connect ${r.full_name}` }); onChange(); },
  });

  return (
    <div className="space-y-4">
      <Notice tone="blue">
        This project is not connected to GitHub. Its code lives in DevFactory&apos;s local repository (the Code tab). Connecting a GitHub repository lets you
        browse it here and, when you choose, push a branch and open a pull request.
      </Notice>
      <Card title={<>Repositories {login && <span className="font-normal text-muted">available to <span className="font-mono">{login}</span></span>}</>}
        actions={<Button size="sm" onClick={() => setCreating((c) => !c)}>{creating ? "Close" : "New repository"}</Button>}>
        {creating && <CreateRepo login={login} ask={ask} onCreated={() => { setCreating(false); void mutate(); }} />}
        <form className="flex flex-wrap gap-2 border-b border-line px-3.5 py-2.5" onSubmit={(e) => { e.preventDefault(); setPage(1); setTerm(q.trim()); }}>
          <input className="field max-w-xs" placeholder="Search your repositories by name" aria-label="Search repositories" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="field w-36" aria-label="Visibility" value={visibility} onChange={(e) => { setPage(1); setVisibility(e.target.value); }}>
            <option value="all">All</option><option value="public">Public</option><option value="private">Private</option>
          </select>
          <Button type="submit">Search</Button>
          {term && <Button type="button" variant="ghost" onClick={() => { setQ(""); setTerm(""); setPage(1); }}>Clear</Button>}
        </form>
        {error ? <div className="p-3"><GhError error={error} /></div> : isLoading || !data ? <Loading label="Asking GitHub" /> : !data.items.length ? (
          <Empty title={term ? "No repository matches" : "No repositories"}>{term ? "Search covers repositories you own. Clear the search to list everything you can reach, including organisations." : "Create one above, or check which repositories this GitHub account can access."}</Empty>
        ) : (
          <ul className="density-rows divide-y divide-line/60">
            {data.items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-3">
                {r.private ? <Lock className="h-4 w-4 shrink-0 text-faint" aria-label="Private" /> : <Globe className="h-4 w-4 shrink-0 text-faint" aria-label="Public" />}
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm">
                    <ExternalLink href={r.html_url} className="font-mono font-semibold !text-ink">{r.full_name}</ExternalLink>
                    {r.archived && <Tag>archived</Tag>}{r.fork && <Tag>fork</Tag>}
                  </p>
                  <p className="truncate text-xs text-muted">{[r.description, r.language, r.default_branch && `default ${r.default_branch}`, r.pushed_at && `pushed ${timeAgo(r.pushed_at)}`, `you can ${access(r.permissions)}`].filter(Boolean).join(" · ")}</p>
                </div>
                {r.connected_project_id && r.connected_project_id !== projectId
                  ? <Link href={`/projects/${r.connected_project_id}?tab=github`} className="text-xs text-accent hover:underline">Connected to another project</Link>
                  : <Button size="sm" variant="primary" onClick={() => connect(r)}>Connect</Button>}
              </li>
            ))}
          </ul>
        )}
        {data && <Pager page={data.page} hasNext={data.has_next} onPage={setPage} />}
      </Card>
    </div>
  );
}

function access(p: Record<string, boolean>): string {
  return p.admin ? "administer" : p.maintain ? "maintain" : p.push ? "write" : p.triage ? "triage" : p.pull ? "read" : "see";
}

function CreateRepo({ login, ask, onCreated }: { login: string | null; ask: (p: Pending) => void; onCreated: () => void }) {
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [isPrivate, setPrivate] = React.useState(true);
  const valid = /^[A-Za-z0-9._-]{1,100}$/.test(name) && name !== "." && name !== "..";
  const visibility = isPrivate ? "private" : "public";
  return (
    <form className="grid gap-3 border-b border-line bg-canvas/40 px-3.5 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        ask({
          title: "Create a GitHub repository", label: `Create ${visibility} repository`,
          target: [["Account", login ?? "your account"], ["Name", name], ["Visibility", visibility]],
          effect: `A new, empty ${visibility} repository ${login}/${name} is created on GitHub under your account. Nothing is pushed to it and it is not connected to this project until you connect it.`,
          run: async () => { await api.post("/github/repos", { name, private: isPrivate, description, confirm: `create ${visibility} repository ${login}/${name}` }); onCreated(); },
        });
      }}>
      <Field label="Repository name" hint={name && !valid ? <span className="text-rose">Letters, numbers, dots, dashes and underscores only.</span> : undefined}>
        <input className="field font-mono text-xs" value={name} onChange={(e) => setName(e.target.value)} required />
      </Field>
      <Field label="Description (optional)"><input className="field" value={description} maxLength={350} onChange={(e) => setDescription(e.target.value)} /></Field>
      <Field label="Visibility">
        <select className="field w-28" value={visibility} onChange={(e) => setPrivate(e.target.value === "private")}><option value="private">Private</option><option value="public">Public</option></select>
      </Field>
      <Button type="submit" variant="primary" disabled={!valid}>Review…</Button>
    </form>
  );
}

/* ------------------------------------------------------------- connection */

function Overview({ projectId, data, ask, onChange }: { projectId: string; data: ProjectGitHub; ask: (p: Pending) => void; onChange: () => void }) {
  const conn = data.connection as Connection;
  const base = `/projects/${projectId}/github`;
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<unknown>(null);
  const [note, setNote] = React.useState<string | null>(null);
  const perms = Object.entries(conn.permissions).filter(([, v]) => v).map(([k]) => k);

  async function sync() {
    setBusy(true); setErr(null);
    try { await api.post(`${base}/sync`); onChange(); } catch (e) { setErr(e); } finally { setBusy(false); }
  }
  const disconnect = () => ask({
    title: "Disconnect this repository", label: "Disconnect", danger: true,
    target: [["Repository", conn.full_name], ["Webhook", data.webhook ? "will be removed from GitHub" : "none registered"]],
    effect: "The link between this project and the repository is removed. The repository on GitHub, its branches and pull requests, and the project's local repository are all left untouched.",
    run: async () => {
      const r = await api.del<{ webhook: string }>(`${base}?confirm=${encodeURIComponent(`disconnect ${conn.full_name}`)}`);
      if (r.webhook === "left_on_github") setNote("Disconnected, but the webhook could not be removed from GitHub. Delete it under the repository's Settings → Webhooks.");
      onChange();
    },
  });

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {note && <Notice tone="amber" className="xl:col-span-2">{note}</Notice>}
      {err ? <div className="xl:col-span-2"><GhError error={err} /></div> : null}
      <Card title="Repository" actions={<><Button size="sm" busy={busy} onClick={sync}>Refresh from GitHub</Button><Button size="sm" variant="ghost" onClick={disconnect}>Disconnect</Button></>}>
        <dl className="grid grid-cols-[150px_minmax(0,1fr)] gap-x-4 gap-y-2.5 px-3.5 py-3 text-sm">
          <dt className="text-muted">Repository</dt><dd><ExternalLink href={conn.html_url} className="font-mono text-xs">{conn.full_name}</ExternalLink></dd>
          <dt className="text-muted">Visibility</dt><dd>{conn.private ? "Private" : "Public"}</dd>
          <dt className="text-muted">Default branch</dt><dd className="font-mono text-xs leading-5">{conn.default_branch ?? "none yet (empty repository)"}</dd>
          <dt className="text-muted">Description</dt><dd className="text-ink/90">{conn.description || <span className="text-faint">None</span>}</dd>
          <dt className="text-muted">Your permissions</dt><dd>{perms.length ? perms.join(", ") : "none"}{!conn.permissions.push && <span className="mt-0.5 block text-xs text-amber">You cannot push here. Ask a repository admin for write access to publish branches.</span>}</dd>
          <dt className="text-muted">Metadata as of</dt><dd>{conn.synced_at ? dateTime(conn.synced_at) : "never"}</dd>
          <dt className="text-muted">Connected</dt><dd>{dateTime(conn.connected_at)}</dd>
        </dl>
      </Card>
      <WebhookCard base={base} data={data} ask={ask} onChange={onChange} />
      <PublishCard base={base} conn={conn} ask={ask} />
    </div>
  );
}

function WebhookCard({ base, data, ask, onChange }: { base: string; data: ProjectGitHub; ask: (p: Pending) => void; onChange: () => void }) {
  const conn = data.connection as Connection;
  const hook = data.webhook;
  const [events, setEvents] = React.useState<string[]>(data.webhook_events);
  const toggle = (e: string) => setEvents((xs) => (xs.includes(e) ? xs.filter((x) => x !== e) : [...xs, e]));

  if (hook) {
    return (
      <Card title="Webhook" actions={<Button size="sm" variant="ghost" onClick={() => ask({
        title: "Remove the webhook", label: "Remove webhook", danger: true,
        target: [["Repository", conn.full_name], ["Callback", hook.callback_url]],
        effect: "The webhook is deleted on GitHub and here. Views stop refreshing automatically; they still update when you open or refresh them.",
        run: async () => { await api.del(`${base}/webhook?confirm=${encodeURIComponent(`remove webhook from ${conn.full_name}`)}`); onChange(); },
      })}>Remove</Button>}>
        <dl className="grid grid-cols-[150px_minmax(0,1fr)] gap-x-4 gap-y-2.5 px-3.5 py-3 text-sm">
          <dt className="text-muted">Status</dt>
          <dd>{hook.last_error ? <span className="text-rose">{hook.last_error}</span> : hook.last_delivery_at ? <span className="text-mint">Receiving deliveries</span> : <span className="text-amber">Registered, no delivery received yet</span>}</dd>
          <dt className="text-muted">Last delivery</dt><dd>{hook.last_delivery_at ? <>{dateTime(hook.last_delivery_at)} <span className="font-mono text-xs text-muted">{hook.last_event}</span></> : "none"}</dd>
          <dt className="text-muted">Accepted</dt><dd>{hook.deliveries}</dd>
          <dt className="text-muted">Events</dt><dd className="font-mono text-xs leading-5">{hook.events.join(", ")}</dd>
          <dt className="text-muted">Callback URL</dt><dd className="break-all font-mono text-xs leading-5">{hook.callback_url}</dd>
        </dl>
        <p className="border-t border-line px-3.5 py-2.5 text-xs text-muted">Deliveries are verified with a per-webhook secret before anything is read. Only the event name, action and number are used, to refresh these views.</p>
      </Card>
    );
  }
  return (
    <Card title="Webhook">
      {!data.webhooks_available ? (
        <Empty title="Webhooks are not available yet">
          GitHub can only deliver to a public HTTPS address, and this installation listens on localhost. Set <code className="font-mono text-ink">GITHUB_WEBHOOK_BASE_URL</code> to
          a tunnel or reverse proxy that forwards to DevFactory, then restart the backend. Until then these views update when you open or refresh them.
        </Empty>
      ) : (
        <div className="space-y-3 px-3.5 py-3">
          <p className="text-sm text-muted">A webhook lets GitHub tell DevFactory when something changes, so these views refresh by themselves. Registering one needs admin access to the repository.</p>
          <fieldset>
            <legend className="label">Events to subscribe to</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {data.webhook_events.map((e) => (
                <label key={e} className="flex items-center gap-1.5 font-mono text-xs"><input type="checkbox" checked={events.includes(e)} onChange={() => toggle(e)} />{e}</label>
              ))}
            </div>
          </fieldset>
          <Button variant="primary" disabled={!events.length || !conn.permissions.admin} onClick={() => ask({
            title: "Register a webhook", label: "Register webhook",
            target: [["Repository", conn.full_name], ["Events", events.join(", ")], ["Delivers to", "this installation's public address"], ["Needs", "admin access to the repository"]],
            effect: "GitHub will send these events to DevFactory, signed with a secret generated now and stored encrypted. The webhook appears under the repository's Settings → Webhooks.",
            run: async () => { await api.post(`${base}/webhook`, { events, confirm: `register webhook on ${conn.full_name}` }); onChange(); },
          })}>Review and register…</Button>
          {!conn.permissions.admin && <p className="text-xs text-amber">You need admin access to this repository to register a webhook.</p>}
        </div>
      )}
    </Card>
  );
}

type Plan = {
  repo: string; branch: string; head_sha: string; remote_branch: string; default_branch: string | null; remote_exists: boolean;
  empty_repository: boolean; blocked: string | null; confirm: string; local_branches: string[];
  commits: { sha: string; subject: string; author: string; date: string }[];
  diff: { files?: { path: string; status: string }[]; stat?: string } | null;
};

/** Publishing agent work: review a local branch, push it to a non-default branch, then open a pull request. */
function PublishCard({ base, conn, ask }: { base: string; conn: Connection; ask: (p: Pending) => void }) {
  const { mutate } = useSWRConfig();
  const [branch, setBranch] = React.useState("main");
  const { data: plan, error, mutate: refresh } = useSWR<Plan>(`${base}/publish?branch=${encodeURIComponent(branch)}`, { revalidateOnFocus: false });
  const [pushed, setPushed] = React.useState<{ remote_branch: string; html_url: string } | null>(null);
  const [pr, setPr] = React.useState({ title: "", body: "" });
  const [opened, setOpened] = React.useState<{ number: number; html_url: string } | null>(null);
  React.useEffect(() => { setPushed(null); setOpened(null); }, [branch]);

  return (
    <Card title="Publish a branch" className="xl:col-span-2">
      <div className="space-y-3 px-3.5 py-3">
        <p className="max-w-[90ch] text-sm text-muted">
          Send a branch of this project&apos;s local repository to GitHub, then open a pull request. Each step waits for your confirmation.
          DevFactory never pushes to the default branch or a protected branch, never force-pushes and never merges on its own. Agents do not have your GitHub credential.
        </p>
        {error ? <GhError error={error} /> : !plan ? <Loading label="Preparing a preview" /> : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Local branch">
                <select className="field w-64 font-mono text-xs" value={branch} onChange={(e) => setBranch(e.target.value)}>
                  {plan.local_branches.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </Field>
              <div className="pb-1.5 text-sm text-muted">→ <span className="font-mono text-ink">{plan.repo}:{plan.remote_branch}</span> {plan.remote_exists ? "(updates the existing branch)" : "(new branch)"}</div>
            </div>
            {plan.blocked && <Notice tone="amber">{plan.blocked}</Notice>}
            {plan.empty_repository && <Notice tone="blue">The GitHub repository is empty. The first branch pushed becomes its default branch, so there will be nothing to open a pull request against yet.</Notice>}
            <div className="grid gap-3 lg:grid-cols-2">
              <div>
                <p className="label">Commits on {plan.branch} (newest first)</p>
                <ul className="max-h-48 overflow-auto rounded-md border border-line bg-canvas text-xs">
                  {plan.commits.map((c) => (
                    <li key={c.sha} className="flex gap-2 border-b border-line/60 px-2.5 py-1.5 last:border-0"><span className="font-mono text-faint">{c.sha.slice(0, 7)}</span><span className="min-w-0 flex-1 truncate">{c.subject}</span></li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="label">{plan.branch === "main" ? "Contents" : "Changes compared with local main"}</p>
                {plan.diff?.files?.length ? (
                  <ul className="max-h-48 overflow-auto rounded-md border border-line bg-canvas font-mono text-xs">
                    {plan.diff.files.map((f) => <li key={f.path} className="flex gap-2 border-b border-line/60 px-2.5 py-1 last:border-0"><span className="w-4 text-faint">{f.status}</span><span className="truncate">{f.path}</span></li>)}
                  </ul>
                ) : plan.diff?.stat ? <Pre className="max-h-48">{plan.diff.stat}</Pre>
                  : <p className="rounded-md border border-line bg-canvas px-2.5 py-2 text-xs text-muted">{plan.branch === "main" ? "The whole of main is sent. Review it in the project's Code tab." : "No differences from main."}</p>}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" disabled={!!plan.blocked} onClick={() => ask({
                title: "Push this branch to GitHub", label: "Push branch",
                target: [["Repository", plan.repo], ["From", `local ${plan.branch}`], ["To branch", plan.remote_branch], ["Commit", plan.head_sha.slice(0, 12)]],
                effect: `The commit above and its history are published to ${plan.repo} on the branch ${plan.remote_branch}. ${conn.private ? "The repository is private." : "The repository is public: the code becomes visible to everyone."} The default branch is not changed.`,
                run: async () => {
                  const r = await api.post<{ remote_branch: string; html_url: string }>(`${base}/publish`, { branch: plan.branch, remote_branch: plan.remote_branch, confirm: plan.confirm });
                  setPushed(r);
                  void refresh();
                },
              })}>Review and push…</Button>
              <Button variant="ghost" onClick={() => void refresh()}>Refresh preview</Button>
            </div>
            {pushed && (
              <div className="space-y-3 rounded-md border border-mint/30 bg-mint/[0.04] p-3">
                <p className="text-sm">GitHub accepted the push to <ExternalLink href={pushed.html_url} className="font-mono text-xs">{pushed.remote_branch}</ExternalLink>.</p>
                {opened ? (
                  <p className="text-sm">Pull request <ExternalLink href={opened.html_url}>#{opened.number}</ExternalLink> is open.</p>
                ) : plan.default_branch && pushed.remote_branch !== plan.default_branch ? (
                  <form className="space-y-2" onSubmit={(e) => {
                    e.preventDefault();
                    ask({
                      title: "Open a pull request", label: "Open pull request",
                      target: [["Repository", plan.repo], ["From", pushed.remote_branch], ["Into", plan.default_branch as string], ["Title", pr.title]],
                      effect: "A pull request is opened on GitHub under your account. People watching the repository are notified. Nothing is merged.",
                      run: async () => {
                        const r = await api.post<{ number: number; html_url: string }>(`${base}/pulls`, { title: pr.title, body: pr.body, head: pushed.remote_branch, base: plan.default_branch,
                          confirm: `open pull request ${plan.repo} ${pushed.remote_branch} -> ${plan.default_branch}` });
                        setOpened(r);
                        void mutate((k) => typeof k === "string" && k.startsWith(`${base}/pulls`));
                      },
                    });
                  }}>
                    <Field label="Pull request title"><input className="field" required maxLength={256} value={pr.title} onChange={(e) => setPr((p) => ({ ...p, title: e.target.value }))} /></Field>
                    <Field label="Description"><textarea className="field min-h-20" value={pr.body} onChange={(e) => setPr((p) => ({ ...p, body: e.target.value }))} /></Field>
                    <Button type="submit" disabled={!pr.title.trim()}>Review and open pull request…</Button>
                  </form>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
