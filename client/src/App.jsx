import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import Dashboard from "./components/Dashboard.jsx";
import Workspace from "./components/Workspace.jsx";

function AuthScreen({ onAuthed, toast }) {
  const [mode, setMode] = useState("login"); // login | register
  const [form, setForm] = useState({ email: "", password: "", displayName: "" });
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const data = mode === "register"
        ? await api.register(form)
        : await api.login({ email: form.email, password: form.password });
      toast(`Welcome${data.user.displayName ? `, ${data.user.displayName}` : ""}`, "success");
      onAuthed(data.user);
    } catch (err) {
      toast(err.message, "error");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-900 p-6">
        <h1 className="text-2xl font-bold">Shams44</h1>
        <p className="mb-5 mt-1 text-sm text-neutral-400">
          {mode === "login" ? "Sign in to your projects." : "Create an account."}
        </p>
        {mode === "register" && (
          <>
            <label className="mb-1 block text-sm text-neutral-400">Name (optional)</label>
            <input
              value={form.displayName}
              onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              className="mb-3 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 outline-none focus:border-neutral-400"
              autoComplete="name"
            />
          </>
        )}
        <label className="mb-1 block text-sm text-neutral-400">Email</label>
        <input
          type="email" required
          value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
          className="mb-3 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 outline-none focus:border-neutral-400"
          autoComplete="email"
        />
        <label className="mb-1 block text-sm text-neutral-400">Password (min. 8 characters)</label>
        <input
          type="password" required minLength={8}
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          className="mb-4 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 outline-none focus:border-neutral-400"
          autoComplete={mode === "register" ? "new-password" : "current-password"}
        />
        <button disabled={busy} className="mb-3 w-full rounded-lg bg-white px-4 py-2 font-medium text-black disabled:opacity-50">
          {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
        </button>
        <button
          type="button"
          onClick={() => setMode(mode === "login" ? "register" : "login")}
          className="w-full text-sm text-neutral-400 underline"
        >
          {mode === "login" ? "No account? Register" : "Already registered? Sign in"}
        </button>
      </form>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined); // undefined = checking
  const [project, setProject] = useState(null);
  const [toasts, setToasts] = useState([]);

  const toast = useCallback((message, kind = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((t) => [...t, { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  useEffect(() => {
    api.me()
      .then((d) => setUser(d.user))
      .catch(() => setUser(null));
  }, []);

  const logout = useCallback(async () => {
    try { await api.logout(); } catch { /* still clear locally */ }
    setProject(null);
    setUser(null);
    toast("Signed out", "info");
  }, [toast]);

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      {user === undefined ? (
        <p className="p-8 text-neutral-400">Checking session…</p>
      ) : !user ? (
        <AuthScreen onAuthed={setUser} toast={toast} />
      ) : project ? (
        <Workspace
          project={project}
          user={user}
          onLogout={logout}
          onBack={() => setProject(null)}
          onProjectChange={setProject}
          toast={toast}
        />
      ) : (
        <Dashboard user={user} onLogout={logout} onOpen={setProject} toast={toast} />
      )}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 space-y-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={
              "pointer-events-auto rounded-lg px-4 py-3 text-sm shadow-lg " +
              (t.kind === "error"
                ? "bg-red-600 text-white"
                : t.kind === "success"
                  ? "bg-emerald-600 text-white"
                  : "bg-neutral-800 text-white border border-neutral-700")
            }
          >
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
