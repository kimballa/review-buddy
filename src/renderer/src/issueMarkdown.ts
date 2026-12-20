import type { ListItem, Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkStringify, { bullet: "*", rule: "-", listItemIndent: "one" })
  .freeze();

function scopeReferences(node: Nodes, prefix: string, labels: Map<string, string>): void {
  if (node.type === "linkReference" || node.type === "imageReference") {
    node.referenceType = "full";
  }
  if ("identifier" in node) {
    const label = labels.get(node.identifier) ?? `${prefix}-${labels.size + 1}`;
    labels.set(node.identifier, label);
    node.identifier = label;
    node.label = label;
  }
  if ("children" in node) {
    for (const child of node.children) scopeReferences(child, prefix, labels);
  }
}

/** Parses each issue independently before combining their blocks into a Markdown list. */
export function issuesMarkdown(comments: readonly string[]): string {
  if (!comments.length) return "";
  const items = comments.map((comment, index): ListItem => {
    const issue = markdown.parse(comment);
    scopeReferences(issue, `issue-${index + 1}`, new Map());
    // The Markdown parser produces block-level root children. mdast's Root type also allows phrasing fragments.
    return { type: "listItem", children: issue.children as ListItem["children"] };
  });
  return markdown.stringify({ type: "root", children: [{ type: "list", children: items }] }).trimEnd();
}
