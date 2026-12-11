import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// Deterministic secret for the test server process (must be >= 32 chars).
process.env.AUTH_SECRET = "test-only-auth-secret-for-shams44-0123456789";
const { signJwt, createSession } = await import("../server/services/auth.js");
const { initDb, pool, query } = await import("../server/db.js");

const builderRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const userA = { email: `a-${suffix}@test.local`, password: "password-a-123" };
const userB = { email: `b-${suffix}@test.local`, password: "password-b-123" };
let server;
let tokenA, cookieA, tokenB, cookieB, projectAId;

async function req(p, { method = "GET", body, cookie, bearer, headers = {} } = {}) {
  const h = { "Content-Type": "application/json", ...headers };
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  if (cookie) h.Cookie = cookie;
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const data = await res.json().catch(() => ({}));
  const setCookie = res.headers.get("set-cookie") || "";
  return { status: res.status, data, setCookie };
}
function cookieFrom(setCookie) {
  const m = setCookie.match(/shams44_token=([^;]+)/);
  return m ? `shams44_token=${m[1]}` : null;
}

test.before(async () => {
  await initDb();
  server = spawn(process.execPath, ["server/index.js"], {
    cwd: builderRoot,
    env: { ...process.env, PORT: String(PORT), AUTH_SECRET: process.env.AUTH_SECRET },
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Wait for health
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("test server did not start");
});

test.after(async () => {
  try { server?.kill("SIGTERM"); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 300));
  // Cleanup: projects before users (FK order); remove generated dirs too.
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

test("unauthenticated access to protected resources is rejected (401)", async () => {
  const r = await req("/api/projects");
  assert.equal(r.status, 401);
  const me = await req("/api/auth/me");
  assert.equal(me.status, 401);
});

test("X-User-Id header alone does NOT authenticate (impersonation blocked)", async () => {
  const r = await req("/api/projects", { headers: { "X-User-Id": "local-user" } });
  assert.equal(r.status, 401);
  const r2 = await req("/api/projects", { headers: { "X-User-Id": userA.email } });
  assert.equal(r2.status, 401);
});

test("register issues a session; /me returns the verified identity", async () => {
  const r = await req("/api/auth/register", { method: "POST", body: userA });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  tokenA = r.data.token;
  cookieA = cookieFrom(r.setCookie);
  assert.ok(tokenA, "token returned");
  assert.ok(cookieA?.startsWith("shams44_token="), "httpOnly cookie set");
  assert.match(r.setCookie, /HttpOnly/i);
  const me = await req("/api/auth/me", { cookie: cookieA });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, userA.email);
  const meBearer = await req("/api/auth/me", { bearer: tokenA });
  assert.equal(meBearer.status, 200);
  assert.equal(meBearer.data.user.email, userA.email);
});

test("duplicate registration is rejected (409); short password rejected (400)", async () => {
  const dup = await req("/api/auth/register", { method: "POST", body: userA });
  assert.equal(dup.status, 409);
  const short = await req("/api/auth/register", {
    method: "POST", body: { email: `c-${suffix}@test.local`, password: "short" },
  });
  assert.equal(short.status, 400);
});

test("wrong password login is rejected (401)", async () => {
  const r = await req("/api/auth/login", {
    method: "POST", body: { email: userA.email, password: "wrong-password" },
  });
  assert.equal(r.status, 401);
});

test("cross-user isolation: B cannot access A's project (IDOR)", async () => {
  const regB = await req("/api/auth/register", { method: "POST", body: userB });
  assert.equal(regB.status, 201);
  tokenB = regB.data.token;
  cookieB = cookieFrom(regB.setCookie);

  const created = await req("/api/projects", {
    method: "POST", cookie: cookieA,
    body: { name: `Isolation ${suffix}`, description: "idor check" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  projectAId = created.data.project.id;

  const stolen = await req(`/api/projects/${projectAId}`, { cookie: cookieB });
  assert.equal(stolen.status, 403);
  const stolenTree = await req(`/api/projects/${projectAId}/tree`, { bearer: tokenB });
  assert.equal(stolenTree.status, 403);
  const listB = await req("/api/projects", { cookie: cookieB });
  assert.equal(listB.status, 200);
  assert.ok(!listB.data.projects.some((p) => p.id === projectAId), "A's project not listed for B");
  const listA = await req("/api/projects", { cookie: cookieA });
  assert.ok(listA.data.projects.some((p) => p.id === projectAId));
});

test("expired JWT is rejected even with a live session row", async () => {
  const me = await req("/api/auth/me", { cookie: cookieA });
  const userId = me.data.user.id;
  const { jti } = await (async () => {
    // Create a real session, then mint a token for same jti with past expiry.
    const s = await createSession(userId);
    const parts = s.token.split(".");
    return { jti: JSON.parse(Buffer.from(parts[1], "base64url").toString()).jti, token: s.token };
  })();
  const expired = signJwt({ sub: userId, jti }, { expiresInSec: -10 });
  const r = await req("/api/auth/me", { bearer: expired });
  assert.equal(r.status, 401);
  await query(`UPDATE shams44_sessions SET revoked_at=NOW() WHERE id=$1`, [jti]);
});

test("logout revokes the session; old credentials stop working", async () => {
  const out = await req("/api/auth/logout", { method: "POST", cookie: cookieA, body: {} });
  assert.equal(out.status, 200);
  const me = await req("/api/auth/me", { cookie: cookieA });
  assert.equal(me.status, 401, "revoked cookie token must fail");
  const meBearer = await req("/api/auth/me", { bearer: tokenA });
  assert.equal(meBearer.status, 401, "revoked bearer token must fail");
  const projects = await req("/api/projects", { cookie: cookieA });
  assert.equal(projects.status, 401);
  // Fresh login still works (new session)
  const again = await req("/api/auth/login", { method: "POST", body: userA });
  assert.equal(again.status, 200);
});

test("forged token (wrong secret) is rejected", async () => {
  const me = await req("/api/auth/me", { cookie: cookieB });
  assert.equal(me.status, 200);
  const forged = signJwt(
    { sub: me.data.user.id, jti: `jti_forged_${suffix}` },
    { secret: "attacker-controlled-secret-0000000000000000" }
  );
  const r = await req("/api/auth/me", { bearer: forged });
  assert.equal(r.status, 401);
});
