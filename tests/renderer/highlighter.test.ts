import { expect, it } from "vitest";
import { highlight, highlightFile } from "../../src/renderer/src/highlighter";

it("highlights each line of a file for both themes, escaping its text", async () => {
  const html = await highlightFile('const a = "<br>";\r\n\n// <b>', "typescript");
  const lines = html?.split("\n");
  expect(lines).toHaveLength(3);
  expect(lines?.[0]).toMatch(/--shiki-dark:.*--shiki-light:/);
  expect(html).not.toMatch(/<br?>/);
});

it("renders fences in unknown languages as plain text", async () => {
  expect(await highlight("a < b", "constructor")).toContain("<span>a &#x3C; b</span>");
});
