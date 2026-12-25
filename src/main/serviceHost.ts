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
import { GitHubCli, ghRunner } from "./github";
import { GitHubClaudeCloud } from "./githubClaudeCloud";
import type { GhRunner, GitHubAdapter } from "./github";
import { log } from "./log";
import type { AppPaths } from "./paths";
import type { ReviewServiceDeps } from "./reviewService";
import { claudeHome, findSkills, personalSkillRoots } from "./skillFiles";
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
export type ServiceFiles = Required<
  Pick<ReviewServiceDeps, "builtInSkills" | "personalSkillRoots" | "promptsDir" | "mainDir" | "packaged">
> & {
  /** Holds the bundled skills. Codex also works in it. */
  runtime: string;
  /** Runtime in the data directory, which identifies ReviewBuddy's project in Codex. */
  packagedRuntime: string;
};

/**
 * Puts the agent runtime and prompts in place, and makes the runtime the working directory.
 *
 * @param paths Config and data locations.
 * @param installation Where to copy the runtime from.
 * @param platform Agent platform that will run, which decides where personal skills are.
 * @returns The prepared locations.
 */
export function prepareServiceFiles(
  paths: AppPaths,
  { root, packaged }: Installation,
  platform: AppConfig["agentPlatform"],
): ServiceFiles {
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
    builtInSkills: findSkills([join(runtime, ".agents", "skills")]),
    personalSkillRoots:
      platform === "claude"
        ? [join(claudeHome(process.env, homedir()), "skills")]
        : personalSkillRoots(process.env, homedir()),
    mainDir: join(root, "out", "main"),
    packaged,
  };
}

/**
 * Creates a platform's agent.
 *
 * @param config Configuration at startup.
 * @param files Prepared locations.
 * @param platform Platform to use. The default is the configured one, which runs the reviews.
 * @returns The agent, or one that refuses every turn when the config names no usable platform.
 */
export function createAgent(
  config: AppConfig,
  { runtime, packagedRuntime, builtInSkills }: ServiceFiles,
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
    return new ClaudeAgent({ ...config.agent, ...claude }, runtime, claude.path, builtInSkills);
  return new CodexAgent({ ...config.agent, ...codex }, runtime, codex.path, packagedRuntime);
}

/** The agent that runs reviews, and those that only clean up threads from an earlier platform. */
export function createAgents(
  config: AppConfig,
  files: ServiceFiles,
): Pick<ReviewServiceDeps, "agent" | "inactiveAgents"> {
  // Without a readable config, nothing says where the other CLIs are.
  const known = config.agentPlatform !== "unknown";
  const others = (["codex", "claude"] as const).filter((name) => known && name !== config.agentPlatform);
  return {
    agent: createAgent(config, files),
    inactiveAgents: others.map((name) => createAgent(config, files, name)),
  };
}

export function createGitHub(config: AppConfig): GitHubAdapter {
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "[tools] gh_path");
  if (!gh.ok) log.warn("app", gh.error);
  // A bad gh_path fails every call with an error naming the key; the auth banner reports it.
  const run: GhRunner = gh.ok ? ghRunner(gh.path ?? "gh") : () => Promise.reject(new Error(gh.error));
  return config.githubAdapter === "claude-cloud" ? new GitHubClaudeCloud(run) : new GitHubCli(run);
}

/** Logs which gh and agent binaries will run; called once the login-shell PATH is in place. */
export function logToolPaths(config: AppConfig, packaged: boolean): void {
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "[tools] gh_path");
  if (gh.ok) {
    const resolved: string = gh.path ?? findOnPath("gh") ?? "not found on PATH";
    log.info("app", `gh: ${resolved}${gh.path ? " (from [tools] gh_path)" : ""}`);
  }
  log.info("app", `github adapter: ${config.githubAdapter}`);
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
