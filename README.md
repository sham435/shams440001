# Shams44 — AI-Powered Project Builder

Build applications from natural-language ideas: create projects, manage nested
folders/files, edit code in Monaco, ask a repo-aware AI agent to build features,
and run/build/preview the result. Each generated app lives isolated under
`projects/<project-id>/shams44/`, scaffolded from `templates/shams44/`
(separate from the builder's own source in `client/` + `server/`).

Planning docs (written first, kept in sync): `docs/project-plan/`
(schema · blueprint · milestones · architecture · integration · todos).

## Stack
Vite + React client · Node 24/Express server · **PostgreSQL** (`shams44_*`
tables via `DATABASE_URL`) · Monaco editor · Tailwind v3 · `node:test`.

## Run
```bash
npm install
npm run build          # build builder frontend
npm start              # server on :8787 (serves UI + API + previews)
# dev: npm run dev (Vite :5173) + npm run dev:server (:8787)
npm test               # unit + Postgres integration tests
```

## Configuration (env)
`DATABASE_URL` (Postgres), `PORT` (8787), `AI_PROVIDER` (`mock`|`openai`),
`AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`. Default `mock` agent works offline;
keys are server-side only. See `docs/project-plan/integration.md`.
