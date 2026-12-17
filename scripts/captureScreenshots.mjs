// Launches the built app in demo mode, captures dark and light screenshots, and exits.
// Usage: node scripts/captureScreenshots.mjs [outputDir]   (run `pnpm build` first)

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const outputDir = resolve(process.argv[2] ?? resolve(root, "out/screenshots"));

const child = spawn(String(electronPath), [root, "--demo"], {
  stdio: "inherit",
  env: { ...process.env, REVIEWBUDDY_DEMO: "1", REVIEWBUDDY_CAPTURE_DIR: outputDir },
});
child.on("exit", (code) => {
  console.log(`Screenshots written to ${outputDir}`);
  process.exit(code ?? 0);
});
