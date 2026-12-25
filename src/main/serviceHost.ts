// What the Electron app and the headless daemon both do to run a review service.

import { cpSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ReviewAgent } from "./agents/agent";
import { CodexAgent } from "./agents/codexAgent";
import { FakeAgent } from "./agents/fakeAgent";
import { UnavailableAgent } from "./agents/unavailableAgent";
import type { AppConfig } from "./config";
import { GhCliClient, ghRunner } from "./github";
import type { GhRunner, GitHubClient } from "./github";
import { log } from "./log";
import type { AppPaths } from "./paths";
import type { ReviewServiceDeps } from "./reviewService";
import { personalSkillRoots } from "./skillFiles";
import { seedPrompts } from "./skills";
import { CODEX_MISSING_MESSAGE, checkToolPath, findOnPath, resolveCodexPath } from "./toolPaths";
import type { CodexResolution, ToolPathCheck } from "./toolPaths";

/** Where ReviewBuddy's own files are. */
export interface Installation {
  /** Source checkout, or `app.asar` in the packaged app. */
  root: string;
  packaged: boolean;
}

/** Files and directories a service needs, prepared for this run. */
export type ServiceFiles = Pick<ReviewServiceDeps, "skillRoots" | "promptsDir" | "mainDir" | "packaged"> & {
  /** Codex's working directory. */
  runtime: string;
  /** Runtime of the packaged app, which identifies ReviewBuddy's project in Codex. */
  packagedRuntime: string;
};

/**
 * Puts the agent runtime and prompts in place, and makes the runtime the working directory.
 *
 * @param paths Config and data locations.
 * @param installation Where to copy the runtime from.
 * @returns The prepared locations.
 */
export function prepareServiceFiles(paths: AppPaths, { root, packaged }: Installation): ServiceFiles {
  const packagedRuntime = join(paths.dataDir, "runtime");
  const runtime = packaged ? packagedRuntime : join(root, "runtime");
  if (packaged) {
    rmSync(runtime, { recursive: true, force: true });
    cpSync(join(dirname(root), "runtime"), runtime, { recursive: true });
  }
  process.chdir(runtime);
  const promptsDir = join(paths.dataDir, "prompts");
  seedPrompts(promptsDir);
  return {
    runtime,
    packagedRuntime,
    promptsDir,
    skillRoots: [join(runtime, ".agents", "skills"), ...personalSkillRoots(process.env, homedir())],
    mainDir: join(root, "out", "main"),
    packaged,
  };
}

export function createAgent(config: AppConfig, { runtime, packagedRuntime }: ServiceFiles): ReviewAgent {
  const { agentPlatform, codex } = config;
  if (agentPlatform === "fake") return new FakeAgent();
  if (agentPlatform === "unknown") {
    return new UnavailableAgent(
      agentPlatform,
      "Agent turns are off because ReviewBuddy could not load its config file. Fix the file and restart.",
    );
  }
  if (agentPlatform === "claude") {
    return new UnavailableAgent(
      agentPlatform,
      'ReviewBuddy cannot run Claude yet. Set `agent_platform = "codex"` in config.toml and restart.',
    );
  }
  return new CodexAgent({ ...config.agent, ...codex }, runtime, codex.path, packagedRuntime);
}

export function createGitHub(config: AppConfig): GitHubClient {
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "[tools] gh_path");
  if (!gh.ok) log.warn("app", gh.error);
  // A bad gh_path fails every call with an error naming the key; the auth banner reports it.
  const run: GhRunner = gh.ok ? ghRunner(gh.path ?? "gh") : () => Promise.reject(new Error(gh.error));
  return new GhCliClient(run);
}

/** Logs which gh and codex binaries will run; called once the login-shell PATH is in place. */
export function logToolPaths(config: AppConfig, packaged: boolean): void {
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "[tools] gh_path");
  if (gh.ok) {
    const resolved: string = gh.path ?? findOnPath("gh") ?? "not found on PATH";
    log.info("app", `gh: ${resolved}${gh.path ? " (from [tools] gh_path)" : ""}`);
  }
  log.info("app", `agent platform: ${config.agentPlatform}`);
  if (config.agentPlatform !== "codex") return;
  const codex: CodexResolution = resolveCodexPath(config.codex.path);
  if (!codex.ok) log.warn("app", codex.error);
  else if (codex.source === "config") log.info("app", `codex: ${codex.path} (from [codex] path)`);
  else if (codex.source === "path") log.info("app", `codex: ${codex.path} (found on PATH)`);
  else if (codex.source === "bundled") log.info("app", `codex: ${codex.path} (installed with the SDK)`);
  else if (packaged) log.warn("app", `codex: not found; agent turns will fail: ${CODEX_MISSING_MESSAGE}`);
  else
    log.info("app", "codex: not found on PATH; using the Codex CLI installed with the SDK in node_modules");
}
