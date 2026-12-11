import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  // Relative base so production output works when served under /preview/<projectId>/
  base: "./",
  plugins: [react()],
  resolve: {
    alias: { "@": path.join(rootDir, "src") },
  },
  server: {
    host: true,
    port: Number(process.env.PORT || 5173),
  },
  preview: {
    host: true,
    port: Number(process.env.PORT || 4173),
  },
});
