import { spawn, execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { query } from "../db.js";
import { isAllowedCommand, readProjectConfig } from "./exec.js";
import { projectRootAbs } from "./projectFs.js";

const execFileP = promisify(execFile);
const KIND_TO_KEY = { install: "installCommand", build: "buildCommand" };
const TIMEOUTS = { install: 10 * 60 * 1000, build: 5 * 60 * 1000 };

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
export function buildImage() {
  return process.env.BUILD_IMAGE || "node:22-alpine";
}
export function isolationMode() {
  return String(process.env.BUILD_ISOLATION || "auto").toLowerCase(); // auto|container|host
}

let dockerCheck = null;
export async function dockerAvailable() {
  if (!dockerCheck) {
    dockerCheck = (async () => {
      try {
        await execFileP("docker", ["version", "--format", "{{.Server.Version}}"], { timeout: 10000 });
        return true;
      } catch { return false; }
    })();
  }
  return dockerCheck;
}

/** Pure arg construction (unit-tested). No shell: docker CLI argv only. */
export function buildDockerArgs({ projectAbs, kind, commandArgs, runId, hostUid, hostGid }) {
  const image = buildImage();
  const network = kind === "install"
    ? (process.env.BUILD_NETWORK_INSTALL || "bridge")
    : (process.env.BUILD_NETWORK_BUILD || "none");
  const memory = process.env.BUILD_MEMORY || "1g";
  const cpus = process.env.BUILD_CPUS || "1";
  const name = `shams44-${runId}`;
  const args = [
    "run", "--rm",
    "--name", name,
    "-v", `${projectAbs}:/work`,
    "-w", "/work",
    "--memory", memory,
    "--cpus", cpus,
    "--pids-limit", "128",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--network", network,
    "-e", "NODE_ENV=production",
    "-e", "CI=1",
    "-e", "HOME=/tmp",
    "-e", "NPM_CONFIG_CACHE=/tmp/.npm-cache",
  ];
  if (hostUid !== undefined && hostUid !== null) args.push("--user", `${hostUid}:${hostGid ?? hostUid}`);
  args.push(image, ...commandArgs);
  return { args, name, image, network };
}

/**
 * Run an allowlisted install/build command inside a disposable container.
 * Same result contract as exec.executeRun. Network: install=bridge (npm
 * registry), build=none by default. Project dir is the only bind mount;
 * host env/secrets are never passed (only NODE_ENV/CI).
 */
export async function executeRunContainer(builderRoot, project, kind, { onLog = null, signal = null } = {}) {
  if (kind !== "install" && kind !== "build") {
    throw Object.assign(new Error("container runner only supports install/build"), { status: 400, code: "VALIDATION_ERROR", retryable: false });
  }
  const key = KIND_TO_KEY[kind];
  const config = await readProjectConfig(builderRoot, project);
  const command = String(config?.site?.[key] || "").trim();
  if (!command || !isAllowedCommand(command)) {
    throw Object.assign(new Error(`Command not allowlisted: ${command || "(missing)"}`), { status: 400, code: "VALIDATION_ERROR", retryable: false });
  }
  const projectAbs = projectRootAbs(builderRoot, project);
  const commandArgs = command.split(/\s+/);
  const runId = uid("run");
  const resultCommand = `docker run ${buildImage()} ${command}`;
  const { args, name } = buildDockerArgs({
    projectAbs, kind, commandArgs, runId,
    hostUid: typeof process.getuid === "function" ? process.getuid() : undefined,
    hostGid: typeof process.getgid === "function" ? process.getgid() : undefined,
  });
  await query(
    `INSERT INTO shams44_build_runs (id, project_id, kind, command, status) VALUES ($1,$2,$3,$4,'running')`,
    [runId, project.id, kind, resultCommand]
  );
  await query(`UPDATE shams44_projects SET status='building', updated_at=NOW() WHERE id=$1`, [project.id]);

  const timeoutMs = Number(process.env.BUILD_TIMEOUT_MS || TIMEOUTS[kind] || 0);
  return await new Promise((resolve) => {
    const child = spawn("docker", args, { shell: false });
    let tail = "";
    const append = (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-200_000);
      if (onLog) { try { onLog(s); } catch { /* ignore */ } }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    let timer = null;
    let timedOut = false;
    const killContainer = () => {
      execFile("docker", ["kill", name], () => {});
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
    };
    if (timeoutMs > 0) {
      timer = setTimeout(() => { timedOut = true; killContainer(); }, timeoutMs);
    }
    let abortHandler = null;
    if (signal) {
      abortHandler = () => killContainer();
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }
    const finish = async (code) => {
      if (timer) clearTimeout(timer);
      if (signal && abortHandler) signal.removeEventListener?.("abort", abortHandler);
      const status = code === 0 && !timedOut ? "succeeded" : "failed";
      const exitCode = timedOut ? -1 : code;
      await query(
        `UPDATE shams44_build_runs SET status=$2, exit_code=$3, log=$4, finished_at=NOW() WHERE id=$1`,
        [runId, status, exitCode, tail]
      ).catch(() => {});
      await query(`UPDATE shams44_projects SET status=$2, updated_at=NOW() WHERE id=$1`, [
        project.id, status === "succeeded" ? (kind === "build" ? "built" : "draft") : "failed",
      ]).catch(() => {});
      resolve({ runId, status, exitCode, log: tail, command: resultCommand, container: name, timedOut });
    };
    child.on("error", async (err) => {
      tail += `\n[spawn error] ${err.message}`;
      await finish(-1);
    });
    child.on("close", (code) => { finish(code); });
  });
}
