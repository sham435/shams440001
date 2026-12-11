import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { query } from "../db.js";
import { parseJsonc } from "./jsonc.js";
import { projectRootAbs } from "./projectFs.js";

const KIND_TO_KEY = { install: "installCommand", build: "buildCommand", dev: "serveCommand" };
const TIMEOUTS = { install: 10 * 60 * 1000, build: 5 * 60 * 1000, dev: 0 };
const ALLOWED = [
  /^npm\s+install(\s|$)/,
  /^npm\s+run\s+(build|dev|preview|start)(\s|$)/,
  /^npm\s+ci(\s|$)/,
];

export function isAllowedCommand(cmd) {
  return ALLOWED.some((re) => re.test(cmd.trim()));
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const running = new Map(); // projectId+kind -> {child, runId, timer}

export async function readProjectConfig(builderRoot, project) {
  const rootAbs = projectRootAbs(builderRoot, project);
  const text = await fs.readFile(path.join(rootAbs, "config.jsonc"), "utf8");
  return parseJsonc(text);
}

export async function startExec(builderRoot, project, kind) {
  const key = KIND_TO_KEY[kind];
  if (!key) throw Object.assign(new Error("kind must be install, build, or dev"), { status: 400, code: "VALIDATION_ERROR" });
  const config = await readProjectConfig(builderRoot, project);
  const command = String(config?.site?.[key] || "").trim();
  if (!command || !isAllowedCommand(command)) {
    throw Object.assign(new Error(`Command not allowlisted: ${command || "(missing)"}`), { status: 400, code: "VALIDATION_ERROR" });
  }
  const mapKey = `${project.id}:${kind}`;
  if (running.has(mapKey)) throw Object.assign(new Error("Already running"), { status: 409, code: "CONFLICT" });

  const rootAbs = projectRootAbs(builderRoot, project);
  const [bin, ...args] = command.split(/\s+/);
  const port = kind === "dev" ? 5200 + (Math.abs([...project.id].reduce((a, c) => a + c.charCodeAt(0), 0)) % 400) : null;
  const runId = uid("run");
  await query(
    `INSERT INTO shams44_build_runs (id, project_id, kind, command, status, port) VALUES ($1,$2,$3,$4,'running',$5)`,
    [runId, project.id, kind, command, port]
  );
  await query(`UPDATE shams44_projects SET status=$2, updated_at=NOW() WHERE id=$1`, [
    project.id, kind === "dev" ? "running" : "building",
  ]);

  const env = {
    PATH: process.env.PATH || "",
    HOME: process.env.HOME || "",
    NODE_ENV: kind === "dev" ? "development" : "production",
    ...(port ? { PORT: String(port), HOST: "127.0.0.1" } : {}),
  };
  const child = spawn(bin, args, { cwd: rootAbs, shell: false, env });
  let tail = "";
  const append = (d) => { tail = (tail + d.toString()).slice(-200_000); };
  child.stdout.on("data", append);
  child.stderr.on("data", append);

  const timeoutMs = Number(process.env.BUILD_TIMEOUT_MS || TIMEOUTS[kind] || 0);
  let timer = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, timeoutMs);
  }

  const done = new Promise((resolve) => {
    child.on("error", async (err) => {
      if (timer) clearTimeout(timer);
      running.delete(mapKey);
      tail += `\n[spawn error] ${err.message}`;
      await query(
        `UPDATE shams44_build_runs SET status='failed', exit_code=-1, log=$2, finished_at=NOW() WHERE id=$1`,
        [runId, tail]
      ).catch(() => {});
      await query(`UPDATE shams44_projects SET status='failed', updated_at=NOW() WHERE id=$1`, [project.id]).catch(() => {});
      resolve({ runId, status: "failed", exitCode: -1, log: tail, port });
    });
    child.on("close", async (code) => {
      if (timer) clearTimeout(timer);
      running.delete(mapKey);
      const status = code === 0 ? "succeeded" : "failed";
      await query(
        `UPDATE shams44_build_runs SET status=$2, exit_code=$3, log=$4, finished_at=NOW() WHERE id=$1`,
        [runId, status, code ?? -1, tail]
      ).catch(() => {});
      await query(`UPDATE shams44_projects SET status=$2, updated_at=NOW() WHERE id=$1`, [
        project.id, code === 0 ? (kind === "build" ? "built" : "draft") : "failed",
      ]).catch(() => {});
      resolve({ runId, status, exitCode: code, log: tail, port });
    });
  });

  running.set(mapKey, { child, runId, timer, done });
  // For dev, resolve early with running status + port; caller polls status.
  if (kind === "dev") {
    return { runId, status: "running", command, port, log: tail };
  }
  const result = await done;
  return { ...result, command };
}

