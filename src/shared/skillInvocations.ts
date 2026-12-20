import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { findSkillRefs, type SkillRef } from "./skillRefs";

// Preserve source offsets, including escapes. Code, link targets and raw HTML are not prompts.
function prose(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  function visit(node: Nodes): void {
    if (node.type === "link" || node.type === "linkReference") return;
    if ("children" in node) node.children.forEach(visit);
    if (node.type !== "text") return;
    const start = node.position?.start.offset,
      end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) ranges.push({ start, end });
  }
  visit(fromMarkdown(text));
  return ranges;
}

export function slashInvocations(text: string, known: ReadonlySet<string>): SkillRef[] {
  const refs = findSkillRefs(text, known).filter((ref) => ref.text.startsWith("/"));
  if (!refs.length) return [];
  const ranges = prose(text);
  return refs.filter(({ index, text }) =>
    ranges.some(({ start, end }) => start <= index && index + text.length <= end),
  );
}

export interface SkillQuery {
  start: number;
  end: number;
  query: string;
}

export function skillQuery(text: string, caret: number): SkillQuery | null {
  const match = /(?<![\w/$.\\-])\/([\w:-]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  const start = match.index;
  const end = caret + (text.slice(caret).match(/^[\w:-]+/)?.[0].length ?? 0);
  if (text[end] === "/") return null;
  const range = prose(text).find((range) => range.start <= start && end <= range.end);
  // Markdown treats an unfinished code span as prose until its closing ticks are typed.
  if (!range || /(?<!\\)`/.test(text.slice(range.start, start))) return null;
  return { start, end, query: match[1] };
}
