import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import { api } from "../api.js";

function langFor(p) {
  if (p.endsWith(".jsx")) return "javascript";
  if (p.endsWith(".js")) return "javascript";
  if (p.endsWith(".json") || p.endsWith(".jsonc")) return "json";
  if (p.endsWith(".html")) return "html";
  if (p.endsWith(".css")) return "css";
  if (p.endsWith(".md")) return "markdown";
  return "plaintext";
}

function iconFor(node) {
  if (node.type === "directory") return "📁";
  if (node.path.endsWith(".jsx")) return "⚛️";
  if (node.path.endsWith(".json") || node.path.endsWith(".jsonc")) return "🧾";
  if (node.path.endsWith(".md")) return "📝";
  if (node.path.endsWith(".css")) return "🎨";
  if (node.path.endsWith(".html")) return "🌐";
  return "📄";
}

function TreeNode({ node, depth, expanded, toggle, onOpen, onRename, onDelete, query }) {
  const open = expanded.has(node.path);
  const match = !query || node.path.toLowerCase().includes(query.toLowerCase());
  // Keep parents visible if a descendant matches
  const childMatch = node.children?.some((c) => c.path.toLowerCase().includes((query || "").toLowerCase()));
  if (query && !match && !childMatch && node.type === "file") return null;
  return (
    <div>
      <div
        className="group flex items-center gap-1 rounded px-1 py-0.5 text-sm hover:bg-neutral-800"
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
      >
        {node.type === "directory" ? (
          <button onClick={() => toggle(node.path)} className="w-4 shrink-0 text-neutral-400" aria-label="toggle folder">
            {open ? "▾" : "▸"}
          </button>
        ) : <span className="w-4 shrink-0" />}
        <button
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={() => node.type === "file" && onOpen(node.path)}
          title={node.path}
        >
          <span aria-hidden>{iconFor(node)}</span>
          <span className="truncate">{node.name}</span>
        </button>
        <span className="hidden shrink-0 gap-1 group-hover:flex">
          <button title="Rename / move" onClick={() => onRename(node)} className="rounded px-1 text-xs text-neutral-400 hover:text-white">✎</button>
          <button title="Delete" onClick={() => onDelete(node)} className="rounded px-1 text-xs text-red-300 hover:text-red-200">✕</button>
        </span>
      </div>
      {node.type === "directory" && open && node.children?.map((c) => (
        <TreeNode key={c.path} node={c} depth={depth + 1} expanded={expanded} toggle={toggle} onOpen={onOpen} onRename={onRename} onDelete={onDelete} query={query} />
      ))}
    </div>
  );
}

