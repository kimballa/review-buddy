import { describe, expect, it } from "vitest";
import { splitSkillRefs } from "../src/shared/skillRefs";

const known = new Set(["first-look", "security-review"]);
const linked = (text: string): string[] =>
  splitSkillRefs(text, known)
    .filter((segment) => segment.skill)
    .map((segment) => segment.text);

describe("splitSkillRefs", () => {
  it("links /name and $name for known skills and keeps the text intact", () => {
    const text = "Use the /first-look skill, then $security-review.";
    expect(linked(text)).toEqual(["/first-look", "$security-review"]);
    expect(
      splitSkillRefs(text, known)
        .map((segment) => segment.text)
        .join(""),
    ).toBe(text);
  });

  it("names the skill without its prefix", () => {
    expect(splitSkillRefs("/first-look", known)).toEqual([{ text: "/first-look", skill: "first-look" }]);
  });

  it("ignores unknown names, paths, and longer tokens", () => {
    expect(linked("/unknown and $other")).toEqual([]);
    expect(linked("see src/first-look/index.ts")).toEqual([]);
    expect(linked("https://x.dev/first-look")).toEqual([]);
    expect(linked("/first-look/SKILL.md")).toEqual([]);
    expect(linked("a/first-look")).toEqual([]);
  });

  it("allows trailing punctuation and line starts", () => {
    expect(linked("/first-look.")).toEqual(["/first-look"]);
    expect(linked("run\n$security-review, please")).toEqual(["$security-review"]);
  });
});
