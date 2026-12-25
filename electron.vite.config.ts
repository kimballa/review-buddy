// electron-vite build configuration for the main, preload, and renderer bundles.

import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          "cli/cli": resolve(__dirname, "src/main/cli/cli.ts"),
          "daemon/daemon": resolve(__dirname, "src/main/daemon/daemon.ts"),
          "mcp/mcp": resolve(__dirname, "src/main/mcp/mcp.ts"),
          index: resolve(__dirname, "src/main/index.ts"),
        },
      },
    },
  },
  preload: {
    build: { rollupOptions: { input: { index: resolve(__dirname, "src/preload/index.ts") } } },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    build: { rollupOptions: { input: { index: resolve(__dirname, "src/renderer/index.html") } } },
    plugins: [react()],
  },
});
