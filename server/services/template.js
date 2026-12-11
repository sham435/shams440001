import fs from "node:fs/promises";
import path from "node:path";
import { stringifyConfig } from "./jsonc.js";

const SKIP = new Set(["node_modules", "dist"]);

async function copyTree(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  for (const e of await fs.readdir(src, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) await copyTree(s, d);
    else await fs.copyFile(s, d);
  }
}

export function slugify(name) {
  const s = String(name || "project")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  return s || "project";
}

/** Copy templates/shams44/ into projects/<id>/shams44/ and inject slug. */
export async function generateProject(builderRoot, project) {
  const templateDir = path.join(builderRoot, "templates", "shams44");
  const destDir = path.join(builderRoot, project.root_path);
  await copyTree(templateDir, destDir);
  // config.jsonc with generated name (JSONC with comment header)
  await fs.writeFile(path.join(destDir, "config.jsonc"), stringifyConfig(project.slug), "utf8");
  // Ensure App.css is exactly empty at generation (spec requirement)
  await fs.writeFile(path.join(destDir, "App.css"), "", "utf8");
  // Inject slug into package.json name
  const pkgPath = path.join(destDir, "package.json");
  try {
    const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8"));
    pkg.name = project.slug;
    await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
  } catch { /* template package.json is valid; ignore */ }
  return destDir;
}
