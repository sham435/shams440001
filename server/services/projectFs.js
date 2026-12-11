import fs from "node:fs/promises";
import path from "node:path";
import { query } from "../db.js";
import { assertSafeRelPath, resolveInProject, toPosix } from "./paths.js";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);

function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

export function projectRootAbs(builderRoot, project) {
  return path.join(builderRoot, project.root_path);
}

async function buildTree(rootAbs, dirAbs, relBase) {
  const entries = await fs.readdir(dirAbs, { withFileTypes: true });
  const nodes = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_DIRS.has(e.name)) continue;
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (e.isDirectory()) {
      nodes.push({
        name: e.name, path: rel, type: "directory",
        children: await buildTree(rootAbs, path.join(dirAbs, e.name), rel),
      });
    } else if (e.isFile()) {
      nodes.push({ name: e.name, path: rel, type: "file" });
    }
  }
  // Directories first
  return nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));
}

export async function getTree(builderRoot, project) {
  const rootAbs = projectRootAbs(builderRoot, project);
  await fs.mkdir(rootAbs, { recursive: true });
  return buildTree(rootAbs, rootAbs, "");
}

export async function snapshotFile(builderRoot, project, relPath, reason) {
  try {
    const rootAbs = projectRootAbs(builderRoot, project);
    const { abs } = resolveInProject(rootAbs, relPath);
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat || !stat.isFile()) return;
    if (stat.size > MAX_FILE_BYTES) return;
    const content = await fs.readFile(abs, "utf8");
    const id = `ver_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    await query(
      `INSERT INTO shams44_file_versions (id, project_id, path, content, reason)
       VALUES ($1,$2,$3,$4,$5)`,
      [id, project.id, relPath, content, reason]
    );
    // Retention: keep latest 50 per (project, path)
    await query(
      `DELETE FROM shams44_file_versions WHERE project_id=$1 AND path=$2 AND id NOT IN (
         SELECT id FROM shams44_file_versions WHERE project_id=$1 AND path=$2
         ORDER BY created_at DESC LIMIT 50)`,
      [project.id, relPath]
    );
  } catch { /* snapshot best-effort; primary op proceeds */ }
}

async function snapshotTree(builderRoot, project, relPath, reason) {
  const rootAbs = projectRootAbs(builderRoot, project);
  const { abs } = resolveInProject(rootAbs, relPath);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat) return;
  if (stat.isFile()) return snapshotFile(builderRoot, project, relPath, reason);
  const walk = async (dir, base) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const rel = `${base}/${e.name}`;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else await snapshotFile(builderRoot, project, rel, reason);
    }
  };
  await walk(abs, relPath);
}

export async function readProjectFile(builderRoot, project, relPath) {
  const rootAbs = projectRootAbs(builderRoot, project);
  const { abs, cleaned } = resolveInProject(rootAbs, relPath);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat || !stat.isFile()) throw httpError(404, "NOT_FOUND", `File not found: ${cleaned}`);
  if (stat.size > MAX_FILE_BYTES) throw httpError(413, "PAYLOAD_TOO_LARGE", "File too large to edit");
  const content = await fs.readFile(abs, "utf8");
  return { path: cleaned, content, size: stat.size, updatedAt: stat.mtime.toISOString() };
}

export async function writeProjectFile(builderRoot, project, relPath, content, reason = "save") {
  if (typeof content !== "string") throw httpError(400, "VALIDATION_ERROR", "content must be a string");
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) throw httpError(413, "PAYLOAD_TOO_LARGE", "Content too large");
  const rootAbs = projectRootAbs(builderRoot, project);
  const { abs, cleaned } = resolveInProject(rootAbs, relPath);
  await snapshotFile(builderRoot, project, cleaned, reason);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, "utf8");
  await query(`UPDATE shams44_projects SET updated_at=NOW() WHERE id=$1`, [project.id]);
  return { path: cleaned, size: Buffer.byteLength(content, "utf8") };
}

export async function createNode(builderRoot, project, type, relPath) {
  const rootAbs = projectRootAbs(builderRoot, project);
  const { abs, cleaned } = resolveInProject(rootAbs, relPath);
  const exists = await fs.stat(abs).then(() => true).catch(() => false);
  if (exists) throw httpError(409, "CONFLICT", `Already exists: ${cleaned}`);
  if (type === "directory") await fs.mkdir(abs, { recursive: true });
  else if (type === "file") {
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, "", "utf8");
  } else throw httpError(400, "VALIDATION_ERROR", "type must be file or directory");
  return { path: cleaned, type };
}

export async function moveNode(builderRoot, project, fromRel, toRel) {
  const rootAbs = projectRootAbs(builderRoot, project);
  const from = resolveInProject(rootAbs, assertSafeRelPath(fromRel));
  const to = resolveInProject(rootAbs, assertSafeRelPath(toRel));
  if (to.abs === rootAbs || from.abs === rootAbs) throw httpError(400, "VALIDATION_ERROR", "Cannot move project root");
  if (to.abs.startsWith(from.abs + path.sep)) throw httpError(400, "VALIDATION_ERROR", "Cannot move a folder into itself");
  const exists = await fs.stat(from.abs).then(() => true).catch(() => false);
  if (!exists) throw httpError(404, "NOT_FOUND", `Not found: ${from.cleaned}`);
  const destExists = await fs.stat(to.abs).then(() => true).catch(() => false);
  if (destExists) throw httpError(409, "CONFLICT", `Destination exists: ${to.cleaned}`);
  await snapshotTree(builderRoot, project, from.cleaned, "move");
  await fs.mkdir(path.dirname(to.abs), { recursive: true });
  await fs.rename(from.abs, to.abs);
  // Prefix-rewrite version paths for moved subtree
  await query(
    `UPDATE shams44_file_versions SET path = $3 || substr(path, $4)
     WHERE project_id=$1 AND (path=$2 OR path LIKE $5)`,
    [project.id, from.cleaned, to.cleaned, from.cleaned.length + 1, `${from.cleaned}/%`]
  );
  return { from: from.cleaned, to: to.cleaned };
}

export async function deleteNode(builderRoot, project, relPath) {
  const rootAbs = projectRootAbs(builderRoot, project);
  const { abs, cleaned } = resolveInProject(rootAbs, relPath);
  if (abs === path.resolve(rootAbs)) throw httpError(400, "VALIDATION_ERROR", "Cannot delete project root");
  const exists = await fs.stat(abs).then(() => true).catch(() => false);
  if (!exists) throw httpError(404, "NOT_FOUND", `Not found: ${cleaned}`);
  await snapshotTree(builderRoot, project, cleaned, "delete");
  await fs.rm(abs, { recursive: true, force: true });
  return { path: cleaned, deleted: true };
}

export function flattenTree(nodes, out = []) {
  for (const n of nodes) {
    out.push(n);
    if (n.children) flattenTree(n.children, out);
  }
  return out;
}

export { toPosix };
