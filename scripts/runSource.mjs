// Runs a main-process TypeScript entry point under Node without building it:
//   node scripts/runSource.mjs src/main/cli/cli.ts [args...]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRunnableDevEnvironment, resolveConfig } from "vite";

const [entry, ...args] = process.argv.slice(2);
const file = resolve(entry);
// What the entry would see if Node ran it directly.
process.argv = [process.argv[0], file, ...args];

const config = await resolveConfig(
  {
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    envDir: false,
    logLevel: "error",
    environments: {
      source: {
        consumer: "server",
        dev: { moduleRunnerTransform: true },
        resolve: { external: true, mainFields: [], conditions: ["node"] },
      },
    },
  },
  "serve",
);
// Left open, unlike Vite's runnerImport, because the daemon imports the Codex SDK when first needed.
const environment = createRunnableDevEnvironment("source", config, {
  runnerOptions: { hmr: false },
  hot: false,
});
await environment.init();
await environment.runner.import(file);
