# Shams44 — Integrations

## PostgreSQL (application DB) — VERIFIED available
- Driver: `pg`. Env: `DATABASE_URL` (dev default points to local `opencode` DB).
- Tables: `shams44_users/projects/file_versions/agent_sessions/agent_messages/build_runs`.
- Startup DDL is idempotent (`CREATE TABLE/INDEX IF NOT EXISTS`). No drops.
- Failure: server exits with clear error if DB unreachable (fail fast); health
  endpoint reports DB status. Queries always parameterized (`$1..$n`).

## AI providers (server-side only)
Abstraction in `server/services/agent.js`: `planAndApply(ctx, message)`.
- `mock` (default, offline): keyword intents → real file ops. Deterministic.
- `openai`: POST `{AI_BASE_URL}/chat/completions`, `Authorization: Bearer $AI_API_KEY`,
  model `$AI_MODEL` (default `gpt-4o-mini`). Extracts fenced JSON file-ops;
  invalid ops rejected by fs validation. No key → clear 503-style error + fallback hint.
Frontend never sees keys. `/api/health` exposes only provider name.

## Editor
`@monaco-editor/react` (Monaco via CDN loader by default). Language from extension.
Save/format/find wired; errors → toast.

## Background worker (F-02)
Dedicated process: `npm run worker` (`server/worker.js`). PostgreSQL is the
queue (`shams44_jobs`/`shams44_job_events`) — no Redis. Atomic claiming via
`SELECT … FOR UPDATE SKIP LOCKED` in `claimNextJob`; one RUNNING job per
project; leases (30s, heartbeat ~10s) with stale recovery to QUEUED (or FAILED
at max attempts); bounded retries with backoff for retryable failures;
timeouts (agent 5m default); cancellation via `cancel_requested_at` observed
by heartbeat (queued jobs cancel immediately). Agent jobs only *propose*
diffs (`result.proposedFiles`, `reviewState=awaiting_review`); files are
written solely by `POST .../jobs/:id/approve` (snapshotted, owner-checked).
Progress/logs persist as job events and stream over SSE
(`GET /api/projects/:id/jobs/:jobId/events`, cookie or Bearer auth).
Install/build execute in the worker (`executeRun`); dev servers stay under
the API process's supervised child lifecycle. Env: `WORKER_CONCURRENCY` (2),
`WORKER_POLL_MS` (500), `JOB_LEASE_SEC` (30), `AGENT_JOB_TIMEOUT_MS`.

## Container-isolated builds (F-03)
Worker install/build jobs run via `docker run` (argv only, allowlisted npm
commands from `config.jsonc`): project bind-mounted at `/work`, `--rm`,
`--memory` (1g), `--cpus` (1), `--pids-limit 128`, `--cap-drop ALL`,
`no-new-privileges`, host uid/gid, `HOME=/tmp` + npm cache in `/tmp`.
Networks: install=`bridge` (registry access), build=`none` (fully offline).
No host env/secrets are passed. Env: `BUILD_ISOLATION` (auto|container|host,
default auto), `BUILD_IMAGE` (node:22-alpine), `BUILD_MEMORY`,
`BUILD_CPUS`, `BUILD_NETWORK_INSTALL`, `BUILD_NETWORK_BUILD`,
`BUILD_TIMEOUT_MS`, `BUILD_JOB_TIMEOUT_MS`, `INSTALL_JOB_TIMEOUT_MS`.
Note: template build tooling lives in `dependencies` so production
`npm install` (NODE_ENV=production) installs Vite.

## Custom domains (F-03)
`PATCH /api/projects/:id/domain` `{domain}` (bare hostname, globally unique;
empty/null clears). Resolution: exact `custom_domain`, else
`<slug>.<SHAMS44_BASE_DOMAIN>` (default `shams44.local`, unambiguous only).
Local use: add `127.0.0.1 <domain>` to `/etc/hosts`; server still binds
`127.0.0.1`. Domain previews require the owner's session cookie by default;
set `SHAMS44_PUBLIC_DOMAINS=1` to serve publicly (opt-in risk).

## Build runner
Commands read from generated project's `config.jsonc` (`site.*Command`), parsed
via JSONC stripper, matched against allowlist regexes (npm install/run build/run dev/
run preview only). `spawn` with `shell:false`, cwd confined, timeout
(install 10m, build 5m, dev long-lived w/ stop), log tail persisted to
`shams44_build_runs`. Browser supplies only `kind`.

## Preview
Built `dist/` served at `/preview/<projectId>/` (confined, SPA fallback).
Dev mode: Vite spawned on allocated port (5200+), URL returned for iframe.

## Auth (F-01 — implemented & verified)
JWT (HS256, `AUTH_SECRET` ≥32 chars) + server-side sessions in
`shams44_sessions` (revocation/expiry). Passwords: scrypt per-user salt.
Endpoints: `POST /api/auth/register|login|logout`, `GET /api/auth/me`.
Token delivered as httpOnly cookie (`shams44_token`) and/or `Authorization:
Bearer`. Identity is derived **only** from verified credentials — the
`X-User-Id` header is ignored and auto-provisioning is removed. Production
without a valid `AUTH_SECRET` fails closed at startup. Server binds
`127.0.0.1` only (local-only deployment). Login attempts rate-limited
(10/min per email+IP). OIDC federation remains a possible future extension.

## Environment variables
| Var | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | Postgres connection | local `opencode` DB |
| `AUTH_SECRET` | JWT signing secret (≥32 chars; **required in production**) | dev-only fallback with warning |
| `AUTH_TOKEN_TTL_SEC` | Session/JWT lifetime | 604800 (7d) |
| `AUTH_COOKIE_SECURE` | Set `1` behind HTTPS | off (local http) |
| `PORT` | Server port | `8787` |
| `AI_PROVIDER` | `mock` \| `openai` | `mock` |
| `AI_BASE_URL` | OpenAI-compatible base | `https://api.openai.com/v1` |
| `AI_API_KEY` | Provider key (server only) | — |
| `AI_MODEL` | Model name | `gpt-4o-mini` |
| `BUILD_TIMEOUT_MS` | Exec timeout override | per-kind defaults |
| `BUILD_ISOLATION` | `auto`\|`container`\|`host` build isolation | `auto` |
| `BUILD_IMAGE` | Container image | `node:22-alpine` |
| `SHAMS44_BASE_DOMAIN` | Slug-subdomain base for custom domains | `shams44.local` |
| `SHAMS44_PUBLIC_DOMAINS` | `1` = unauthenticated domain previews | off (auth required) |

## Failure handling
AI/network errors → recorded as agent message + API error (no silent swallow).
Build failures → run row `failed` + log tail returned. DB errors → 500 with code.
Retries: none automatic for exec/AI (user re-runs); health-check friendly.

## Integration tests required
Postgres DDL+CRUD, path-traversal rejection, foreign-owner 403, template
generate+install+build, mock-agent file creation, exec allowlist rejection.
See `tests/` and final report for executed results.
