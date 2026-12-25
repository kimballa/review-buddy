import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parse } from "smol-toml";
import { resolveCodexPath } from "../toolPaths";

export function hasCodexMcp(): boolean {
  try {
    const home = process.env.CODEX_HOME || join(homedir(), ".codex");
    const servers = parse(readFileSync(join(home, "config.toml"), "utf8")).mcp_servers;
    return !!servers && typeof servers === "object" && "reviewbuddy" in servers;
  } catch (error) {
    // A broken or inaccessible config is not evidence that setup is missing.
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export async function registerMcp(
  client: "codex" | "claude",
  codexPath: string,
  databasePath: string,
  packaged: boolean,
  signal: AbortSignal,
  mainDir: string,
): Promise<void> {
  const server = join(mainDir, "mcp", "mcp.js");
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
  let binary: string = client;
  if (client === "codex") {
    const resolution = resolveCodexPath(codexPath);
    if (!resolution.ok) throw new Error(resolution.error);
    binary = resolution.path ?? client;
  }
  try {
    await promisify(execFile)(binary, args, { signal, timeout: 15000 });
  } catch {
    throw new Error(
      "Could not register ReviewBuddy. Check that the CLI is installed and inspect its existing reviewbuddy MCP entry.",
    );
  }
}
