// electron-vite build configuration for the main, preload, and renderer bundles.

import { rmSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";

/**
 * Empties out/app and out/core each time the main build writes them. Vite's emptyOutDir would empty
 * all of out/, taking out/preload with it under `dev --watch`. Also removes out/main, the old output
 * folder, so a package cannot pick it up.
 */
function emptyMainOutput(): Plugin {
  return {
    name: "empty-main-output",
    renderStart() {
      for (const dir of ["app", "core", "main"]) {
        rmSync(resolve(__dirname, "out", dir), { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  // The app and the programs that run without Electron are built together, to out/app and out/core.
  main: {
    plugins: [emptyMainOutput()],
    build: {
      outDir: "out",
      emptyOutDir: false,
      rollupOptions: {
        input: {
          "app/index": resolve(__dirname, "src/app/index.ts"),
          "core/cli/cli": resolve(__dirname, "src/core/cli/cli.ts"),
          "core/daemon/daemon": resolve(__dirname, "src/core/daemon/daemon.ts"),
          "core/mcp/mcp": resolve(__dirname, "src/core/mcp/mcp.ts"),
        },
        output: { chunkFileNames: "core/chunks/[name]-[hash].js" },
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
