// Locates skill files on disk so the UI can open them in the user's Markdown editor.

import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** Skill name to the path of its `SKILL.md`. */
export type SkillIndex = ReadonlyMap<string, string>;

/**
 * Directories the user's own skills live in: `~/.agents/skills`, then Codex's skills folder
 * (`$CODEX_HOME/skills`, or `~/.codex/skills` when `CODEX_HOME` is not an absolute path).
 *
 * @param env Environment variables to consult (normally `process.env`).
 * @param homeDir The user's home directory.
 * @returns Skill directories in priority order.
 */
export function personalSkillRoots(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): string[] {
  const codexHome: string =
    env.CODEX_HOME && isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : join(homeDir, ".codex");
  return [join(homeDir, ".agents", "skills"), join(codexHome, "skills")];
}

/**
 * Lists the skills under each root (`<root>/<name>/SKILL.md`). Earlier roots win when two define
 * the same name. Missing or unreadable roots are skipped.
 *
 * @param roots Skill directories in priority order.
 * @returns The skills found, keyed by directory name.
 */
export function findSkills(roots: readonly string[]): SkillIndex {
  const skills: Map<string, string> = new Map();
  for (const root of roots) {
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      const file: string = join(root, name, "SKILL.md");
      if (!skills.has(name) && existsSync(file)) skills.set(name, file);
    }
  }
  return skills;
}
