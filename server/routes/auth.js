import { Router } from "express";
import { query } from "../db.js";
import {
  COOKIE_NAME, cookieOptions, createSession, dummyVerify, extractToken,
  hashPassword, loginRateLimited, recordLoginAttempt, requireAuth,
  revokeSession, verifyJwt, verifyPassword,
} from "../services/auth.js";

function err(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}
function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
function pubUser(u) {
  return { id: u.id, email: u.email, displayName: u.display_name };
}
function normalizeEmail(v) {
  return String(v || "").trim().toLowerCase();
}
function validateCredentials(email, password) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw err(400, "VALIDATION_ERROR", "A valid email is required");
  }
  if (typeof password !== "string" || password.length < 8) {
    throw err(400, "VALIDATION_ERROR", "Password must be at least 8 characters");
  }
  if (password.length > 200) throw err(400, "VALIDATION_ERROR", "Password too long");
}

async function issueSession(res, user) {
  const { token } = await createSession(user.id);
  res.cookie(COOKIE_NAME, token, cookieOptions());
  return token;
}

export function createAuthRouter() {
  const router = Router();

  router.post("/register", async (req, res, next) => {
    try {
      const email = normalizeEmail(req.body?.email);
      const password = req.body?.password;
      const displayName = String(req.body?.displayName || "").trim().slice(0, 80) || null;
      validateCredentials(email, password);
      const existing = await query(`SELECT id FROM shams44_users WHERE email=$1`, [email]);
      if (existing.rows[0]) throw err(409, "CONFLICT", "An account with this email already exists");
      const passwordHash = await hashPassword(password);
      const id = uid("usr");
      const inserted = await query(
        `INSERT INTO shams44_users (id, email, display_name, password_hash)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [id, email, displayName, passwordHash]
      );
      const user = inserted.rows[0];
      const token = await issueSession(res, user);
      res.status(201).json({ user: pubUser(user), token });
    } catch (e) { next(e); }
  });

  router.post("/login", async (req, res, next) => {
    try {
      const email = normalizeEmail(req.body?.email);
      const password = String(req.body?.password || "");
      const key = `${email}|${req.ip || "unknown"}`;
      if (loginRateLimited(key)) {
        return res.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many attempts. Try again shortly." } });
      }
      const r = await query(`SELECT * FROM shams44_users WHERE email=$1`, [email]);
      const user = r.rows[0];
      let ok = false;
      if (user && user.password_hash) ok = await verifyPassword(password, user.password_hash);
      else await dummyVerify(password);
      if (!ok) {
        recordLoginAttempt(key, false);
        return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Invalid email or password" } });
      }
      recordLoginAttempt(key, true);
      const token = await issueSession(res, user);
      res.json({ user: pubUser(user), token });
    } catch (e) { next(e); }
  });

  router.post("/logout", async (req, res, next) => {
    try {
      const token = extractToken(req);
      const payload = token ? verifyJwt(token) : null;
      if (payload?.jti) await revokeSession(payload.jti);
      res.clearCookie(COOKIE_NAME, { ...cookieOptions(), maxAge: undefined });
      res.json({ loggedOut: true });
    } catch (e) { next(e); }
  });

  router.get("/me", requireAuth, async (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
