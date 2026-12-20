import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../../src/renderer/src/components/Markdown";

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
});
