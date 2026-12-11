import { query } from "../db.js";

/** Base domain for slug subdomains: `<slug>.shams44.local` by default. */
export function baseDomain() {
  return String(process.env.SHAMS44_BASE_DOMAIN || "shams44.local").toLowerCase();
}

/** Public (unauthenticated) domain previews are opt-in only. Default: auth required. */
export function publicDomainsEnabled() {
  return process.env.SHAMS44_PUBLIC_DOMAINS === "1";
}

/** Normalize + validate a hostname. Returns lowercase host or throws (err.status). */
export function normalizeDomain(input) {
  const fail = (msg) => { throw Object.assign(new Error(msg), { status: 400, code: "VALIDATION_ERROR" }); };
  if (typeof input !== "string") fail("domain must be a string");
  let host = input.trim().toLowerCase();
  if (!host) fail("domain is required");
  if (host.includes("://") || host.includes("/") || host.includes("?") || host.includes("#") || host.includes("@")) {
    fail("domain must be a bare hostname (no scheme, path, or credentials)");
  }
  if (host.includes(":")) host = host.split(":")[0]; // strip optional port
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.length > 253) fail("domain too long");
  const labels = host.split(".");
  if (labels.length < 2) fail("domain must contain at least one dot (e.g. myapp.local)");
  for (const label of labels) {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      fail(`invalid domain label: ${label}`);
    }
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) fail("IP addresses are not valid custom domains; use a hostname");
  return host;
}

export function parseHostHeader(req) {
  const raw = String(req.get("host") || "").toLowerCase();
  return raw.split(":")[0].trim();
}

/**
 * Resolve a Host to a project:
 *  1. exact custom_domain match;
 *  2. `<slug>.<baseDomain>` subdomain — only when unambiguous (exactly one).
 * Returns project row or null.
 */
export async function resolveHostProject(host) {
  if (!host) return null;
  const byDomain = await query(`SELECT * FROM shams44_projects WHERE custom_domain=$1`, [host]);
  if (byDomain.rows[0]) return byDomain.rows[0];
  const base = baseDomain();
  if (host.endsWith(`.${base}`)) {
    const slug = host.slice(0, -(base.length + 1));
    if (slug && !slug.includes(".")) {
      const bySlug = await query(`SELECT * FROM shams44_projects WHERE slug=$1 LIMIT 2`, [slug]);
      if (bySlug.rows.length === 1) return bySlug.rows[0];
    }
  }
  return null;
}
