// F-01: identity comes from the httpOnly session cookie (credentials:
// "include"). No client-supplied identity header is sent — the server
// derives the user only from its verified session.
async function request(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Request failed (${res.status})`;
    const e = new Error(msg);
    e.status = res.status;
    throw e;
  }
  return data;
}

const enc = encodeURIComponent;

export const api = {
  health: () => request("/api/health"),
  me: () => request("/api/auth/me"),
  register: (body) => request("/api/auth/register", { method: "POST", body: JSON.stringify(body) }),
  login: (body) => request("/api/auth/login", { method: "POST", body: JSON.stringify(body) }),
  logout: () => request("/api/auth/logout", { method: "POST", body: "{}" }),
  listProjects: (q = "") => request(`/api/projects${q ? `?q=${enc(q)}` : ""}`),
  createProject: (body) => request("/api/projects", { method: "POST", body: JSON.stringify(body) }),
  getProject: (id) => request(`/api/projects/${enc(id)}`),
  renameProject: (id, name) =>
    request(`/api/projects/${enc(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  deleteProject: (id) => request(`/api/projects/${enc(id)}`, { method: "DELETE" }),
  duplicateProject: (id) => request(`/api/projects/${enc(id)}/duplicate`, { method: "POST", body: "{}" }),
  setDomain: (id, domain) =>
    request(`/api/projects/${enc(id)}/domain`, { method: "PATCH", body: JSON.stringify({ domain }) }),
  getTree: (id) => request(`/api/projects/${enc(id)}/tree`),
  getFile: (id, p) => request(`/api/projects/${enc(id)}/file?path=${enc(p)}`),
  saveFile: (id, p, content) =>
    request(`/api/projects/${enc(id)}/file?path=${enc(p)}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    }),
  createNode: (id, type, p) =>
    request(`/api/projects/${enc(id)}/nodes`, { method: "POST", body: JSON.stringify({ type, path: p }) }),
  moveNode: (id, from, to) =>
    request(`/api/projects/${enc(id)}/nodes`, { method: "PATCH", body: JSON.stringify({ from, to }) }),
  deleteNode: (id, p) => request(`/api/projects/${enc(id)}/nodes?path=${enc(p)}`, { method: "DELETE" }),
  listVersions: (id, p = "") =>
    request(`/api/projects/${enc(id)}/versions${p ? `?path=${enc(p)}` : ""}`),
  restoreVersion: (id, versionId) =>
    request(`/api/projects/${enc(id)}/versions/restore`, {
      method: "POST",
      body: JSON.stringify({ versionId }),
    }),
  agentChat: (id, message) =>
    request(`/api/projects/${enc(id)}/agent/chat`, { method: "POST", body: JSON.stringify({ message }) }),
  agentSessions: (id) => request(`/api/projects/${enc(id)}/agent/sessions`),
  agentMessages: (id, sid) => request(`/api/projects/${enc(id)}/agent/sessions/${enc(sid)}/messages`),
  exec: (id, kind) =>
    request(`/api/projects/${enc(id)}/exec`, { method: "POST", body: JSON.stringify({ kind }) }),
  execStop: (id, kind) =>
    request(`/api/projects/${enc(id)}/exec/stop`, { method: "POST", body: JSON.stringify({ kind }) }),
  execStatus: (id) => request(`/api/projects/${enc(id)}/exec/status`),
  listJobs: (id) => request(`/api/projects/${enc(id)}/jobs`),
  getJob: (id, jobId) => request(`/api/projects/${enc(id)}/jobs/${enc(jobId)}`),
  cancelJob: (id, jobId) =>
    request(`/api/projects/${enc(id)}/jobs/${enc(jobId)}/cancel`, { method: "POST", body: "{}" }),
  approveJob: (id, jobId) =>
    request(`/api/projects/${enc(id)}/jobs/${enc(jobId)}/approve`, { method: "POST", body: "{}" }),
  rejectJob: (id, jobId) =>
    request(`/api/projects/${enc(id)}/jobs/${enc(jobId)}/reject`, { method: "POST", body: "{}" }),
  // F-02 SSE: same-origin EventSource automatically sends the httpOnly cookie.
  subscribeJob: (projectId, jobId, { onJob, onEvent, onError } = {}) => {
    const es = new EventSource(`/api/projects/${enc(projectId)}/jobs/${enc(jobId)}/events`);
    es.addEventListener("job", (e) => { try { onJob?.(JSON.parse(e.data)); } catch { /* ignore */ } });
    es.addEventListener("event", (e) => { try { onEvent?.(JSON.parse(e.data)); } catch { /* ignore */ } });
    es.onerror = (e) => { onError?.(e); };
    return es;
  },
};
