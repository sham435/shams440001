import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

process.env.AUTH_SECRET = "test-only-auth-secret-for-shams44-0123456789";
const { initDb, pool, query } = await import("../server/db.js");
const { claimNextJob, enqueueJob } = await import("../server/services/jobs.js");

const builderRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8801;
const BASE = `http://127.0.0.1:${PORT}`;
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const userA = { email: `ja-${suffix}@test.local`, password: "password-a-123" };
const userB = { email: `jb-${suffix}@test.local`, password: "password-b-123" };
let apiProc, worker1, worker2;
let cookieA, cookieB, projectId;

async function req(p, { method = "GET", body, cookie } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${p}`, {
    method, headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, setCookie: res.headers.get("set-cookie") || "" };
}
function cookieFrom(setCookie) {
  const m = setCookie.match(/shams44_token=([^;]+)/);
  return m ? `shams44_token=${m[1]}` : null;
}
async function waitJob(jobId, { timeoutMs = 30000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    const r = await req(`/api/projects/${projectId}/jobs/${jobId}`, { cookie: cookieA });
    assert.equal(r.status, 200, `getJob: ${JSON.stringify(r.data)}`);
    last = r.data.job;
    if (["COMPLETED", "FAILED", "CANCELLED"].includes(last.status)) return last;
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`job ${jobId} did not finish; last=${JSON.stringify(last)}`);
}
async function readFile(p) {
  return req(`/api/projects/${projectId}/file?path=${encodeURIComponent(p)}`, { cookie: cookieA });
}

test.before(async () => {
  await initDb();
  const env = { ...process.env, AUTH_SECRET: process.env.AUTH_SECRET, PORT: String(PORT) };
  apiProc = spawn(process.execPath, ["server/index.js"], { cwd: builderRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  worker1 = spawn(process.execPath, ["server/worker.js"], { cwd: builderRoot, env: { ...env, WORKER_CONCURRENCY: "2", WORKER_ID: `test-worker-1-${suffix}` }, stdio: ["ignore", "pipe", "pipe"] });
  worker2 = spawn(process.execPath, ["server/worker.js"], { cwd: builderRoot, env: { ...env, WORKER_CONCURRENCY: "2", WORKER_ID: `test-worker-2-${suffix}` }, stdio: ["ignore", "pipe", "pipe"] });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  const ra = await req("/api/auth/register", { method: "POST", body: userA });
  assert.equal(ra.status, 201, JSON.stringify(ra.data));
  cookieA = cookieFrom(ra.setCookie);
  const rb = await req("/api/auth/register", { method: "POST", body: userB });
  assert.equal(rb.status, 201);
  cookieB = cookieFrom(rb.setCookie);
  const created = await req("/api/projects", {
    method: "POST", cookie: cookieA,
    body: { name: `Jobs ${suffix}`, description: "worker tests" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  projectId = created.data.project.id;
});

test.after(async () => {
  for (const p of [worker1, worker2, apiProc]) { try { p?.kill("SIGTERM"); } catch { /* ignore */ } }
  await new Promise((r) => setTimeout(r, 400));
  // FK order: projects before users; also remove generated dirs from disk.
  const { rows } = await query(
    `SELECT root_path FROM shams44_projects WHERE owner_id IN (SELECT id FROM shams44_users WHERE email IN ($1,$2))`,
    [userA.email, userB.email]
  ).catch(() => ({ rows: [] }));
  await query(`DELETE FROM shams44_projects WHERE owner_id IN (
    SELECT id FROM shams44_users WHERE email IN ($1,$2))`, [userA.email, userB.email]).catch(() => {});
  await query(`DELETE FROM shams44_users WHERE email IN ($1,$2)`, [userA.email, userB.email]).catch(() => {});
  const { rm } = await import("node:fs/promises");
  for (const r of rows) {
    await rm(path.join(builderRoot, r.root_path), { recursive: true, force: true }).catch(() => {});
    await rm(path.dirname(path.join(builderRoot, r.root_path)), { recursive: true, force: true }).catch(() => {});
  }
  await pool.end().catch(() => {});
});

test("atomic claim: a RUNNING job cannot be claimed twice", async () => {
  // Insert a job runnable only by us (future availability would block claim;
  // instead claim immediately — retry if a real worker wins the race).
  let claimed = null;
  for (let i = 0; i < 8 && !claimed; i++) {
    const job = await enqueueJob({
      projectId, ownerId: (await req("/api/auth/me", { cookie: cookieA })).data.user.id,
      kind: "agent", payload: { message: "Create a todo page" },
    });
    const got = await claimNextJob(`claim-test-1-${suffix}`, 300);
    if (got && got.id === job.id) claimed = got;
    else if (got) {
      // A real worker/test claimed something else; restore ours for retry loop safety.
      await query(`UPDATE shams44_jobs SET status='CANCELLED', finished_at=NOW() WHERE id=$1`, [got.id]).catch(() => {});
    } else {
      await query(`UPDATE shams44_jobs SET status='CANCELLED', finished_at=NOW() WHERE id=$1`, [job.id]).catch(() => {});
    }
  }
  assert.ok(claimed, "should win a claim within retries");
  const second = await claimNextJob(`claim-test-2-${suffix}`, 300);
  assert.ok(!second || second.id !== claimed.id, "second claim must not return the running job");
  // Cleanup: fail it so real workers ignore it.
  await query(`UPDATE shams44_jobs SET status='FAILED', error='test cleanup', lease_owner=NULL WHERE id=$1`, [claimed.id]);
  await addCleanupEvent(claimed.id);
});
async function addCleanupEvent() { /* events cleaned via cascade delete of user/project */ }

test("agent job proposes diffs for review BEFORE applying; approve applies", async () => {
  const msg = `Create a login page ${suffix}`;
  const chat = await req(`/api/projects/${projectId}/agent/chat`, {
    method: "POST", cookie: cookieA, body: { message: msg },
  });
  assert.equal(chat.status, 202, JSON.stringify(chat.data));
  assert.ok(chat.data.jobId);
  const job = await waitJob(chat.data.jobId);
  assert.equal(job.status, "COMPLETED");
  assert.equal(job.result.reviewState, "awaiting_review");
  const login = job.result.proposedFiles.find((f) => f.path === "src/pages/Login.jsx");
  assert.ok(login, "Login.jsx proposed");
  assert.equal(login.isNew, true);
  assert.match(login.diff, /\+.*Sign in/s);
  // Not yet applied:
  const before = await readFile("src/pages/Login.jsx");
  assert.equal(before.status, 404, "file must not exist before approval");

  const approved = await req(`/api/projects/${projectId}/jobs/${job.id}/approve`, {
    method: "POST", cookie: cookieA, body: {},
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.ok(approved.data.applied.some((a) => a.path === "src/pages/Login.jsx"));
  const after = await readFile("src/pages/Login.jsx");
  assert.equal(after.status, 200);
  assert.match(after.data.content, /Sign in/);
});

test("reject discards proposed changes (file never written)", async () => {
  const chat = await req(`/api/projects/${projectId}/agent/chat`, {
    method: "POST", cookie: cookieA, body: { message: "Add an admin dashboard" },
  });
  assert.equal(chat.status, 202);
  const job = await waitJob(chat.data.jobId);
  assert.equal(job.result.reviewState, "awaiting_review");
  const rejected = await req(`/api/projects/${projectId}/jobs/${job.id}/reject`, {
    method: "POST", cookie: cookieA, body: {},
  });
  assert.equal(rejected.status, 200);
  const f = await readFile("src/pages/AdminDashboard.jsx");
  assert.equal(f.status, 404);
});

test("SSE stream delivers job lifecycle to completion", async () => {
  const chat = await req(`/api/projects/${projectId}/agent/chat`, {
    method: "POST", cookie: cookieA, body: { message: "Create a todo page" },
  });
  assert.equal(chat.status, 202);
  const res = await fetch(`${BASE}/api/projects/${projectId}/jobs/${chat.data.jobId}/events`, {
    headers: { Cookie: cookieA },
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/event-stream/);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (text.includes("awaiting_review")) break;
  }
  try { reader.cancel(); } catch { /* ignore */ }
  assert.match(text, /RUNNING|COMPLETED/);
  assert.match(text, /awaiting_review/);
});

test("cancelling a QUEUED job prevents execution", async () => {
  const me = (await req("/api/auth/me", { cookie: cookieA })).data.user;
  const inserted = await query(
    `INSERT INTO shams44_jobs (id, project_id, owner_id, kind, payload, available_at)
     VALUES ($1,$2,$3,'agent',$4, NOW() + interval '120 seconds') RETURNING *`,
    [`job_cancel_${suffix}`, projectId, me.id, JSON.stringify({ message: "Create a login page" })]
  );
  const jobId = inserted.rows[0].id;
  const cancelled = await req(`/api/projects/${projectId}/jobs/${jobId}/cancel`, {
    method: "POST", cookie: cookieA, body: {},
  });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  assert.equal(cancelled.data.job.status, "CANCELLED");
  await new Promise((r) => setTimeout(r, 1200)); // past several worker polls
  const after = await req(`/api/projects/${projectId}/jobs/${jobId}`, { cookie: cookieA });
  assert.equal(after.data.job.status, "CANCELLED");
  assert.equal(after.data.job.result, null);
});

test("abandoned RUNNING job (expired lease) is recovered and completed", async () => {
  const me = (await req("/api/auth/me", { cookie: cookieA })).data.user;
  await query(
    `INSERT INTO shams44_jobs (id, project_id, owner_id, kind, payload, status, attempts, max_attempts, lease_owner, lease_expires_at, heartbeat_at)
     VALUES ($1,$2,$3,'agent',$4,'RUNNING',1,3,'dead-worker', NOW() - interval '10 minutes', NOW() - interval '10 minutes')`,
    [`job_stale_${suffix}`, projectId, me.id, JSON.stringify({ message: "Create a todo page" })]
  );
  const job = await waitJob(`job_stale_${suffix}`, { timeoutMs: 30000 });
  assert.equal(job.status, "COMPLETED", JSON.stringify(job));
  assert.equal(job.result.reviewState, "awaiting_review");
  assert.ok(job.attempts >= 2, `attempts should show recovery rerun, got ${job.attempts}`);
});

test("abandoned RUNNING job at max attempts fails instead of looping", async () => {
  const me = (await req("/api/auth/me", { cookie: cookieA })).data.user;
  await query(
    `INSERT INTO shams44_jobs (id, project_id, owner_id, kind, payload, status, attempts, max_attempts, lease_owner, lease_expires_at)
     VALUES ($1,$2,$3,'agent',$4,'RUNNING',3,3,'dead-worker', NOW() - interval '10 minutes')`,
    [`job_dead_${suffix}`, projectId, me.id, JSON.stringify({ message: "Create a todo page" })]
  );
  const job = await waitJob(`job_dead_${suffix}`, { timeoutMs: 20000 });
  assert.equal(job.status, "FAILED");
  assert.match(job.error || "", /lease/i);
});

test("build job with disallowed command fails fast (no shell from config)", async () => {
  const cfg = await req(`/api/projects/${projectId}/file?path=${encodeURIComponent("config.jsonc")}`, { cookie: cookieA });
  assert.equal(cfg.status, 200);
  const evil = cfg.data.content.replace("npm run build", "rm -rf /");
  const put = await req(`/api/projects/${projectId}/file?path=${encodeURIComponent("config.jsonc")}`, {
    method: "PUT", cookie: cookieA, body: { content: evil },
  });
  assert.equal(put.status, 200);
  const exec = await req(`/api/projects/${projectId}/exec`, {
    method: "POST", cookie: cookieA, body: { kind: "build" },
  });
  assert.equal(exec.status, 202, JSON.stringify(exec.data));
  const job = await waitJob(exec.data.jobId, { timeoutMs: 20000 });
  assert.equal(job.status, "FAILED");
  assert.match(job.error || "", /allowlist/i);
});

test("cross-user isolation: B cannot read, cancel, approve, or stream A's jobs", async () => {
  const chat = await req(`/api/projects/${projectId}/agent/chat`, {
    method: "POST", cookie: cookieA, body: { message: "Create a login page" },
  });
  assert.equal(chat.status, 202);
  const jobId = chat.data.jobId;
  const got = await req(`/api/projects/${projectId}/jobs/${jobId}`, { cookie: cookieB });
  assert.ok([403, 404].includes(got.status), `expected 403/404 got ${got.status}`);
  const cancelled = await req(`/api/projects/${projectId}/jobs/${jobId}/cancel`, {
    method: "POST", cookie: cookieB, body: {},
  });
  assert.ok([403, 404].includes(cancelled.status));
  const approved = await req(`/api/projects/${projectId}/jobs/${jobId}/approve`, {
    method: "POST", cookie: cookieB, body: {},
  });
  assert.ok([403, 404].includes(approved.status));
  const listB = await req(`/api/projects/${projectId}/jobs`, { cookie: cookieB });
  assert.ok([403, 404].includes(listB.status));
  const sse = await fetch(`${BASE}/api/projects/${projectId}/jobs/${jobId}/events`, {
    headers: { Cookie: cookieB },
  });
  assert.ok([403, 404].includes(sse.status), `SSE expected 403/404 got ${sse.status}`);
  // Owner's job still completes normally afterwards.
  const job = await waitJob(jobId);
  assert.equal(job.status, "COMPLETED");
});

test("concurrent agent jobs on one project each complete exactly once", async () => {
  const chats = [];
  for (let i = 0; i < 4; i++) {
    const c = await req(`/api/projects/${projectId}/agent/chat`, {
      method: "POST", cookie: cookieA, body: { message: `Create a todo page ${i}` },
    });
    assert.equal(c.status, 202);
    chats.push(c.data.jobId);
  }
  for (const jobId of chats) {
    const job = await waitJob(jobId, { timeoutMs: 40000 });
    assert.equal(job.status, "COMPLETED", JSON.stringify(job));
    assert.equal(job.attempts, 1, `job ${jobId} attempts should be 1, got ${job.attempts}`);
    assert.ok(job.result?.proposedFiles?.length >= 1);
  }
});
