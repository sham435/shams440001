# Shams44 — Architecture

## Stack (verified environment, empty-repo decision)
- **Builder frontend:** Vite + React (JS), Monaco `@monaco-editor/react`, Tailwind v3.
- **Builder backend:** Node 24 ESM + Express 4, `pg` (PostgreSQL), `cors`.
- **App DB:** PostgreSQL (`DATABASE_URL`), tables `shams44_*` (see schema.md).
- **Generated apps:** Vite/React template in `templates/shams44/` (Tailwind v3).
- **Tests:** `node:test` (`tests/*.test.js`).

Decision record: empty workspace + Node 24 available → Vite/React + Express +
Postgres. No paid services; AI via configurable OpenAI-compatible endpoint or
offline mock provider.

## Layers
```mermaid
flowchart LR
  UI[React client: Dashboard + Workspace] -->|REST /api + SSE| SRV[Express server]
  SRV --> DB[(PostgreSQL shams44_*<br/>incl. jobs + job_events)]
  SRV --> FS[ProjectFS service<br/>projects/&lt;id&gt;/shams44/]
  SRV -->|dev servers supervised| DEV[Dev server children]
  WK[Background worker<br/>server/worker.js] -->|atomic claim SKIP LOCKED| DB
  WK --> AG[Agent plan<br/>mock &#124; openai]
  WK -->|diffs proposed, approve to apply| FS
  WK --> EX[Build runner<br/>allowlisted spawn]
  EX -->|npm install/build| GEN[Generated project]
  SRV -->|static dist| PV[/preview/:id/]
```

## Modules
- `client/src/` — `main.jsx`, `App.jsx` (router by state: dashboard/workspace),
  `api.js` (fetch client), `components/` (Dashboard, ProjectCard, NewProjectModal,
  FileTree, EditorPane, AgentPanel, PreviewPanel, Toasts).
- `server/index.js` — app wiring, CORS, static client (prod), preview route.
- `server/db.js` — `pg` Pool + idempotent `shams44_*` DDL + query helpers.
- `server/services/paths.js` — path confinement (resolve + prefix, reject `..`/NUL/abs).
- `server/services/projectFs.js` — tree walk, read/write/create/move/delete (+versions).
- `server/services/jsonc.js` — comment/trailing-comma stripping JSONC parser.
- `server/services/template.js` — copy `templates/shams44/` → project, inject slug.
- `server/services/agent.js` — repo-aware planning; providers `mock`/`openai`.
- `server/services/exec.js` — command allowlist from `config.jsonc`, spawn, timeouts, logs.
- `server/services/auth.js` — F-01: scrypt passwords, HS256 JWT, server-side sessions (`shams44_sessions`), `requireAuth` middleware, login rate limit. Identity only from verified tokens; `X-User-Id` ignored.
- `server/services/jobs.js` — F-02 queue core: enqueue, atomic claim (`FOR UPDATE SKIP LOCKED`, one RUNNING job per project), heartbeat/lease, complete/fail-with-retry/cancel, stale-lease recovery, persisted events.
- `server/worker.js` — dedicated worker process (`npm run worker`): bounded concurrency (`WORKER_CONCURRENCY`), agent planning → proposed diffs (no writes until approve), build execution via `executeRun`, timeouts + abort-on-cancel.
- `server/services/diff.js` — bounded LCS line diffs for review UI.
- Job/SSE routes in projects router: `POST .../agent/chat` + `POST .../exec` (install/build) enqueue (202); `GET .../jobs`, `GET .../jobs/:id`, `POST .../cancel|approve|reject`, `GET .../jobs/:id/events` (SSE). Dev servers remain supervised children of the API process.
- `server/services/containerExec.js` — F-03: install/build inside disposable Docker containers (bind-mount project only, `--memory/--cpus/--pids-limit`, `--cap-drop ALL`, no-new-privileges, install network=bridge / build network=none, host uid/gid, HOME=/tmp; never host env/secrets). Mode via `BUILD_ISOLATION` (auto→container if Docker present, container→fail-closed without Docker, host→legacy runner).
- `server/services/domains.js` — F-03 custom domains: hostname validation/normalization, exact-domain + `<slug>.<SHAMS44_BASE_DOMAIN>` resolution; Host middleware in `server/index.js` serves confined `dist/` (owner session required unless `SHAMS44_PUBLIC_DOMAINS=1`).
- `server/routes/` — auth router (`/api/auth/*`), projects router (`requireAuth` + `requireProject` ownership on every route incl. files/versions/agent/exec).

## State & data flow
Filesystem = content truth; Postgres = metadata/versions/conversations/builds.
Save: validate path → snapshot version → write file → touch `updated_at`.
Agent: tree+package.json → plan → fs ops (each snapshotting) → persist messages.
Build: read config → allowlist check → spawn in project cwd → stream tail to DB.

## Security boundaries
Browser never sends commands/paths trusted blindly: paths confined, project
ownership (verified JWT `sub` → `owner_id`) checked per request, exec commands
from server-parsed config only, spawn without shell, env scrubbed, timeouts
enforced, preview path-confined to `dist/` and authenticated. AI keys
server-env only. Server binds `127.0.0.1` (local-only).

## Deployment
Dev: `npm run dev:server` (:8787) + `npm run dev` Vite (:5173, proxies /api).
Prod: `npm run build && npm run start` — Express serves `client/dist` + API on one port.
Env: see integration.md.
