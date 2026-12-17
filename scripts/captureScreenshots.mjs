// Launches the built app in demo mode, captures dark and light screenshots, then relaunches it with
// a simulated signed-out gh to capture the GitHub auth banner, and exits.
// Usage: node scripts/captureScreenshots.mjs [outputDir]   (run `pnpm build` first)

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const outputDir = resolve(process.argv[2] ?? resolve(root, "out/screenshots"));

for (const extraEnv of [{}, { REVIEWBUDDY_DEMO_GH_AUTH: "fail" }]) {
  const result = spawnSync(String(electronPath), [root, "--demo"], {
    stdio: "inherit",
    env: { ...process.env, REVIEWBUDDY_DEMO: "1", REVIEWBUDDY_CAPTURE_DIR: outputDir, ...extraEnv },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log(`Screenshots written to ${outputDir}`);
