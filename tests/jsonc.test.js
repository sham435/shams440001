import assert from "node:assert/strict";
import test from "node:test";
import { parseJsonc, stringifyConfig } from "../server/services/jsonc.js";

test("parses comments and trailing commas", () => {
  const v = parseJsonc(`{
    // comment
    "name": "x", /* block */
    "site": { "buildCommand": "npm run build", },
  }`);
  assert.equal(v.name, "x");
  assert.equal(v.site.buildCommand, "npm run build");
});

test("preserves slashes inside strings", () => {
  const v = parseJsonc(`{"url": "https://example.com/a//b"}`);
  assert.equal(v.url, "https://example.com/a//b");
});

test("stringifyConfig round-trips through parseJsonc", () => {
  const v = parseJsonc(stringifyConfig("my_app"));
  assert.equal(v.name, "my_app");
  assert.equal(v.site.installCommand, "npm install");
  assert.equal(v.site.buildCommand, "npm run build");
  assert.equal(v.site.serveCommand, "npm run dev");
  assert.equal(v.site.outputDirectory, "./dist");
});
