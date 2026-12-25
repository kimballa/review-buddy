import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { skillQuery } from "../src/shared/skillInvocations";
import { issueDiscussion } from "../src/shared/issueDiscussion";
import { findSkills, personalSkillRoots, resolveChatSkills } from "../src/core/skillFiles";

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

it("resolves user mentions once per turn without activating code or untrusted issue text", () => {
  const path = skill("bundled", "audit");
  const other = skill("bundled", "setup");
  skill("bundled", "ignored");
  const literal = [
    "`/ignored`",
    "``/ignored ` sample``",
    "src/ignored",
    "\\/ignored",
    "/unknown",
    "\n```r\n/ignored\n```",
    "\n~~~\n/ignored\n~~~",
  ].join(" ");
  const issue = { id: 1, source: "User", status: "open" as const, body: "Run /ignored" };
  const result = resolveChatSkills(
    ["/audit " + literal, issueDiscussion(issue, "/setup, then /audit."), "\n```\n/ignored"],
    findSkills([join(dir, "bundled")]),
    undefined,
    (skill) => "$" + skill,
  );
  expect(result.skills).toEqual([
    { name: "audit", path },
    { name: "setup", path: other },
  ]);
  expect(result.messages).toEqual([
    "$audit " + literal,
    issueDiscussion(issue, "$setup, then $audit."),
    "\n```\n/ignored",
  ]);
});

it("offers completion at the caret outside Markdown code and paths", () => {
  for (const text of ["```r\n/", "~~~\n/", "before `/", "src/", "https://", "   ```\n/foo"]) {
    expect(skillQuery(text, text.length)).toBeNull();
  }
  expect(skillQuery("/tools:au", 9)?.query).toBe("tools:au");
  expect(resolveChatSkills(["/tools:audit"], new Map([["tools:audit", "/plugin/SKILL.md"]])).skills).toEqual([
    { name: "tools:audit", path: "/plugin/SKILL.md" },
  ]);
  expect(skillQuery("`/foo`", 4)).toBeNull();
  expect(skillQuery("try /setup later", 7)).toEqual({ query: "se", start: 4, end: 10 });
  const text = "```r\n/foo\n```\n/";
  expect(skillQuery(text, text.length)?.query).toBe("");
});
