import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { assertSafeRelPath, resolveInProject } from "../server/services/paths.js";

test("accepts normal nested paths", () => {
  assert.equal(assertSafeRelPath("src/pages/Home.jsx"), "src/pages/Home.jsx");
  assert.equal(assertSafeRelPath("a//b/./c.txt"), "a/b/c.txt");
});

test("rejects traversal and absolute paths", () => {
  for (const bad of ["../secret.txt", "src/../../etc/passwd", "/etc/passwd", "C:\\windows\\win.ini", "a\0b"]) {
    assert.throws(() => assertSafeRelPath(bad), undefined, `should reject ${JSON.stringify(bad)}`);
  }
});

test("resolveInProject confines to project root", () => {
  const root = "/tmp/shams44-proj";
  const { abs } = resolveInProject(root, "src/App.jsx");
  assert.equal(abs, path.resolve(root, "src/App.jsx"));
  assert.throws(() => resolveInProject(root, "../escape.txt"));
});
