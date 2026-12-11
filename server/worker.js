import path from "node:path";
import { fileURLToPath } from "node:url";
import { initDb, pool, query } from "./db.js";
import {
  addEvent, claimNextJob, completeJob, failJob, heartbeatJob,
  markCancelled, recoverStaleJobs,
} from "./services/jobs.js";
import { planAgent } from "./services/agent.js";
import { executeRun } from "./services/exec.js";
import { buildImage, dockerAvailable, executeRunContainer, isolationMode } from "./services/containerExec.js";
import { readProjectFile } from "./services/projectFs.js";
import { lineDiff } from "./services/diff.js";
import { assertAuthConfig } from "./services/auth.js";

const builderRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORKER_ID = process.env.WORKER_ID || `worker_${process.pid}`;
const CONCURRENCY = Math.max(1, Number(process.env.WORKER_CONCURRENCY || 2));
const POLL_MS = Number(process.env.WORKER_POLL_MS || 500);
const LEASE_SEC = Number(process.env.JOB_LEASE_SEC || 30);
const AGENT_TIMEOUT_MS = Number(process.env.AGENT_JOB_TIMEOUT_MS || 5 * 60 * 1000);

let stopping = false;
const active = new Set();

function cancelledError() {
  return Object.assign(new Error("Job cancelled"), { cancelled: true });
}
function nonRetryable(message) {
  return Object.assign(new Error(message), { retryable: false });
}

async function loadProject(job) {
  const r = await query(`SELECT * FROM shams44_projects WHERE id=$1`, [job.project_id]);
  const project = r.rows[0];
  if (!project) throw nonRetryable(`Project not found: ${job.project_id}`);
  if (project.owner_id !== job.owner_id) throw nonRetryable("Job owner does not match project owner");
  return project;
}

async function handleAgent(job, { signal, checkCancel }) {
  const project = await loadProject(job);
  const message = String(job.payload?.message || "").trim();
  if (!message) throw nonRetryable("Agent job payload missing message");
  checkCancel();
  await addEvent(job.id, job.project_id, "progress", "Inspecting project files…");
  const { provider, ctx, plan } = await planAgent(builderRoot, project, message, job.payload?.provider);
  checkCancel();

  // Build before/after diffs WITHOUT writing (review-before-apply).
  const proposedFiles = [];
  for (const f of plan.files) {
    let before = null;
    try { before = (await readProjectFile(builderRoot, project, f.path)).content; }
    catch { before = null; }
    const { diff, added, removed } = lineDiff(before ?? "", f.content);
    proposedFiles.push({ path: f.path, before, after: f.content, diff, added, removed, isNew: before === null });
  }
  checkCancel();
  const reply = plan.reply || `${plan.summary} Review the proposed changes, then Approve to apply or Reject to discard.`;
  return {
    provider,
    reply,
    intent: plan.intent,
    summary: plan.summary,
    inspectedFiles: ctx.flatPaths.length,
    proposedFiles,
    reviewState: "awaiting_review",
  };
}

async function handleBuild(job, { signal, checkCancel, onProgress }) {
  const project = await loadProject(job);
  const kind = String(job.payload?.kind || "");
  if (kind !== "install" && kind !== "build") throw nonRetryable(`Invalid build kind: ${kind || "(missing)"}`);
  checkCancel();
  let buffer = "";
  let lastFlush = 0;
  const flush = async (force = false) => {
    const now = Date.now();
    if (!buffer || (!force && now - lastFlush < 1000)) return;
    lastFlush = now;
    const chunk = buffer;
    buffer = "";
    await addEvent(job.id, job.project_id, "log", chunk.slice(0, 4000), null);
  };
  // F-03 isolation: container when available (or required), else host fallback.
  const mode = isolationMode();
  let useContainer = false;
  if (mode === "container") {
    if (!(await dockerAvailable())) throw nonRetryable("Docker unavailable but BUILD_ISOLATION=container");
    useContainer = true;
  } else if (mode === "auto") {
    useContainer = await dockerAvailable();
  }
  const runner = useContainer ? executeRunContainer : executeRun;
  await addEvent(job.id, job.project_id, "progress",
    useContainer ? `Running ${kind} in container (${buildImage()})…` : `Running ${kind} on host (isolation=${mode})…`);
  const result = await runner(builderRoot, project, kind, {
    signal,
    onLog: (s) => { buffer += s; if (buffer.length > 2000) { flush(true).catch(() => {}); } },
  });
  await flush(true).catch(() => {});
  if (signal?.aborted) throw cancelledError();
  checkCancel();
  return {
    runId: result.runId,
    kind,
    command: result.command,
    exitCode: result.exitCode,
    status: result.status,
    logTail: (result.log || "").slice(-4000),
    isolated: useContainer,
    image: useContainer ? buildImage() : null,
    container: result.container || null,
  };
}

