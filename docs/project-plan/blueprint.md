# Shams44 — Product Blueprint

## Vision
Shams44 is an AI-powered project builder (original design, inspired by modern
AI app builders — no copied branding/assets). Users describe an app in natural
language, watch an AI agent scaffold and edit real files, tweak code manually
in a real editor, and run/preview the result — across multiple independent
projects.

## Core workflow
1. Dashboard → create project (name + natural-language idea).
2. Agent inspects template, plans, creates/modifies files (`projects/<id>/shams44/`).
3. User edits files in Monaco, manages nested folders/files.
4. User asks agent for more features/fixes (repo-aware: tree + key files read first).
5. User installs, builds, previews (built output served by backend).

## Features

### A. Dashboard
Project cards (name, description, created/updated, status), search, recent
sorting, create/open/rename/duplicate/delete. Empty state with create CTA.

### B. Workspace
Left: file tree. Center: Monaco tabs. Right: AI chat. Bottom/right: preview.
Toolbar: project name, save status, build/preview actions. Responsive collapse.

### C. File/folder management
Nested create/rename/move/delete, expand/collapse, search, extension icons.
Server-side path validation + ownership checks; traversal impossible.

### D. Code editor (Monaco)
Syntax highlighting, multi-tab, dirty indicators, save (Ctrl+S), format,
find (Ctrl+F via Monaco), error surfacing. No textarea fake.

### E. Repo-aware AI agent
Before edits: read tree + `package.json` + relevant files → plan → apply via
fs service → validate → report done/failed/unverified. Providers:
`mock` (offline deterministic, real file writes) and `openai` (OpenAI-compatible
HTTP API, server-side key only). Never regenerates whole app for targeted edits.

### F. Project generation
From `templates/shams44/` (separate from builder source). Exact structure in
schema.md §3. `App.css` empty; all else minimal-but-valid. Must pass
`npm install && npm run build`.

### G. Build & preview
Backend allowlisted execution from `config.jsonc` (spawn, no shell strings
from browser), timeouts, logs, status. Preview serves `dist/` at
`/preview/<id>/`. Dev server mode spawns Vite on an allocated port.

### H. Persistence & recovery
PostgreSQL metadata (`shams44_*`), version snapshots on save/agent/delete/move,
restore endpoint, agent history, build history.

## MVP (this build) vs future
| MVP (M01–M08 + core M09/M10) | Future enhancements |
|---|---|
| Dashboard CRUD + search | Teams/sharing (multi-user JWT auth done in F-01) |
| Nested fs + Monaco editing | Collaborative editing, presence |
| Mock + OpenAI-compatible agent | Streaming tokens, tool-use loop, diff accept/reject UI |
| Template generation + build/preview | Container-isolated builds, domains/custom deploy |
| Versions + restore, build logs | Branching, git sync, checkpoints UI polish |
| JWT + server sessions, per-user ownership (F-01) | OIDC federation, audit log UI, billing |

## UX states
Empty (no projects / no file open), loading (skeletons/spinners), error
(toast + inline), disabled (nonfunctional controls absent — every button works).
Original professional SaaS styling; dark workspace theme; keyboard accessible.
