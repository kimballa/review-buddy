import { describe, expect, it } from "vitest";
import {
  parseAttention,
  parseLocationCard,
  classificationReason,
  displayReclassification,
  parseClassification,
  parseDirectives,
  parseQuestions,
} from "../src/shared/directives";

describe("parseQuestions", () => {
  it("keeps trimmed string questions in order", () => {
    expect(parseQuestions('{"questions": [" Why? ", "How?"]}')).toEqual({ questions: ["Why?", "How?"] });
  });

  it("drops blank and non-string entries", () => {
    expect(parseQuestions('{"questions": ["", "  ", 3, null, "Real?"]}')).toEqual({ questions: ["Real?"] });
  });

  it("rejects invalid JSON, a missing list, and an empty list", () => {
    expect(parseQuestions("not json")).toBeUndefined();
    expect(parseQuestions('{"other": []}')).toBeUndefined();
    expect(parseQuestions('{"questions": []}')).toBeUndefined();
  });
});

describe("parseDirectives questions", () => {
  const fence = (lang: string, body: string): string => "```" + lang + "\n" + body + "\n```";

  it("extracts a questions block alongside other directives", () => {
    const markdown = [
      "Notes.",
      fence("reviewbuddy-questions", '{"questions": ["Is it safe?"]}'),
      fence(
        "reviewbuddy-classification",
        '{"section": "needsReview", "tag": "", "reason": "r", "summary": ""}',
      ),
    ].join("\n\n");
    const result = parseDirectives(markdown);
    expect(result.questions).toEqual({ questions: ["Is it safe?"] });
    expect(result.classification?.section).toBe("needsReview");
    expect(result.rejected).toBe(0);
  });

  it("counts a malformed questions block as rejected", () => {
    const result = parseDirectives(fence("reviewbuddy-questions", '{"questions": "nope"}'));
    expect(result.questions).toBeUndefined();
    expect(result.rejected).toBe(1);
  });

  it("only interprets complete top-level Markdown fences", () => {
    const example = fence("reviewbuddy-questions", '{"questions":["Example"]}');
    const markdown = [
      fence("reviewbuddy-questions", '{"questions":["Actual question"]}'),
      example.replace(/^/gm, "> "),
      "- Example in a list\n\n" + example.replace(/^/gm, "  "),
      "````markdown\n" + example + "\n````",
      "    " + example.replaceAll("\n", "\n    "),
      '```reviewbuddy-questions\n{"questions":["Unfinished block"]}',
    ].join("\n\n");
    expect(parseDirectives(markdown)).toEqual({
      proposals: [],
      rejected: 0,
      questions: { questions: ["Actual question"] },
    });
  });
});

describe("parseClassification recommendation", () => {
  const base = '"section": "quickGlance", "tag": "", "reason": "r", "summary": ""';

  it("keeps a valid whole-PR recommendation", () => {
    expect(parseClassification(`{${base}, "recommendation": "approve"}`)?.recommendation).toBe("approve");
  });

  it("ignores an unknown or missing recommendation without rejecting the block", () => {
    expect(parseClassification(`{${base}, "recommendation": "ship it"}`)).toEqual({
      section: "quickGlance",
      tag: "",
      reason: "r",
      summary: "",
    });
    expect(parseClassification(`{${base}}`)?.recommendation).toBeUndefined();
  });
});

it("recognizes prior classifications without changing links in the reason", () => {
  const detail = "Follow up in [the helper](https://example.com/quickGlance.ts).";
  expect(classificationReason(`Was waitingOnAuthor: ${detail}`)).toEqual({
    previous: "Waiting on author",
    detail,
  });
});

it.each([
  ["kimballa", "Approve", "Approve"],
  ["Jane Doe", "quickGlance", "Quick glance"],
  ["Jane A. Doe", "needsReview", "Needs review"],
])("keeps the saved prior recommendation in the explanation for %s", (author, prior, title) => {
  const detail = "Follow up in [the helper](https://example.com/quickGlance.ts).";
  expect(
    displayReclassification(
      `Reclassified → **Needs review** at 6:15 PM; latest update by ${author}. Was ${prior}: ${detail}`,
    ),
  ).toBe(`Reclassified: **Needs review** at 6:15 PM; latest update by ${author}. Was ${title}: ${detail}`);
});

describe("code locations", () => {
  it("keeps the valid locations of an attention block", () => {
    const locations = [
      { file: "a.py", line: 3, endLine: 5, reason: "Check this" },
      { file: "b.py", line: 9, side: "old" },
      { file: "c.py", line: 5, endLine: 3 },
      { line: 1 },
    ];
    expect(parseAttention(JSON.stringify({ locations }))).toEqual([
      { file: "a.py", range: { start: 3, end: 5, side: "new" }, reason: "Check this" },
      { file: "b.py", range: { start: 9, end: 9, side: "old" }, reason: "" },
    ]);
    expect(parseAttention('{"locations":[]}')).toBeUndefined();
  });

  it("accepts a card without lines, but not an end without a start", () => {
    expect(parseLocationCard('{"file":"a.py"}')).toEqual({ file: "a.py", reason: "" });
    expect(parseLocationCard('{"file":"a.py","endLine":4}')).toBeUndefined();
  });

  it("counts malformed blocks as rejected", () => {
    const fence = (lang: string, body: string): string => "```" + lang + "\n" + body + "\n```";
    const markdown = [
      fence("reviewbuddy-diff", '{"file":"a.py","line":2}'),
      fence("reviewbuddy-file", "{}"),
      fence("reviewbuddy-attention", "nope"),
    ].join("\n\n");
    expect(parseDirectives(markdown).rejected).toBe(2);
  });
});
