import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSkills, personalSkillRoots } from "../src/main/skillFiles";

let dir: string;

function skill(root: string, name: string, withFile: boolean = true): string {
  const folder = join(dir, root, name);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "SKILL.md");
  if (withFile) writeFileSync(file, "# skill\n");
  return file;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rb-skills-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("findSkills", () => {
  it("finds skill folders that hold a SKILL.md, preferring earlier roots", () => {
    const bundled = skill("bundled", "first-look");
    skill("bundled", "no-file", false);
    skill("personal", "first-look");
    const mine = skill("personal", "my-skill");
    const found = findSkills([join(dir, "bundled"), join(dir, "personal"), join(dir, "missing")]);
    expect(Object.fromEntries(found)).toEqual({ "first-look": bundled, "my-skill": mine });
  });
});

describe("personalSkillRoots", () => {
  it("uses ~/.agents/skills and ~/.codex/skills by default", () => {
    expect(personalSkillRoots({}, "/home/me")).toEqual(["/home/me/.agents/skills", "/home/me/.codex/skills"]);
  });

  it("honors an absolute CODEX_HOME and ignores a relative one", () => {
    expect(personalSkillRoots({ CODEX_HOME: "/opt/codex" }, "/home/me")[1]).toBe("/opt/codex/skills");
    expect(personalSkillRoots({ CODEX_HOME: "codex" }, "/home/me")[1]).toBe("/home/me/.codex/skills");
  });
});
