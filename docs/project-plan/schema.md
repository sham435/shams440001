# Shams44 — Data & Filesystem Schema

> Status: VERIFIED against implemented code (server/db.js, server/services/*).
> Builder root: `/Users/sham4/shams44/` · Generated projects: `projects/<project-id>/shams44/`

## 1. Principles

1. **Filesystem is the source of truth for file contents.** Project files live on disk under `projects/<id>/shams44/`. The database stores metadata, versions, conversations and build records — never a second copy of file content (except version snapshots).
2. **Builder source ≠ generated projects.** Builder code lives in `client/`, `server/`, `templates/`. User projects never write outside `projects/<id>/`.
3. **Template is separate.** `templates/shams44/` is the canonical Vite/React template. Generation copies it; it is never edited in place for a user project.

## 2. Database (builder application store — PostgreSQL)

Engine: **PostgreSQL** via `pg` Pool. Connection from `DATABASE_URL`
(local dev default: `postgresql://opencode_user@localhost:5432/opencode`).
All tables are prefixed `shams44_` so they coexist safely in the shared
`opencode` database alongside `agent_memory`/`task_history` (agent memory)
and unrelated tables. Idempotent DDL (`CREATE TABLE IF NOT EXISTS`) runs at
server startup in `server/db.js` — implemented, not aspirational.
Timestamps are `TIMESTAMPTZ DEFAULT NOW()`; JSON payloads use `JSONB`.

### 2.1 `shams44_users`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `usr_<random>` |
| `email` | TEXT UNIQUE NOT NULL | Login identity (lowercased) |
| `display_name` | TEXT | |
| `password_hash` | TEXT | scrypt `saltHex:hashHex`; NULL = cannot authenticate |
| `created_at` | TIMESTAMPTZ DEFAULT NOW() | |

### 2.1a `shams44_sessions` (F-01)

`id` = JWT `jti` PK, `user_id` FK CASCADE, `expires_at` TIMESTAMPTZ, `revoked_at` TIMESTAMPTZ NULL, `created_at`. Logout sets `revoked_at`; verification requires a live row.

### 2.2 `shams44_projects`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `prj_<random>` |
| `owner_id` | TEXT FK → shams44_users.id | Ownership enforced on every API call |
| `name` | TEXT NOT NULL | Display name |
| `slug` | TEXT NOT NULL | Filesystem-safe, unique per owner |
| `description` | TEXT | From creation prompt |
| `root_path` | TEXT NOT NULL | Relative: `projects/<id>/shams44` |
| `status` | TEXT | `draft` \| `building` \| `built` \| `failed` \| `running` |
| `custom_domain` | TEXT NULL | F-03 bare hostname, globally unique (partial index `shams44_projects_domain_key`) |
| `created_at`, `updated_at`, `last_opened_at` | TIMESTAMPTZ | |

Indexes: `shams44_idx_projects_owner(owner_id)`, UNIQUE `shams44_projects_slug_key(owner_id, slug)`.

### 2.3 `shams44_file_versions`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | |
| `project_id` | TEXT FK → shams44_projects.id ON DELETE CASCADE | |
| `path` | TEXT | Project-relative POSIX path |
| `content` | TEXT | Snapshot before overwrite/delete/move |
| `reason` | TEXT | `save` \| `agent` \| `move` \| `delete` \| `restore` |
| `created_at` | TIMESTAMPTZ DEFAULT NOW() | |

Retention: latest 50 versions per (project, path) kept; older pruned on insert.
Index: `shams44_idx_versions(project_id, path, created_at DESC)`.

### 2.4 `shams44_agent_sessions` / `shams44_agent_messages`

`shams44_agent_sessions`: `id` PK, `project_id` FK CASCADE, `title`, `provider`, `model`, `created_at`, `updated_at`.
`shams44_agent_messages`: `id` PK, `session_id` FK CASCADE, `project_id` FK CASCADE, `role` (`user`|`assistant`|`system`), `content` TEXT, `plan` JSONB NULL, `actions` JSONB NULL, `created_at`.
Index: `shams44_idx_agent_msgs(session_id, created_at)`.

### 2.5 `shams44_build_runs`

`id` PK, `project_id` FK CASCADE, `kind` (`install`|`build`|`dev`), `command` TEXT, `status` (`running`|`succeeded`|`failed`|`stopped`), `exit_code` INT NULL, `log` TEXT (tail, capped 200KB), `port` INT NULL (dev), `started_at`, `finished_at` NULL.
Index: `shams44_idx_builds(project_id, started_at DESC)`.

### 2.6 `shams44_jobs` / `shams44_job_events` (F-02 worker queue)

`shams44_jobs`: `id` PK (`job_…`), `project_id` FK CASCADE, `owner_id` FK CASCADE,
`kind` (`agent`|`build`), `status` (`QUEUED`|`RUNNING`|`COMPLETED`|`FAILED`|`CANCELLED`),
`payload` JSONB, `result` JSONB, `error` TEXT, `attempts`, `max_attempts`,
`lease_owner`, `lease_expires_at`, `heartbeat_at`, `cancel_requested_at`,
`available_at` (retry backoff), timestamps. Indexes on `(status, available_at, created_at)`
claim path and `(project_id, created_at DESC)`.
Agent-job `result` holds `proposedFiles[] {path, before, after, diff, added, removed, isNew}`
with `reviewState` (`awaiting_review` → `applied`|`rejected`) — files are written
only on approve.
`shams44_job_events`: `id` IDENTITY PK, `job_id` FK CASCADE, `project_id`, `type`
(`status`|`progress`|`log`), `message`, `data` JSONB — persisted progress streamed via SSE.

## 3. Project filesystem schema (generated project)

```
projects/<project-id>/shams44/
├── config.jsonc            # parsed with JSONC parser (comments stripped); site commands allowlist
├── src/{api,components,hooks,lib,pages,utils}/   # dirs created empty (+ .gitkeep where needed)
├── App.css                 # MUST be empty at generation
├── App.jsx                 # app root, routes via pages.config.js
├── index.css               # Tailwind directives + base styles
├── Layout.jsx              # reusable layout (header/nav/outlet shell)
├── main.jsx                # mounts React app at #root
├── pages.config.js         # page registry consumed by App.jsx
├── .gitignore
├── components.json         # shadcn-style component registry stub
├── eslint.config.js
├── index.html              # <div id="root"> + <script type="module" src="/main.jsx">
├── jsconfig.json           # paths alias @/*
├── package.json            # scripts: dev/build/preview/lint; deps react, react-dom
├── postcss.config.js
├── README.md               # install/dev/build commands
├── tailwind.config.js
└── vite.config.js          # react plugin, alias @, server port from env PORT
```

Rules:
- `config.jsonc` `name` = slug; `site.installCommand/buildCommand/serveCommand/outputDirectory` are the **only** commands the build runner may execute (validated against allowlist patterns).
- All paths stored project-relative with `/` separators. Absolute paths, `..` segments, NUL bytes and backslash traversal (`\..\`) are rejected before any fs access.
- Directories may be nested arbitrarily (user-created subfolders). Tree derived by walking disk — no node table to drift.

## 4. API schemas

Base: `/api`. Error shape (all endpoints):

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "human readable" } }
```

Codes: `VALIDATION_ERROR` (400), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409), `PAYLOAD_TOO_LARGE` (413), `RATE_LIMITED` (429, AI), `INTERNAL` (500), `EXECUTION_FAILED` (502).

Key endpoints:
- `GET /health` → `{status, uptime, aiProvider}`
- `GET/POST /projects` — list (search, recent) / create `{name, description}` → project row + `idea` retained as first agent message
- `GET/PATCH/DELETE /projects/:id` · `POST /projects/:id/duplicate`
- `GET /projects/:id/tree` → nested `{name, path, type, children}`
- `GET /projects/:id/file?path=` → `{path, content, size, updatedAt}` (text only, ≤2MB)
- `PUT /projects/:id/file?path=` `{content}` → save (version snapshot first)
- `POST /projects/:id/nodes` `{type: file|directory, path}` create
- `PATCH /projects/:id/nodes` `{from, to}` move/rename (prefix-rewrites version paths)
- `DELETE /projects/:id/nodes?path=` delete (snapshot first)
- `GET /projects/:id/versions?path=` · `POST /projects/:id/versions/restore {versionId}`
- `POST /projects/:id/agent/chat` `{message, provider?}` → `{sessionId, reply, plan, actions[], errors[]}`
- `GET /projects/:id/agent/sessions` · `GET .../sessions/:sid/messages`
- `POST /projects/:id/exec` `{kind: install|build|dev}` · `POST /projects/:id/exec/stop`
- `GET /projects/:id/exec/status` · `GET /preview/:id/*` built-output static serving

Validation: zod-free manual validators in `server/services/validate.js` (no extra dep); name/path/length limits enforced server-side; ownership checked in route layer via `requireProject`.

## 5. Ownership & relationships

`shams44_users 1—n shams44_projects 1—n {shams44_file_versions, shams44_agent_sessions→messages, shams44_build_runs}`.
No cross-project references. Deleting a project deletes its rows (CASCADE) **and** its directory (service-layer, after path validation). Duplicate = new id + copytree.
