"""HTTP client for the execution service. The backend never touches Docker or workspaces directly."""
from typing import Any

import httpx

from ..core.config import get_settings


class RunnerError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


class RunnerClient:
    def __init__(self) -> None:
        s = get_settings()
        self._http = httpx.AsyncClient(base_url=s.runner_url.rstrip("/"),
                                       headers={"Authorization": f"Bearer {s.runner_token}"},
                                       timeout=httpx.Timeout(60, connect=10))

    async def close(self) -> None:
        await self._http.aclose()

    async def _call(self, method: str, path: str, *, timeout: float | None = None, **kw: Any) -> Any:
        try:
            resp = await self._http.request(method, path, timeout=timeout or 60, **kw)
        except httpx.HTTPError as exc:
            raise RunnerError(503, f"execution service unreachable: {exc.__class__.__name__}") from exc
        if resp.status_code >= 400:
            try:
                detail = resp.json().get("detail", resp.text)
            except Exception:
                detail = resp.text
            raise RunnerError(resp.status_code, str(detail)[:4000])
        return resp.json()

    async def health(self) -> dict:
        return await self._call("GET", "/health", timeout=10)

    # projects / worktrees
    async def init_project(self, pid: str) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/init")

    async def destroy_project(self, pid: str) -> dict:
        return await self._call("DELETE", f"/v1/projects/{pid}", timeout=180)

    async def add_worktree(self, pid: str, name: str, branch: str, base: str = "main") -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/worktrees",
                                json={"name": name, "branch": branch, "base": base})

    async def remove_worktree(self, pid: str, name: str, delete_branch: str | None = None) -> dict:
        params = {"delete_branch": delete_branch} if delete_branch else None
        return await self._call("DELETE", f"/v1/projects/{pid}/worktrees/{name}", params=params, timeout=120)

    async def worktrees(self, pid: str) -> list[str]:
        return await self._call("GET", f"/v1/projects/{pid}/worktrees")

    # files
    async def tree(self, pid: str, worktree: str = "main", path: str = "", depth: int = 12) -> dict:
        return await self._call("GET", f"/v1/projects/{pid}/files/tree",
                                params={"worktree": worktree, "path": path, "depth": depth})

    async def read_file(self, pid: str, path: str, worktree: str = "main") -> dict:
        return await self._call("GET", f"/v1/projects/{pid}/files/content", params={"worktree": worktree, "path": path})

    async def write_file(self, pid: str, path: str, content: str, worktree: str = "main") -> dict:
        return await self._call("PUT", f"/v1/projects/{pid}/files/content",
                                json={"worktree": worktree, "path": path, "content": content})

    async def edit_file(self, pid: str, path: str, old: str, new: str, worktree: str = "main",
                        replace_all: bool = False) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/files/edit",
                                json={"worktree": worktree, "path": path, "old": old, "new": new,
                                      "replace_all": replace_all})

    async def delete_file(self, pid: str, path: str, worktree: str = "main") -> dict:
        return await self._call("DELETE", f"/v1/projects/{pid}/files/content",
                                params={"worktree": worktree, "path": path})

    async def search(self, pid: str, pattern: str, worktree: str = "main", glob: str | None = None,
                     path: str = "", fixed: bool = False) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/files/search",
                                json={"worktree": worktree, "pattern": pattern, "glob": glob, "path": path,
                                      "fixed": fixed})

    async def artifact(self, pid: str, path: str) -> tuple[bytes, str]:
        try:
            resp = await self._http.get(f"/v1/projects/{pid}/artifacts/{path}", timeout=30)
        except httpx.HTTPError as exc:
            raise RunnerError(503, "execution service unreachable") from exc
        if resp.status_code >= 400:
            raise RunnerError(resp.status_code, "artifact not found")
        return resp.content, resp.headers.get("content-type", "application/octet-stream")

    # git
    async def git(self, pid: str, op: str, **body: Any) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/git/{op}", json=body, timeout=180)

    # environments
    async def ensure_env(self, pid: str, spec: dict) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/envs", json=spec, timeout=900)

    async def envs(self, pid: str | None = None) -> dict:
        return await self._call("GET", "/v1/envs", params={"project_id": pid} if pid else None, timeout=60)

    async def remove_env(self, pid: str, worktree: str) -> dict:
        return await self._call("DELETE", f"/v1/projects/{pid}/envs/{worktree}", timeout=120)

    async def exec(self, pid: str, spec: dict, command: str, *, timeout: int = 300, cwd: str = "",
                   egress: bool = False, env: dict[str, str] | None = None) -> dict:
        body = {**spec, "command": command, "timeout": timeout, "cwd": cwd, "egress": egress, "env": env or {}}
        return await self._call("POST", f"/v1/projects/{pid}/exec", json=body, timeout=timeout + 960)

    async def bg_start(self, pid: str, spec: dict, name: str, command: str, port: int | None,
                       wait_seconds: int = 45, cwd: str = "") -> dict:
        body = {**spec, "name": name, "command": command, "port": port, "wait_seconds": wait_seconds, "cwd": cwd}
        return await self._call("POST", f"/v1/projects/{pid}/bg/start", json=body, timeout=wait_seconds + 960)

    async def bg_stop(self, pid: str, spec: dict, name: str) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/bg/stop", json={**spec, "name": name})

    async def bg_logs(self, pid: str, worktree: str, name: str) -> dict:
        return await self._call("GET", f"/v1/projects/{pid}/bg/logs", params={"worktree": worktree, "name": name})

    async def preview_start(self, pid: str, body: dict) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/preview/start", json=body, timeout=900)

    async def preview_status(self, pid: str) -> dict:
        return await self._call("GET", f"/v1/projects/{pid}/preview")

    async def preview_stop(self, pid: str) -> dict:
        return await self._call("POST", f"/v1/projects/{pid}/preview/stop")


_client: RunnerClient | None = None


def get_runner() -> RunnerClient:
    global _client
    if _client is None:
        _client = RunnerClient()
    return _client
