// Codex enforces the filesystem boundary. ReviewBuddy grants user-approved reads for one turn.
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { AgentTurnSettings } from "../config";
import { findOnPath } from "../toolPaths";

const READ_PROFILE = "reviewbuddy";
const WRITE_PROFILE = "reviewbuddy-write";
const NETWORK_PROFILE = "reviewbuddy-network";
const FULL_PROFILE = ":danger-full-access";

const READ_APPROVAL_POLICY = {
  granular: {
    request_permissions: true,
    sandbox_approval: false,
    rules: false,
    skill_approval: false,
    mcp_elicitations: false,
  },
};

export async function reviewPermissions(
  settings: AgentTurnSettings,
  runtimeDirectory: string,
  codexPath: string,
  checkout: string | undefined,
): Promise<{
  options: Record<string, unknown>;
  config: object;
  checkout?: string;
}> {
  const runtime = await realpath(runtimeDirectory);
  let root: string | undefined;
  if (checkout && settings.sandboxMode !== "danger-full-access") {
    const path = checkout.startsWith("~/") ? join(homedir(), checkout.slice(2)) : resolve(runtime, checkout);
    try {
      root = await realpath(path);
      if (!(await stat(root)).isDirectory()) throw new Error("Expected a directory.");
    } catch {
      throw new Error(`Repository working directory is unavailable: ${path}`);
    }
    if (root !== path)
      throw new Error(
        `Repository checkout resolves to a different directory. Configure its canonical path before reviewing: ${path}`,
      );
  }
  // A CLI installed outside the system paths must be able to launch its own sandbox helper.
  const binaryReads = await executableReads([codexPath, findOnPath("rg")]);
  const ghReads = await executableReads([findOnPath("gh")]);
  const filesystem = {
    ":minimal": "read",
    ":workspace_roots": { ".": "read" },
    ...binaryReads,
  };
  // Register every scoped profile when opening the thread, so a running App Server can switch
  // profiles on a later turn without changing an active turn's sandbox.
  const config = {
    permissions: {
      [READ_PROFILE]: { filesystem: { ...filesystem, [runtime]: "read" }, network: { enabled: false } },
      [WRITE_PROFILE]: { filesystem: { ...filesystem, [runtime]: "write" }, network: { enabled: false } },
      [NETWORK_PROFILE]: {
        filesystem: { ...filesystem, ...ghReads, [runtime]: "write" },
        network: { enabled: true },
      },
    },
  };
  let profile = READ_PROFILE;
  if (settings.sandboxMode === "danger-full-access") profile = FULL_PROFILE;
  if (settings.sandboxMode === "workspace-write")
    profile = settings.networkAccess ? NETWORK_PROFILE : WRITE_PROFILE;
  return {
    checkout: root,
    config,
    options: {
      permissions: profile,
      runtimeWorkspaceRoots: root ? [root] : [],
      // Codex Auto-review can grant the full native request before the client can limit it to reads.
      approvalsReviewer: "user",
      approvalPolicy: profile === FULL_PROFILE ? "never" : READ_APPROVAL_POLICY,
    },
  };
}

async function executableReads(paths: Array<string | undefined>): Promise<Record<string, "read">> {
  const reads: Record<string, "read"> = {};
  for (const path of paths) {
    if (!path) continue;
    reads[path] = "read";
    reads[await realpath(path)] = "read";
  }
  return reads;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** Echo only the absolute read paths shown in the approval card, even for a mixed request. */
export function requestedReads(value: unknown): { fileSystem: object; paths: string[] } {
  const fileSystem = record(record(value).fileSystem);
  const absolute = (path: unknown): path is string =>
    typeof path === "string" && isAbsolute(path) && [...path].every((char) => char >= " " && char !== "\x7f");
  const read = Array.isArray(fileSystem.read) ? fileSystem.read.filter(absolute) : [];
  const entries = Array.isArray(fileSystem.entries)
    ? fileSystem.entries.filter((entry) => {
        const { access, path } = record(entry);
        const target = record(path);
        return access === "read" && target.type === "path" && absolute(target.path);
      })
    : [];
  return {
    fileSystem: { read, write: null, ...(entries.length > 0 && { entries }) },
    paths: [...new Set([...read, ...entries.map((entry) => record(record(entry).path).path as string)])],
  };
}