export default function Workspace({ project, user, onLogout, onBack, onProjectChange, toast }) {
  const [tree, setTree] = useState([]);
  const [expanded, setExpanded] = useState(() => new Set(["src"]));
  const [files, setFiles] = useState({}); // path -> {content, saved}
  const [activePath, setActivePath] = useState(null);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [versions, setVersions] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [messages, setMessages] = useState([]);
  const [agentBusy, setAgentBusy] = useState(false);
  const [execBusy, setExecBusy] = useState("");
  const [execLog, setExecLog] = useState("");
  const [previewKey, setPreviewKey] = useState(0);
  const [showPreview, setShowPreview] = useState(true);
  const [activeJobId, setActiveJobId] = useState(null);
  const [jobStatusLine, setJobStatusLine] = useState("");
  const [pendingReview, setPendingReview] = useState(null); // completed agent job awaiting approval
  const editorRef = useRef(null);
  const jobSourceRef = useRef(null);

  useEffect(() => () => { try { jobSourceRef.current?.close(); } catch { /* ignore */ } }, []);

  const toggle = useCallback((p) => {
    setExpanded((s) => { const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n; });
  }, []);

  const loadTree = useCallback(async () => {
    try {
      const d = await api.getTree(project.id);
      setTree(d.tree || []);
    } catch (e) { toast(e.message, "error"); }
  }, [project.id, toast]);

  useEffect(() => { loadTree(); }, [loadTree]);

  const loadVersions = useCallback(async (p) => {
    if (!p) { setVersions([]); return; }
    try { const d = await api.listVersions(project.id, p); setVersions(d.versions || []); }
    catch { setVersions([]); }
  }, [project.id]);

  useEffect(() => { loadVersions(activePath); }, [activePath, loadVersions]);

  async function openFile(p) {
    setActivePath(p);
    if (files[p]) return;
    try {
      const d = await api.getFile(project.id, p);
      setFiles((f) => ({ ...f, [p]: { content: d.content, saved: d.content } }));
    } catch (e) { toast(e.message, "error"); }
  }

  const activeFile = activePath ? files[activePath] : null;
  const dirty = !!(activeFile && activeFile.content !== activeFile.saved);

  const saveActive = useCallback(async () => {
    if (!activePath || !files[activePath]) return;
    setSaving(true);
    try {
      await api.saveFile(project.id, activePath, files[activePath].content);
      setFiles((f) => ({ ...f, [activePath]: { ...f[activePath], saved: f[activePath].content } }));
      toast(`Saved ${activePath}`, "success");
      loadVersions(activePath);
    } catch (e) { toast(e.message, "error"); }
    finally { setSaving(false); }
  }, [activePath, files, project.id, toast, loadVersions]);

  useEffect(() => {
    const h = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveActive(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [saveActive]);

  async function createNodeUI(type) {
    const p = window.prompt(type === "directory" ? "Folder path (e.g. src/features/ui)" : "File path (e.g. src/pages/New.jsx)");
    if (!p?.trim()) return;
    try {
      await api.createNode(project.id, type, p.trim());
      toast(`Created ${p.trim()}`, "success");
      const parent = p.trim().split("/").slice(0, -1).join("/");
      if (parent) setExpanded((s) => new Set(s).add(parent));
      await loadTree();
      if (type === "file") openFile(p.trim());
    } catch (e) { toast(e.message, "error"); }
  }

  async function renameNode(node) {
    const to = window.prompt("New path (rename / move)", node.path);
    if (!to?.trim() || to.trim() === node.path) return;
    try {
      await api.moveNode(project.id, node.path, to.trim());
      toast(`Moved to ${to.trim()}`, "success");
      await loadTree();
      if (activePath === node.path) setActivePath(to.trim());
    } catch (e) { toast(e.message, "error"); }
  }

  async function deleteNodeUI(node) {
    if (!window.confirm(`Delete ${node.path}? (a version snapshot is kept)`)) return;
    try {
      await api.deleteNode(project.id, node.path);
      toast(`Deleted ${node.path}`, "success");
      setFiles((f) => {
        const n = { ...f };
        Object.keys(n).filter((k) => k === node.path || k.startsWith(node.path + "/")).forEach((k) => delete n[k]);
        return n;
      });
      if (activePath && (activePath === node.path || activePath.startsWith(node.path + "/"))) setActivePath(null);
      await loadTree();
    } catch (e) { toast(e.message, "error"); }
  }

  async function restoreVersion(v) {
    try {
      await api.restoreVersion(project.id, v.id);
      toast(`Restored ${v.path}`, "success");
      const d = await api.getFile(project.id, v.path);
      setFiles((f) => ({ ...f, [v.path]: { content: d.content, saved: d.content } }));
      setActivePath(v.path);
    } catch (e) { toast(e.message, "error"); }
  }

  // F-02: agent runs as a background job; worker proposes diffs, user approves.
  async function sendAgent(e) {
    e?.preventDefault();
    const message = chatInput.trim();
    if (!message || agentBusy) return;
    setChatInput("");
    setMessages((m) => [...m, { role: "user", content: message }]);
    setAgentBusy(true);
    setPendingReview(null);
    try { jobSourceRef.current?.close(); } catch { /* ignore */ }
    try {
      const r = await api.agentChat(project.id, message);
      setActiveJobId(r.jobId);
      setJobStatusLine("Agent job queued…");
      const es = api.subscribeJob(project.id, r.jobId, {
        onEvent: (ev) => { if (ev.message) setJobStatusLine(ev.message); },
        onJob: async (job) => {
          setJobStatusLine(`Job ${job.status}${job.attempts ? ` (attempt ${job.attempts})` : ""}`);
          if (job.status === "COMPLETED" && job.result?.reviewState === "awaiting_review") {
            setPendingReview(job);
            setMessages((m) => [...m, { role: "assistant", content: job.result.reply || "Proposal ready for review." }]);
            setAgentBusy(false);
            setActiveJobId(null);
            try { es.close(); } catch { /* ignore */ }
          } else if (job.status === "COMPLETED") {
            setMessages((m) => [...m, { role: "assistant", content: job.result?.reply || "Done." }]);
            setAgentBusy(false);
            setActiveJobId(null);
            try { es.close(); } catch { /* ignore */ }
          } else if (job.status === "FAILED" || job.status === "CANCELLED") {
            setMessages((m) => [...m, { role: "assistant", content: `Job ${job.status.toLowerCase()}${job.error ? `: ${job.error}` : ""}` }]);
            setAgentBusy(false);
            setActiveJobId(null);
            try { es.close(); } catch { /* ignore */ }
          }
        },
        onError: () => { /* transient SSE errors auto-retry; job polling via status remains */ },
      });
      jobSourceRef.current = es;
    } catch (err) {
      setMessages((m) => [...m, { role: "assistant", content: `Error: ${err.message}` }]);
      toast(err.message, "error");
      setAgentBusy(false);
    }
  }

  async function approvePending() {
    if (!pendingReview) return;
    try {
      const r = await api.approveJob(project.id, pendingReview.id);
      toast(`Applied ${r.applied.length} file(s)`, "success");
      setMessages((m) => [...m, { role: "assistant", content: `Applied: ${r.applied.map((a) => a.path).join(", ")}` }]);
      setPendingReview(null);
      await loadTree();
      const appliedPaths = new Set(r.applied.map((a) => a.path));
      if (activePath && appliedPaths.has(activePath)) {
        const d = await api.getFile(project.id, activePath);
        setFiles((f) => ({ ...f, [activePath]: { content: d.content, saved: d.content } }));
      } else if (r.applied[0]) {
        openFile(r.applied[0].path);
      }
    } catch (err) { toast(err.message, "error"); }
  }

  async function rejectPending() {
    if (!pendingReview) return;
    try {
      await api.rejectJob(project.id, pendingReview.id);
      toast("Changes rejected — no files modified", "info");
      setMessages((m) => [...m, { role: "assistant", content: "Rejected the proposed changes; no files were modified." }]);
      setPendingReview(null);
    } catch (err) { toast(err.message, "error"); }
  }

  async function cancelActiveJob() {
    if (!activeJobId) return;
    try {
      await api.cancelJob(project.id, activeJobId);
      setJobStatusLine("Cancellation requested…");
      toast("Cancel requested", "info");
    } catch (err) { toast(err.message, "error"); }
  }

  // F-02: install/build run as worker jobs (202 + SSE); dev stays supervised.
  async function runExec(kind) {
    setExecBusy(kind);
    setExecLog(`Running ${kind}…`);
    try {
      const r = await api.exec(project.id, kind);
      if (kind === "dev") {
        setExecLog(`Dev server starting on port ${r.port} (run ${r.runId})`);
        toast(`Dev server starting (port ${r.port})`, "success");
        setExecBusy("");
        return;
      }
      setActiveJobId(r.jobId);
      setExecLog(`${kind} queued (job ${r.jobId})…`);
      const es = api.subscribeJob(project.id, r.jobId, {
        onEvent: (ev) => {
          if (ev.type === "log" && ev.message) setExecLog((log) => (log + ev.message).slice(-6000));
          else if (ev.message) setExecLog((log) => `${log}\n${ev.message}`.slice(-6000));
        },
        onJob: (job) => {
          if (job.status === "COMPLETED") {
            setExecLog((log) => `${log}\n${kind} succeeded.`.slice(-6000));
            toast(`${kind} succeeded`, "success");
            if (kind === "build") setPreviewKey((k) => k + 1);
            setExecBusy(""); setActiveJobId(null);
            try { es.close(); } catch { /* ignore */ }
          } else if (job.status === "FAILED" || job.status === "CANCELLED") {
            const tail = job.result?.logTail || job.error || "";
            setExecLog((log) => `${log}\n${kind} ${job.status.toLowerCase()}${tail ? `: ${tail}` : ""}`.slice(-6000));
            toast(`${kind} ${job.status.toLowerCase()}`, "error");
            setExecBusy(""); setActiveJobId(null);
            try { es.close(); } catch { /* ignore */ }
          }
        },
      });
    } catch (e) {
      setExecLog(e.message);
      toast(e.message, "error");
      setExecBusy("");
    }
  }

  async function stopDev() {
    try { await api.execStop(project.id, "dev"); setExecLog("Dev server stopped."); }
    catch (e) { toast(e.message, "error"); }
  }

  const openPaths = useMemo(() => Object.keys(files), [files]);

  return (
    <div className="flex h-screen flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-neutral-800 px-4 py-2">
        <button onClick={onBack} className="rounded-md border border-neutral-700 px-3 py-1.5 text-sm">← Dashboard</button>
        <div className="min-w-0">
          <p className="truncate font-semibold">{project.name}</p>
          <p className="truncate text-xs text-neutral-400">{project.slug} · {project.rootPath}{project.customDomain ? ` · 🌐 ${project.customDomain}` : ""}</p>
        </div>
        <span className="text-xs text-neutral-400">{dirty ? "● Unsaved changes" : saving ? "Saving…" : "Saved"}</span>
        <div className="ml-auto flex flex-wrap gap-2 text-sm">
          <button onClick={() => createNodeUI("file")} className="rounded-md border border-neutral-700 px-3 py-1.5">+ File</button>
          <button onClick={() => createNodeUI("directory")} className="rounded-md border border-neutral-700 px-3 py-1.5">+ Folder</button>
          <button onClick={saveActive} disabled={!dirty || saving} className="rounded-md bg-white px-3 py-1.5 font-medium text-black disabled:opacity-40">Save</button>
          <button onClick={() => runExec("install")} disabled={!!execBusy} className="rounded-md border border-neutral-700 px-3 py-1.5 disabled:opacity-40">Install</button>
          <button onClick={() => runExec("build")} disabled={!!execBusy} className="rounded-md border border-neutral-700 px-3 py-1.5 disabled:opacity-40">Build</button>
          <button onClick={() => runExec("dev")} disabled={!!execBusy} className="rounded-md border border-neutral-700 px-3 py-1.5 disabled:opacity-40">Dev</button>
          <button onClick={stopDev} className="rounded-md border border-neutral-700 px-3 py-1.5">Stop dev</button>
          <button onClick={async () => {
            const v = window.prompt("Custom domain (bare hostname, e.g. myapp.local) — empty clears.\nLocal use: add '127.0.0.1 <domain>' to /etc/hosts.", project.customDomain || "");
            if (v === null) return;
            try {
              const r = await api.setDomain(project.id, v.trim() || null);
              onProjectChange?.(r.project);
              toast(r.project.customDomain ? `Domain set: ${r.project.customDomain}` : "Domain cleared", "success");
            } catch (e) { toast(e.message, "error"); }
          }} className="rounded-md border border-neutral-700 px-3 py-1.5">Domain</button>
          <button onClick={() => { setShowPreview((s) => !s); setPreviewKey((k) => k + 1); }} className="rounded-md border border-neutral-700 px-3 py-1.5">
            {showPreview ? "Hide preview" : "Preview"}
          </button>
          <span className="hidden text-xs text-neutral-500 lg:inline">{user?.email}</span>
          <button onClick={onLogout} className="rounded-md border border-neutral-700 px-3 py-1.5">Sign out</button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Left: explorer */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-neutral-800">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search files…"
            className="m-2 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-sm outline-none"
          />
          <div className="min-h-0 flex-1 overflow-auto px-1 pb-2">
            {tree.length === 0 ? <p className="px-2 text-sm text-neutral-400">Empty project</p> :
              tree.map((n) => (
                <TreeNode key={n.path} node={n} depth={0} expanded={expanded} toggle={toggle}
                  onOpen={openFile} onRename={renameNode} onDelete={deleteNodeUI} query={search} />
              ))}
          </div>
          {versions.length > 0 && (
            <div className="max-h-40 overflow-auto border-t border-neutral-800 p-2">
              <p className="mb-1 text-xs font-medium text-neutral-400">History — {activePath}</p>
              {versions.slice(0, 8).map((v) => (
                <button key={v.id} onClick={() => restoreVersion(v)} className="block w-full truncate rounded px-1 py-0.5 text-left text-xs text-neutral-300 hover:bg-neutral-800" title="Restore">
                  ↩ {v.reason} · {new Date(v.created_at).toLocaleTimeString()}
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* Center: editor */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-1 overflow-x-auto border-b border-neutral-800 px-2 py-1">
            {openPaths.length === 0 && <span className="px-2 text-sm text-neutral-500">Open a file from the explorer</span>}
            {openPaths.map((p) => (
              <button
                key={p}
                onClick={() => setActivePath(p)}
                className={"flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs " + (p === activePath ? "bg-neutral-800 text-white" : "text-neutral-400 hover:bg-neutral-900")}
              >
                {p.split("/").pop()}
                {files[p].content !== files[p].saved && <span className="text-amber-400">●</span>}
                <span
                  role="button" tabIndex={-1}
                  onClick={(e) => { e.stopPropagation(); setFiles((f) => { const n = { ...f }; delete n[p]; return n; }); if (activePath === p) setActivePath(null); }}
                  className="ml-1 text-neutral-500 hover:text-white"
                >✕</span>
              </button>
            ))}
            {activePath && (
              <button
                className="ml-auto shrink-0 rounded border border-neutral-700 px-2 py-1 text-xs"
                onClick={() => editorRef.current?.getAction("editor.action.formatDocument")?.run()}
              >
                Format
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1">
            {activePath && activeFile ? (
              <Editor
                height="100%"
                theme="vs-dark"
                language={langFor(activePath)}
                path={activePath}
                value={activeFile.content}
                onChange={(v) => setFiles((f) => ({ ...f, [activePath]: { ...f[activePath], content: v ?? "" } }))}
                onMount={(ed) => { editorRef.current = ed; }}
                options={{ minimap: { enabled: false }, fontSize: 13, automaticLayout: true }}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-neutral-500">
                <p>Select a file to edit. Ask the AI agent (right) to build features.</p>
              </div>
            )}
          </div>
          {execLog && (
            <pre className="max-h-32 overflow-auto border-t border-neutral-800 bg-black p-3 text-xs text-neutral-300">{execLog}</pre>
          )}
        </main>

        {/* Right: agent + preview */}
        <aside className="flex w-[340px] shrink-0 flex-col border-l border-neutral-800">
          <div className="flex min-h-0 flex-1 flex-col">
            <p className="border-b border-neutral-800 px-3 py-2 text-sm font-semibold">AI agent</p>
            <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
              {messages.length === 0 && <p className="text-sm text-neutral-400">Try: “Create a login page”, “Add an admin dashboard”, “Build an API client”.</p>}
              {messages.map((m, i) => (
                <div key={i} className={"rounded-lg px-3 py-2 text-sm " + (m.role === "user" ? "bg-neutral-800" : "bg-neutral-900 border border-neutral-800")}>
                  <p className="mb-0.5 text-[10px] uppercase tracking-wide text-neutral-500">{m.role}</p>
                  <p className="whitespace-pre-wrap">{m.content}</p>
                </div>
              ))}
              {agentBusy && <p className="text-sm text-neutral-400">Agent is working…</p>}
              {jobStatusLine && <p className="text-xs text-neutral-500">{jobStatusLine}</p>}
              {pendingReview && (
                <div className="rounded-lg border border-amber-700 bg-neutral-900 p-3">
                  <p className="mb-2 text-sm font-semibold text-amber-300">Review proposed changes</p>
                  <p className="mb-2 text-xs text-neutral-400">
                    Nothing has been written yet. Approve to apply, or reject to discard.
                  </p>
                  <div className="mb-3 space-y-2">
                    {(pendingReview.result?.proposedFiles || []).map((f) => (
                      <details key={f.path} className="rounded border border-neutral-800 bg-black p-2">
                        <summary className="cursor-pointer text-xs">
                          {f.isNew ? "NEW " : ""}{f.path}
                          <span className="text-neutral-500"> (+{f.added} −{f.removed})</span>
                        </summary>
                        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-neutral-300">{f.diff}</pre>
                      </details>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <button onClick={approvePending} className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white">Approve & apply</button>
                    <button onClick={rejectPending} className="rounded-md border border-neutral-700 px-3 py-1.5 text-sm">Reject</button>
                  </div>
                </div>
              )}
            </div>
            <form onSubmit={sendAgent} className="flex gap-2 border-t border-neutral-800 p-2">
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Describe a feature or fix…"
                className="min-w-0 flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-2 text-sm outline-none"
              />
              <button disabled={agentBusy || !chatInput.trim()} className="shrink-0 rounded-md bg-white px-3 py-2 text-sm font-medium text-black disabled:opacity-40">Send</button>
              {activeJobId && (
                <button type="button" onClick={cancelActiveJob} className="shrink-0 rounded-md border border-red-800 px-3 py-2 text-sm text-red-200">Cancel job</button>
              )}
            </form>
          </div>
          {showPreview && (
            <div className="flex h-64 shrink-0 flex-col border-t border-neutral-800">
              <div className="flex items-center justify-between px-3 py-2">
                <p className="text-sm font-semibold">Preview</p>
                <button onClick={() => setPreviewKey((k) => k + 1)} className="rounded border border-neutral-700 px-2 py-0.5 text-xs">Refresh</button>
              </div>
              <iframe
                key={previewKey}
                title="App preview"
                src={`/preview/${project.id}/`}
                className="min-h-0 flex-1 bg-white"
              />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
