import cors from "cors";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initDb, pingDb, query } from "./db.js";
import { createProjectsRouter } from "./routes/projects.js";
import { createAuthRouter } from "./routes/auth.js";
import { assertAuthConfig, extractToken, getValidSession, requireAuth, verifyJwt } from "./services/auth.js";
import { parseHostHeader, publicDomainsEnabled, resolveHostProject } from "./services/domains.js";
import { dockerAvailable, isolationMode } from "./services/containerExec.js";
import { agentProviderInfo } from "./services/agent.js";

const builderRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 8787);

const app = express();
// Localhost-only origins (local-only deployment until F-01 is verified in
// its target environment); credentials allowed so httpOnly auth cookies work.
app.use(cors({
  origin: [/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/],
  credentials: true,
}));
app.use(express.json({ limit: "3mb" }));

app.get("/api/health", async (req, res) => {
  let dbOk = false;
  try { dbOk = await pingDb(); } catch { dbOk = false; }
  res.json({
    status: dbOk ? "ok" : "degraded",
    service: "shams44-builder",
    database: dbOk ? "postgresql" : "unavailable",
    buildIsolation: isolationMode(),
    dockerAvailable: await dockerAvailable().catch(() => false),
    publicDomains: publicDomainsEnabled(),
    ...agentProviderInfo(),
    uptime: Math.round(process.uptime()),
  });
});

app.use("/api/auth", createAuthRouter());
app.use("/api", createProjectsRouter(builderRoot));

// Shared confined dist serving for /preview and custom domains (F-03).
function serveProjectDist(res, project, rel) {
  const distAbs = path.join(builderRoot, project.root_path, "dist");
  const cleanRel = rel || "index.html";
  const abs = path.resolve(distAbs, cleanRel);
  if (!abs.startsWith(path.resolve(distAbs) + path.sep) && abs !== path.resolve(distAbs)) {
    return res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Invalid preview path" } });
  }
  if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return res.sendFile(abs);
  const index = path.join(distAbs, "index.html");
  if (fs.existsSync(index)) return res.sendFile(index);
  return res.status(404).type("html").send("<p>No build output yet. Run <b>Build</b> first.</p>");
}

// Preview: serve built dist/ of a generated project, path-confined.
// Same authentication as the API (iframe sends the httpOnly cookie same-origin).
app.get("/preview/:id/*", requireAuth, async (req, res, next) => {
  try {
    const r = await query(`SELECT * FROM shams44_projects WHERE id=$1`, [req.params.id]);
    const project = r.rows[0];
    if (!project || project.owner_id !== req.userId) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Preview not found" } });
    return serveProjectDist(res, project, req.params[0] || "index.html");
  } catch (e) { next(e); }
});

// F-03 custom domains: Host-based routing to a project's built output.
// Exact custom_domain, or <slug>.<SHAMS44_BASE_DOMAIN>. Authenticated with
// the owner's session cookie unless SHAMS44_PUBLIC_DOMAINS=1 (opt-in public).
app.use(async (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  if (req.path.startsWith("/api/") || req.path.startsWith("/preview/")) return next();
  const host = parseHostHeader(req);
  if (!host || host === "localhost" || host === "127.0.0.1") return next();
  let project;
  try { project = await resolveHostProject(host); } catch (e) { return next(e); }
  if (!project) return next(); // unknown host: fall through to builder UI
  if (!publicDomainsEnabled()) {
    const token = extractToken(req);
    const payload = token ? verifyJwt(token) : null;
    let ok = false;
    if (payload && payload.sub === project.owner_id) {
      const session = await getValidSession(payload.jti).catch(() => null);
      ok = !!session;
    }
    if (!ok) return res.status(401).type("html").send("<p>Sign in to Shams44 to view this app.</p>");
  }
  const rel = req.path === "/" ? "index.html" : req.path.slice(1);
  return serveProjectDist(res, project, rel);
});

// Production: serve built builder client.
const clientDist = path.join(builderRoot, "client/dist");
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/") || req.path.startsWith("/preview/")) return next();
    res.sendFile(path.join(clientDist, "index.html"));
  });
} else {
  app.get("*", (req, res) => {
    if (req.path.startsWith("/api/")) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found" } });
    res.type("html").send("<p>Builder frontend not built. Run <code>npm run build</code> or <code>npm run dev</code>.</p>");
  });
}

// Error handler (consistent shape)
app.use((e, req, res, next) => {
  const status = e.status && Number.isInteger(e.status) ? e.status : 500;
  const code = e.code || (status >= 500 ? "INTERNAL" : "VALIDATION_ERROR");
  if (status >= 500) console.error("[shams44]", e.message);
  res.status(status).json({ error: { code, message: e.message || "Internal error" } });
});

initDb()
  .then(() => {
    assertAuthConfig();
    // Local-only bind: never exposed on LAN/public interfaces.
    app.listen(PORT, "127.0.0.1", () => console.log(`[shams44] builder server on http://127.0.0.1:${PORT} (local-only)`));
  })
  .catch((e) => {
    console.error("[shams44] startup failed:", e.message);
    process.exit(1);
  });
