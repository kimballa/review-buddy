// What the Electron app and the headless daemon both do to run a review service.

import { cpSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ReviewAgent } from "./agents/agent";
import { ClaudeAgent } from "./agents/claudeAgent";
import { CodexAgent } from "./agents/codexAgent";
import { FakeAgent } from "./agents/fakeAgent";
import { UnavailableAgent } from "./agents/unavailableAgent";
import type { AppConfig } from "./config";
import { GhCliClient, ghRunner } from "./github";
import type { GhRunner, GitHubClient } from "./github";
import { log } from "./log";
import type { AppPaths } from "./paths";
import type { AgentPlatform } from "../shared/types";
import type { ReviewServiceDeps } from "./reviewService";
import { claudeHome, personalSkillRoots } from "./skillFiles";
import { seedPrompts } from "./skills";
import {
  CODEX_MISSING_MESSAGE,
  checkToolPath,
  findOnPath,
  resolveClaudePath,
  resolveCodexPath,
} from "./toolPaths";
import type { CodexResolution, ToolPathCheck } from "./toolPaths";

/** Where ReviewBuddy's own files are. */
export interface Installation {
  /** Source checkout, or `app.asar` in the packaged app. */
  root: string;
  packaged: boolean;
}

/** Files and directories a service needs, prepared for this run. */
export type ServiceFiles = Pick<ReviewServiceDeps, "skillRoots" | "promptsDir" | "mainDir" | "packaged"> & {
  /** The agent's working directory. */
  runtime: string;
  /** Runtime in the data directory, which identifies ReviewBuddy's project in Codex. */
  packagedRuntime: string;
};

/**
 * Puts the agent runtime and prompts in place, and makes the runtime the working directory.
 *
 * @param paths Config and data locations.
 * @param installation Where to copy the runtime from.
 * @param platform Agent platform that will run.
 * @returns The prepared locations.
 */
export function prepareServiceFiles(
  paths: AppPaths,
  { root, packaged }: Installation,
  platform: AppConfig["agentPlatform"],
): ServiceFiles {
  const packagedRuntime = join(paths.dataDir, "runtime");
  // Inside a source checkout, Claude would also load that checkout's CLAUDE.md and skills.
  const copied = packaged || platform === "claude";
  const runtime = copied ? packagedRuntime : join(root, "runtime");
  if (copied) {
    rmSync(runtime, { recursive: true, force: true });
    cpSync(join(packaged ? dirname(root) : root, "runtime"), runtime, { recursive: true });
  }
  process.chdir(runtime);
  const promptsDir = join(paths.dataDir, "prompts");
  seedPrompts(promptsDir);
  return {
    runtime,
    packagedRuntime,
    promptsDir,
    skillRoots: [
      join(runtime, ".agents", "skills"),
      ...(platform === "claude"
        ? [join(claudeHome(process.env, homedir()), "skills")]
        : personalSkillRoots(process.env, homedir())),
    ],
    mainDir: join(root, "out", "main"),
    packaged,
  };
}

/**
 * Creates a platform's agent.
 *
 * @param config Configuration at startup.
 * @param files Prepared locations.
 * @param platform Platform to open. The default is the configured one, which runs the reviews.
 * @returns The agent, or one that refuses every turn when the config names no usable platform.
 */
export function createAgent(
  config: AppConfig,
  { runtime, packagedRuntime }: ServiceFiles,
  platform: AppConfig["agentPlatform"] = config.agentPlatform,
): ReviewAgent {
  const { claude, codex } = config;
  if (platform === "fake") return new FakeAgent();
  if (platform === "unknown") {
    return new UnavailableAgent(
      platform,
      "Agent turns are off because ReviewBuddy could not load its config file. Fix the file and restart.",
    );
  }
  if (platform === "claude")
    return new ClaudeAgent({ ...config.agent, ...claude }, packagedRuntime, claude.path);
  return new CodexAgent({ ...config.agent, ...codex }, runtime, codex.path, packagedRuntime);
}

/** The agents a service needs: the one that runs reviews, and a way to reach the others for cleanup. */
export function createAgents(
  config: AppConfig,
  files: ServiceFiles,
): Pick<ReviewServiceDeps, "agent" | "openAgent"> {
  return {
    agent: createAgent(config, files),
    // Without a readable config, nothing says where the other CLIs are.
    ...(config.agentPlatform !== "unknown" && {
      openAgent: (platform: AgentPlatform) => createAgent(config, files, platform),
    }),
  };
}

export function createGitHub(config: AppConfig): GitHubClient {
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "[tools] gh_path");
  if (!gh.ok) log.warn("app", gh.error);
  // A bad gh_path fails every call with an error naming the key; the auth banner reports it.
  const run: GhRunner = gh.ok ? ghRunner(gh.path ?? "gh") : () => Promise.reject(new Error(gh.error));
  return new GhCliClient(run);
}

/** Logs which gh and agent binaries will run; called once the login-shell PATH is in place. */
export function logToolPaths(config: AppConfig, packaged: boolean): void {
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "[tools] gh_path");
  if (gh.ok) {
    const resolved: string = gh.path ?? findOnPath("gh") ?? "not found on PATH";
    log.info("app", `gh: ${resolved}${gh.path ? " (from [tools] gh_path)" : ""}`);
  }
  log.info("app", `agent platform: ${config.agentPlatform}`);
  if (config.agentPlatform === "claude") {
    const claude = resolveClaudePath(config.claude.path);
    if (claude.ok) {
      const source = claude.source === "config" ? "from [claude] path" : "found on PATH";
      log.info("app", `claude: ${claude.path} (${source})`);
    } else log.warn("app", claude.error);
  }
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
