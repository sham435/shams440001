import pg from "pg";

const connectionString =
  process.env.DATABASE_URL ||
  "postgresql://opencode_user@localhost:5432/opencode";

export const pool = new pg.Pool({ connectionString });

export async function query(text, params = []) {
  return pool.query(text, params);
}

/** Idempotent PostgreSQL DDL (shams44_ prefixed tables). Safe to run every boot. */
export async function initDb() {
  // Serialize DDL across concurrently-starting processes (API + workers):
  // CREATE/ALTER batches otherwise deadlock on catalog locks (40P01).
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await runDdlOnce();
      return;
    } catch (e) {
      if ((e.code === "40P01" || e.code === "55P03") && attempt < 5) {
        await new Promise((r) => setTimeout(r, 300 * attempt));
        continue;
      }
      throw e;
    }
  }
}

async function runDdlOnce() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(727001)");
    await runDdl(client);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function runDdl(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS shams44_users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      display_name TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS shams44_projects (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES shams44_users(id),
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      description TEXT DEFAULT '',
      root_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      last_opened_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS shams44_projects_slug_key
      ON shams44_projects(owner_id, slug);
    CREATE INDEX IF NOT EXISTS shams44_idx_projects_owner
      ON shams44_projects(owner_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS shams44_file_versions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES shams44_projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      content TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT 'save',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shams44_idx_versions
      ON shams44_file_versions(project_id, path, created_at DESC);
    CREATE TABLE IF NOT EXISTS shams44_agent_sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES shams44_projects(id) ON DELETE CASCADE,
      title TEXT DEFAULT 'Session',
      provider TEXT NOT NULL DEFAULT 'mock',
      model TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS shams44_agent_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES shams44_agent_sessions(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES shams44_projects(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      plan JSONB,
      actions JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shams44_idx_agent_msgs
      ON shams44_agent_messages(session_id, created_at);
    ALTER TABLE shams44_users ADD COLUMN IF NOT EXISTS password_hash TEXT;
    ALTER TABLE shams44_projects ADD COLUMN IF NOT EXISTS custom_domain TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS shams44_projects_domain_key
      ON shams44_projects(custom_domain) WHERE custom_domain IS NOT NULL;
    CREATE TABLE IF NOT EXISTS shams44_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES shams44_users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shams44_idx_sessions_user
      ON shams44_sessions(user_id, expires_at);
    CREATE TABLE IF NOT EXISTS shams44_build_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES shams44_projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      command TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      exit_code INT,
      log TEXT DEFAULT '',
      port INT,
      started_at TIMESTAMPTZ DEFAULT NOW(),
      finished_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS shams44_idx_builds
      ON shams44_build_runs(project_id, started_at DESC);
    CREATE TABLE IF NOT EXISTS shams44_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES shams44_projects(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL REFERENCES shams44_users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'QUEUED'
        CHECK (status IN ('QUEUED','RUNNING','COMPLETED','FAILED','CANCELLED')),
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      result JSONB,
      error TEXT,
      attempts INT NOT NULL DEFAULT 0,
      max_attempts INT NOT NULL DEFAULT 3,
      lease_owner TEXT,
      lease_expires_at TIMESTAMPTZ,
      heartbeat_at TIMESTAMPTZ,
      cancel_requested_at TIMESTAMPTZ,
      available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS shams44_idx_jobs_claim
      ON shams44_jobs(status, available_at, created_at);
    CREATE INDEX IF NOT EXISTS shams44_idx_jobs_project
      ON shams44_jobs(project_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS shams44_job_events (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES shams44_jobs(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'progress',
      message TEXT,
      data JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS shams44_idx_job_events
      ON shams44_job_events(job_id, id);
  `);
  // F-01: no seeded/default user. Identity comes only from verified
  // credentials (see server/services/auth.js). The historical 'local-user'
  // row may still exist in dev databases; it has no password and cannot
  // authenticate through any code path.
}

export async function pingDb() {
  const r = await pool.query("SELECT 1 AS ok");
  return r.rows[0].ok === 1;
}
