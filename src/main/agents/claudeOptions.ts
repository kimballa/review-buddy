// How ReviewBuddy's sandbox modes map onto Claude's own tools, permissions and sandbox. The user's Claude
// settings still apply, and whatever they leave undecided is asked in ReviewBuddy.

import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentTurnSettings } from "../config";
import { claudeHome } from "../skillFiles";

/** ReviewBuddy's in-process tools. The user may have registered its external server as `reviewbuddy`. */
export const TOOL_SERVER = "reviewbuddy_internal";
/** ReviewBuddy's own skills load as this plugin, so no other skill can take their names. */
export const SKILL_PLUGIN = "reviewbuddy";

const REVIEW_TOOLS = ["Read", "Grep", "Glob", "Bash", "Skill", "ToolSearch", "WebFetch", "WebSearch"];

/**
 * Claude's options for a turn that can use tools.
 *
 * @param settings The turn's sandbox settings.
 * @param runtime ReviewBuddy's runtime, where Claude works.
 * @param directories The checkout and patch folders to review.
 */
export function claudeOptions(
  { sandboxMode, networkAccess }: AgentTurnSettings,
  runtime: string,
  directories: string[],
): Partial<Options> {
  const settings = {
    autoMemoryEnabled: false,
    // The user's registration of ReviewBuddy's external server would duplicate the internal tools.
    deniedMcpServers: [{ serverName: "reviewbuddy" }],
  };
  const shared: Partial<Options> = {
    cwd: runtime,
    additionalDirectories: directories,
    settingSources: ["user", "project"],
    settings,
  };
  if (sandboxMode === "danger-full-access")
    return {
      ...shared,
      tools: [...REVIEW_TOOLS, "Edit", "Write"],
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      sandbox: { enabled: false },
    };
  const canWrite = sandboxMode === "workspace-write";
  const home = claudeHome(process.env, homedir());
  return {
    ...shared,
    settings: {
      ...settings,
      permissions: {
        // Paths in these rules are absolute only with a second slash.
        allow: ["Skill", `mcp__${TOOL_SERVER}`, ...(canWrite ? [`Edit(/${runtime}/**)`] : [])],
      },
    },
    tools: canWrite ? [...REVIEW_TOOLS, "Edit", "Write"] : REVIEW_TOOLS,
    permissionMode: "default",
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: canWrite && networkAccess ? { allowedDomains: ["*"] } : { strictAllowlist: true },
      filesystem: {
        denyRead: ["~/"],
        allowRead: [runtime, ...directories, join(home, "skills"), join(home, "plugins")],
        // Commands can write to the working directory unless it is listed here.
        denyWrite: canWrite ? directories : [runtime, ...directories],
      },
    },
  };
}
