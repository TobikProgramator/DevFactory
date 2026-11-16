"""GitHub repositories as projects: creating with options, importing, the local/GitHub relationship, safe
updates of main, publishing against what GitHub has, and the status of pull requests DevFactory pushed.

The execution service is real except for the network fetch, which is simulated by committing to the local
mirror branch (`github/<branch>`) the same way a fetch would move it.
"""
import uuid

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.api import github as github_api
from app.core.db import session_scope
from app.execution.client import get_runner
from app.models import GitHubRepoConnection, Project, ProjectRequirement
from app.services import github as gh
from tests.test_github import FakeGitHub, _google, github_flow


class Runner:
    """The real execution service; `fetch` is replaced by moving the mirror branch locally."""

    def __init__(self):
        self.real, self.fetches, self.remote_commits = get_runner(), [], 0

    def __getattr__(self, name):
        return getattr(self.real, name)

    async def github_moves(self, pid: str, branch: str = "main") -> None:
        """Simulate a new commit on GitHub by committing to the mirror branch."""
        self.remote_commits += 1
        await self.real.add_worktree(pid, "ghsim", f"github/{branch}", base="main")
        await self.real.write_file(pid, f"remote-{self.remote_commits}.txt", "from github\n", worktree="ghsim")
        await self.real.git(pid, "commit", worktree="ghsim", message=f"remote commit {self.remote_commits}",
                            author_name="Octo", author_email="octo@example.com")
        await self.real.remove_worktree(pid, "ghsim")

    async def git(self, pid, op, **body):
        if op == "fetch":
            self.fetches.append(body)
            await self.github_moves(pid, body["branch"])
            rel = await self.real.git(pid, "relation", base=f"github/{body['branch']}", head="main")
            return {"fetched": True, "mirror_branch": f"github/{body['branch']}", "sha": rel["base_sha"]}
        return await self.real.git(pid, op, **body)


@pytest.fixture(scope="module")
def fake():
    f = FakeGitHub()
    gh.transport = httpx.MockTransport(f.handler)
    yield f
    gh.transport = None


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def user(fake):
    c = await _google("tester@example.com", "google-sub-1")
    cb, _ = await github_flow(c, "code-tester", "link", "repositories")
    assert cb.headers["location"].endswith("github=linked"), cb.headers["location"]
    yield c
    await c.delete("/api/github/link", params={"confirm": "unlink github"})
    await c.aclose()


@pytest.fixture(scope="module")
def runner():
    r = Runner()
    original, github_api.get_runner = github_api.get_runner, lambda: r
    yield r
    github_api.get_runner = original


async def test_owners_and_creating_a_repository_with_options(user, fake):
    o = (await user.get("/api/github/owners")).json()
    assert [x["login"] for x in o["items"]] == ["octo", "acme"] and o["organizations_complete"] is False
    body = {"owner": "acme", "name": "svc", "private": False, "readme": True, "gitignore_template": "Python"}
    # confirming the personal account does not authorise creating under the organisation
    assert (await user.post("/api/github/repos", json={**body, "confirm": "create public repository octo/svc"})).status_code == 428
    assert (await user.post("/api/github/repos", json={**body, "gitignore_template": "Brainfuck", "confirm": "x"})).status_code == 422
    r = await user.post("/api/github/repos", json={**body, "confirm": "create public repository acme/svc"})
    assert r.status_code == 201 and r.json()["full_name"] == "acme/svc" and r.json()["initialised"] is True
    kind, sent = fake.created[-1]
    assert kind == "org_repo" and sent["auto_init"] is True and sent["gitignore_template"] == "Python" and sent["private"] is False
    r = await user.post("/api/github/repos", json={"name": "bare", "confirm": "create private repository octo/bare"})
    assert r.status_code == 201 and r.json()["initialised"] is False and fake.created[-1][1]["auto_init"] is False


