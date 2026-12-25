// The review service without a window, started by `review-buddy start`. It runs under Node (or the
// app's Electron as Node) and does what the app does in the background: polling, reviews, and MCP.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ConfigFile } from "../config";
import { applyOverrides, parseOverrides, splitOverrideArguments } from "../configOverrides";
import { addLogSecret, log } from "../log";
import { intakeHandlers, startPrIntake } from "../mcp/prIntake";
import { resolveAppPaths } from "../paths";
import { ReviewService } from "../reviewService";
import { lockReviewService } from "../reviewServiceLock";
import { createAgents, createGitHub, logToolPaths, prepareServiceFiles } from "../serviceHost";
import type { Installation } from "../serviceHost";
import { applyLoginShellPath } from "../shellPath";
import { Store } from "../store";

async function main(): Promise<void> {
  // Programs the agent runs, Electron apps among them, must not inherit this.
  delete process.env.ELECTRON_RUN_AS_NODE;
  // This file is <root>/{src,out}/core/daemon/daemon.{ts,js}.
  const root = resolve(dirname(process.argv[1]), "..", "..", "..");
  const installation: Installation = { root, packaged: root.endsWith("app.asar") };
  const paths = resolveAppPaths(process.env, homedir());
  const { databaseFile } = paths;

  const lock = lockReviewService(databaseFile, true);
  if (!lock) {
    log.info("app", "ReviewBuddy is already running with this database");
    return;
  }

  let service: ReviewService | undefined;
  let stopIntake: (() => void) | undefined;
  let stopping = false;
  const stop = (code: number): void => {
    if (stopping) return;
    stopping = true;
    log.info("app", "ReviewBuddy daemon stopping");
    try {
      stopIntake?.();
      service?.close();
      lock.close();
    } catch (error) {
      log.error("app", "could not shut down cleanly", error);
    }
    // Ends work in flight, which the next start resumes.
    process.exit(code);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => stop(0));
  // Node would exit; the app only reports these, and so does the daemon.
  process.on("unhandledRejection", (error) => log.error("app", "unhandled rejection", error));
  process.on("uncaughtException", (error) => {
    log.error("app", "unexpected error", error);
    stop(1);
  });

  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
  log.info("app", `ReviewBuddy ${version} daemon starting (process ${process.pid})`);
  log.info("app", `config ${paths.configFile}; state ${databaseFile}`);
  try {
    await applyLoginShellPath();
    const store = await Store.open(databaseFile);
    const configFile = new ConfigFile(paths.configFile);
    const args = splitOverrideArguments(process.argv.slice(2));
    const overrideFile = parseArgs({ args: args.rest, options: { config: { type: "string" } } }).values
      .config;
    const overrides = parseOverrides(args.overrides);
    const saved = configFile.load();
    if (overrideFile || overrides.length) {
      if (configFile.loadError) throw new Error(configFile.loadError);
      const changes = [overrideFile, ...overrides.map(({ key }) => key)].filter(Boolean);
      log.info("config", `overridden for this run: ${changes.join(", ")}`);
    }
    const merged = overrideFile ? new ConfigFile(overrideFile).read(saved) : saved;
    const config = applyOverrides(merged, overrides);
    addLogSecret(config.agent.githubToken);
    const files = prepareServiceFiles(paths, installation, config.agentPlatform);
    logToolPaths(config, installation.packaged);
    service = new ReviewService({
      ...files,
      store,
      github: createGitHub(config),
      ...createAgents(config, files),
      configFile,
      configOverrides: overrides,
      overrideFile,
      config,
      databasePath: databaseFile,
      demo: false,
      headless: true,
      onChange: () => undefined,
    });
    void service.checkGhAuth();
    service.startPolling();
    stopIntake = await startPrIntake(databaseFile, intakeHandlers(service));
    lock.setReady();
    log.info("app", "ReviewBuddy daemon ready");
  } catch (error) {
    log.error("app", "ReviewBuddy daemon could not start", error);
    stop(1);
  }
}

void main();
