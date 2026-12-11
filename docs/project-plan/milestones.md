# Shams44 — Milestones

| ID | Milestone | Scope | Dependencies | Acceptance criteria | Verification | Status |
|---|---|---|---|---|---|---|
| M00 | Discovery & planning | Inspect empty workspace; write 6 docs under `docs/project-plan/` | — | Docs exist, internally consistent; Postgres decision recorded | `ls docs/project-plan/` | DONE |
| M01 | Foundation | Builder scaffold: Vite client, Express server, Postgres `shams44_*` DDL, health endpoint | M00 | `npm run build` passes; `/api/health` 200; tables created | build + curl + `\dt shams44_*` | DONE |
| M02 | Dashboard & projects | List/search/create/rename/duplicate/delete projects API + UI | M01 | CRUD works via API+UI; ownership enforced | API curl + node:test | DONE |
| M03 | Workspace & explorer | Tree API + nested CRUD, move/rename/delete, search | M02 | Create subfolder/file, move, delete verified | curl + tests | DONE |
| M04 | Editor | Monaco tabs, save/dirty/format, version snapshots | M03 | Edit+save persists; snapshot restorable | UI manual + API test | DONE |
| M05 | AI agent | Provider abstraction (mock + openai), repo-aware plan/apply, chat UI + history | M03 | Mock agent creates page file; history persisted in Postgres | node:test + curl | DONE |
| M06 | Generation engine | `templates/shams44/` exact structure; copy-on-create; JSONC config | M01 | Generated project installs + builds | template build run | DONE |
| M07 | Build & preview | Allowlisted exec (install/build/dev), logs/status, static preview | M06 | Build succeeds; `/preview/<id>/` serves app | curl + build run | DONE |
| M08 | Persistence & recovery | Versions list/restore, build history, agent sessions | M04–M05 | Restore reverts content; history queryable | API test | DONE |
| M09 | Security & authorization | Path confinement, ownership, command allowlist, timeouts, secret hygiene | M02–M07 | Traversal/foreign-project/command attacks rejected | attack tests | DONE |
| F-01 | Real authentication | JWT (HS256) + scrypt passwords + server-side sessions, register/login/logout/me, remove X-User-Id trust, local-only bind | M09 | No unauthenticated access; header impersonation fails; IDOR blocked; MVP regression passes | `tests/auth.integration.test.js` (9 tests) + full suite 21/21 | DONE |
| F-02 | Background worker + SSE + review | Dedicated Node worker, Postgres durable jobs (atomic SKIP LOCKED claim, leases/heartbeat, timeout/retry/cancel, stale recovery), SSE streaming, agent diffs require approve before write, dev servers supervised separately | F-01 | Jobs complete exactly once; recovery/cancel/retry/isolation verified; live worker install+build succeeds; full suite 31/31 | `tests/jobs.integration.test.js` (10 tests) + live E2E | DONE |
| F-03 | Container builds + custom domains | Docker-isolated install/build jobs (hardened args, no host env, build network=none), host fallback per `BUILD_ISOLATION`; custom domains + `<slug>.<base>` routing, auth-gated unless `SHAMS44_PUBLIC_DOMAINS=1`; template build deps in `dependencies` (production install) | F-02 | Real container install+build COMPLETED offline; domain CRUD/routing/isolation verified; suite 36/36 | `tests/f03.integration.test.js` (5 tests incl. real Docker E2E) | DONE |
| M10 | Testing & readiness | Full test suite, production build, honest final report | M01–M09 | All suites executed; results recorded PASS/FAIL/BLOCKED/NOT RUN | `npm test`, builds | DONE |

Critical path: M00 → M01 → M02 → M03 → M06 → M07. M04/M05 parallel after M03.
PostgreSQL is the application DB from M01 (`shams44_` prefixed tables in the
`opencode` database via `DATABASE_URL`).
