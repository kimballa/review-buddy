import { describe, expect, it } from "vitest";
import {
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

it("uses display names for the prior classification in saved recommendations and activity", () => {
  const reason = "Was needsReview: The remaining fix belongs in quickGlance.";
  expect(classificationReason(reason)).toEqual({
    previous: "Needs review",
    detail: "The remaining fix belongs in Quick glance.",
  });
  expect(
    displayReclassification(
      `Reclassified → **Quick glance** at 6:15 PM; latest update by kimballa. ${reason}`,
    ),
  ).toBe(
    "Reclassified: Needs review → **Quick glance** at 6:15 PM; latest update by kimballa. The remaining fix belongs in Quick glance.",
  );
});
