import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const projectRoot = realpathSync(fileURLToPath(new URL(".", import.meta.url)));

export default defineConfig({
  root: projectRoot,
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  worker: {
    format: "es",
  },
  server: {
    port: 1420,
    strictPort: true,
    fs: {
      allow: [projectRoot],
    },
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
