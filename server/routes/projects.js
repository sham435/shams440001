import { Router } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { query } from "../db.js";
import {
  getTree, readProjectFile, writeProjectFile, createNode, moveNode, deleteNode,
} from "../services/projectFs.js";
import { generateProject, slugify } from "../services/template.js";
import { startExec, stopExec, getExecStatus, publicRun } from "../services/exec.js";
import {
  addEvent, cancelJob, enqueueJob, getJobRow, isTerminal,
  listJobEvents, listProjectJobs, publicJob,
} from "../services/jobs.js";
import { normalizeDomain } from "../services/domains.js";
import { requireAuth } from "../services/auth.js";

function err(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}
function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
function pub(p) {
  if (!p) return null;
  return {
    id: p.id, name: p.name, slug: p.slug, description: p.description,
    customDomain: p.custom_domain || null,
    status: p.status, rootPath: p.root_path,
    createdAt: p.created_at, updatedAt: p.updated_at, lastOpenedAt: p.last_opened_at,
  };
}

/**
 * F-01: identity comes only from requireAuth (verified JWT + live session).
 * The former X-User-Id trust path is removed — client-supplied identity
 * headers are ignored everywhere.
 */

async function requireProject(req, res, next) {
  try {
    const id = req.params.id;
    const r = await query(`SELECT * FROM shams44_projects WHERE id=$1`, [id]);
    const project = r.rows[0];
    if (!project) return next(err(404, "NOT_FOUND", "Project not found"));
    if (project.owner_id !== req.userId) return next(err(403, "FORBIDDEN", "Project belongs to another user"));
    req.project = project;
    next();
  } catch (e) { next(e); }
}

