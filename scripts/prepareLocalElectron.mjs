// Prepare a named macOS bundle for electron-vite's source launches.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electron = require("electron");
const { version } = require("electron/package.json");
const { productName } = require("../package.json");
const cache = fileURLToPath(
  new URL(`../node_modules/.cache/review-buddy/${version}-${process.arch}/`, import.meta.url),
);
const bundle = join(cache, `${productName}.app`);
const executable = join(bundle, "Contents/MacOS", basename(electron));

if (!existsSync(executable)) {
  mkdirSync(cache, { recursive: true });
  const staging = mkdtempSync(join(cache, ".staging-"));
  try {
    const stagedBundle = join(staging, basename(bundle));
    execFileSync("cp", ["-cR", resolve(electron, "../../.."), stagedBundle]);
    const plist = join(stagedBundle, "Contents/Info.plist");
    for (const [key, value] of Object.entries({
      CFBundleDisplayName: productName,
      CFBundleName: productName,
      CFBundleIdentifier: "com.kimballa.reviewbuddy.local",
    })) {
      execFileSync("plutil", ["-replace", key, "-string", value, plist]);
    }
    try {
      renameSync(stagedBundle, bundle);
    } catch (error) {
      // The other launcher may have finished preparing the same bundle first.
      if (!existsSync(executable)) throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

process.stdout.write(executable);
