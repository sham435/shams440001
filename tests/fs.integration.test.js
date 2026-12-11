import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { initDb, pool, query } from "../server/db.js";
import {
  createNode, deleteNode, getTree, moveNode, readProjectFile, writeProjectFile,
} from "../server/services/projectFs.js";
import { generateProject } from "../server/services/template.js";
import { runAgent } from "../server/services/agent.js";

const builderRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TEST_ID = `prj_test${Date.now().toString(36)}`;
let project;

test.before(async () => {
  await initDb();
  // F-01 removed the seeded local-user; service-layer tests create their owner explicitly.
  await query(
    `INSERT INTO shams44_users (id, display_name) VALUES ('local-user','Test Owner') ON CONFLICT (id) DO NOTHING`
  );
  const rootPath = `projects/${TEST_ID}/shams44`;
  const r = await query(
    `INSERT INTO shams44_projects (id, owner_id, name, slug, description, root_path)
     VALUES ($1,'local-user','Test Project','test_project','test', $2) RETURNING *`,
    [TEST_ID, rootPath]
  );
  project = r.rows[0];
});

test.after(async () => {
  await query(`DELETE FROM shams44_projects WHERE id=$1`, [TEST_ID]).catch(() => {});
  await fs.rm(path.join(builderRoot, "projects", TEST_ID), { recursive: true, force: true }).catch(() => {});
  await pool.end().catch(() => {});
});

test("template generation creates exact required structure", async () => {
  await generateProject(builderRoot, project);
  const root = path.join(builderRoot, project.root_path);
  const required = [
    "config.jsonc", "App.css", "App.jsx", "index.css", "Layout.jsx", "main.jsx",
    "pages.config.js", ".gitignore", "components.json", "eslint.config.js",
    "index.html", "jsconfig.json", "package.json", "postcss.config.js",
    "README.md", "tailwind.config.js", "vite.config.js",
    "src/api", "src/components", "src/hooks", "src/lib", "src/pages", "src/utils",
  ];
  for (const rel of required) {
    const st = await fs.stat(path.join(root, rel));
    assert.ok(st, `missing ${rel}`);
  }
  const appCss = await fs.readFile(path.join(root, "App.css"), "utf8");
  assert.equal(appCss, "", "App.css must be empty at generation");
  const cfg = await fs.readFile(path.join(root, "config.jsonc"), "utf8");
  assert.ok(cfg.includes('"name": "test_project"'), "config name injected");
});

test("nested create/write/read/move/delete with versions", async () => {
  await createNode(builderRoot, project, "directory", "src/features/nested");
  await writeProjectFile(builderRoot, project, "src/features/nested/Hello.jsx", "export default () => null;\n", "save");
  const read = await readProjectFile(builderRoot, project, "src/features/nested/Hello.jsx");
  assert.match(read.content, /Hello|export/);
  const tree = await getTree(builderRoot, project);
  assert.ok(JSON.stringify(tree).includes("Hello.jsx"));

  await writeProjectFile(builderRoot, project, "src/features/nested/Hello.jsx", "// v2\n", "save");
  const vers = await query(
    `SELECT reason FROM shams44_file_versions WHERE project_id=$1 AND path=$2`,
    [project.id, "src/features/nested/Hello.jsx"]
  );
  assert.ok(vers.rows.length >= 1, "version snapshot recorded in Postgres");

  await moveNode(builderRoot, project, "src/features/nested/Hello.jsx", "src/features/nested/Renamed.jsx");
  const moved = await readProjectFile(builderRoot, project, "src/features/nested/Renamed.jsx");
  assert.match(moved.content, /v2/);

  await deleteNode(builderRoot, project, "src/features/nested/Renamed.jsx");
  await assert.rejects(() => readProjectFile(builderRoot, project, "src/features/nested/Renamed.jsx"));
});

test("traversal read is rejected", async () => {
  await assert.rejects(
    () => readProjectFile(builderRoot, project, "../outside.txt"),
    undefined,
    "traversal must reject"
  );
});

test("mock agent writes a real login page file", async () => {
  const result = await runAgent(builderRoot, project, "Create a login page", "mock");
  assert.ok(result.actions.length >= 1);
  const login = await readProjectFile(builderRoot, project, "src/pages/Login.jsx");
  assert.match(login.content, /Sign in/);
  const msgs = await query(
    `SELECT role FROM shams44_agent_messages WHERE project_id=$1 ORDER BY created_at`,
    [project.id]
  );
  assert.ok(msgs.rows.length >= 2, "agent conversation persisted");
});
