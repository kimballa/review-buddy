import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { describe, expect, it } from "vitest";
import { remarkSkillRefs, SKILL_URL_SCHEME } from "../src/shared/remarkSkillRefs";

const known = new Set(["first-look", "my-skill"]);

function render(markdown: string): string {
  const plugin = remarkSkillRefs(known);
  const urlTransform = (url: string): string =>
    url.startsWith(SKILL_URL_SCHEME) ? url : defaultUrlTransform(url);
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [plugin as never], urlTransform }, markdown),
  );
}

describe("remarkSkillRefs", () => {
  it("links /name and $name in prose and whole inline code spans", () => {
    const html = render("Run /first-look then $my-skill, or `/first-look`.");
    expect(html.match(/class="skill-ref"/g)).toHaveLength(3);
    expect(html).toContain('href="skill:first-look"');
    expect(html).toContain('href="skill:my-skill"');
  });

  it("leaves unknown names, paths, longer code, and fenced code alone", () => {
    expect(render("/other and src/first-look/x.ts")).not.toContain("<a");
    expect(render("`run /first-look now`")).not.toContain("<a");
    expect(render("```\n/first-look\n```")).not.toContain("<a");
  });

  it("keeps existing links' targets", () => {
    expect(render("[/first-look](https://github.com/o/r)")).not.toContain("skill:");
  });
});
