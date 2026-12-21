// Codex enforces the filesystem boundary. ReviewBuddy grants additional reads for one turn.
import { realpathSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { checkoutPath, requireCanonicalCheckout, type AgentTurnSettings } from "../config";
import { codexHome, personalSkillRoots } from "../skillFiles";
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
  patchDirectories: string[] = [],
): Promise<{
  options: Record<string, unknown>;
  config: object;
  checkout?: string;
}> {
  const runtime = await realpath(runtimeDirectory);
  let root: string | undefined;
  if (checkout && settings.sandboxMode !== "danger-full-access") {
    const path = checkoutPath(checkout, runtime);
    try {
      root = await realpath(path);
      if (!(await stat(root)).isDirectory()) throw new Error("Expected a directory.");
    } catch {
      throw new Error(`Repository working directory is unavailable: ${path}`);
    }
    requireCanonicalCheckout(path, root);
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
      runtimeWorkspaceRoots: [...(root ? [root] : []), ...patchDirectories],
      // Codex Auto-review can grant the full native request before the client can limit it to reads.
      approvalsReviewer: "user",
      approvalPolicy: profile === FULL_PROFILE ? "never" : READ_APPROVAL_POLICY,
    },
  };
}

function containsPath(directory: string, path: string): boolean {
  const suffix = relative(directory, path);
  return suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

function installedSkillRoots(): string[] {
  const home = homedir();
  const codexDirectory = codexHome(process.env, home);
  const [userSkills, codexSkills] = personalSkillRoots(process.env, home);
  const roots = [
    [home, userSkills],
    [codexDirectory, codexSkills],
    [codexDirectory, join(codexDirectory, "plugins", "cache")],
  ];
  const directories: string[] = [];
  for (const [base, root] of roots) {
    try {
      // Resolve the user's home directories, then reject redirects anywhere below them.
      const expected = join(realpathSync(base), relative(base, root));
      if (realpathSync(root) === expected && statSync(expected).isDirectory()) {
        directories.push(expected);
      }
    } catch {
      // Skill roots are optional and may be removed while Codex is running.
    }
  }
  return directories;
}

export function areEnabledSkillReads(
  paths: readonly string[],
  listSkills: () => Promise<string[]>,
): false | Promise<boolean> {
  if (!paths.length) return false;
  const roots = installedSkillRoots();
  const underSkillRoot = (path: string): boolean =>
    roots.some((root) => path !== root && containsPath(root, path));
  if (!paths.every(underSkillRoot)) return false;
  return checkEnabledSkillReads(paths, listSkills, underSkillRoot);
}

async function checkEnabledSkillReads(
  paths: readonly string[],
  listSkills: () => Promise<string[]>,
  underSkillRoot: (path: string) => boolean,
): Promise<boolean> {
  // Check the actual targets and grant only the canonical paths that were requested.
  try {
    if (!(await Promise.all(paths.map(async (path) => (await realpath(path)) === path))).every(Boolean))
      return false;
  } catch {
    return false;
  }

  const skillDirectories: string[] = [];
  for (const skill of await listSkills()) {
    const directory = dirname(skill);
    if (
      basename(skill) !== "SKILL.md" ||
      !underSkillRoot(directory) ||
      !paths.some((path) => containsPath(directory, path))
    )
      continue;
    try {
      if ((await realpath(skill)) === skill) skillDirectories.push(directory);
    } catch {
      // The skill may have been removed since discovery.
    }
  }
  return paths.every((path) => skillDirectories.some((directory) => containsPath(directory, path)));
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
