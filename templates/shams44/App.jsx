import { useState } from "react";
import Layout from "./Layout.jsx";
import pagesConfig from "./pages.config.js";

export default function App() {
  const [active, setActive] = useState(pagesConfig[0]?.path || "/");
  const current = pagesConfig.find((p) => p.path === active) || pagesConfig[0];

  return (
    <Layout pages={pagesConfig} active={active} onNavigate={setActive}>
      <main className="mx-auto max-w-3xl px-4 py-10">
        <p className="text-sm font-medium text-gray-500">{current?.path}</p>
        <h1 className="mt-1 text-3xl font-bold">{current?.title || "Welcome"}</h1>
        <p className="mt-3 text-gray-600">
          Your app is running. Edit files in the Shams44 workspace, ask the AI
          agent for features, then rebuild to preview changes.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          {pagesConfig.map((p) => (
            <button
              key={p.path}
              onClick={() => setActive(p.path)}
              className={
                "rounded-full px-4 py-2 text-sm " +
                (p.path === active ? "bg-black text-white" : "border")
              }
            >
              {p.title}
            </button>
          ))}
        </div>
      </main>
    </Layout>
  );
}
