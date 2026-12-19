// Remark plugin that turns invocations of known skills in prose and inline code into skill links.

import { findSkillRefs } from "./skillRefs";
import type { SkillRef } from "./skillRefs";

/** The mdast fields this plugin reads and writes. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: { hProperties?: Record<string, string | string[]> };
}

/** URL scheme of generated links; the markdown `a` renderer opens the skill's file for it. */
export const SKILL_URL_SCHEME: string = "skill:";

/** Class on generated links. */
export const SKILL_REF_CLASS: string = "skill-ref";

function linkTo(skill: string, child: MdNode): MdNode {
  return {
    type: "link",
    url: SKILL_URL_SCHEME + skill,
    children: [child],
    data: { hProperties: { className: [SKILL_REF_CLASS] } },
  };
}

function splitText(value: string, known: ReadonlySet<string>): MdNode[] {
  const parts: MdNode[] = [];
  let cursor: number = 0;
  for (const ref of findSkillRefs(value, known)) {
    if (ref.index > cursor) parts.push({ type: "text", value: value.slice(cursor, ref.index) });
    parts.push(linkTo(ref.skill, { type: "text", value: ref.text }));
    cursor = ref.index + ref.text.length;
  }
  if (parts.length === 0) return [{ type: "text", value }];
  if (cursor < value.length) parts.push({ type: "text", value: value.slice(cursor) });
  return parts;
}

function rewrite(node: MdNode, known: ReadonlySet<string>): void {
  // Existing links keep their own targets; fenced code (`code` nodes) has no children to visit.
  if (!node.children || node.type === "link" || node.type === "linkReference") return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) {
      next.push(...splitText(child.value, known));
    } else if (child.type === "inlineCode" && child.value) {
      const trimmed: string = child.value.trim();
      const refs: SkillRef[] = findSkillRefs(trimmed, known);
      // Only a span that is exactly one invocation becomes a link; longer code stays code.
      next.push(refs.length === 1 && refs[0].text === trimmed ? linkTo(refs[0].skill, child) : child);
    } else {
      rewrite(child, known);
      next.push(child);
    }
  }
  node.children = next;
}

/**
 * Creates a remark plugin that links invocations of the given skills.
 *
 * @param known Names of the skills that exist.
 * @returns A unified plugin for `remarkPlugins`.
 */
export function remarkSkillRefs(known: ReadonlySet<string>): () => (tree: MdNode) => void {
  return () => (tree: MdNode) => rewrite(tree, known);
}
