import { query } from "../db.js";

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

export function publicJob(r) {
  if (!r) return null;
  return {
    id: r.id, projectId: r.project_id, ownerId: r.owner_id, kind: r.kind,
    status: r.status, payload: r.payload, result: r.result, error: r.error,
    attempts: r.attempts, maxAttempts: r.max_attempts,
    leaseOwner: r.lease_owner, leaseExpiresAt: r.lease_expires_at,
    cancelRequestedAt: r.cancel_requested_at,
    createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at,
  };
}

export async function addEvent(jobId, projectId, type, message, data = null) {
  await query(
    `INSERT INTO shams44_job_events (job_id, project_id, type, message, data)
     VALUES ($1,$2,$3,$4,$5)`,
    [jobId, projectId, type, message, data ? JSON.stringify(data) : null]
  ).catch(() => {});
}

export async function enqueueJob({ projectId, ownerId, kind, payload = {}, maxAttempts = 3 }) {
  const id = uid("job");
  const inserted = await query(
    `INSERT INTO shams44_jobs (id, project_id, owner_id, kind, payload, max_attempts)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [id, projectId, ownerId, kind, JSON.stringify(payload), maxAttempts]
  );
  await addEvent(id, projectId, "status", `Job queued (${kind})`, { status: "QUEUED" });
  return inserted.rows[0];
}

export async function getJobRow(jobId) {
  const r = await query(`SELECT * FROM shams44_jobs WHERE id=$1`, [jobId]);
  return r.rows[0] || null;
}

export async function listProjectJobs(projectId, limit = 30) {
  const r = await query(
    `SELECT * FROM shams44_jobs WHERE project_id=$1 ORDER BY created_at DESC LIMIT $2`,
    [projectId, limit]
  );
  return r.rows;
}

export async function listJobEvents(jobId, afterId = 0, limit = 200) {
  const r = await query(
    `SELECT * FROM shams44_job_events WHERE job_id=$1 AND id > $2 ORDER BY id ASC LIMIT $3`,
    [jobId, afterId, limit]
  );
  return r.rows;
}

/**
 * Recover jobs whose worker lease expired (crashed/stuck worker).
 * attempts < max → requeue; exhausted → FAILED. Returns affected count.
 */
export async function recoverStaleJobs() {
  const requeued = await query(`
    UPDATE shams44_jobs
    SET status='QUEUED', lease_owner=NULL, lease_expires_at=NULL, heartbeat_at=NULL,
        available_at=NOW()
    WHERE status='RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at < NOW()
      AND attempts < max_attempts
    RETURNING id, project_id`);
  for (const j of requeued.rows) {
    await addEvent(j.id, j.project_id, "status", "Recovered after expired worker lease; requeued", { status: "QUEUED" });
  }
  const failed = await query(`
    UPDATE shams44_jobs
    SET status='FAILED', error='Worker lease expired after maximum attempts',
        lease_owner=NULL, lease_expires_at=NULL, finished_at=NOW()
    WHERE status='RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at < NOW()
      AND attempts >= max_attempts
    RETURNING id, project_id`);
  for (const j of failed.rows) {
    await addEvent(j.id, j.project_id, "status", "Failed: worker lease expired after maximum attempts", { status: "FAILED" });
  }
  return requeued.rows.length + failed.rows.length;
}

/**
 * Atomically claim one QUEUED job (SKIP LOCKED prevents duplicate execution
 * across workers). One RUNNING job per project at a time prevents
 * conflicting concurrent modifications/builds on the same project.
 */
export async function claimNextJob(workerId, leaseSec = 30) {
  const r = await query(`
    WITH candidate AS (
      SELECT j.id FROM shams44_jobs j
      WHERE j.status='QUEUED' AND j.available_at <= NOW()
        AND NOT EXISTS (
          SELECT 1 FROM shams44_jobs r
          WHERE r.project_id = j.project_id AND r.status='RUNNING'
            AND r.lease_expires_at > NOW())
      ORDER BY j.created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE shams44_jobs j
    SET status='RUNNING', attempts=j.attempts+1, lease_owner=$1,
        lease_expires_at=NOW() + ($2 || ' seconds')::interval,
        heartbeat_at=NOW(), started_at=COALESCE(j.started_at, NOW())
    FROM candidate WHERE j.id=candidate.id
    RETURNING j.*`, [workerId, String(leaseSec)]);
  const job = r.rows[0] || null;
  if (job) await addEvent(job.id, job.project_id, "status", `Job running (attempt ${job.attempts})`, { status: "RUNNING", attempt: job.attempts });
  return job;
}

export async function heartbeatJob(jobId, workerId, leaseSec = 30) {
  const r = await query(
    `UPDATE shams44_jobs
     SET heartbeat_at=NOW(), lease_expires_at=NOW() + ($3 || ' seconds')::interval
     WHERE id=$1 AND lease_owner=$2 AND status='RUNNING'
     RETURNING cancel_requested_at`,
    [jobId, workerId, String(leaseSec)]
  );
  return r.rows[0] || null;
}

export async function completeJob(jobId, workerId, result) {
  const r = await query(
    `UPDATE shams44_jobs
     SET status='COMPLETED', result=$3, error=NULL, lease_owner=NULL,
         lease_expires_at=NULL, finished_at=NOW()
     WHERE id=$1 AND lease_owner=$2 AND status='RUNNING' RETURNING *`,
    [jobId, workerId, JSON.stringify(result ?? {})]
  );
  const job = r.rows[0];
  if (job) await addEvent(jobId, job.project_id, "status", "Job completed", { status: "COMPLETED" });
  return job || null;
}

export async function markCancelled(jobId, workerId) {
  const r = await query(
    `UPDATE shams44_jobs
     SET status='CANCELLED', lease_owner=NULL, lease_expires_at=NULL, finished_at=NOW()
     WHERE id=$1 AND status='RUNNING' AND ($2::text IS NULL OR lease_owner=$2) RETURNING *`,
    [jobId, workerId]
  );
  const job = r.rows[0];
  if (job) await addEvent(jobId, job.project_id, "status", "Job cancelled", { status: "CANCELLED" });
  return job || null;
}

/** Fail with optional retry (bounded): requeue with backoff while attempts remain. */
export async function failJob(jobId, workerId, message, { retryable = false } = {}) {
  const cur = await getJobRow(jobId);
  if (!cur || cur.status !== "RUNNING") return cur;
  if (cur.cancel_requested_at) return markCancelled(jobId, workerId);
  if (retryable && cur.attempts < cur.max_attempts) {
    const backoffSec = Math.min(60, 5 * cur.attempts);
    const r = await query(
      `UPDATE shams44_jobs
       SET status='QUEUED', error=$3, lease_owner=NULL, lease_expires_at=NULL,
           available_at=NOW() + ($4 || ' seconds')::interval
       WHERE id=$1 AND lease_owner=$2 AND status='RUNNING' RETURNING *`,
      [jobId, workerId, String(message).slice(0, 2000), String(backoffSec)]
    );
    const job = r.rows[0];
    if (job) await addEvent(jobId, job.project_id, "status", `Attempt failed (will retry): ${String(message).slice(0, 200)}`, { status: "QUEUED", retry: true });
    return job || cur;
  }
  const r = await query(
    `UPDATE shams44_jobs
     SET status='FAILED', error=$3, lease_owner=NULL, lease_expires_at=NULL, finished_at=NOW()
     WHERE id=$1 AND lease_owner=$2 AND status='RUNNING' RETURNING *`,
    [jobId, workerId, String(message).slice(0, 2000)]
  );
  const job = r.rows[0] || cur;
  if (r.rows[0]) await addEvent(jobId, job.project_id, "status", `Job failed: ${String(message).slice(0, 200)}`, { status: "FAILED" });
  return job;
}

/** Cancel: QUEUED → CANCELLED immediately; RUNNING → flag for worker to observe. */
export async function cancelJob(jobId) {
  const cur = await getJobRow(jobId);
  if (!cur) throw httpError(404, "NOT_FOUND", "Job not found");
  if (["COMPLETED", "FAILED", "CANCELLED"].includes(cur.status)) {
    throw httpError(409, "CONFLICT", `Job already ${cur.status.toLowerCase()}`);
  }
  if (cur.status === "QUEUED") {
    const r = await query(
      `UPDATE shams44_jobs SET status='CANCELLED', cancel_requested_at=NOW(), finished_at=NOW()
       WHERE id=$1 AND status='QUEUED' RETURNING *`, [jobId]
    );
    if (r.rows[0]) await addEvent(jobId, cur.project_id, "status", "Job cancelled before start", { status: "CANCELLED" });
    return r.rows[0];
  }
  const r = await query(
    `UPDATE shams44_jobs SET cancel_requested_at=NOW() WHERE id=$1 AND status='RUNNING' RETURNING *`,
    [jobId]
  );
  if (r.rows[0]) await addEvent(jobId, cur.project_id, "status", "Cancellation requested", { status: "RUNNING", cancelRequested: true });
  return r.rows[0] || cur;
}

export function isTerminal(status) {
  return ["COMPLETED", "FAILED", "CANCELLED"].includes(status);
}
