# Shams44 — TODOs (synced with implementation)

Status key: TODO · IN_PROGRESS · BLOCKED · DONE

## M00 Discovery & planning
- [x] DONE T00-1 Inspect workspace (empty dir, no git, Node 24, Postgres+Redis available)
- [x] DONE T00-2 Create six planning docs in `docs/project-plan/`

## M01 Foundation
- [x] DONE T01-1 Builder `package.json`, Vite config, Express server skeleton
- [x] DONE T01-2 Postgres `shams44_*` idempotent DDL in `server/db.js`
- [x] DONE T01-3 `/api/health` (DB + AI provider status)

## M02 Dashboard & projects
- [x] DONE T02-1 Projects API: list/search/create/get/patch/delete/duplicate
- [x] DONE T02-2 Dashboard UI: cards, search, create modal, actions

## M03 Workspace & explorer
- [x] DONE T03-1 Tree API + file read/write (path-confined fs service)
- [x] DONE T03-2 Nested create/move/rename/delete + tree UI with icons/search

## M04 Editor
- [x] DONE T04-1 Monaco multi-tab editor, dirty state, Ctrl+S save, format
- [x] DONE T04-2 Version snapshots on save + restore API/UI

## M05 AI agent
- [x] DONE T05-1 Agent service: repo-aware context, mock provider, openai provider
- [x] DONE T05-2 Chat UI + session/message persistence (Postgres)

## M06 Generation engine
- [x] DONE T06-1 `templates/shams44/` exact required structure (App.css empty)
- [x] DONE T06-2 Copy-on-create with slug injection into `config.jsonc`/`package.json`

## M07 Build & preview
- [x] DONE T07-1 Allowlisted exec service (install/build/dev/stop/status/logs)
- [x] DONE T07-2 Preview static serving of `dist/` + preview panel UI

## M08 Persistence & recovery
- [x] DONE T08-1 Versions list/restore endpoints + build/agent history queries

## M09 Security & authorization
- [x] DONE T09-1 Ownership checks, traversal/command-injection tests
- [x] DONE T09-2 Secret hygiene (keys env-only), timeouts, payload limits

## M10 Testing & readiness
- [x] DONE T10-1 `node:test` suites (paths, jsonc, fs, agent, exec allowlist, DB)
- [x] DONE T10-2 Builder build + generated-template install/build verification
- [x] DONE T10-3 Final session report with PASS/FAIL/BLOCKED/NOT RUN

## Future (non-MVP)
- [x] DONE F-01 Real authentication: JWT + scrypt + server sessions; `X-User-Id`
      trust removed; production fails closed without `AUTH_SECRET`; local-only
      bind (`127.0.0.1`); auth/IDOR/expiry/revocation tests (suite 21/21 PASS)
- [x] DONE F-02 Dedicated Postgres-backed worker (`server/worker.js`): durable
      jobs, atomic claim, leases/heartbeat, timeout/retry/cancel, stale
      recovery, SSE (`GET .../jobs/:id/events`), agent proposals require
      approve-before-write; dev servers remain supervised in API process.
      Tests: `tests/jobs.integration.test.js`; suite 31/31 PASS
- [x] DONE F-03 Container-isolated builds (`server/services/containerExec.js`:
      hardened `docker run` argv, memory/cpu/pids caps, cap-drop ALL,
      install=bridge / build=none networks, no host secrets; `BUILD_ISOLATION`
      auto|container|host) + custom domains (`PATCH .../domain`, Host routing,
      `<slug>.<SHAMS44_BASE_DOMAIN>`, owner-session-gated unless
      `SHAMS44_PUBLIC_DOMAINS=1`). Real Docker install+build verified.
      Tests: `tests/f03.integration.test.js`; suite 36/36 PASS
