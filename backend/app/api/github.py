"""GitHub integration API.

Every call to GitHub is made as the signed-in person, with their own stored credential: nobody borrows another
user's access, and GitHub attributes each action to the right account.

Reads are live (nothing is cached server-side, so a status shown is the status GitHub reported for that request).
Every action that changes something on GitHub requires a `confirm` value that names the exact target, e.g.
"merge octo/app#12". The interface sends it only after the person confirms a dialog showing the same target, and
the server refuses anything else, so no consequential action can happen from a stray click or a vague request.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..core.db import get_db, session_scope
from ..core.events import emit
from ..core.logging import get_logger
from ..core.security import decrypt_secret, encrypt_secret
from ..execution.client import RunnerError, get_runner
from ..models import (GitHubDelivery, GitHubRepoConnection, GitHubWebhook, Project, ProjectConfig, ProjectRequirement,
                      User, UserIdentity)
from ..orchestrator import manager
from ..services import github as gh
from ..services import pages_workflow
from ..services.github import GitHub, GitHubError
from .deps import audit, current_user, get_project

router = APIRouter(tags=["github"])
log = get_logger("github.api")

WEBHOOK_EVENTS = ("push", "pull_request", "pull_request_review", "issues", "issue_comment", "workflow_run")
MAX_WEBHOOK_BYTES = 5 * 1024 * 1024
LOG_TAIL_BYTES = 200_000


class Confirmed(BaseModel):
    """Body of every consequential action: `confirm` must name the exact target (see module docstring)."""
    model_config = ConfigDict(extra="forbid")
    confirm: str = Field("", max_length=400)


def require_confirmation(sent: str | None, expected: str) -> None:
    if not sent or not hmac.compare_digest(sent.strip(), expected):
        raise HTTPException(428, f"This action needs explicit confirmation. Expected confirmation: {expected}")


# --------------------------------------------------------------- plumbing

async def _identity(db: AsyncSession, user: User) -> UserIdentity | None:
    return (await db.execute(select(UserIdentity).where(
        UserIdentity.user_id == user.id, UserIdentity.provider == "github"))).scalar_one_or_none()


async def github_for(db: AsyncSession, user: User) -> GitHub:
    """A client acting as `user`, or a GitHubError explaining what to do in Settings."""
    ident = await _identity(db, user)
    if ident is None:
        raise GitHubError(409, "not_linked", "Link your GitHub account in Settings → Integrations first.")
    token = decrypt_secret(ident.access_token_encrypted) if ident.access_token_encrypted else None
    if not token:
        raise GitHubError(409, "no_repository_access",
                          "Grant repository access to your linked GitHub account in Settings → Integrations.")
    ident_id = ident.id

    async def invalid() -> None:
        # GitHub answered 401: the token was revoked or expired. Remember that so Settings can say so.
        async with session_scope() as s2:
            row = await s2.get(UserIdentity, ident_id)
            if row:
                row.token_error, row.token_checked_at = "GitHub rejected the credential (revoked or expired).", gh.now()

    return GitHub(token, on_invalid=invalid)


async def _connection(db: AsyncSession, project: Project) -> GitHubRepoConnection:
    conn = (await db.execute(select(GitHubRepoConnection).where(GitHubRepoConnection.project_id == project.id))
            ).scalar_one_or_none()
    if conn is None:
        raise HTTPException(409, "This project is not connected to a GitHub repository.")
    return conn


class Ctx:
    """A connected project, its repository path and a client for the caller."""

    def __init__(self, project: Project, conn: GitHubRepoConnection, client: GitHub):
        self.project, self.conn, self.gh = project, conn, client
        self.repo = f"/repos/{conn.owner}/{conn.name}"
        self.full = conn.full_name


async def ctx(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db),
              user: User = Depends(current_user)) -> Ctx:
    conn = await _connection(db, project)
    return Ctx(project, conn, await github_for(db, user))


def _repo_out(r: dict) -> dict:
    return {"id": r.get("id"), "owner": (r.get("owner") or {}).get("login"), "name": r.get("name"),
            "full_name": r.get("full_name"), "private": bool(r.get("private")), "visibility": r.get("visibility"),
            "description": r.get("description"), "default_branch": r.get("default_branch"),
            "html_url": r.get("html_url"), "archived": bool(r.get("archived")), "fork": bool(r.get("fork")),
            "language": r.get("language"), "pushed_at": r.get("pushed_at"), "updated_at": r.get("updated_at"),
            "open_issues": r.get("open_issues_count"), "size": r.get("size"),
            "permissions": {k: bool(v) for k, v in (r.get("permissions") or {}).items()}}


def _conn_out(c: GitHubRepoConnection) -> dict:
    return {"id": str(c.id), "repo_id": c.repo_id, "owner": c.owner, "name": c.name, "full_name": c.full_name,
            "private": c.private, "default_branch": c.default_branch, "html_url": c.html_url,
            "description": c.description, "permissions": c.permissions,
            "synced_at": c.synced_at.isoformat() if c.synced_at else None, "connected_at": c.created_at.isoformat()}


def _hook_out(h: GitHubWebhook | None) -> dict | None:
    if h is None:
        return None
    return {"id": str(h.id), "hook_id": h.hook_id, "events": h.events, "callback_url": h.callback_url,
            "created_at": h.created_at.isoformat(), "deliveries": h.deliveries, "last_event": h.last_event,
            "last_delivery_at": h.last_delivery_at.isoformat() if h.last_delivery_at else None,
            "last_error": h.last_error}


def _user(u: dict | None) -> dict | None:
    return {"login": u.get("login"), "avatar_url": u.get("avatar_url")} if isinstance(u, dict) else None


def _apply_repo(conn: GitHubRepoConnection, r: dict) -> None:
    conn.repo_id, conn.owner, conn.name = int(r["id"]), r["owner"]["login"], r["name"]
    conn.private, conn.default_branch = bool(r.get("private")), r.get("default_branch")
    conn.html_url, conn.description = r.get("html_url") or "", r.get("description")
    conn.permissions = {k: bool(v) for k, v in (r.get("permissions") or {}).items()}
    conn.synced_at = gh.now()


# ---------------------------------------------------------------- account

@router.get("/github/status")
async def status(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Connection state for the caller, as last recorded. POST /github/verify checks it against GitHub."""
    s = get_settings()
    ident = await _identity(db, user)
    return {"configured": s.github_configured, "webhooks_available": _webhook_base() is not None,
            "linked": ident is not None, "login": ident.login if ident else None,
            "has_credential": bool(ident and ident.access_token_encrypted),
            "scopes": (ident.scopes or "").split() if ident else [],
            "credential_error": ident.token_error if ident else None,
            "scopes_requested": {"identity": gh.SCOPES_IDENTITY.split(), "repositories": gh.SCOPES_REPOSITORIES.split()}}


