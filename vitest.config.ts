// Vitest configuration: unit tests run in Node against main-process and shared modules.

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The main process logs activity to the terminal; show it only for failing tests.
    silent: "passed-only",
  },
});
