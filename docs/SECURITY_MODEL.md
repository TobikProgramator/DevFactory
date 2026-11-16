# Security model

DevFactory is a local, single-user development platform. Its main risk is that it executes code written by a
language model from untrusted input. The design goal is that nothing an agent or generated code does can reach
the host, the platform's own data, provider credentials or another project.

## Trust boundaries

| Zone | Trust | Contains |
|---|---|---|
| Browser and user | trusted operator | session cookie |
| `frontend`, `backend`, `postgres`, `redis` | trusted platform | provider keys (encrypted), all platform state |
| `runner` | trusted, minimal | Docker client certificates for dind, workspace volume |
| `dind` and everything inside it | **untrusted** | sandboxes, project databases, previews |
| Project requirements, repository contents, tool output, model output | **untrusted data** | – |

## Sandbox isolation

- Generated code runs only in containers created by the runner inside the dind daemon. The host Docker socket is
  not mounted anywhere. The host filesystem is not mounted into any sandbox: workspaces live on a named volume.
- Each sandbox mounts one worktree, the project's home volume and the project's artifacts directory. It cannot
  see other projects, the bare repository, or other branches' worktrees.
- Containers run as uid 10001 with `--cap-drop ALL`, `--security-opt no-new-privileges`, CPU, memory, swap and
  PID limits, and a hard timeout on every command.
- Network: sandboxes sit on a per-project `--internal` network. Egress exists only while an allow-listed
  package-manager command runs (policy `installs`), or permanently if the user explicitly confirms policy
  `full`. Firewall rules installed in dind drop sandbox traffic to RFC 1918, link-local and CGNAT ranges and to
  the daemon's API port, and stop preview containers from opening outbound connections.
- The dind API requires mutual TLS; the client certificate is only mounted into the runner.
- The backend reaches the runner over an internal network with a bearer token and never talks to Docker.

Verified by `backend/tests/test_pipeline.py::test_sandbox_isolation`: path traversal and `.git` writes are
refused, symlinks pointing outside the workspace are not followed, the container runs as uid 10001 with no
Docker socket, there is no network without egress, private ranges stay unreachable with egress, commands time
out, and egress is refused under policy `off`.

### Unavoidable privilege

The `dind` service runs `privileged`, which Docker-in-Docker requires. It is the only privileged container. A
container escape from a sandbox would land inside the dind container, not on the host, but a privileged
container is not a hard boundary against a kernel exploit. Treat DevFactory as you would any tool that runs
untrusted code in containers: do not run it on a machine holding secrets you could not afford to lose, and
prefer a VM for hostile inputs.

### Known limits of the `installs` policy

While a package-manager command runs, anything it executes (for example an npm `postinstall` script) has
outbound internet access. The allow-list restricts *which commands* get egress; it is not a content filter.
Use policy `off` after dependencies are installed if that matters for a project.

## Path and Git safety

- Every file operation resolves the path under the worktree and rejects traversal, symlink escapes and any
  `.git` component (`runner/app/core.py::jail`).
- Git runs in the runner with explicit `--git-dir` and `--work-tree`, `core.hooksPath=/dev/null`,
  `core.fsmonitor=false`, `protocol.allow=never`, and no global or system config. The bare repository and its
  config are outside every sandbox mount, so generated code cannot plant hooks, filters or aliases.

## Agents

- Tool permissions are per role and enforced server-side on every call; denied calls are logged.
- Only builder roles can write files; the Tech Lead and planning roles cannot. No agent can merge: the platform
  merges after a Tech Lead approval.
- Agents have no credentials of any kind and no way to publish a repository or deploy anything. The only
  outward-facing capability is package download under the network policy.
- Prompt injection: system prompts state that file contents, tool output and client requirements are data.
  This reduces but cannot eliminate the risk that a model follows injected text. The containment above is what
  limits the damage: an agent that is fully subverted can still only use its role's tools inside its sandbox.

## Authentication and sessions

- No passwords. Sign-in is Google OpenID Connect (authorization code flow with PKCE, `state` and `nonce`
  carried in a 10-minute HttpOnly cookie scoped to the callback path). The ID token comes straight from
  Google's token endpoint over TLS; its issuer, audience, expiry, nonce and `email_verified` are checked.
- Only addresses in `ALLOWED_EMAILS` may sign in; everyone else is rejected and the attempt is audited.
  Accounts are linked by Google's stable subject id (`user_identities`), not by email.
- Sessions are server-side rows; the cookie is HttpOnly and SameSite=Lax, and only its SHA-256 is stored.
- CSRF: every non-GET request must carry the session's CSRF token in a header.
- WebSocket connections require the session cookie and an allowed `Origin`.
- Rate limiting in Redis: 600 requests per minute per client, 10 per minute for sign-in.
- All services bind to `127.0.0.1` only.

## Secrets

- Provider API keys are encrypted with Fernet using `DEVFACTORY_SECRET_KEY` before they are stored. The API
  never returns a key, only whether one exists and its last four characters. Keys may instead come from
  environment variables.
- Keys never reach the frontend, a sandbox, an agent prompt, a log line or an audit record. Audit and tool
  inputs pass through a redaction filter for key-like field names.
- `.env` is created with mode 600 by `scripts/setup.sh` and is git-ignored.

## Human approval

| Operation | Gate |
|---|---|
| Delete a project (containers, volumes, files, history) | Project name must be typed; refused while a workflow runs. |
| Roll `main` back to an earlier commit | Project name must be typed; refused while a workflow runs. |
| Unrestricted network for generated code | Explicit confirmation flag. |
| Send prompts and credentials to a non-default or non-local provider endpoint | Explicit confirmation flag. |
| Cancel a workflow | Confirmation dialog. |
| Publishing repositories, production deployment, changing infrastructure | Not possible: the platform has no such capability and agents have no credentials. |

All of these, plus logins, configuration changes and terminal commands, are written to `audit_events`.

## Input validation and headers

Request bodies are validated by Pydantic with length and range limits. Agent-written Markdown is rendered
without raw HTML. Screenshots are served with `nosniff` and a restrictive content security policy. Responses
set `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy` and `Cache-Control: no-store`.

## Multi-user readiness

Projects carry an `owner_id` and every project route goes through one dependency (`api/deps.py::get_project`)
where an ownership check already sits. Today every account is an administrator. Adding real multi-user support
means adding roles to that dependency and scoping the list endpoints; no schema change is needed for ownership.

## Not covered

- No TLS between local services (everything is loopback or compose-internal).
- No protection against a malicious local user of the same machine.
- No automated dependency or image scanning of the platform itself.
