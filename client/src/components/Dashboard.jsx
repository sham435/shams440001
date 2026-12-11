import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";

function fmtDate(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

export default function Dashboard({ user, onLogout, onOpen, toast }) {
  const [projects, setProjects] = useState([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: "", idea: "" });
  const [creating, setCreating] = useState(false);

  const load = useCallback(async (q = "") => {
    setLoading(true);
    try {
      const data = await api.listProjects(q);
      setProjects(data.projects || []);
    } catch (e) {
      toast(e.message, "error");
    } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { load(""); }, [load]);

  async function create(e) {
    e.preventDefault();
    if (!form.name.trim()) return toast("Project name is required", "error");
    setCreating(true);
    try {
      const data = await api.createProject({ name: form.name.trim(), description: form.idea.trim(), idea: form.idea.trim() });
      toast(`Created "${data.project.name}"`, "success");
      setShowCreate(false);
      setForm({ name: "", idea: "" });
      onOpen(data.project);
    } catch (err) {
      toast(err.message, "error");
    } finally { setCreating(false); }
  }

  async function act(kind, p) {
    try {
      if (kind === "open") return onOpen(p);
      if (kind === "duplicate") {
        const d = await api.duplicateProject(p.id);
        toast("Project duplicated", "success");
        load(query);
      }
      if (kind === "rename") {
        const name = window.prompt("New project name", p.name);
        if (!name?.trim()) return;
        await api.renameProject(p.id, name.trim());
        toast("Renamed", "success");
        load(query);
      }
      if (kind === "delete") {
        if (!window.confirm(`Delete "${p.name}" and all its files?`)) return;
        await api.deleteProject(p.id);
        toast("Deleted", "success");
        load(query);
      }
    } catch (e) { toast(e.message, "error"); }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Shams44</h1>
          <p className="mt-1 text-neutral-400">AI-powered project builder — describe it, watch it get built.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-neutral-400">{user?.email}</span>
          <button onClick={() => setShowCreate((s) => !s)} className="rounded-lg bg-white px-4 py-2 font-medium text-black hover:bg-neutral-200">
            + New project
          </button>
          <button onClick={onLogout} className="rounded-lg border border-neutral-700 px-4 py-2">Sign out</button>
        </div>
      </header>

      {showCreate && (
        <form onSubmit={create} className="mb-8 rounded-2xl border border-neutral-800 bg-neutral-900 p-5">
          <h2 className="mb-3 text-lg font-semibold">Create a project</h2>
          <label className="mb-1 block text-sm text-neutral-400">Project name</label>
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="My app"
            className="mb-3 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 outline-none focus:border-neutral-400"
          />
          <label className="mb-1 block text-sm text-neutral-400">What do you want to build?</label>
          <textarea
            value={form.idea}
            onChange={(e) => setForm({ ...form, idea: e.target.value })}
            placeholder="A todo app with a login page and dashboard…"
            rows={3}
            className="mb-4 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 outline-none focus:border-neutral-400"
          />
          <div className="flex gap-2">
            <button disabled={creating} className="rounded-lg bg-white px-4 py-2 font-medium text-black disabled:opacity-50">
              {creating ? "Creating…" : "Create & open"}
            </button>
            <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-neutral-700 px-4 py-2">
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="mb-5 flex items-center gap-3">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && load(query)}
          placeholder="Search projects… (Enter to search)"
          className="w-full max-w-md rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 outline-none focus:border-neutral-400"
        />
        <button onClick={() => load(query)} className="rounded-lg border border-neutral-700 px-3 py-2">Search</button>
      </div>

      {loading ? (
        <p className="text-neutral-400">Loading projects…</p>
      ) : projects.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-700 p-10 text-center">
          <p className="text-lg font-medium">No projects yet</p>
          <p className="mt-1 text-neutral-400">Create your first project and describe what you want to build.</p>
          <button onClick={() => setShowCreate(true)} className="mt-4 rounded-lg bg-white px-4 py-2 font-medium text-black">Create project</button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <article key={p.id} className="rounded-2xl border border-neutral-800 bg-neutral-900 p-5">
              <div className="mb-1 flex items-start justify-between gap-2">
                <h3 className="font-semibold">{p.name}</h3>
                <span className="rounded-full bg-neutral-800 px-2 py-0.5 text-xs text-neutral-300">{p.status}</span>
              </div>
              <p className="mb-3 line-clamp-2 text-sm text-neutral-400">{p.description || "No description"}</p>
              {p.customDomain && <p className="mb-2 truncate text-xs text-sky-300">🌐 {p.customDomain}</p>}
              <p className="mb-4 text-xs text-neutral-500">Updated {fmtDate(p.updatedAt)} · Created {fmtDate(p.createdAt)}</p>
              <div className="flex flex-wrap gap-2 text-sm">
                <button onClick={() => act("open", p)} className="rounded-md bg-white px-3 py-1.5 font-medium text-black">Open</button>
                <button onClick={() => act("rename", p)} className="rounded-md border border-neutral-700 px-3 py-1.5">Rename</button>
                <button onClick={() => act("duplicate", p)} className="rounded-md border border-neutral-700 px-3 py-1.5">Duplicate</button>
                <button onClick={() => act("delete", p)} className="rounded-md border border-red-900 px-3 py-1.5 text-red-300">Delete</button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
