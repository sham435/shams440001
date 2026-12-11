export default function Layout({ pages = [], active, onNavigate, children }) {
  return (
    <div className="min-h-screen bg-white text-gray-900">
      <header className="border-b">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <span className="font-bold">Shams44 App</span>
          <nav className="flex gap-4 text-sm">
            {pages.map((p) => (
              <button
                key={p.path}
                onClick={() => onNavigate?.(p.path)}
                className={p.path === active ? "font-semibold underline" : "text-gray-600"}
              >
                {p.title}
              </button>
            ))}
          </nav>
        </div>
      </header>
      {children}
      <footer className="border-t py-4 text-center text-sm text-gray-500">
        Built with Shams44
      </footer>
    </div>
  );
}