async function executeJob(job) {
  const controller = new AbortController();
  let timedOut = false;
  const buildTimeoutMs = job.payload?.kind === "install"
    ? Number(process.env.INSTALL_JOB_TIMEOUT_MS || 10 * 60 * 1000)
    : Number(process.env.BUILD_JOB_TIMEOUT_MS || 5 * 60 * 1000);
  const timeoutMs = job.kind === "agent" ? AGENT_TIMEOUT_MS : buildTimeoutMs;
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : null;

  const checkCancel = () => { if (controller.signal.aborted) throw cancelledError(); };
  const heartbeatTimer = setInterval(async () => {
    try {
      const row = await heartbeatJob(job.id, WORKER_ID, LEASE_SEC);
      if (row?.cancel_requested_at && !controller.signal.aborted) controller.abort();
    } catch { /* transient DB errors; lease recovery handles real loss */ }
  }, Math.max(1000, (LEASE_SEC * 1000) / 3));
  heartbeatTimer.unref?.();

  try {
    let result;
    if (job.kind === "agent") result = await handleAgent(job, { signal: controller.signal, checkCancel });
    else if (job.kind === "build") result = await handleBuild(job, { signal: controller.signal, checkCancel });
    else throw nonRetryable(`Unknown job kind: ${job.kind}`);

    if (controller.signal.aborted && timedOut) {
      await failJob(job.id, WORKER_ID, `Job timed out after ${timeoutMs}ms`, { retryable: true });
      return;
    }
    if (controller.signal.aborted) {
      await markCancelled(job.id, WORKER_ID);
      return;
    }
    // Build jobs: non-zero exit is a (non-retryable) job failure with logs kept.
    if (job.kind === "build" && result.status !== "succeeded") {
      await failJob(job.id, WORKER_ID, `Build failed (exit ${result.exitCode})`, { retryable: false });
      // Preserve log tail on the failed job result for the UI.
      await query(
        `UPDATE shams44_jobs SET result=$2 WHERE id=$1 AND status='FAILED'`,
        [job.id, JSON.stringify({ ...result, buildFailed: true })]
      ).catch(() => {});
      return;
    }
    await completeJob(job.id, WORKER_ID, result);
  } catch (e) {
    if (e.cancelled || controller.signal.aborted) {
      await markCancelled(job.id, WORKER_ID).catch(() => {});
      return;
    }
    const retryable = e.retryable !== false && (e.status >= 500 || e.code === "EXECUTION_FAILED" || e.status === undefined);
    await failJob(job.id, WORKER_ID, e.message || "Job failed", { retryable }).catch(() => {});
  } finally {
    clearInterval(heartbeatTimer);
    if (timer) clearTimeout(timer);
  }
}

async function loop() {
  console.log(`[shams44-worker] ${WORKER_ID} started (concurrency=${CONCURRENCY}, poll=${POLL_MS}ms, lease=${LEASE_SEC}s)`);
  while (!stopping) {
    try {
      const recovered = await recoverStaleJobs();
      if (recovered) console.log(`[shams44-worker] recovered ${recovered} stale job(s)`);
    } catch (e) { console.error("[shams44-worker] recovery sweep failed:", e.message); }

    if (active.size < CONCURRENCY) {
      try {
        const job = await claimNextJob(WORKER_ID, LEASE_SEC);
        if (job) {
          const p = executeJob(job)
            .catch((e) => console.error("[shams44-worker] job error:", e.message))
            .finally(() => active.delete(p));
          active.add(p);
          continue; // try to fill remaining slots immediately
        }
      } catch (e) { console.error("[shams44-worker] claim failed:", e.message); }
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  await Promise.allSettled([...active]);
  console.log("[shams44-worker] stopped cleanly");
}

process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

initDb()
  .then(() => { assertAuthConfig(); return loop(); })
  .then(async () => { await pool.end().catch(() => {}); process.exit(0); })
  .catch(async (e) => {
    console.error("[shams44-worker] startup failed:", e.message);
    await pool.end().catch(() => {});
    process.exit(1);
  });
