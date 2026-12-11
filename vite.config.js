import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// Builder frontend lives in client/ (separate from generated projects in projects/).
export default defineConfig({
  root: path.join(rootDir, "client"),
  plugins: [react()],
  resolve: {
    alias: { "@": path.join(rootDir, "client/src") },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8787",
      "/preview": "http://localhost:8787",
    },
  },
  build: {
    outDir: path.join(rootDir, "client/dist"),
    emptyOutDir: true,
  },
});
