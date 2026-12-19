// Locates skill files on disk so the UI can open them in the user's Markdown editor.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Skill name to the path of its `SKILL.md`. */
export type SkillIndex = ReadonlyMap<string, string>;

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
