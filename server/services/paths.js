import path from "node:path";

/** Reject absolute paths, traversal, NUL bytes, empty segments of concern. */
export function assertSafeRelPath(rel) {
  if (typeof rel !== "string" || rel.length === 0) {
    throw Object.assign(new Error("Path is required"), { code: "VALIDATION_ERROR", status: 400 });
  }
  if (rel.includes("\0")) {
    throw Object.assign(new Error("Invalid path"), { code: "VALIDATION_ERROR", status: 400 });
  }
  const posix = rel.replace(/\\/g, "/");
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) {
    throw Object.assign(new Error("Absolute paths are not allowed"), { code: "VALIDATION_ERROR", status: 400 });
  }
  const parts = posix.split("/");
  if (parts.some((p) => p === "..")) {
    throw Object.assign(new Error("Path traversal is not allowed"), { code: "VALIDATION_ERROR", status: 400 });
  }
  const cleaned = parts.filter((p) => p !== "" && p !== ".").join("/");
  if (!cleaned) {
    throw Object.assign(new Error("Path is required"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return cleaned;
}

/** Resolve a project-relative path and verify it stays inside the project root. */
export function resolveInProject(projectRootAbs, rel) {
  const cleaned = assertSafeRelPath(rel);
  const abs = path.resolve(projectRootAbs, cleaned);
  const root = path.resolve(projectRootAbs);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw Object.assign(new Error("Path escapes project directory"), { code: "VALIDATION_ERROR", status: 400 });
  }
  return { cleaned, abs };
}

export function toPosix(p) {
  return p.split(path.sep).join("/");
}
