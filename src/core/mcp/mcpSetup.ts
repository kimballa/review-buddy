import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse } from "smol-toml";
import type { AgentPlatform } from "../../shared/types";
import { codexHome } from "../skillFiles";
import { resolveClaudePath, resolveCodexPath } from "../toolPaths";

/** Whether the user's own sessions of the running platform can already read ReviewBuddy's findings. */
export function hasMcp(platform: AgentPlatform | "unknown"): boolean {
  try {
    const servers: unknown =
      platform === "claude"
        ? JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json"), "utf8"))
            .mcpServers
        : parse(readFileSync(join(codexHome(process.env, homedir()), "config.toml"), "utf8")).mcp_servers;
    return !!servers && typeof servers === "object" && "reviewbuddy" in servers;
  } catch (error) {
    // A broken or inaccessible config is not evidence that setup is missing.
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export async function registerMcp(
  client: "codex" | "claude",
  configuredPath: string,
  databasePath: string,
  packaged: boolean,
  signal: AbortSignal,
  coreDir: string,
): Promise<void> {
  const server = join(coreDir, "mcp", "mcp.js");
  if (!existsSync(server)) throw new Error("The MCP server is not built. Run `pnpm build` first.");
  const command = packaged
    ? ["/usr/bin/env", "ELECTRON_RUN_AS_NODE=1", process.execPath, server]
    : ["node", server];
  const args = [
    "mcp",
    "add",
    ...(client === "claude" ? ["--scope", "user"] : []),
    "reviewbuddy",
    "--",
    ...command,
    "--database",
    databasePath,
  ];
  const resolution =
    client === "codex" ? resolveCodexPath(configuredPath) : resolveClaudePath(configuredPath);
  if (!resolution.ok) throw new Error(resolution.error);
  const binary = resolution.path ?? client;
  try {
    await promisify(execFile)(binary, args, { signal, timeout: 15000 });
  } catch {
    throw new Error(
      "Could not register ReviewBuddy. Check that the CLI is installed and inspect its existing reviewbuddy MCP entry.",
    );
  }
}