export function createProjectsRouter(builderRoot) {
  const router = Router();
  router.use(requireAuth);

  router.get("/projects", async (req, res, next) => {
    try {
      const q = String(req.query.q || "");
      const rows = q
        ? (await query(
            `SELECT * FROM shams44_projects WHERE owner_id=$1 AND (name ILIKE $2 OR description ILIKE $2)
             ORDER BY updated_at DESC LIMIT 100`, [req.userId, `%${q}%`])).rows
        : (await query(
            `SELECT * FROM shams44_projects WHERE owner_id=$1 ORDER BY updated_at DESC LIMIT 100`,
            [req.userId])).rows;
      res.json({ projects: rows.map(pub) });
    } catch (e) { next(e); }
  });

  router.post("/projects", async (req, res, next) => {
    try {
      const name = String(req.body?.name || "").trim();
      const description = String(req.body?.description || "").trim();
      const idea = String(req.body?.idea || description || "").trim();
      if (!name) throw err(400, "VALIDATION_ERROR", "name is required");
      if (name.length > 120) throw err(400, "VALIDATION_ERROR", "name too long");
      const id = uid("prj");
      let slug = slugify(name);
      const dupe = await query(
        `SELECT id FROM shams44_projects WHERE owner_id=$1 AND slug=$2`, [req.userId, slug]
      );
      if (dupe.rows[0]) slug = `${slug}_${id.slice(-4)}`;
      const rootPath = `projects/${id}/shams44`;
      const inserted = await query(
        `INSERT INTO shams44_projects (id, owner_id, name, slug, description, root_path)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [id, req.userId, name, slug, description, rootPath]
      );
      const project = inserted.rows[0];
      await generateProject(builderRoot, project);
      if (idea) {
        // Seed agent history with creation idea (user message only; no auto-edit yet)
        const sid = uid("ses");
        await query(
          `INSERT INTO shams44_agent_sessions (id, project_id, title, provider) VALUES ($1,$2,$3,'mock')`,
          [sid, id, "Creation"]
        );
        await query(
          `INSERT INTO shams44_agent_messages (id, session_id, project_id, role, content) VALUES ($1,$2,$3,'user',$4)`,
          [uid("msg"), sid, id, idea]
        );
      }
      res.status(201).json({ project: pub(project) });
    } catch (e) { next(e); }
  });

  router.get("/projects/:id", requireProject, async (req, res, next) => {
    try {
      await query(`UPDATE shams44_projects SET last_opened_at=NOW() WHERE id=$1`, [req.project.id]);
      res.json({ project: pub(req.project) });
    } catch (e) { next(e); }
  });

  router.patch("/projects/:id", requireProject, async (req, res, next) => {
    try {
      const name = req.body?.name !== undefined ? String(req.body.name).trim() : undefined;
      const description = req.body?.description !== undefined ? String(req.body.description) : undefined;
      if (name !== undefined && !name) throw err(400, "VALIDATION_ERROR", "name cannot be empty");
      const r = await query(
        `UPDATE shams44_projects
         SET name = COALESCE($2, name), description = COALESCE($3, description), updated_at=NOW()
         WHERE id=$1 RETURNING *`,
        [req.project.id, name ?? null, description ?? null]
      );
      res.json({ project: pub(r.rows[0]) });
    } catch (e) { next(e); }
  });

  // F-03 custom domain: set (string) or clear (null/""). Owner-only; unique globally.
  router.patch("/projects/:id/domain", requireProject, async (req, res, next) => {
    try {
      const raw = req.body?.domain;
      let domain = null;
      if (raw !== null && raw !== undefined && String(raw).trim() !== "") {
        domain = normalizeDomain(String(raw));
        const clash = await query(
          `SELECT id FROM shams44_projects WHERE custom_domain=$1 AND id<>$2`,
          [domain, req.project.id]
        );
        if (clash.rows[0]) throw err(409, "CONFLICT", `Domain already in use: ${domain}`);
      }
      let updated;
      try {
        updated = await query(
          `UPDATE shams44_projects SET custom_domain=$2, updated_at=NOW() WHERE id=$1 RETURNING *`,
          [req.project.id, domain]
        );
      } catch (e) {
        if (e.code === "23505") throw err(409, "CONFLICT", `Domain already in use: ${domain}`);
        throw e;
      }
      res.json({ project: pub(updated.rows[0]) });
    } catch (e) { next(e); }
  });

  router.delete("/projects/:id", requireProject, async (req, res, next) => {
    try {
      const rootAbs = path.join(builderRoot, req.project.root_path);
      await query(`DELETE FROM shams44_projects WHERE id=$1`, [req.project.id]);
      await fs.rm(rootAbs, { recursive: true, force: true }).catch(() => {});
      // Remove empty parent projects/<id> dir
      await fs.rm(path.dirname(rootAbs), { recursive: true, force: true }).catch(() => {});
      res.json({ deleted: true, id: req.project.id });
    } catch (e) { next(e); }
  });

  router.post("/projects/:id/duplicate", requireProject, async (req, res, next) => {
    try {
      const src = req.project;
      const id = uid("prj");
      const slug = `${src.slug}_copy_${id.slice(-4)}`;
      const rootPath = `projects/${id}/shams44`;
      const inserted = await query(
        `INSERT INTO shams44_projects (id, owner_id, name, slug, description, root_path)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [id, req.userId, `${src.name} (copy)`, slug, src.description, rootPath]
      );
      const dest = path.join(builderRoot, rootPath);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.cp(path.join(builderRoot, src.root_path), dest, {
        recursive: true,
        filter: (s) => !s.includes(`${path.sep}node_modules`) && !s.includes(`${path.sep}dist`),
      });
      res.status(201).json({ project: pub(inserted.rows[0]) });
    } catch (e) { next(e); }
  });

  // --- Files ---
  router.get("/projects/:id/tree", requireProject, async (req, res, next) => {
    try { res.json({ tree: await getTree(builderRoot, req.project) }); }
    catch (e) { next(e); }
  });

  router.get("/projects/:id/file", requireProject, async (req, res, next) => {
    try { res.json(await readProjectFile(builderRoot, req.project, String(req.query.path || ""))); }
    catch (e) { next(e); }
  });

  router.put("/projects/:id/file", requireProject, async (req, res, next) => {
    try {
      const p = String(req.query.path || req.body?.path || "");
      const content = req.body?.content;
      res.json(await writeProjectFile(builderRoot, req.project, p, content, "save"));
    } catch (e) { next(e); }
  });

  router.post("/projects/:id/nodes", requireProject, async (req, res, next) => {
    try {
      res.status(201).json(await createNode(builderRoot, req.project, String(req.body?.type || "file"), String(req.body?.path || "")));
    } catch (e) { next(e); }
  });

  router.patch("/projects/:id/nodes", requireProject, async (req, res, next) => {
    try { res.json(await moveNode(builderRoot, req.project, String(req.body?.from || ""), String(req.body?.to || ""))); }
    catch (e) { next(e); }
  });

  router.delete("/projects/:id/nodes", requireProject, async (req, res, next) => {
    try { res.json(await deleteNode(builderRoot, req.project, String(req.query.path || ""))); }
    catch (e) { next(e); }
  });

  // --- Versions ---
  router.get("/projects/:id/versions", requireProject, async (req, res, next) => {
    try {
      const p = String(req.query.path || "");
      const r = p
        ? await query(`SELECT id, path, reason, created_at, length(content) AS size FROM shams44_file_versions WHERE project_id=$1 AND path=$2 ORDER BY created_at DESC LIMIT 50`, [req.project.id, p])
        : await query(`SELECT id, path, reason, created_at, length(content) AS size FROM shams44_file_versions WHERE project_id=$1 ORDER BY created_at DESC LIMIT 100`, [req.project.id]);
      res.json({ versions: r.rows });
    } catch (e) { next(e); }
  });

  router.post("/projects/:id/versions/restore", requireProject, async (req, res, next) => {
    try {
      const versionId = String(req.body?.versionId || "");
      const r = await query(`SELECT * FROM shams44_file_versions WHERE id=$1 AND project_id=$2`, [versionId, req.project.id]);
      const v = r.rows[0];
      if (!v) throw err(404, "NOT_FOUND", "Version not found");
      const out = await writeProjectFile(builderRoot, req.project, v.path, v.content, "restore");
      res.json({ restored: out, versionId });
    } catch (e) { next(e); }
  });

  // --- Agent (F-02: async jobs with review-before-apply) ---
  async function ensureAgentMessage(project, role, content, plan = null, actions = null) {
    let sidRow = await query(
      `SELECT id FROM shams44_agent_sessions WHERE project_id=$1 ORDER BY updated_at DESC LIMIT 1`,
      [project.id]
    );
    let sid = sidRow.rows[0]?.id;
    if (!sid) {
      sid = uid("ses");
      await query(
        `INSERT INTO shams44_agent_sessions (id, project_id, title, provider) VALUES ($1,$2,'Agent session','mock')`,
        [sid, project.id]
      );
    }
    await query(
      `INSERT INTO shams44_agent_messages (id, session_id, project_id, role, content, plan, actions)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [uid("msg"), sid, project.id, role, content, plan ? JSON.stringify(plan) : null, actions ? JSON.stringify(actions) : null]
    );
    await query(`UPDATE shams44_agent_sessions SET updated_at=NOW() WHERE id=$1`, [sid]);
    return sid;
  }

  router.post("/projects/:id/agent/chat", requireProject, async (req, res, next) => {
    try {
      const message = String(req.body?.message || "").trim();
      if (!message) throw err(400, "VALIDATION_ERROR", "message is required");
      if (message.length > 8000) throw err(400, "VALIDATION_ERROR", "message too long");
      const job = await enqueueJob({
        projectId: req.project.id, ownerId: req.userId, kind: "agent",
        payload: { message, provider: req.body?.provider || null },
      });
      await ensureAgentMessage(req.project, "user", message);
      res.status(202).json({ jobId: job.id, status: job.status, kind: job.kind });
    } catch (e) { next(e); }
  });

  // --- Jobs (F-02) ---
  async function requireJob(req, res, next) {
    try {
      const job = await getJobRow(req.params.jobId);
      if (!job || job.project_id !== req.project.id) return next(err(404, "NOT_FOUND", "Job not found"));
      if (job.owner_id !== req.userId) return next(err(403, "FORBIDDEN", "Job belongs to another user"));
      req.job = job;
      next();
    } catch (e) { next(e); }
  }

  router.get("/projects/:id/jobs", requireProject, async (req, res, next) => {
    try { res.json({ jobs: (await listProjectJobs(req.project.id)).map(publicJob) }); }
    catch (e) { next(e); }
  });

  router.get("/projects/:id/jobs/:jobId", requireProject, requireJob, async (req, res, next) => {
    try {
      const events = await listJobEvents(req.job.id, 0, 200);
      res.json({
        job: publicJob(req.job),
        events: events.map((e) => ({ id: Number(e.id), type: e.type, message: e.message, data: e.data, createdAt: e.created_at })),
      });
    } catch (e) { next(e); }
  });

  router.post("/projects/:id/jobs/:jobId/cancel", requireProject, requireJob, async (req, res, next) => {
    try {
      const job = await cancelJob(req.job.id);
      res.json({ job: publicJob(job) });
    } catch (e) { next(e); }
  });

  router.post("/projects/:id/jobs/:jobId/approve", requireProject, requireJob, async (req, res, next) => {
    try {
      const job = req.job;
      if (job.kind !== "agent") throw err(400, "VALIDATION_ERROR", "Only agent jobs can be approved");
      if (job.status !== "COMPLETED" || job.result?.reviewState !== "awaiting_review") {
        throw err(409, "CONFLICT", "Job is not awaiting review approval");
      }
      const applied = [];
      for (const f of job.result.proposedFiles || []) {
        const r = await writeProjectFile(builderRoot, req.project, f.path, f.after, "agent");
        applied.push({ path: r.path, bytes: r.size });
      }
      const result = { ...job.result, reviewState: "applied", appliedAt: new Date().toISOString(), appliedFiles: applied };
      await query(`UPDATE shams44_jobs SET result=$2 WHERE id=$1`, [job.id, JSON.stringify(result)]);
      await addEvent(job.id, req.project.id, "status", `Changes approved and applied (${applied.length} file(s))`, { status: "COMPLETED", reviewState: "applied" });
      await ensureAgentMessage(
        req.project, "assistant",
        `Applied approved changes: ${applied.map((a) => a.path).join(", ") || "(none)"}`,
        { intent: job.result.intent }, applied
      );
      res.json({ applied, job: publicJob({ ...job, result }) });
    } catch (e) { next(e); }
  });

  router.post("/projects/:id/jobs/:jobId/reject", requireProject, requireJob, async (req, res, next) => {
    try {
      const job = req.job;
      if (job.kind !== "agent") throw err(400, "VALIDATION_ERROR", "Only agent jobs can be rejected");
      if (job.status !== "COMPLETED" || job.result?.reviewState !== "awaiting_review") {
        throw err(409, "CONFLICT", "Job is not awaiting review");
      }
      const result = { ...job.result, reviewState: "rejected", rejectedAt: new Date().toISOString() };
      await query(`UPDATE shams44_jobs SET result=$2 WHERE id=$1`, [job.id, JSON.stringify(result)]);
      await addEvent(job.id, req.project.id, "status", "Proposed changes rejected by user", { status: "COMPLETED", reviewState: "rejected" });
      await ensureAgentMessage(req.project, "assistant", "Proposed changes were rejected; no files were modified.", { intent: job.result.intent }, []);
      res.json({ rejected: true, job: publicJob({ ...job, result }) });
    } catch (e) { next(e); }
  });

  // SSE stream of job status + progress events (auth via cookie/Bearer).
  router.get("/projects/:id/jobs/:jobId/events", requireProject, requireJob, async (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    let lastEventId = 0;
    let lastStatus = null;
    let closed = false;
    const tick = async () => {
      if (closed) return;
      try {
        const job = await getJobRow(req.job.id);
        if (!job) { send("job", { id: req.job.id, status: "FAILED", error: "Job disappeared" }); finish(); return; }
        const events = await listJobEvents(job.id, lastEventId, 200);
        for (const e of events) {
          lastEventId = Number(e.id);
          send("event", { id: lastEventId, type: e.type, message: e.message, data: e.data, createdAt: e.created_at });
        }
        if (job.status !== lastStatus || events.length) {
          lastStatus = job.status;
          send("job", publicJob(job));
        }
        if (isTerminal(job.status) && !events.length) finish();
      } catch { /* keep stream alive; client socket close cleans up */ }
    };
    const interval = setInterval(tick, 400);
    const heartbeat = setInterval(() => { if (!closed) res.write(": ping\n\n"); }, 15000);
    const finish = () => {
      if (closed) return;
      closed = true;
      clearInterval(interval);
      clearInterval(heartbeat);
      res.end();
    };
    req.on("close", finish);
    tick();
  });

  router.get("/projects/:id/agent/sessions", requireProject, async (req, res, next) => {
    try {
      const r = await query(`SELECT * FROM shams44_agent_sessions WHERE project_id=$1 ORDER BY updated_at DESC`, [req.project.id]);
      res.json({ sessions: r.rows });
    } catch (e) { next(e); }
  });

  router.get("/projects/:id/agent/sessions/:sid/messages", requireProject, async (req, res, next) => {
    try {
      const r = await query(
        `SELECT * FROM shams44_agent_messages WHERE session_id=$1 AND project_id=$2 ORDER BY created_at ASC LIMIT 200`,
        [req.params.sid, req.project.id]
      );
      res.json({ messages: r.rows });
    } catch (e) { next(e); }
  });

  // --- Exec (F-02: install/build are worker jobs; dev stays supervised in API) ---
  router.post("/projects/:id/exec", requireProject, async (req, res, next) => {
    try {
      const kind = String(req.body?.kind || "");
      if (kind === "dev") {
        const result = await startExec(builderRoot, req.project, "dev");
        return res.json({ ...result, supervised: true });
      }
      if (kind !== "install" && kind !== "build") {
        throw err(400, "VALIDATION_ERROR", "kind must be install, build, or dev");
      }
      const job = await enqueueJob({
        projectId: req.project.id, ownerId: req.userId, kind: "build",
        payload: { kind },
      });
      res.status(202).json({ jobId: job.id, status: job.status, kind: "build", execKind: kind });
    } catch (e) { next(e); }
  });

  router.post("/projects/:id/exec/stop", requireProject, async (req, res, next) => {
    try {
      const kind = String(req.body?.kind || "dev");
      if (kind === "dev") return res.json(await stopExec(req.project.id, "dev"));
      // Cancel the latest active build job of this exec kind.
      const r = await query(
        `SELECT id FROM shams44_jobs WHERE project_id=$1 AND kind='build'
           AND status IN ('QUEUED','RUNNING') AND payload->>'kind'=$2
         ORDER BY created_at DESC LIMIT 1`,
        [req.project.id, kind]
      );
      const jobId = r.rows[0]?.id;
      if (!jobId) return res.json({ stopped: false });
      const job = await cancelJob(jobId);
      res.json({ stopped: true, job: publicJob(job) });
    } catch (e) { next(e); }
  });

  router.get("/projects/:id/exec/status", requireProject, async (req, res, next) => {
    try {
      const base = await getExecStatus(req.project.id);
      const jobs = await listProjectJobs(req.project.id, 10);
      res.json({ ...base, recentJobs: jobs.map(publicJob) });
    } catch (e) { next(e); }
  });

  router.get("/projects/:id/builds", requireProject, async (req, res, next) => {
    try {
      const r = await query(`SELECT * FROM shams44_build_runs WHERE project_id=$1 ORDER BY started_at DESC LIMIT 20`, [req.project.id]);
      res.json({ builds: r.rows.map(publicRun) });
    } catch (e) { next(e); }
  });

  return router;
}
