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

## GitHub

- **Sign-in and linking are separate.** `GET /auth/github/start` signs in a known GitHub identity or creates an
  account for an allowlisted, verified email. `POST /auth/github/link` (session and CSRF token required) attaches
  GitHub to the caller's account. A GitHub account is never attached to an existing DevFactory account because
  the emails match; that sign-in is refused with instructions to link from Settings. The identity key is
  GitHub's numeric account id, read from GitHub's API with the token just issued, never a username or email.
  One GitHub identity belongs to at most one account, and an account holds at most one GitHub identity.
- **Flow protection.** Authorization code flow with `state` and PKCE (S256); state, verifier, purpose and the
  linking user's id travel in a 10-minute HttpOnly cookie scoped to the callback path. A link callback must
  arrive with the session that started it.
- **Least privilege.** Sign-in and identity-only links request `read:user user:email`, and that token is
  revoked as soon as the profile has been read. Repository features require an explicit grant of
  `repo read:project`. `repo` cannot be narrowed to chosen repositories for an OAuth app; this is stated in the
  interface before the user goes to GitHub.
- **Credentials.** Tokens and webhook secrets are encrypted with `DEVFACTORY_SECRET_KEY`. No API returns them;
  `/api/me` and `/api/github/status` report only that a credential exists, its scopes and timestamps. They are
  not written to logs or audit records. A 401 from GitHub marks the credential as needing reconnection.
  Removing access deletes the token and revokes it at GitHub; unlinking revokes the whole authorization.
- **Acting as the user.** Every GitHub call uses the caller's own token, so GitHub enforces that person's
  repository permissions and attributes the action to them. Nobody uses another user's credential.
- **Outbound requests.** Owner, repository, ref, commit and path values are validated before they are placed in
  a URL. Requests carry a timeout and the API version. GitHub's response bodies are not passed to the browser:
  errors are reduced to a status, a code and, for rejections, GitHub's one-line reason with a length cap.
- **Webhooks.** `POST /api/github/webhooks/{id}` is the only unauthenticated GitHub endpoint. The HMAC-SHA256
  signature is checked against the raw body with a per-hook secret, in constant time, before the body is
  parsed. A repeated delivery id is acknowledged and ignored. Only the event name, action and issue, pull
  request or run number are read; payloads are not stored, and their text is never treated as instructions.
  A delivery only causes open views to refetch from GitHub.
- **Publishing.** The execution service performs the push, because it owns the repositories. The token is sent
  to it for that one call and given to `git` through the process environment: it is not written to the
  repository config, a remote URL or any file, and sandboxes run under a different Docker daemon and cannot see
  the process. The service accepts only `https://github.com/<owner>/<repo>.git`, pushes one commit to one
  branch and never forces. The backend refuses the default branch and protected branches, and the confirmation
  names the commit that was reviewed, so approval for one commit cannot publish another.
- **Importing and fetching.** The execution service downloads one branch from
  `https://github.com/<owner>/<repo>.git` into a local mirror branch (`github/<branch>`), with the same
  one-call credential handling as a push. Tags and submodules are not fetched, no remote is recorded, and the
  mirror is never checked out, so sandboxes cannot write to it. Imported code is treated like agent-written
  code: it only ever runs inside sandboxes. Local `main` moves to a fetched commit only by fast-forward, or when
  the project still holds nothing but the platform's bootstrap commits; otherwise the request is refused. The
  confirmation names the fetched commit, and it is refused while a workflow is running.
- **Agents.** Agents have no GitHub tools and never receive a credential. Publishing, opening a pull request,
  reviewing and merging are started by a person. On an imported project the agents are told, through the
  project's constraints, that they are working within an existing codebase.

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
| Any change on GitHub: connect or disconnect a repository, create a repository, issue, comment or pull request, submit a review, merge, re-run, cancel or start a workflow, change or deploy Pages, register or remove a webhook, push a branch, remove GitHub access | A dialog names the repository, target and effect. The server requires a `confirm` value naming the same target (for example `merge octo/app#12`, or for a push the branch and commit) and answers 428 without it. |
| Pushing to a default or protected branch, force-pushing, merging without a person | Not possible. |
| Production deployment, changing infrastructure | Not possible: the platform has no such capability and agents have no credentials. |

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
