import { expect, it } from "vitest";
import { highlight, highlightLines } from "../../src/renderer/src/highlighter";

it("highlights each line of a file for both themes, escaping its text", async () => {
  const lines = await highlightLines('const a = "<br>";\r\n\n// <b>', "typescript");
  expect(lines).toHaveLength(3);
  expect(lines?.[0]).toMatch(/--shiki-dark:.*--shiki-light:/);
  expect(lines?.join("")).not.toMatch(/<br?>/);
});

it("renders fences in unknown languages as plain text", async () => {
  expect(await highlight("a < b", "constructor")).toContain("<span>a &#x3C; b</span>");
});