@router.post("/github/verify")
async def verify(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Ask GitHub whether the stored credential still works and which scopes it carries."""
    ident = await _identity(db, user)
    client = await github_for(db, user)
    who = await client.get("/user")
    if ident:
        ident.login = who.get("login") or ident.login
        ident.token_checked_at, ident.token_error = gh.now(), None
        if client.scopes is not None:
            ident.scopes = " ".join(sorted(client.scopes))
    return {"ok": True, "login": who.get("login"), "scopes": sorted(client.scopes or [])}


async def _drop_webhooks(db: AsyncSession, user: User, client: GitHub | None) -> int:
    """Remove the webhooks this user registered while their credential can still delete them on GitHub."""
    rows = (await db.execute(select(GitHubWebhook, GitHubRepoConnection).join(
        GitHubRepoConnection, GitHubRepoConnection.id == GitHubWebhook.connection_id
    ).where(GitHubWebhook.created_by == user.id))).all()
    for hook, conn in rows:
        if client:
            try:
                await client.request("DELETE", f"/repos/{conn.owner}/{conn.name}/hooks/{hook.hook_id}", ok=(404,))
            except GitHubError:
                pass
        await db.delete(hook)
    return len(rows)


@router.delete("/github/access")
async def remove_access(request: Request, confirm: str = "", db: AsyncSession = Depends(get_db),
                        user: User = Depends(current_user)) -> dict:
    """Delete the stored credential and revoke it at GitHub. The GitHub identity stays linked for sign-in."""
    require_confirmation(confirm, "remove repository access")
    ident = await _identity(db, user)
    if ident is None or not ident.access_token_encrypted:
        raise HTTPException(409, "No GitHub credential is stored for your account.")
    token = decrypt_secret(ident.access_token_encrypted)
    hooks = await _drop_webhooks(db, user, GitHub(token) if token else None)
    revoked = await gh.revoke(token) if token else False
    ident.access_token_encrypted = ident.scopes = ident.token_error = None
    ident.token_updated_at = ident.token_checked_at = None
    await audit(db, request, "account.github_access_removed", "user", str(user.id),
                {"revoked_at_github": revoked, "webhooks_removed": hooks})
    return {"ok": True, "revoked_at_github": revoked, "webhooks_removed": hooks}


@router.delete("/github/link")
async def unlink(request: Request, confirm: str = "", db: AsyncSession = Depends(get_db),
                 user: User = Depends(current_user)) -> dict:
    """Unlink GitHub completely. Refused when GitHub is the only way this account can sign in."""
    require_confirmation(confirm, "unlink github")
    ident = await _identity(db, user)
    if ident is None:
        raise HTTPException(409, "No GitHub account is linked.")
    others = (await db.execute(select(UserIdentity.id).where(
        UserIdentity.user_id == user.id, UserIdentity.id != ident.id))).first()
    if not others:
        raise HTTPException(409, "GitHub is the only way you sign in to this account, so it cannot be unlinked. "
                                 "You can still remove its repository access.")
    token = decrypt_secret(ident.access_token_encrypted) if ident.access_token_encrypted else None
    hooks = await _drop_webhooks(db, user, GitHub(token) if token else None)
    revoked = await gh.revoke(token, whole_grant=True) if token else False
    gid = ident.subject
    await db.delete(ident)
    await audit(db, request, "account.github_unlinked", "user", str(user.id),
                {"github_id": gid, "revoked_at_github": revoked, "webhooks_removed": hooks})
    return {"ok": True, "revoked_at_github": revoked, "webhooks_removed": hooks}


@router.get("/github/repos")
async def list_repos(q: str = Query("", max_length=100), page: int = Query(1, ge=1, le=200),
                     per_page: int = Query(20, ge=1, le=50),
                     visibility: Literal["all", "public", "private"] = "all",
                     db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Repositories the linked account can reach. A search term narrows to repositories it owns."""
    client = await github_for(db, user)
    term = " ".join(q.split())
    if term:
        ident = await _identity(db, user)
        query = f"{term} in:name user:{ident.login} fork:true" + ("" if visibility == "all" else f" is:{visibility}")
        res = await client.page("/search/repositories", page, per_page, key="items", q=query, sort="updated")
    else:
        res = await client.page("/user/repos", page, per_page, sort="updated", visibility=visibility,
                                affiliation="owner,collaborator,organization_member")
    connected = {c.repo_id: str(c.project_id) for c in (await db.execute(select(GitHubRepoConnection))).scalars()}
    items = [{**_repo_out(r), "connected_project_id": connected.get(r.get("id"))} for r in res["items"]]
    return {**res, "items": items}


GITIGNORE_TEMPLATES = ("Node", "Python", "Go", "Rust", "Java", "Ruby")
LICENSE_TEMPLATES = ("mit", "apache-2.0", "gpl-3.0", "bsd-3-clause", "unlicense")


@router.get("/github/owners")
async def owners(db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Accounts a new repository could be created under: the linked account, and organisations GitHub lists for
    it. Organisations with private membership are only listed when the grant includes read:org, which DevFactory
    does not request; `complete` says whether the list can be relied on."""
    client = await github_for(db, user)
    me = await client.get("/user")
    items = [{"login": me.get("login"), "type": "user"}]
    complete = True
    try:
        orgs = await client.page("/user/orgs", 1, 50)
        items += [{"login": o.get("login"), "type": "organization"} for o in orgs["items"] if o.get("login")]
        complete = "read:org" in (client.scopes or set())
    except GitHubError:
        complete = False
    return {"items": items, "organizations_complete": complete,
            "gitignore_templates": list(GITIGNORE_TEMPLATES), "license_templates": list(LICENSE_TEMPLATES)}


class RepoCreate(Confirmed):
    owner: str | None = None  # the linked account when omitted, otherwise an organisation it belongs to
    name: str = Field(min_length=1, max_length=100)
    private: bool = True
    description: str = Field("", max_length=350)
    # Initialisation gives the repository a first commit. Leave all three off for an empty repository, which
    # is what an existing DevFactory project needs in order to publish its own history.
    readme: bool = False
    gitignore_template: Literal["Node", "Python", "Go", "Rust", "Java", "Ruby"] | None = None
    license_template: Literal["mit", "apache-2.0", "gpl-3.0", "bsd-3-clause", "unlicense"] | None = None


@router.post("/github/repos", status_code=201)
async def create_repo(body: RepoCreate, request: Request, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> dict:
    """Create a repository under the linked account or one of its organisations. Nothing is pushed to it."""
    gh.check_repo(body.name)
    ident = await _identity(db, user)
    client = await github_for(db, user)
    owner = gh.check_owner(body.owner) if body.owner else ident.login
    visibility = "private" if body.private else "public"
    require_confirmation(body.confirm, f"create {visibility} repository {owner}/{body.name}")
    payload: dict[str, Any] = {"name": body.name, "private": body.private, "description": body.description,
                               "auto_init": bool(body.readme or body.gitignore_template or body.license_template)}
    if body.gitignore_template:
        payload["gitignore_template"] = body.gitignore_template
    if body.license_template:
        payload["license_template"] = body.license_template
    personal = owner.lower() == (ident.login or "").lower()
    r = await client.post("/user/repos" if personal else f"/orgs/{owner}/repos", payload)
    await audit(db, request, "github.repo_create", "github_repo", str(r.get("id")),
                {"full_name": r.get("full_name"), "private": body.private, "initialised": payload["auto_init"]})
    return {**_repo_out(r), "initialised": payload["auto_init"]}


# ------------------------------------------------------ project connection

P = "/projects/{project_id}/github"


@router.get(P)
async def get_connection(project: Project = Depends(get_project), db: AsyncSession = Depends(get_db),
                         user: User = Depends(current_user)) -> dict:
    conn = (await db.execute(select(GitHubRepoConnection).where(GitHubRepoConnection.project_id == project.id))
            ).scalar_one_or_none()
    hook = (await db.execute(select(GitHubWebhook).where(GitHubWebhook.connection_id == conn.id))
            ).scalar_one_or_none() if conn else None
    ident = await _identity(db, user)
    s = get_settings()
    return {"configured": s.github_configured, "connection": _conn_out(conn) if conn else None,
            "local": await _local_state(project, conn) if conn else None,
            "workflow_running": manager.is_running(str(project.id)),
            "webhook": _hook_out(hook), "webhooks_available": _webhook_base() is not None,
            "webhook_events": list(WEBHOOK_EVENTS),
            "viewer": {"linked": ident is not None, "login": ident.login if ident else None,
                       "has_credential": bool(ident and ident.access_token_encrypted),
                       "scopes": (ident.scopes or "").split() if ident else [],
                       "credential_error": ident.token_error if ident else None}}


async def _local_state(project: Project, conn: GitHubRepoConnection) -> dict:
    """How the project's local `main` relates to what was last fetched from GitHub. Reads only the local
    repository: GitHub is not contacted, so `fetched_sha` is as old as the last fetch."""
    out = {"mirror_branch": None, "fetched_sha": None, "main_sha": None, "ahead": 0, "behind": 0, "relation": "not_fetched"}
    if not conn.default_branch:
        return {**out, "relation": "empty_remote"}
    mirror = f"github/{conn.default_branch}"
    try:
        rel = await get_runner().git(str(project.id), "relation", base=mirror, head="main")
    except RunnerError:
        return {**out, "relation": "unavailable"}
    if not rel.get("exists"):
        return out
    ahead, behind = rel["ahead"], rel["behind"]
    relation = ("unrelated" if not rel["related"] else "in_sync" if not ahead and not behind
                else "local_ahead" if not behind else "behind" if not ahead else "diverged")
    return {"mirror_branch": mirror, "fetched_sha": rel["base_sha"], "main_sha": rel["head_sha"], "ahead": ahead,
            "behind": behind, "relation": relation}


async def _fetch_default(c: "Ctx", token: str) -> dict:
    """Fetch the repository's default branch into the local mirror branch. Changes nothing else."""
    try:
        return await get_runner().git(str(c.project.id), "fetch", branch=c.conn.default_branch, token=token,
                                      remote_url=f"https://github.com/{c.conn.owner}/{c.conn.name}.git")
    except RunnerError as e:
        raise HTTPException(502 if e.status >= 500 else 409, f"Fetching from GitHub failed: {e.detail.replace(token, '[credential]')[:600]}")


async def _token(db: AsyncSession, user: User) -> str:
    ident = await _identity(db, user)
    token = decrypt_secret(ident.access_token_encrypted) if ident and ident.access_token_encrypted else None
    if not token:
        raise GitHubError(409, "no_repository_access", "Grant repository access in Settings → Integrations.")
    return token


class ConnectIn(Confirmed):
    owner: str
    name: str


IMPORT_NOTE = (
    "This project starts from an existing codebase imported from the GitHub repository {repo} (branch {branch}, "
    "commit {sha}). The code is already in the repository. Read it before planning, keep its structure, "
    "conventions and technology choices, and limit changes to what the request asks for. Do not re-scaffold or "
    "rewrite the project.")


class ImportIn(Confirmed):
    owner: str
    name: str
    project_name: str | None = Field(None, min_length=2, max_length=120)
    # What the agents should do with the code. Becomes the project's description: the brief for the workflow.
    task: str = Field("", max_length=20_000)


@router.post("/github/import", status_code=201)
async def import_repo(body: ImportIn, request: Request, db: AsyncSession = Depends(get_db),
                      user: User = Depends(current_user)) -> dict:
    """Create a DevFactory project from a GitHub repository: connect it, download its default branch and start
    the project's local `main` from that commit, so work done here shares history with GitHub and can go back as
    a pull request. Nothing on GitHub changes."""
    from .projects import slugify  # local import: projects imports nothing from here, but keep module load simple

    owner, name = gh.check_owner(body.owner), gh.check_repo(body.name)
    require_confirmation(body.confirm, f"import {owner}/{name} as a new project")
    client = await github_for(db, user)
    token = await _token(db, user)
    r = await client.get(f"/repos/{owner}/{name}")
    full, branch = r.get("full_name") or f"{owner}/{name}", r.get("default_branch")
    title = " ".join((body.project_name or name).split())[:120]
    base = slugify(title)
    slug, n = base, 1
    while (await db.execute(select(Project.id).where(Project.slug == slug))).first():
        n += 1
        slug = f"{base}-{n}"
    # No task yet means no brief: the description stays empty and the workflow cannot start until one is given.
    # (A placeholder here would be handed to the agents as their brief, and they would invent work from it.)
    project = Project(owner_id=user.id, name=title, slug=slug, description=body.task.strip(), status="draft")
    db.add(project)
    await db.flush()
    db.add(ProjectConfig(project_id=project.id, services=[]))
    conn = GitHubRepoConnection(project_id=project.id, connected_by=user.id)
    _apply_repo(conn, r)
    db.add(conn)
    await audit(db, request, "github.repo_import", "project", str(project.id), {"repo": full, "repo_id": conn.repo_id})
    await db.commit()

    pid, imported, problem, sha = str(project.id), False, None, None
    try:
        runner = get_runner()
        await runner.init_project(pid)
        if branch and r.get("size", 0) > 0 or (branch and await client.get_or_none(f"/repos/{owner}/{name}/branches/{branch}")):
            fetched = await runner.git(pid, "fetch", branch=branch, token=token, remote_url=f"https://github.com/{owner}/{name}.git")
            sha = fetched["sha"]
            await runner.git(pid, "adopt", branch=branch, sha=sha)
            imported = True
        else:
            problem = "The GitHub repository is empty, so there was no code to import."
    except RunnerError as e:
        problem = f"The project was created and connected, but the code could not be imported: {e.detail.replace(token, '[credential]')[:400]}"
    if imported:
        db.add(ProjectRequirement(project_id=project.id, kind="constraints",
                                  content=IMPORT_NOTE.format(repo=full, branch=branch, sha=sha[:12])))
        await db.commit()
    await emit("project_created", f"Project created from {full}" + ("" if imported else " (no code imported)"), project_id=project.id)
    return {"id": pid, "slug": slug, "repo": full, "imported": imported, "sha": sha, "branch": branch, "problem": problem}


@router.put(P)
async def connect(body: ConnectIn, request: Request, project: Project = Depends(get_project),
                  db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Link this project to a GitHub repository. Only the link is recorded: no code is imported or published."""
    owner, name = gh.check_owner(body.owner), gh.check_repo(body.name)
    require_confirmation(body.confirm, f"connect {owner}/{name}")
    if (await db.execute(select(GitHubRepoConnection.id).where(GitHubRepoConnection.project_id == project.id))).first():
        raise HTTPException(409, "This project is already connected to a GitHub repository. Disconnect it first.")
    client = await github_for(db, user)
    r = await client.get(f"/repos/{owner}/{name}")
    conn = GitHubRepoConnection(project_id=project.id, connected_by=user.id)
    _apply_repo(conn, r)
    db.add(conn)
    await audit(db, request, "github.repo_connect", "project", str(project.id), {"repo": conn.full_name, "repo_id": conn.repo_id})
    await db.flush()
    await db.refresh(conn)
    return _conn_out(conn)


@router.delete(P)
async def disconnect(request: Request, confirm: str = "", project: Project = Depends(get_project),
                     db: AsyncSession = Depends(get_db), user: User = Depends(current_user)) -> dict:
    """Remove the link (and DevFactory's webhook, if any). The GitHub repository and the local one are untouched."""
    conn = await _connection(db, project)
    require_confirmation(confirm, f"disconnect {conn.full_name}")
    hook = (await db.execute(select(GitHubWebhook).where(GitHubWebhook.connection_id == conn.id))).scalar_one_or_none()
    webhook = "none"
    if hook:
        try:
            client = await github_for(db, user)
            await client.request("DELETE", f"/repos/{conn.owner}/{conn.name}/hooks/{hook.hook_id}", ok=(404,))
            webhook = "removed"
        except GitHubError:
            webhook = "left_on_github"  # reported to the user: they must delete it on GitHub themselves
    await audit(db, request, "github.repo_disconnect", "project", str(project.id), {"repo": conn.full_name, "webhook": webhook})
    await db.delete(conn)
    return {"ok": True, "webhook": webhook}


@router.post(P + "/sync")
async def sync(c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    """Refresh the stored metadata by repository id, so a rename or transfer on GitHub is followed."""
    r = await c.gh.get(f"/repositories/{c.conn.repo_id}")
    _apply_repo(c.conn, r)
    await db.flush()
    return _conn_out(c.conn)


@router.post(P + "/fetch")
async def fetch_from_github(request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db),
                            user: User = Depends(current_user)) -> dict:
    """Download the default branch into the local mirror branch `github/<branch>`. The project's `main`, its
    worktrees and GitHub are all left as they are; this only refreshes what DevFactory knows GitHub has."""
    r = await c.gh.get(f"/repositories/{c.conn.repo_id}")
    _apply_repo(c.conn, r)
    await db.flush()
    if not c.conn.default_branch or r.get("size") == 0 and not await c.gh.get_or_none(f"{c.repo}/branches/{c.conn.default_branch}"):
        return {"fetched": False, "reason": "The GitHub repository is empty.", "local": await _local_state(c.project, c.conn)}
    res = await _fetch_default(c, await _token(db, user))
    await audit(db, request, "github.fetch", "project", str(c.project.id), {"repo": c.full, "sha": res.get("sha")})
    return {"fetched": True, "sha": res.get("sha"), "local": await _local_state(c.project, c.conn)}


class UpdateMainIn(Confirmed):
    sha: str  # the fetched commit the person reviewed


@router.post(P + "/update-main")
async def update_main(body: UpdateMainIn, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    """Move local `main` to the fetched GitHub commit: a fast-forward, or the starting point of a new project.
    Refused when `main` has work GitHub does not have, and while agents are working."""
    sha = gh.check_sha(body.sha)
    require_confirmation(body.confirm, f"update local main to {c.full}@{sha[:12]}")
    if manager.is_running(str(c.project.id)):
        raise HTTPException(409, "Agents are working in this project. Pause or wait for the workflow before updating main.")
    try:
        res = await get_runner().git(str(c.project.id), "adopt", branch=c.conn.default_branch or "", sha=sha)
    except RunnerError as e:
        raise HTTPException(502 if e.status >= 500 else 409, e.detail[:600])
    await audit(db, request, "github.update_main", "project", str(c.project.id), {"repo": c.full, **res})
    await emit("github_main_updated", f"Local main updated from {c.full} ({res['mode'].replace('_', ' ')})",
               project_id=c.project.id, payload=res)
    return {**res, "local": await _local_state(c.project, c.conn)}


@router.get(P + "/summary")
async def summary(c: Ctx = Depends(ctx)) -> dict:
    """Current activity at a glance, straight from GitHub. A part GitHub refuses is reported as unavailable
    rather than guessed."""
    async def part(call):
        try:
            return await call
        except GitHubError as e:
            return {"unavailable": e.message}

    repo = await part(c.gh.get(f"/repositories/{c.conn.repo_id}"))
    pulls_ = await part(c.gh.page(f"{c.repo}/pulls", 1, 50, state="open"))
    runs_ = await part(c.gh.page(f"{c.repo}/actions/runs", 1, 1, key="workflow_runs"))
    site = await part(c.gh.get_or_none(f"{c.repo}/pages"))
    open_prs = None if "unavailable" in pulls_ else len(pulls_["items"])
    return {"fetched_at": gh.now().isoformat(),
            "open_pulls": open_prs, "open_pulls_more": bool(pulls_.get("has_next")),
            # GitHub counts pull requests as issues; subtract the ones we can see.
            "open_issues": None if "unavailable" in repo or open_prs is None else max(0, (repo.get("open_issues_count") or 0) - open_prs),
            "pushed_at": None if "unavailable" in repo else repo.get("pushed_at"),
            "latest_run": None if "unavailable" in runs_ or not runs_["items"] else _run_out(runs_["items"][0]),
            "pages": None if site is None else ({"unavailable": True} if "unavailable" in site else {"status": site.get("status"), "url": site.get("html_url")})}


@router.get(P + "/published")
async def published(c: Ctx = Depends(ctx)) -> dict:
    """Open pull requests whose branch DevFactory pushed (`devfactory/...`), with their review and CI state as
    GitHub reports it right now. What happens to them next is the person's decision."""
    res = await c.gh.page(f"{c.repo}/pulls", 1, 50, state="open")
    mine = [p for p in res["items"] if str((p.get("head") or {}).get("ref", "")).startswith("devfactory/")][:5]
    out = []
    for p in mine:
        sha, n = (p.get("head") or {}).get("sha"), p.get("number")
        checks = await c.gh.page(f"{c.repo}/commits/{sha}/check-runs", 1, 50, key="check_runs")
        reviews = await c.gh.page(f"{c.repo}/pulls/{n}/reviews", 1, 50)
        runs_ = [_check_out(r) for r in checks["items"]]
        latest: dict[str, str] = {}
        for r in reviews["items"]:
            login = (r.get("user") or {}).get("login")
            if login and r.get("state") in ("APPROVED", "CHANGES_REQUESTED"):
                latest[login] = r["state"]
        failing = [r for r in runs_ if r["status"] == "completed" and r["conclusion"] in ("failure", "timed_out", "cancelled", "action_required")]
        pending = [r for r in runs_ if r["status"] != "completed"]
        ci = "none" if not runs_ else "failing" if failing else "running" if pending else "passing"
        out.append({**_pr_out(p), "ci": ci, "checks_total": len(runs_), "checks_failing": len(failing),
                    "approvals": sum(1 for v in latest.values() if v == "APPROVED"),
                    "changes_requested": sum(1 for v in latest.values() if v == "CHANGES_REQUESTED")})
    return {"fetched_at": gh.now().isoformat(), "items": out}


# -------------------------------------------------------------------- code

def _commit_out(x: dict) -> dict:
    c = x.get("commit") or {}
    return {"sha": x.get("sha"), "message": (c.get("message") or "")[:4000], "author": (c.get("author") or {}).get("name"),
            "date": (c.get("author") or {}).get("date"), "login": (x.get("author") or {}).get("login"),
            "html_url": x.get("html_url")}


def _file_out(f: dict) -> dict:
    return {"filename": f.get("filename"), "status": f.get("status"), "additions": f.get("additions"),
            "deletions": f.get("deletions"), "patch": (f.get("patch") or "")[:60_000], "previous": f.get("previous_filename")}


@router.get(P + "/branches")
async def branches(page: int = Query(1, ge=1), c: Ctx = Depends(ctx)) -> dict:
    res = await c.gh.page(f"{c.repo}/branches", page, 50)
    return {**res, "default_branch": c.conn.default_branch,
            "items": [{"name": b.get("name"), "sha": (b.get("commit") or {}).get("sha"), "protected": bool(b.get("protected"))}
                      for b in res["items"]]}


@router.get(P + "/commits")
async def commits(ref: str | None = None, path: str | None = None, page: int = Query(1, ge=1), c: Ctx = Depends(ctx)) -> dict:
    res = await c.gh.page(f"{c.repo}/commits", page, 30, sha=gh.check_ref(ref) if ref else None, path=path or None)
    return {**res, "items": [_commit_out(x) for x in res["items"]]}


@router.get(P + "/commits/{sha}")
async def commit_detail(sha: str, c: Ctx = Depends(ctx)) -> dict:
    x = await c.gh.get(f"{c.repo}/commits/{gh.check_sha(sha)}")
    return {**_commit_out(x), "stats": x.get("stats"), "files": [_file_out(f) for f in (x.get("files") or [])[:100]]}


@router.get(P + "/contents")
async def contents(path: str = "", ref: str | None = None, c: Ctx = Depends(ctx)) -> dict:
    """A directory listing or one file. Files over 1 MB, and binary files, are described but not returned."""
    safe = gh.check_path(path)
    data = await c.gh.get(f"{c.repo}/contents/{safe}", ref=gh.check_ref(ref) if ref else None)
    if isinstance(data, list):
        entries = sorted(({"name": e.get("name"), "path": e.get("path"), "type": e.get("type"), "size": e.get("size")}
                          for e in data), key=lambda e: (e["type"] != "dir", (e["name"] or "").lower()))
        return {"type": "dir", "path": path.strip("/"), "entries": entries}
    text = None
    if data.get("encoding") == "base64" and (data.get("size") or 0) <= 1_000_000:
        import base64
        try:
            text = base64.b64decode(data.get("content") or "").decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            text = None
    return {"type": "file", "path": data.get("path"), "size": data.get("size"), "sha": data.get("sha"),
            "html_url": data.get("html_url"), "content": text, "binary_or_large": text is None}


# ------------------------------------------------------------------ issues

def _issue_out(i: dict) -> dict:
    return {"number": i.get("number"), "title": i.get("title"), "state": i.get("state"),
            "state_reason": i.get("state_reason"), "user": _user(i.get("user")), "comments": i.get("comments"),
            "labels": [{"name": l.get("name"), "color": l.get("color")} for l in i.get("labels") or [] if isinstance(l, dict)],
            "assignees": [_user(a) for a in i.get("assignees") or []],
            "milestone": (i.get("milestone") or {}).get("title"), "created_at": i.get("created_at"),
            "updated_at": i.get("updated_at"), "closed_at": i.get("closed_at"), "html_url": i.get("html_url"),
            "body": (i.get("body") or "")[:60_000]}


def _comment_out(x: dict) -> dict:
    return {"id": x.get("id"), "user": _user(x.get("user")), "body": (x.get("body") or "")[:60_000],
            "created_at": x.get("created_at"), "html_url": x.get("html_url")}


@router.get(P + "/issues")
async def issues(state: Literal["open", "closed", "all"] = "open", labels: str | None = Query(None, max_length=200),
                 page: int = Query(1, ge=1), c: Ctx = Depends(ctx)) -> dict:
    res = await c.gh.page(f"{c.repo}/issues", page, 30, state=state, labels=labels or None)
    # GitHub's issues list also returns pull requests; those live in the pull requests view.
    return {**res, "items": [_issue_out(i) for i in res["items"] if "pull_request" not in i]}


@router.get(P + "/issues/meta")
async def issue_meta(c: Ctx = Depends(ctx)) -> dict:
    labels = await c.gh.page(f"{c.repo}/labels", 1, 50)
    milestones = await c.gh.page(f"{c.repo}/milestones", 1, 50, state="open")
    assignees = await c.gh.page(f"{c.repo}/assignees", 1, 50)
    return {"labels": [{"name": l.get("name"), "color": l.get("color")} for l in labels["items"]],
            "milestones": [{"number": m.get("number"), "title": m.get("title"), "due_on": m.get("due_on"),
                            "open_issues": m.get("open_issues")} for m in milestones["items"]],
            "assignees": [_user(a) for a in assignees["items"]]}


@router.get(P + "/issues/{number}")
async def issue_detail(number: int, c: Ctx = Depends(ctx)) -> dict:
    i = await c.gh.get(f"{c.repo}/issues/{int(number)}")
    comments = await c.gh.page(f"{c.repo}/issues/{int(number)}/comments", 1, 50)
    return {**_issue_out(i), "is_pull_request": "pull_request" in i,
            "comment_list": [_comment_out(x) for x in comments["items"]], "more_comments": comments["has_next"]}


class IssueCreate(Confirmed):
    title: str = Field(min_length=1, max_length=256)
    body: str = Field("", max_length=60_000)
    labels: list[str] = Field(default_factory=list, max_length=20)
    assignees: list[str] = Field(default_factory=list, max_length=10)
    milestone: int | None = None


@router.post(P + "/issues", status_code=201)
async def create_issue(body: IssueCreate, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    require_confirmation(body.confirm, f"create issue in {c.full}")
    payload: dict[str, Any] = {"title": body.title, "body": body.body}
    if body.labels:
        payload["labels"] = body.labels
    if body.assignees:
        payload["assignees"] = [gh.check_owner(a) for a in body.assignees]
    if body.milestone:
        payload["milestone"] = body.milestone
    i = await c.gh.post(f"{c.repo}/issues", payload)
    await audit(db, request, "github.issue_create", "github_issue", f"{c.full}#{i.get('number')}", {"repo": c.full})
    return _issue_out(i)


class CommentIn(Confirmed):
    body: str = Field(min_length=1, max_length=60_000)


@router.post(P + "/issues/{number}/comments", status_code=201)
async def comment(number: int, body: CommentIn, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    """Comment on an issue or a pull request (GitHub treats a pull request's conversation as an issue)."""
    require_confirmation(body.confirm, f"comment on {c.full}#{int(number)}")
    x = await c.gh.post(f"{c.repo}/issues/{int(number)}/comments", {"body": body.body})
    await audit(db, request, "github.comment", "github_issue", f"{c.full}#{number}", {"repo": c.full})
    return _comment_out(x)


class IssueState(Confirmed):
    state: Literal["open", "closed"]
    reason: Literal["completed", "not_planned"] | None = None


@router.patch(P + "/issues/{number}")
async def set_issue_state(number: int, body: IssueState, request: Request, c: Ctx = Depends(ctx),
                          db: AsyncSession = Depends(get_db)) -> dict:
    verb = "close" if body.state == "closed" else "reopen"
    require_confirmation(body.confirm, f"{verb} {c.full}#{int(number)}")
    payload: dict[str, Any] = {"state": body.state}
    if body.state == "closed" and body.reason:
        payload["state_reason"] = body.reason
    i = (await c.gh.request("PATCH", f"{c.repo}/issues/{int(number)}", json=payload)).json()
    await audit(db, request, f"github.issue_{verb}", "github_issue", f"{c.full}#{number}", {"repo": c.full})
    return _issue_out(i)


# ----------------------------------------------------------- pull requests

def _pr_out(p: dict) -> dict:
    return {"number": p.get("number"), "title": p.get("title"), "state": p.get("state"), "draft": bool(p.get("draft")),
            "merged": bool(p.get("merged") or p.get("merged_at")), "user": _user(p.get("user")),
            "head": (p.get("head") or {}).get("ref"), "head_sha": (p.get("head") or {}).get("sha"),
            "base": (p.get("base") or {}).get("ref"), "created_at": p.get("created_at"),
            "updated_at": p.get("updated_at"), "merged_at": p.get("merged_at"), "html_url": p.get("html_url"),
            "body": (p.get("body") or "")[:60_000], "mergeable": p.get("mergeable"),
            "mergeable_state": p.get("mergeable_state"), "comments": p.get("comments"),
            "commits": p.get("commits"), "additions": p.get("additions"), "deletions": p.get("deletions"),
            "changed_files": p.get("changed_files")}


def _check_out(r: dict) -> dict:
    return {"name": r.get("name"), "status": r.get("status"), "conclusion": r.get("conclusion"),
            "started_at": r.get("started_at"), "completed_at": r.get("completed_at"), "html_url": r.get("html_url")}


@router.get(P + "/pulls")
async def pulls(state: Literal["open", "closed", "all"] = "open", page: int = Query(1, ge=1), c: Ctx = Depends(ctx)) -> dict:
    res = await c.gh.page(f"{c.repo}/pulls", page, 30, state=state)
    return {**res, "items": [_pr_out(p) for p in res["items"]]}


@router.get(P + "/pulls/{number}")
async def pull_detail(number: int, c: Ctx = Depends(ctx)) -> dict:
    n = int(number)
    p = await c.gh.get(f"{c.repo}/pulls/{n}")
    commits_ = await c.gh.page(f"{c.repo}/pulls/{n}/commits", 1, 50)
    files = await c.gh.page(f"{c.repo}/pulls/{n}/files", 1, 50)
    reviews = await c.gh.page(f"{c.repo}/pulls/{n}/reviews", 1, 50)
    sha = (p.get("head") or {}).get("sha")
    checks, combined = {"items": []}, None
    if sha:
        checks = await c.gh.page(f"{c.repo}/commits/{sha}/check-runs", 1, 50, key="check_runs")
        combined = (await c.gh.get(f"{c.repo}/commits/{sha}/status")).get("state")
    return {**_pr_out(p), "fetched_at": gh.now().isoformat(),
            "commit_list": [_commit_out(x) for x in commits_["items"]],
            "files": [_file_out(f) for f in files["items"]], "more_files": files["has_next"],
            "reviews": [{"user": _user(r.get("user")), "state": r.get("state"), "body": (r.get("body") or "")[:20_000],
                         "submitted_at": r.get("submitted_at")} for r in reviews["items"]],
            "checks": [_check_out(r) for r in checks["items"]], "combined_status": combined}


class PullCreate(Confirmed):
    title: str = Field(min_length=1, max_length=256)
    body: str = Field("", max_length=60_000)
    head: str
    base: str
    draft: bool = False


@router.post(P + "/pulls", status_code=201)
async def create_pull(body: PullCreate, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    head, base = gh.check_ref(body.head), gh.check_ref(body.base)
    require_confirmation(body.confirm, f"open pull request {c.full} {head} -> {base}")
    p = await c.gh.post(f"{c.repo}/pulls", {"title": body.title, "body": body.body, "head": head, "base": base,
                                            "draft": body.draft})
    await audit(db, request, "github.pull_create", "github_pull", f"{c.full}#{p.get('number')}",
                {"repo": c.full, "head": head, "base": base})
    return _pr_out(p)


class ReviewIn(Confirmed):
    event: Literal["APPROVE", "REQUEST_CHANGES", "COMMENT"]
    body: str = Field("", max_length=60_000)


@router.post(P + "/pulls/{number}/reviews", status_code=201)
async def submit_review(number: int, body: ReviewIn, request: Request, c: Ctx = Depends(ctx),
                        db: AsyncSession = Depends(get_db)) -> dict:
    require_confirmation(body.confirm, f"{body.event.lower().replace('_', ' ')} {c.full}#{int(number)}")
    if body.event != "APPROVE" and not body.body.strip():
        raise HTTPException(422, "A comment or a request for changes needs text.")
    r = await c.gh.post(f"{c.repo}/pulls/{int(number)}/reviews", {"event": body.event, "body": body.body})
    await audit(db, request, "github.review_submit", "github_pull", f"{c.full}#{number}", {"repo": c.full, "event": body.event})
    return {"state": r.get("state"), "submitted_at": r.get("submitted_at")}


class MergeIn(Confirmed):
    method: Literal["merge", "squash", "rebase"] = "merge"
    sha: str  # the head commit the person reviewed; GitHub refuses if the branch has moved since


@router.put(P + "/pulls/{number}/merge")
async def merge_pull(number: int, body: MergeIn, request: Request, c: Ctx = Depends(ctx),
                     db: AsyncSession = Depends(get_db)) -> dict:
    sha = gh.check_sha(body.sha)
    require_confirmation(body.confirm, f"{body.method} {c.full}#{int(number)}")
    r = (await c.gh.request("PUT", f"{c.repo}/pulls/{int(number)}/merge",
                            json={"merge_method": body.method, "sha": sha})).json()
    if not r.get("merged"):
        raise HTTPException(422, "GitHub did not merge the pull request.")
    await audit(db, request, "github.pull_merge", "github_pull", f"{c.full}#{number}",
                {"repo": c.full, "method": body.method, "head": sha, "merge_commit": r.get("sha")})
    return {"merged": True, "sha": r.get("sha")}


# ----------------------------------------------------------------- actions

def _run_out(r: dict) -> dict:
    return {"id": r.get("id"), "name": r.get("name"), "title": r.get("display_title"), "status": r.get("status"),
            "conclusion": r.get("conclusion"), "event": r.get("event"), "branch": r.get("head_branch"),
            "sha": r.get("head_sha"), "run_number": r.get("run_number"), "attempt": r.get("run_attempt"),
            "workflow_id": r.get("workflow_id"), "actor": _user(r.get("actor")), "created_at": r.get("created_at"),
            "updated_at": r.get("updated_at"), "started_at": r.get("run_started_at"), "html_url": r.get("html_url")}


@router.get(P + "/actions/workflows")
async def workflows(c: Ctx = Depends(ctx)) -> dict:
    res = await c.gh.page(f"{c.repo}/actions/workflows", 1, 50, key="workflows")
    return {**res, "items": [{"id": w.get("id"), "name": w.get("name"), "path": w.get("path"), "state": w.get("state"),
                              "html_url": w.get("html_url")} for w in res["items"]]}


@router.get(P + "/actions/runs")
async def runs(branch: str | None = None, workflow_id: int | None = None, page: int = Query(1, ge=1),
               c: Ctx = Depends(ctx)) -> dict:
    path = f"{c.repo}/actions/workflows/{int(workflow_id)}/runs" if workflow_id else f"{c.repo}/actions/runs"
    res = await c.gh.page(path, page, 25, key="workflow_runs", branch=gh.check_ref(branch) if branch else None)
    return {**res, "fetched_at": gh.now().isoformat(), "items": [_run_out(r) for r in res["items"]]}


@router.get(P + "/actions/runs/{run_id}")
async def run_detail(run_id: int, c: Ctx = Depends(ctx)) -> dict:
    r = await c.gh.get(f"{c.repo}/actions/runs/{int(run_id)}")
    jobs = await c.gh.page(f"{c.repo}/actions/runs/{int(run_id)}/jobs", 1, 50, key="jobs")
    return {**_run_out(r), "fetched_at": gh.now().isoformat(),
            "jobs": [{"id": j.get("id"), "name": j.get("name"), "status": j.get("status"), "conclusion": j.get("conclusion"),
                      "started_at": j.get("started_at"), "completed_at": j.get("completed_at"), "html_url": j.get("html_url"),
                      "steps": [{"name": s.get("name"), "status": s.get("status"), "conclusion": s.get("conclusion"),
                                 "number": s.get("number")} for s in j.get("steps") or []]} for j in jobs["items"]]}


@router.get(P + "/actions/jobs/{job_id}/logs")
async def job_logs(job_id: int, c: Ctx = Depends(ctx)) -> dict:
    """The end of a job's log. GitHub serves logs from a short-lived URL; the credential is not sent there."""
    resp = await c.gh.request("GET", f"{c.repo}/actions/jobs/{int(job_id)}/logs", follow=True, ok=(404, 410))
    if resp.status_code in (404, 410):
        return {"available": False, "text": "", "truncated": False}
    raw = resp.content
    return {"available": True, "truncated": len(raw) > LOG_TAIL_BYTES,
            "text": raw[-LOG_TAIL_BYTES:].decode("utf-8", errors="replace")}


class RerunIn(Confirmed):
    failed_only: bool = False


@router.post(P + "/actions/runs/{run_id}/rerun")
async def rerun(run_id: int, body: RerunIn, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    require_confirmation(body.confirm, f"rerun {c.full} run {int(run_id)}")
    await c.gh.request("POST", f"{c.repo}/actions/runs/{int(run_id)}/{'rerun-failed-jobs' if body.failed_only else 'rerun'}")
    await audit(db, request, "github.run_rerun", "github_run", f"{c.full}:{run_id}", {"repo": c.full, "failed_only": body.failed_only})
    return {"requested": True}


@router.post(P + "/actions/runs/{run_id}/cancel")
async def cancel_run(run_id: int, body: Confirmed, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    require_confirmation(body.confirm, f"cancel {c.full} run {int(run_id)}")
    await c.gh.request("POST", f"{c.repo}/actions/runs/{int(run_id)}/cancel")
    await audit(db, request, "github.run_cancel", "github_run", f"{c.full}:{run_id}", {"repo": c.full})
    return {"requested": True}


class DispatchIn(Confirmed):
    ref: str
    inputs: dict[str, str] = Field(default_factory=dict, max_length=10)


@router.post(P + "/actions/workflows/{workflow_id}/dispatch")
async def dispatch(workflow_id: int, body: DispatchIn, request: Request, c: Ctx = Depends(ctx),
                   db: AsyncSession = Depends(get_db)) -> dict:
    ref = gh.check_ref(body.ref)
    require_confirmation(body.confirm, f"run workflow {int(workflow_id)} on {c.full}@{ref}")
    await c.gh.request("POST", f"{c.repo}/actions/workflows/{int(workflow_id)}/dispatches", json={"ref": ref, "inputs": body.inputs})
    await audit(db, request, "github.workflow_dispatch", "github_workflow", f"{c.full}:{workflow_id}", {"repo": c.full, "ref": ref})
    return {"requested": True}


# ------------------------------------------------------------------- pages

PAGES_WORKFLOW_FILE = pages_workflow.PATH.rsplit("/", 1)[-1]

def _pages_out(p: dict | None) -> dict | None:
    if not p:
        return None
    return {"status": p.get("status"), "url": p.get("html_url"), "cname": p.get("cname"), "custom_404": p.get("custom_404"),
            "https_enforced": p.get("https_enforced"), "build_type": p.get("build_type"), "public": p.get("public"),
            "source": p.get("source"), "https_certificate": (p.get("https_certificate") or {}).get("state"),
            "protected_domain_state": p.get("protected_domain_state")}


@router.get(P + "/pages")
async def pages(c: Ctx = Depends(ctx)) -> dict:
    site = await c.gh.get_or_none(f"{c.repo}/pages")
    builds, deployments = {"items": []}, {"items": []}
    if site:
        builds = await c.gh.page(f"{c.repo}/pages/builds", 1, 10)
        deployments = await c.gh.page(f"{c.repo}/deployments", 1, 10, environment="github-pages")
    return {"enabled": site is not None, "site": _pages_out(site), "fetched_at": gh.now().isoformat(),
            "builds": [{"status": b.get("status"), "commit": b.get("commit"), "created_at": b.get("created_at"),
                        "duration": b.get("duration"), "error": ((b.get("error") or {}).get("message") or None),
                        "pusher": _user(b.get("pusher"))} for b in builds["items"]],
            "deployments": [{"id": d.get("id"), "sha": d.get("sha"), "ref": d.get("ref"), "created_at": d.get("created_at"),
                             "creator": _user(d.get("creator"))} for d in deployments["items"]]}


class PagesEnable(Confirmed):
    # "workflow": a GitHub Actions workflow builds and deploys the site (needed for anything with a build step).
    # "legacy": GitHub serves the files of a branch as they are.
    build_type: Literal["legacy", "workflow"] = "legacy"
    branch: str | None = None
    path: Literal["/", "/docs"] = "/"


@router.post(P + "/pages", status_code=201)
async def pages_enable(body: PagesEnable, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    if body.build_type == "workflow":
        require_confirmation(body.confirm, f"enable pages for {c.full} from github actions")
        p = await c.gh.post(f"{c.repo}/pages", {"build_type": "workflow"})
        await audit(db, request, "github.pages_enable", "github_repo", c.full, {"build_type": "workflow"})
        return _pages_out(p) or {}
    if not body.branch:
        raise HTTPException(422, "Choose the branch to publish.")
    branch = gh.check_ref(body.branch)
    require_confirmation(body.confirm, f"enable pages for {c.full} from {branch}:{body.path}")
    p = await c.gh.post(f"{c.repo}/pages", {"build_type": "legacy", "source": {"branch": branch, "path": body.path}})
    await audit(db, request, "github.pages_enable", "github_repo", c.full, {"branch": branch, "path": body.path})
    return _pages_out(p) or {}


class PagesUpdate(Confirmed):
    cname: str | None = Field(None, max_length=253)   # "" clears the custom domain
    https_enforced: bool | None = None
    branch: str | None = None
    path: Literal["/", "/docs"] | None = None
    build_type: Literal["legacy", "workflow"] | None = None


@router.put(P + "/pages")
async def pages_update(body: PagesUpdate, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    change: dict[str, Any] = {}
    parts = []
    if body.cname is not None:
        cname = body.cname.strip().lower()
        if cname and not all(seg and seg.replace("-", "").isalnum() for seg in cname.split(".")):
            raise HTTPException(422, "That is not a valid domain name.")
        change["cname"] = cname or None
        parts.append(f"domain={cname or 'none'}")
    if body.https_enforced is not None:
        change["https_enforced"] = body.https_enforced
        parts.append(f"https={'on' if body.https_enforced else 'off'}")
    if body.build_type is not None:
        change["build_type"] = body.build_type
        parts.append(f"build={body.build_type}")
    if body.branch is not None:
        change["source"] = {"branch": gh.check_ref(body.branch), "path": body.path or "/"}
        parts.append(f"source={body.branch}:{body.path or '/'}")
    if not change:
        raise HTTPException(422, "Nothing to change.")
    require_confirmation(body.confirm, f"update pages for {c.full}: {', '.join(parts)}")
    await c.gh.request("PUT", f"{c.repo}/pages", json=change)
    await audit(db, request, "github.pages_update", "github_repo", c.full, {"change": parts})
    return {"ok": True}


@router.post(P + "/pages/builds")
async def pages_build(body: Confirmed, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    require_confirmation(body.confirm, f"deploy pages for {c.full}")
    site = await c.gh.get_or_none(f"{c.repo}/pages")
    if site is None:
        raise HTTPException(409, "GitHub Pages is not enabled for this repository.")
    if site.get("build_type") != "workflow":
        await c.gh.request("POST", f"{c.repo}/pages/builds")
        await audit(db, request, "github.pages_build", "github_repo", c.full, {})
        return {"requested": True, "via": "build"}
    # Published by a workflow: run DevFactory's Pages workflow on the default branch, the only branch it deploys.
    repo = await c.gh.get(c.repo)
    ref = repo.get("default_branch")
    workflow = await c.gh.get_or_none(f"{c.repo}/actions/workflows/{PAGES_WORKFLOW_FILE}")
    if workflow is None or not ref:
        raise HTTPException(409, f"The repository's default branch has no {pages_workflow.PATH}. DevFactory writes it "
                                 "for apps that run in the browser; push and merge a round that includes it first.")
    await c.gh.request("POST", f"{c.repo}/actions/workflows/{PAGES_WORKFLOW_FILE}/dispatches", json={"ref": ref})
    await audit(db, request, "github.pages_build", "github_repo", c.full, {"workflow": pages_workflow.PATH, "ref": ref})
    return {"requested": True, "via": "workflow", "ref": ref}


# ---------------------------------------------------------------- projects

PROJECTS_QUERY = """query($owner:String!,$name:String!){repository(owner:$owner,name:$name){projectsV2(first:20){nodes{
  number title url closed shortDescription updatedAt items{totalCount}}}}}"""


@router.get(P + "/projects")
async def gh_projects(c: Ctx = Depends(ctx)) -> dict:
    """GitHub Projects linked to the repository. These are GitHub's boards, not DevFactory's task board."""
    data = await c.gh.graphql(PROJECTS_QUERY, {"owner": c.conn.owner, "name": c.conn.name})
    nodes = (((data.get("repository") or {}).get("projectsV2") or {}).get("nodes")) or []
    return {"items": [{"number": n.get("number"), "title": n.get("title"), "url": n.get("url"), "closed": bool(n.get("closed")),
                       "description": n.get("shortDescription"), "updated_at": n.get("updatedAt"),
                       "items": (n.get("items") or {}).get("totalCount")} for n in nodes if n]}


# ---------------------------------------------------------------- webhooks

def _webhook_base() -> str | None:
    """The public HTTPS base URL GitHub can reach, or None when webhooks cannot work on this installation."""
    base = get_settings().github_webhook_base_url.strip().rstrip("/")
    if not base.startswith("https://"):
        return None
    host = base[8:].split("/")[0].split(":")[0].lower()
    if not host or host in ("localhost", "127.0.0.1", "[::1]") or host.endswith(".local"):
        return None
    return base


class WebhookCreate(Confirmed):
    events: list[str] = Field(default_factory=lambda: list(WEBHOOK_EVENTS), min_length=1, max_length=len(WEBHOOK_EVENTS))


@router.post(P + "/webhook", status_code=201)
async def create_webhook(body: WebhookCreate, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db),
                         user: User = Depends(current_user)) -> dict:
    base = _webhook_base()
    if base is None:
        raise HTTPException(409, "Webhooks need a public HTTPS address for this installation. Set "
                                 "GITHUB_WEBHOOK_BASE_URL to a tunnel or proxy that forwards to DevFactory, then restart the backend.")
    events = sorted(set(body.events))
    if any(e not in WEBHOOK_EVENTS for e in events):
        raise HTTPException(422, f"Supported events: {', '.join(WEBHOOK_EVENTS)}.")
    require_confirmation(body.confirm, f"register webhook on {c.full}")
    if (await db.execute(select(GitHubWebhook.id).where(GitHubWebhook.connection_id == c.conn.id))).first():
        raise HTTPException(409, "A webhook is already registered for this repository.")
    hook_uuid, secret = uuid.uuid4(), secrets.token_urlsafe(40)
    url = f"{base}/api/github/webhooks/{hook_uuid}"
    r = await c.gh.post(f"{c.repo}/hooks", {"name": "web", "active": True, "events": events,
                                            "config": {"url": url, "content_type": "json", "secret": secret, "insecure_ssl": "0"}})
    hook = GitHubWebhook(id=hook_uuid, connection_id=c.conn.id, created_by=user.id, hook_id=int(r["id"]),
                         secret_encrypted=encrypt_secret(secret), events=events, callback_url=url, deliveries=0)
    db.add(hook)
    await audit(db, request, "github.webhook_create", "github_repo", c.full, {"events": events, "hook_id": hook.hook_id})
    await db.flush()
    await db.refresh(hook)
    return _hook_out(hook) or {}


@router.delete(P + "/webhook")
async def delete_webhook(request: Request, confirm: str = "", c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db)) -> dict:
    require_confirmation(confirm, f"remove webhook from {c.full}")
    hook = (await db.execute(select(GitHubWebhook).where(GitHubWebhook.connection_id == c.conn.id))).scalar_one_or_none()
    if hook is None:
        raise HTTPException(404, "No webhook is registered for this repository.")
    await c.gh.request("DELETE", f"{c.repo}/hooks/{hook.hook_id}", ok=(404,))
    await audit(db, request, "github.webhook_delete", "github_repo", c.full, {"hook_id": hook.hook_id})
    await db.delete(hook)
    return {"ok": True}


def _summary(event: str, payload: dict) -> tuple[str | None, int | None]:
    """The only things read from a delivery: its action and the number of the issue, pull request or run.
    Titles, bodies and every other field are ignored: webhook content is data, never instructions."""
    action = payload.get("action") if isinstance(payload.get("action"), str) else None
    number = None
    for key in ("pull_request", "issue", "workflow_run"):
        obj = payload.get(key)
        if isinstance(obj, dict):
            n = obj.get("number") if key != "workflow_run" else obj.get("id")
            number = n if isinstance(n, int) else None
            break
    return (action[:60] if action else None), number


@router.post("/github/webhooks/{webhook_id}", include_in_schema=True)
async def receive_webhook(webhook_id: uuid.UUID, request: Request) -> dict:
    """GitHub's deliveries. The only unauthenticated GitHub endpoint: the HMAC signature is the authentication,
    verified over the raw bytes before anything is parsed."""
    raw = await request.body()
    if len(raw) > MAX_WEBHOOK_BYTES:
        raise HTTPException(413, "Payload too large")
    signature = request.headers.get("x-hub-signature-256", "")
    event = request.headers.get("x-github-event", "")[:60]
    delivery = request.headers.get("x-github-delivery", "")[:80]
    async with session_scope() as db:
        hook = await db.get(GitHubWebhook, webhook_id)
        secret = decrypt_secret(hook.secret_encrypted) if hook else None
        # Compute a digest even for an unknown hook, so the response does not reveal which ids exist.
        expected = "sha256=" + hmac.new((secret or "-").encode(), raw, hashlib.sha256).hexdigest()
        if hook is None or secret is None or not hmac.compare_digest(expected, signature):
            if hook is not None:
                hook.last_error = "A delivery with an invalid signature was rejected."
            await db.commit()
            raise HTTPException(401, "Invalid signature")
        if not event or not delivery:
            raise HTTPException(400, "Missing GitHub event headers")
        if event == "ping":
            hook.last_delivery_at, hook.last_event, hook.last_error = gh.now(), "ping", None
            return {"ok": True}
        try:
            payload = json.loads(raw)
        except ValueError:
            raise HTTPException(400, "Body is not JSON")
        action, number = _summary(event, payload if isinstance(payload, dict) else {})
        try:
            async with db.begin_nested():
                db.add(GitHubDelivery(webhook_id=hook.id, delivery_id=delivery, event=event, action=action))
                await db.flush()
        except IntegrityError:
            return {"ok": True, "duplicate": True}  # GitHub redelivered: already handled
        conn = await db.get(GitHubRepoConnection, hook.connection_id)
        hook.last_delivery_at, hook.last_error, hook.deliveries = gh.now(), None, (hook.deliveries or 0) + 1
        hook.last_event = f"{event}.{action}" if action else event
        project_id = conn.project_id if conn else None
        # Keep the idempotency table small: the newest few hundred ids are plenty to catch redeliveries.
        old = (await db.execute(select(GitHubDelivery.created_at).where(GitHubDelivery.webhook_id == hook.id)
                                .order_by(GitHubDelivery.created_at.desc()).offset(500).limit(1))).scalar_one_or_none()
        if old is not None:
            await db.execute(delete(GitHubDelivery).where(GitHubDelivery.webhook_id == hook.id, GitHubDelivery.created_at <= old))
    if project_id:
        label = f"{event}{f' {action}' if action else ''}{f' #{number}' if number and event != 'workflow_run' else ''}"
        # Fans out over the live channel; open GitHub views refetch from GitHub rather than trusting the delivery.
        await emit("github_event", f"GitHub: {label}", project_id=project_id,
                   payload={"event": event, "action": action, "number": number})
    return {"ok": True}


# ----------------------------------------------------------------- publish
#
# Publishing agent work is two separately confirmed steps: push one local branch to a non-default, unprotected
# branch on GitHub, then (optionally) open a pull request from it. The push runs in the execution service, which
# owns the repositories; the credential travels there for that one call and is never stored on disk, put in a
# remote URL, or made visible to sandboxes or agents. Nothing here merges, and nothing pushes to the default branch.

def _remote_branch(local: str) -> str:
    return local if local.startswith("devfactory/") else f"devfactory/{local}"


async def _publish_plan(c: Ctx, branch: str, remote_branch: str | None) -> dict:
    branch = gh.check_ref(branch)
    remote = gh.check_ref(remote_branch) if remote_branch else _remote_branch(branch)
    runner, pid = get_runner(), str(c.project.id)
    try:
        local = {b["name"]: b for b in (await runner.git(pid, "branches"))["branches"]}
        if branch not in local or branch.startswith("github/"):
            raise HTTPException(404, f"The project has no publishable local branch named {branch}.")
        mirror = f"github/{c.conn.default_branch}" if c.conn.default_branch else None
        rel = await runner.git(pid, "relation", base=mirror, head=branch) if mirror and mirror in local else {"exists": False}
        # Compare with what GitHub has when that is known and shares history; otherwise with local main.
        compare = mirror if rel.get("exists") and rel.get("related") else ("main" if branch != "main" else None)
        log_ = (await runner.git(pid, "log", ref=f"{compare}..{branch}" if compare == mirror and compare else branch, limit=30))["commits"]
        diff = await runner.git(pid, "diff", base=compare, head=branch, stat_only=True) if compare else None
    except RunnerError as e:
        raise HTTPException(e.status if e.status < 500 else 502, e.detail)
    repo = await c.gh.get(f"/repositories/{c.conn.repo_id}")
    default = repo.get("default_branch")
    existing = await c.gh.get_or_none(f"{c.repo}/branches/{remote}")
    blocked = None
    if not (repo.get("permissions") or {}).get("push"):
        blocked = "Your GitHub account cannot push to this repository."
    elif repo.get("archived"):
        blocked = "The repository is archived."
    elif remote == default:
        blocked = f"{remote} is the repository's default branch. DevFactory only pushes to other branches; open a pull request to change it."
    elif existing and existing.get("protected"):
        blocked = f"{remote} is a protected branch."
    sha = local[branch]["sha"]
    return {"repo": c.full, "branch": branch, "head_sha": sha, "remote_branch": remote, "default_branch": default,
            "remote_exists": existing is not None, "remote_sha": ((existing or {}).get("commit") or {}).get("sha"),
            "empty_repository": (repo.get("size") == 0 and existing is None), "blocked": blocked,
            "commits": log_, "diff": diff, "confirm": f"push {c.full}:{remote}@{sha[:12]}",
            "compare_base": compare, "shares_history": bool(rel.get("exists") and rel.get("related")),
            "fetched": bool(rel.get("exists")),
            "local_branches": sorted(b for b in local if not b.startswith("github/"))}


@router.get(P + "/publish")
async def publish_preview(branch: str = "main", remote_branch: str | None = None, c: Ctx = Depends(ctx)) -> dict:
    """What a push would send and where, for the person to review. Changes nothing."""
    return await _publish_plan(c, branch, remote_branch)


class PublishIn(Confirmed):
    branch: str
    remote_branch: str | None = None


@router.post(P + "/publish")
async def publish(body: PublishIn, request: Request, c: Ctx = Depends(ctx), db: AsyncSession = Depends(get_db),
                  user: User = Depends(current_user)) -> dict:
    plan = await _publish_plan(c, body.branch, body.remote_branch)
    if plan["blocked"]:
        raise HTTPException(409, plan["blocked"])
    # The confirmation names the commit that was reviewed: if the branch has moved since, it no longer matches.
    require_confirmation(body.confirm, plan["confirm"])
    ident = await _identity(db, user)
    token = decrypt_secret(ident.access_token_encrypted) if ident and ident.access_token_encrypted else None
    if not token:
        raise GitHubError(409, "no_repository_access", "Grant repository access in Settings → Integrations.")
    try:
        res = await get_runner().git(str(c.project.id), "push", sha=plan["head_sha"], remote_branch=plan["remote_branch"],
                                     remote_url=f"https://github.com/{c.conn.owner}/{c.conn.name}.git", token=token)
    except RunnerError as e:
        detail = e.detail.replace(token, "[credential]")
        await audit(db, request, "github.push_failed", "project", str(c.project.id), {"repo": c.full, "branch": plan["remote_branch"]})
        await db.commit()
        if "without `workflow` scope" in detail or "without 'workflow' scope" in detail:
            raise GitHubError(409, "missing_workflow_scope",
                              "GitHub refused the push because it changes a GitHub Actions workflow and DevFactory's "
                              "access does not include the workflow permission. Grant repository access again in "
                              "Settings → Integrations, then push again.")
        raise HTTPException(502 if e.status >= 500 else 409, f"The push did not succeed: {detail[:600]}")
    await audit(db, request, "github.push", "project", str(c.project.id),
                {"repo": c.full, "local_branch": plan["branch"], "remote_branch": plan["remote_branch"], "sha": plan["head_sha"]})
    await emit("github_push", f"Pushed {plan['branch']} to {c.full}:{plan['remote_branch']}", project_id=c.project.id,
               payload={"sha": plan["head_sha"], "remote_branch": plan["remote_branch"]})
    return {"pushed": True, "repo": c.full, "remote_branch": plan["remote_branch"], "sha": plan["head_sha"],
            "default_branch": plan["default_branch"], "detail": str(res.get("detail", ""))[:400],
            "html_url": f"{c.conn.html_url}/tree/{plan['remote_branch']}"}
