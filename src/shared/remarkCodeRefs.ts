// Remark plugin that turns resolvable code references in prose and inline code into GitHub links.

import { findCodeRefs } from "./codeRefs";
import type { CodeRef, CodeRefLink } from "./codeRefs";

/** Resolves a code reference to a link, or undefined to leave it as plain text. */
export type CodeRefResolver = (ref: CodeRef) => CodeRefLink | undefined;

/** The mdast fields this plugin reads and writes. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: { hProperties?: Record<string, string | string[]> };
}

/** Class on generated links; the markdown `a` renderer adds the external-link icon for it. */
export const CODE_REF_CLASS: string = "code-ref";

function linkTo(link: CodeRefLink, child: MdNode): MdNode {
  return {
    type: "link",
    url: link.url,
    children: [child],
    data: { hProperties: { className: [CODE_REF_CLASS], ariaLabel: link.label, title: link.url } },
  };
}

function splitText(value: string, resolve: CodeRefResolver): MdNode[] {
  const parts: MdNode[] = [];
  let cursor: number = 0;
  for (const ref of findCodeRefs(value)) {
    const link: CodeRefLink | undefined = resolve(ref);
    if (!link) continue;
    if (ref.index > cursor) parts.push({ type: "text", value: value.slice(cursor, ref.index) });
    parts.push(linkTo(link, { type: "text", value: ref.text }));
    cursor = ref.index + ref.text.length;
  }
  if (parts.length === 0) return [{ type: "text", value }];
  if (cursor < value.length) parts.push({ type: "text", value: value.slice(cursor) });
  return parts;
}

function inlineCodeRef(value: string, resolve: CodeRefResolver): CodeRefLink | undefined {
  const trimmed: string = value.trim();
  const refs: CodeRef[] = findCodeRefs(trimmed);
  // Only a span that is exactly one reference becomes a link; longer code stays code.
  return refs.length === 1 && refs[0].text === trimmed ? resolve(refs[0]) : undefined;
}

function rewrite(node: MdNode, resolve: CodeRefResolver): void {
  // Existing links keep their own targets; fenced code (`code` nodes) has no children to visit.
  if (!node.children || node.type === "link" || node.type === "linkReference") return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) {
      next.push(...splitText(child.value, resolve));
    } else if (child.type === "inlineCode" && child.value) {
      const link: CodeRefLink | undefined = inlineCodeRef(child.value, resolve);
      next.push(link ? linkTo(link, child) : child);
    } else {
      rewrite(child, resolve);
      next.push(child);
    }
  }
  node.children = next;
}

/**
 * Creates a remark plugin that links code references the resolver accepts.
 *
 * @param resolve Maps a reference to its GitHub link, or undefined to leave it unlinked.
 * @returns A unified plugin for `remarkPlugins`.
 */
export function remarkCodeRefs(resolve: CodeRefResolver): () => (tree: MdNode) => void {
  return () => (tree: MdNode) => rewrite(tree, resolve);
}