@pytest_asyncio.fixture(scope="module", loop_scope="session")
async def imported(user, runner, fake):
    body = {"owner": "octo", "name": "app", "project_name": f"Imported {uuid.uuid4().hex[:6]}", "task": "Add a health endpoint and a test for it."}
    assert (await user.post("/api/github/import", json=body)).status_code == 428
    assert not runner.fetches
    r = await user.post("/api/github/import", json={**body, "confirm": "import octo/app as a new project"})
    assert r.status_code == 201, r.text
    return r.json()


async def test_import_creates_a_connected_project_that_shares_history_with_github(user, runner, imported):
    assert imported["imported"] is True and imported["branch"] == "main" and imported["problem"] is None
    assert "gho_" not in str(imported)
    fetch = runner.fetches[0]
    assert fetch["remote_url"] == "https://github.com/octo/app.git" and fetch["token"].startswith("gho_")
    pid = imported["id"]
    state = (await user.get(f"/api/projects/{pid}/github")).json()
    assert state["connection"]["full_name"] == "octo/app"
    assert state["local"]["relation"] == "in_sync" and state["local"]["mirror_branch"] == "github/main"
    assert state["local"]["main_sha"] == imported["sha"] == state["local"]["fetched_sha"]
    async with session_scope() as db:
        project = await db.get(Project, uuid.UUID(pid))
        assert project.description == "Add a health endpoint and a test for it." and project.status == "draft"
        note = (await db.execute(select(ProjectRequirement).where(ProjectRequirement.project_id == project.id))).scalar_one()
        assert note.kind == "constraints" and "octo/app" in note.content and imported["sha"][:12] in note.content
        assert (await db.execute(select(GitHubRepoConnection).where(GitHubRepoConnection.project_id == project.id))).scalar_one()
    tree = await get_runner().tree(pid)
    assert "remote-1.txt" in str(tree)  # the fetched code is in the project's workspace


async def test_fetch_shows_github_moved_and_updating_main_is_confirmed_and_never_overwrites(user, runner, imported):
    pid = imported["id"]
    base = f"/api/projects/{pid}/github"
    r = await user.post(f"{base}/fetch")
    assert r.status_code == 200, r.text
    local = r.json()["local"]
    assert local["relation"] == "behind" and local["behind"] == 1 and local["ahead"] == 0
    sha = local["fetched_sha"]
    assert (await user.post(f"{base}/update-main", json={"sha": sha})).status_code == 428
    stale = await user.post(f"{base}/update-main", json={"sha": "0" * 40, "confirm": f"update local main to octo/app@{'0' * 12}"})
    assert stale.status_code == 409  # approval for a commit that is not what was fetched
    r = await user.post(f"{base}/update-main", json={"sha": sha, "confirm": f"update local main to octo/app@{sha[:12]}"})
    assert r.status_code == 200 and r.json()["mode"] == "fast_forward" and r.json()["local"]["relation"] == "in_sync"

    # an agent (here: a direct commit) adds work locally, then GitHub moves too: diverged, and main is protected
    real = get_runner()
    await real.write_file(pid, "health.py", "def health():\n    return 'ok'\n")
    await real.git(pid, "commit", worktree="main", message="Add health endpoint", author_name="Backend Engineer", author_email="be@devfactory.local")
    assert (await user.get(base)).json()["local"]["relation"] == "local_ahead"
    local = (await user.post(f"{base}/fetch")).json()["local"]
    assert local["relation"] == "diverged" and local["ahead"] == 1 and local["behind"] == 1
    sha = local["fetched_sha"]
    r = await user.post(f"{base}/update-main", json={"sha": sha, "confirm": f"update local main to octo/app@{sha[:12]}"})
    assert r.status_code == 409 and "will not be overwritten" in r.json()["detail"]
    assert "health.py" in str(await real.tree(pid))


async def test_publish_preview_compares_with_what_github_has(user, runner, imported):
    pid = imported["id"]
    plan = (await user.get(f"/api/projects/{pid}/github/publish", params={"branch": "main"})).json()
    assert plan["compare_base"] == "github/main" and plan["shares_history"] is True and plan["fetched"] is True
    assert [c["subject"] for c in plan["commits"]] == ["Add health endpoint"]  # only what GitHub lacks
    assert [f["path"] for f in plan["diff"]["files"]] == ["health.py"]
    assert plan["local_branches"] == ["main"]  # the mirror is not offered
    assert (await user.get(f"/api/projects/{pid}/github/publish", params={"branch": "github/main"})).status_code == 404
    r = await user.post(f"/api/projects/{pid}/github/publish", json={"branch": "github/main", "confirm": "x"})
    assert r.status_code == 404


