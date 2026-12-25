// Runs the `review-buddy` CLI from its TypeScript sources, without building (see review-buddy-dev).
import { fileURLToPath } from "node:url";
import { runnerImport } from "vite";

await runnerImport(fileURLToPath(new URL("../src/main/cli/cli.ts", import.meta.url)), {
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  envDir: false,
  logLevel: "error",
});
