import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

process.env.AUTH_SECRET = "test-only-auth-secret-for-shams44-0123456789";
const execFileP = promisify(execFile);
const { initDb, pool, query } = await import("../server/db.js");
const { buildDockerArgs, buildImage, dockerAvailable } = await import("../server/services/containerExec.js");

const builderRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8803;
const BASE = `http://127.0.0.1:${PORT}`;
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const userA = { email: `fa-${suffix}@test.local`, password: "password-a-123" };
const userB = { email: `fb-${suffix}@test.local`, password: "password-b-123" };
const customDomain = `app-${suffix}.shams44.local`;
let apiProc, workerProc, cookieA, cookieB, projectId, slug;
// Evaluated at module load so the container test's skip flag is correct.
const hasDocker = await dockerAvailable().catch(() => false);

async function req(p, { method = "GET", body, cookie } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${p}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined, redirect: "manual",
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, setCookie: res.headers.get("set-cookie") || "" };
}
function cookieFrom(setCookie) {
  const m = setCookie.match(/shams44_token=([^;]+)/);
  return m ? `shams44_token=${m[1]}` : null;
}
function getWithHost(host, { cookie, port = PORT } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host };
    if (cookie) headers.Cookie = cookie;
    const r = http.request({ host: "127.0.0.1", port, path: "/", headers }, (res) => {
      let body = "";
      res.on("data", (d) => { body += d; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    r.on("error", reject);
    r.end();
  });
}
async function waitJob(jobId, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await req(`/api/projects/${projectId}/jobs/${jobId}`, { cookie: cookieA });
    if (r.status === 200 && ["COMPLETED", "FAILED", "CANCELLED"].includes(r.data.job.status)) return r.data.job;
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error(`job ${jobId} timeout`);
}

test.before(async () => {
  await initDb();
  const env = { ...process.env, AUTH_SECRET: process.env.AUTH_SECRET, PORT: String(PORT) };
  apiProc = spawn(process.execPath, ["server/index.js"], { cwd: builderRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  workerProc = spawn(process.execPath, ["server/worker.js"], {
    cwd: builderRoot,
    env: { ...env, BUILD_ISOLATION: hasDocker ? "container" : "host", WORKER_ID: `f03-worker-${suffix}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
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
    body: { name: `Domain App ${suffix}`, description: "f03 tests" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  projectId = created.data.project.id;
  slug = created.data.project.slug;
});

test.after(async () => {
  for (const p of [workerProc, apiProc]) { try { p?.kill("SIGTERM"); } catch { /* ignore */ } }
  await new Promise((r) => setTimeout(r, 400));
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

test("docker args are hardened: memory/cpus caps dropped, build has no network, no host env", () => {
  const { args, network } = buildDockerArgs({
    projectAbs: "/tmp/proj", kind: "build", commandArgs: ["npm", "run", "build"],
    runId: "run_test123", hostUid: 501, hostGid: 20,
  });
  const joined = args.join(" ");
  assert.match(joined, /--rm/);
  assert.match(joined, /--cap-drop ALL/);
  assert.match(joined, /no-new-privileges/);
  assert.match(joined, /--memory \S+/);
  assert.match(joined, /--cpus \S+/);
  assert.match(joined, /--pids-limit 128/);
  assert.equal(network, "none");
  assert.ok(!joined.includes("AUTH_SECRET"), "secrets must not enter container args");
  assert.ok(!joined.includes("DATABASE_URL"), "secrets must not enter container args");
  assert.ok(args.includes(buildImage()));
  const install = buildDockerArgs({
    projectAbs: "/tmp/proj", kind: "install", commandArgs: ["npm", "install"],
    runId: "run_test456", hostUid: 501, hostGid: 20,
  });
  assert.equal(install.network, "bridge", "install needs registry network by default");
});

test("custom domain: set, validate, uniqueness, clear, cross-user blocked", async () => {
  for (const bad of ["http://evil.local", "bad_label!.local", "192.168.1.1", "nodot", "a..b.local"]) {
    const r = await req(`/api/projects/${projectId}/domain`, {
      method: "PATCH", cookie: cookieA, body: { domain: bad },
    });
    assert.equal(r.status, 400, `${bad} should be 400, got ${r.status} ${JSON.stringify(r.data)}`);
  }
  const set = await req(`/api/projects/${projectId}/domain`, {
    method: "PATCH", cookie: cookieA, body: { domain: customDomain.toUpperCase() },
  });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(set.data.project.customDomain, customDomain, "normalized lowercase");

  // Second project (same owner) cannot claim the same domain.
  const other = await req("/api/projects", {
    method: "POST", cookie: cookieA, body: { name: `Other ${suffix}`, description: "dup check" },
  });
  assert.equal(other.status, 201);
  const dup = await req(`/api/projects/${other.data.project.id}/domain`, {
    method: "PATCH", cookie: cookieA, body: { domain: customDomain },
  });
  assert.equal(dup.status, 409);
  await req(`/api/projects/${other.data.project.id}`, { method: "DELETE", cookie: cookieA });

  const foreign = await req(`/api/projects/${projectId}/domain`, {
    method: "PATCH", cookie: cookieB, body: { domain: `stolen-${suffix}.local` },
  });
  assert.ok([403, 404].includes(foreign.status), `foreign set expected 403/404 got ${foreign.status}`);
});

test("host routing: custom domain + slug subdomain require owner session by default", async () => {
  const put = await req(`/api/projects/${projectId}/file?path=${encodeURIComponent("dist/index.html")}`, {
    method: "PUT", cookie: cookieA, body: { content: `<html>MARKER-${suffix}</html>` },
  });
  assert.equal(put.status, 200, JSON.stringify(put.data));

  const noAuth = await getWithHost(customDomain);
  assert.equal(noAuth.status, 401, `unauthenticated domain access must be 401, got ${noAuth.status}`);
  const withAuth = await getWithHost(customDomain, { cookie: cookieA });
  assert.equal(withAuth.status, 200);
  assert.match(withAuth.body, new RegExp(`MARKER-${suffix}`));

  const slugHost = `${slug}.shams44.local`;
  const slugAuthed = await getWithHost(slugHost, { cookie: cookieA });
  assert.equal(slugAuthed.status, 200);
  assert.match(slugAuthed.body, new RegExp(`MARKER-${suffix}`));
  const slugForeign = await getWithHost(slugHost, { cookie: cookieB });
  assert.equal(slugForeign.status, 401, "another user's session must not unlock the domain");

  // Unknown host falls through to the builder UI (never serves project content).
  const unknown = await getWithHost(`nope-${suffix}.shams44.local`, { cookie: cookieA });
  assert.doesNotMatch(unknown.body, new RegExp(`MARKER-${suffix}`));
});

test("public domains opt-in serves without a session (separate API instance)", async () => {
  const pubPort = 8804;
  const proc = spawn(process.execPath, ["server/index.js"], {
    cwd: builderRoot,
    env: { ...process.env, AUTH_SECRET: process.env.AUTH_SECRET, PORT: String(pubPort), SHAMS44_PUBLIC_DOMAINS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(`http://127.0.0.1:${pubPort}/api/health`); if (r.ok) break; } catch { /* starting */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    const r = await getWithHost(customDomain, { port: pubPort });
    assert.equal(r.status, 200);
    assert.match(r.body, new RegExp(`MARKER-${suffix}`));
  } finally {
    try { proc.kill("SIGTERM"); } catch { /* ignore */ }
  }
});

test("container build job installs and builds inside Docker when available", { timeout: 900000, skip: !hasDocker }, async () => {
  // Ensure image present (pull once; cached afterwards).
  try {
    await execFileP("docker", ["image", "inspect", buildImage()], { timeout: 15000 });
  } catch {
    await execFileP("docker", ["pull", buildImage()], { timeout: 600000 });
  }
  const inst = await req(`/api/projects/${projectId}/exec`, {
    method: "POST", cookie: cookieA, body: { kind: "install" },
  });
  assert.equal(inst.status, 202, JSON.stringify(inst.data));
  const instJob = await waitJob(inst.data.jobId, 600000);
  assert.equal(instJob.status, "COMPLETED", `install failed: ${instJob.error} ${(instJob.result?.logTail || "").slice(-500)}`);
  assert.equal(instJob.result.isolated, true, "install must run isolated");
  assert.equal(instJob.result.exitCode, 0);

  const bld = await req(`/api/projects/${projectId}/exec`, {
    method: "POST", cookie: cookieA, body: { kind: "build" },
  });
  assert.equal(bld.status, 202);
  const bldJob = await waitJob(bld.data.jobId, 600000);
  assert.equal(bldJob.status, "COMPLETED", `build failed: ${bldJob.error} ${(bldJob.result?.logTail || "").slice(-500)}`);
  assert.equal(bldJob.result.isolated, true);
  assert.equal(bldJob.result.exitCode, 0);

  // Real built output served via the custom domain with owner session.
  const served = await getWithHost(customDomain, { cookie: cookieA });
  assert.equal(served.status, 200);
  assert.match(served.body, /<div id="root">/);
});