async def test_activity_summary_and_status_of_pull_requests_devfactory_pushed(user, imported, fake):
    pid = imported["id"]
    s = (await user.get(f"/api/projects/{pid}/github/summary")).json()
    assert s["open_pulls"] == 2 and s["latest_run"]["conclusion"] == "failure" and s["pages"] is None and s["fetched_at"]
    pub = (await user.get(f"/api/projects/{pid}/github/published")).json()
    assert [p["number"] for p in pub["items"]] == [3]  # only branches DevFactory pushed
    pr = pub["items"][0]
    assert pr["ci"] == "failing" and pr["checks_failing"] == 1 and pr["checks_total"] == 2
    assert pr["approvals"] == 1 and pr["changes_requested"] == 0  # the reviewer's latest verdict counts


async def test_update_main_is_refused_while_agents_work(user, runner, imported, monkeypatch):
    pid = imported["id"]
    monkeypatch.setattr(github_api.manager, "is_running", lambda project_id: True)
    sha = "a" * 40
    r = await user.post(f"/api/projects/{pid}/github/update-main", json={"sha": sha, "confirm": f"update local main to octo/app@{sha[:12]}"})
    assert r.status_code == 409 and "Agents are working" in r.json()["detail"]


async def test_an_imported_project_cannot_start_without_a_brief_and_asks_before_the_first_start(user, runner, fake, monkeypatch):
    """Imported with no task: the description is empty, starting is refused, and the placeholder older imports
    were given counts as no brief too. With a brief, the first start still asks for confirmation."""
    from app.api import work as work_api
    from app.services import readiness

    async def providers_ok(db, project_id, _real=readiness.workflow_readiness):
        r = await _real(db, project_id)  # ignore model/provider problems: this test is about the brief
        problems = [p for p in r["problems"] if p["kind"] == "no_brief"]
        return {**r, "problems": problems, "ready": not problems}
    monkeypatch.setattr(work_api, "workflow_readiness", providers_ok)

    r = await user.post("/api/github/import", json={"owner": "octo", "name": "app", "project_name": f"No brief {uuid.uuid4().hex[:6]}",
                                                    "confirm": "import octo/app as a new project"})
    pid = r.json()["id"]
    async with session_scope() as db:
        assert (await db.get(Project, uuid.UUID(pid))).description == ""
    state = (await user.get(f"/api/projects/{pid}/workflow/readiness")).json()
    assert state["ready"] is False and state["problems"][0]["kind"] == "no_brief"
    assert state["brief"] == {"text": "", "missing": True, "editable": True, "confirm": True, "repository": "octo/app"}
    r = await user.post(f"/api/projects/{pid}/workflow/start")
    assert r.status_code == 409 and r.json()["code"] == "not_ready" and "no brief" in r.json()["detail"]
    assert (await user.get(f"/api/projects/{pid}/workflow")).json()["workflow"] is None

    placeholder = "Imported from the GitHub repository octo/app. Describe the change you want before starting the workflow."
    assert readiness.brief_missing(placeholder) and readiness.brief_missing("  fix it ") and not readiness.brief_missing("Add a pause button to the game.")
    assert (await user.put(f"/api/projects/{pid}/brief", json={"description": placeholder})).status_code == 422
    assert (await user.put(f"/api/projects/{pid}/brief", json={"description": "short"})).status_code == 422
    r = await user.put(f"/api/projects/{pid}/brief", json={"description": "Add a pause button to the game, with a test."})
    assert r.status_code == 200
    state = (await user.get(f"/api/projects/{pid}/workflow/readiness")).json()
    assert state["ready"] is True and state["brief"]["text"].startswith("Add a pause button")
    assert state["brief"]["confirm"] is True  # a repository project still asks before its first start
