// Locates skill files on disk so the UI can open them in the user's Markdown editor.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { parseIssueDiscussion } from "../shared/issueDiscussion";
import { slashInvocations } from "../shared/skillInvocations";

/** Skill name to the path of its `SKILL.md`. */
export type SkillIndex = ReadonlyMap<string, string>;

export function codexHome(env: Readonly<Record<string, string | undefined>>, homeDir: string): string {
  return env.CODEX_HOME && isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : join(homeDir, ".codex");
}

export function claudeHome(env: Readonly<Record<string, string | undefined>>, homeDir: string): string {
  return env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR)
    ? env.CLAUDE_CONFIG_DIR
    : join(homeDir, ".claude");
}

/**
 * Directories the user's own Codex skills live in: `~/.agents/skills`, then Codex's skills folder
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
  return [join(homeDir, ".agents", "skills"), join(codexHome(env, homeDir), "skills")];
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

export class UnavailableSkillError extends Error {}

/**
 * Resolves only this turn's user prose, before adding history, templates or PR data. `mention` writes a
 * skill's name the way the agent expects it.
 */
export function resolveChatSkills(
  messages: string[],
  files: SkillIndex,
  known: ReadonlySet<string> = new Set(files.keys()),
  mention: (skill: string) => string = (skill) => "/" + skill,
): { messages: string[]; skills: { name: string; path: string }[] } {
  if (!messages.some((message) => message.includes("/"))) return { messages, skills: [] };

  const selected = new Map<string, string>();
  const translated = messages.map((message) => {
    const feedback = parseIssueDiscussion(message)?.feedback ?? message;
    let output = message.slice(0, message.length - feedback.length);
    let cursor = 0;
    for (const { skill, index, text } of slashInvocations(feedback, known)) {
      const path = files.get(skill);
      if (!path) throw new UnavailableSkillError("Skill /" + skill + " is disabled or unavailable.");
      selected.set(skill, path);
      output += feedback.slice(cursor, index) + mention(skill);
      cursor = index + text.length;
    }
    return output + feedback.slice(cursor);
  });
  return { messages: translated, skills: Array.from(selected, ([name, path]) => ({ name, path })) };
}

/**
 * Reads skills for an agent that cannot open them, with the sibling skills they link to.
 *
 * @param paths Paths of the `SKILL.md` files.
 */
export function skillText(paths: readonly string[]): string {
  const files = new Set(paths);
  const texts: string[] = [];
  // Iterating a set also visits the links added on the way.
  for (const path of files) {
    const text = readFileSync(path, "utf8");
    const folder = dirname(path);
    texts.push(`<skill name="${basename(folder)}">\n${text.trim()}\n</skill>`);
    for (const [, name] of text.matchAll(/\]\(\.\.\/([\w-]+)\/SKILL\.md\)/g)) {
      const link = join(dirname(folder), name, "SKILL.md");
      if (existsSync(link)) files.add(link);
    }
  }
  return texts.join("\n\n");
}
