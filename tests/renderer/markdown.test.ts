import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { Markdown } from "../../src/renderer/src/components/Markdown";
import { issuesMarkdown } from "../../src/renderer/src/issueMarkdown";

it("keeps quoted directives visible as code when directive cards are disabled", () => {
  const source = [
    "```reviewbuddy-classification",
    '{"section":"quickGlance","recommendation":"approve","reason":"All checks passed."}',
    "```",
    "",
    "```reviewbuddy-additional-reviewers",
    '{"reviewers":["Migration Reviewer"]}',
    "```",
  ].join("\n");
  const html = renderToStaticMarkup(createElement(Markdown, { source, renderDirectives: false }));
  expect(html.match(/<pre><code>/g)).toHaveLength(2);
  expect(html).toContain("&quot;recommendation&quot;:&quot;approve&quot;");
  expect(html).toContain("Migration Reviewer");
  expect(html).not.toContain("Recommendation: Approve");
});

function renderClassification(directive: {
  section: string;
  recommendation?: string;
  reason: string;
}): string {
  const source = ["```reviewbuddy-classification", JSON.stringify(directive), "```"].join("\n");
  return renderToStaticMarkup(createElement(Markdown, { source }));
}

describe("classification cards", () => {
  it("shows the whole-PR recommendation once, followed by its reason", () => {
    const html = renderClassification({
      recommendation: "approve",
      section: "quickGlance",
      reason: "All checks passed.",
    });

    expect(html).toContain('<div class="card-title">⟐ Recommendation: Approve</div>');
    expect(html.match(/Approve/g)).toHaveLength(1);
    expect(html).not.toContain("Quick glance");
    expect(html).toContain("All checks passed.");
  });

  it("keeps the previous section on saved cards without a recommendation", () => {
    const html = renderClassification({
      section: "quickGlance",
      reason: "Was waitingOnAuthor: The author replied.",
    });

    expect(html).toContain("Classified → Quick glance");
    expect(html).toContain("Was Waiting on author: The author replied.");
  });

  it("renders a directive quoted as evidence as ordinary code", () => {
    const source = ["> ```reviewbuddy-questions", '> {"questions":["Quoted example"]}', "> ```"].join("\n");
    const html = renderToStaticMarkup(createElement(Markdown, { source, onPostQuestions() {} }));
    expect(html).toContain("Quoted example");
    expect(html).not.toContain("Post as comment");
  });
});

describe("bulk issue Markdown", () => {
  it("retains each issue's own reference links and images", () => {
    const source = issuesMarkdown([
      "[Details] and ![Screenshot][picture]\n\n[details]: https://example.com/first\n[picture]: https://example.com/1.png",
      "[Details][] and ![Screenshot][picture]\n\n[details]: https://example.com/second\n[picture]: https://example.com/2.png",
      "[Details] without a definition",
    ]);
    const html = renderToStaticMarkup(
      createElement(ReactMarkdown, { children: source, remarkPlugins: [remarkGfm] }),
    );
    expect(html).toContain('<a href="https://example.com/first">Details</a>');
    expect(html).toContain('<a href="https://example.com/second">Details</a>');
    expect(html).toContain('src="https://example.com/1.png" alt="Screenshot"');
    expect(html).toContain('src="https://example.com/2.png" alt="Screenshot"');
    expect(html).toContain("[Details] without a definition");
  });

  it("keeps thematic breaks and tab-indented code inside their respective bullets", () => {
    const source = issuesMarkdown(["---\n\nAfter the break.", "\tconst value = 1;\n\nAfter the code."]);
    const html = renderToStaticMarkup(
      createElement(ReactMarkdown, { children: source, remarkPlugins: [remarkGfm] }),
    );
    expect(html).toMatch(/<ul>\s*<li>\s*<hr\/>/);
    expect(html).toMatch(/<li>\s*<pre><code>const value = 1;\n<\/code><\/pre>/);
    expect(html.match(/<li>/g)).toHaveLength(2);
  });
});
