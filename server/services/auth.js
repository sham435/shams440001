import crypto from "node:crypto";
import { promisify } from "node:util";
import { query } from "../db.js";

const scrypt = promisify(crypto.scrypt);
const KEYLEN = 64;
export const COOKIE_NAME = "shams44_token";

// Dev-only fallback secret. Production MUST set AUTH_SECRET (>= 32 chars);
// without it the server fails closed at startup (see assertAuthConfig).
const DEV_SECRET = "shams44-dev-only-set-AUTH_SECRET-for-production-0123456789abcdef";
let warnedDev = false;

export function getAuthSecret() {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 32) return s;
  if (process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET must be set (>= 32 chars) in production");
  }
  if (!warnedDev) {
    warnedDev = true;
    console.warn("[shams44] AUTH_SECRET not set — using dev-only secret. Set AUTH_SECRET (>= 32 chars) for real deployments.");
  }
  return DEV_SECRET;
}

export function assertAuthConfig() {
  // Throws in production when misconfigured; no-op (with warning) in dev.
  getAuthSecret();
}

export function tokenTtlSec() {
  const n = Number(process.env.AUTH_TOKEN_TTL_SEC || 7 * 24 * 3600);
  return Number.isFinite(n) && n > 0 ? n : 7 * 24 * 3600;
}

// ---------- Passwords (scrypt, per-user salt) ----------
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string" || !stored.includes(":")) return false;
  const [saltHex, hashHex] = stored.split(":");
  try {
    const expected = Buffer.from(hashHex, "hex");
    const actual = await scrypt(password, Buffer.from(saltHex, "hex"), KEYLEN);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/** Burn equivalent work when the account does not exist (timing-oracle reduction). */
export async function dummyVerify(password) {
  try { await scrypt(password, Buffer.alloc(16, 7), KEYLEN); } catch { /* ignore */ }
  return false;
}

// ---------- JWT (HS256, compact serialization) ----------
function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}
function b64urlParse(s) {
  return Buffer.from(s, "base64url");
}
function sign(data, secret) {
  return crypto.createHmac("sha256", secret).update(data).digest();
}

export function signJwt(payload, { expiresInSec = tokenTtlSec(), secret = getAuthSecret() } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSec }));
  const data = `${header}.${body}`;
  return `${data}.${b64url(sign(data, secret))}`;
}

export function verifyJwt(token, { secret = getAuthSecret() } = {}) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  let header;
  try { header = JSON.parse(b64urlParse(h).toString("utf8")); } catch { return null; }
  if (!header || header.alg !== "HS256") return null;
  const expected = sign(`${h}.${p}`, secret);
  let given;
  try { given = b64urlParse(s); } catch { return null; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let payload;
  try { payload = JSON.parse(b64urlParse(p).toString("utf8")); } catch { return null; }
  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= now) return null;
  if (!payload.sub || !payload.jti) return null;
  return payload;
}

// ---------- Server-side sessions (revocation + expiry) ----------
export async function createSession(userId) {
  const jti = `jti_${crypto.randomBytes(12).toString("hex")}`;
  const ttl = tokenTtlSec();
  const expiresAt = new Date(Date.now() + ttl * 1000);
  await query(
    `INSERT INTO shams44_sessions (id, user_id, expires_at) VALUES ($1,$2,$3)`,
    [jti, userId, expiresAt]
  );
  const token = signJwt({ sub: userId, jti });
  return { token, jti, expiresAt };
}

export async function revokeSession(jti) {
  if (!jti) return;
  await query(`UPDATE shams44_sessions SET revoked_at=NOW() WHERE id=$1 AND revoked_at IS NULL`, [jti]);
}

export async function getValidSession(jti) {
  const r = await query(
    `SELECT * FROM shams44_sessions WHERE id=$1 AND revoked_at IS NULL AND expires_at > NOW()`,
    [jti]
  );
  return r.rows[0] || null;
}

// ---------- Cookies ----------
export function parseCookies(req) {
  const out = {};
  const raw = req.get("cookie") || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.AUTH_COOKIE_SECURE === "1",
    maxAge: tokenTtlSec() * 1000,
  };
}

export function extractToken(req) {
  const auth = req.get("authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const cookies = parseCookies(req);
  return cookies[COOKIE_NAME] || null;
}

// ---------- Middleware ----------
function unauthorized(res) {
  return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Authentication required" } });
}

/**
 * Identity is derived ONLY from a verified JWT backed by a live server
 * session. X-User-Id (and any other client-supplied identity header) is
 * deliberately ignored — there is no fallback identity.
 */
export async function requireAuth(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) return unauthorized(res);
    const payload = verifyJwt(token);
    if (!payload) return unauthorized(res);
    const session = await getValidSession(payload.jti);
    if (!session || session.user_id !== payload.sub) return unauthorized(res);
    const u = await query(`SELECT id, email, display_name FROM shams44_users WHERE id=$1`, [payload.sub]);
    const user = u.rows[0];
    if (!user) return unauthorized(res);
    req.user = { id: user.id, email: user.email, displayName: user.display_name };
    req.userId = user.id;
    req.sessionId = payload.jti;
    next();
  } catch (e) { next(e); }
}

// ---------- Login rate limiting (per email+IP, in-memory MVP guard) ----------
const attempts = new Map();
export function loginRateLimited(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec) return false;
  if (now - rec.windowStart > 60_000) { attempts.delete(key); return false; }
  return rec.count >= 10;
}
export function recordLoginAttempt(key, success) {
  const now = Date.now();
  if (success) { attempts.delete(key); return; }
  const rec = attempts.get(key);
  if (!rec || now - rec.windowStart > 60_000) attempts.set(key, { count: 1, windowStart: now });
  else rec.count += 1;
}