export async function stopExec(projectId, kind) {
  const mapKey = `${projectId}:${kind}`;
  const entry = running.get(mapKey);
  if (!entry) return { stopped: false };
  try { entry.child.kill("SIGTERM"); } catch {}
  await query(
    `UPDATE shams44_build_runs SET status='stopped', finished_at=NOW() WHERE id=$1`,
    [entry.runId]
  ).catch(() => {});
  running.delete(mapKey);
  return { stopped: true, runId: entry.runId };
}

export async function getExecStatus(projectId) {
  const r = await query(
    `SELECT * FROM shams44_build_runs WHERE project_id=$1 ORDER BY started_at DESC LIMIT 5`,
    [projectId]
  );
  const active = [...running.entries()]
    .filter(([k]) => k.startsWith(`${projectId}:`))
    .map(([k]) => k.split(":")[1]);
  return { activeKinds: active, recentRuns: r.rows.map(publicRun) };
}

/**
 * Worker-usable runner for install/build (F-02): same allowlist, spawn,
 * build_runs bookkeeping and project status transitions as startExec, but
 * streams output via onLog and honors an AbortSignal (cancel/timeout).
 * Dev servers stay in the API-process supervised manager (startExec 'dev').
 */
export async function executeRun(builderRoot, project, kind, { onLog = null, signal = null } = {}) {
  if (kind !== "install" && kind !== "build") {
    throw Object.assign(new Error("executeRun only supports install/build"), { status: 400, code: "VALIDATION_ERROR", retryable: false });
  }
  const key = KIND_TO_KEY[kind];
  const config = await readProjectConfig(builderRoot, project);
  const command = String(config?.site?.[key] || "").trim();
  if (!command || !isAllowedCommand(command)) {
    throw Object.assign(new Error(`Command not allowlisted: ${command || "(missing)"}`), { status: 400, code: "VALIDATION_ERROR", retryable: false });
  }
  const rootAbs = projectRootAbs(builderRoot, project);
  const [bin, ...args] = command.split(/\s+/);
  const runId = uid("run");
  await query(
    `INSERT INTO shams44_build_runs (id, project_id, kind, command, status) VALUES ($1,$2,$3,$4,'running')`,
    [runId, project.id, kind, command]
  );
  await query(`UPDATE shams44_projects SET status='building', updated_at=NOW() WHERE id=$1`, [project.id]);
  const env = {
    PATH: process.env.PATH || "",
    HOME: process.env.HOME || "",
    NODE_ENV: "production",
  };
  return await new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: rootAbs, shell: false, env });
    let tail = "";
    const append = (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-200_000);
      if (onLog) { try { onLog(s); } catch { /* ignore */ } }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    let abortHandler = null;
    if (signal) {
      abortHandler = () => { try { child.kill("SIGTERM"); setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 2000).unref?.(); } catch {} };
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }
    const finish = async (code) => {
      if (signal && abortHandler) signal.removeEventListener?.("abort", abortHandler);
      const status = code === 0 ? "succeeded" : "failed";
      await query(
        `UPDATE shams44_build_runs SET status=$2, exit_code=$3, log=$4, finished_at=NOW() WHERE id=$1`,
        [runId, status, code ?? -1, tail]
      ).catch(() => {});
      await query(`UPDATE shams44_projects SET status=$2, updated_at=NOW() WHERE id=$1`, [
        project.id, code === 0 ? (kind === "build" ? "built" : "draft") : "failed",
      ]).catch(() => {});
      resolve({ runId, status, exitCode: code, log: tail, command });
    };
    child.on("error", async (err) => {
      tail += `\n[spawn error] ${err.message}`;
      await finish(-1);
    });
    child.on("close", (code) => { finish(code); });
  });
}

export function publicRun(r) {
  return {
    id: r.id, kind: r.kind, command: r.command, status: r.status,
    exitCode: r.exit_code, port: r.port,
    logTail: (r.log || "").slice(-4000),
    startedAt: r.started_at, finishedAt: r.finished_at,
  };
}
