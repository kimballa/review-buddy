// Finds skill invocations such as `/first-look` or `$security-review` in prompt text.

/** A piece of prompt text: plain, or a reference to a known skill. */
export type SkillSegment = { text: string; skill?: undefined } | { text: string; skill: string };

/** `/name` or `$name` standing alone: not inside a path, word, or longer token. */
const SKILL_REF: RegExp = /(?<![\w/$.\\-])[/$]([A-Za-z][A-Za-z0-9_-]*)(?![A-Za-z0-9_/-])/g;

/**
 * Splits text into plain and skill-reference segments. Only names in `known` become references,
 * so paths and other slash words stay plain text.
 *
 * @param text Prompt text.
 * @param known Names of the skills that exist.
 * @returns Segments that concatenate back to `text`; a reference's `text` includes its `/` or `$`.
 */
export function splitSkillRefs(text: string, known: ReadonlySet<string>): SkillSegment[] {
  const segments: SkillSegment[] = [];
  let last: number = 0;
  for (const match of text.matchAll(SKILL_REF)) {
    const name: string = match[1];
    if (!known.has(name)) continue;
    if (match.index > last) segments.push({ text: text.slice(last, match.index) });
    segments.push({ text: match[0], skill: name });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return segments;
}
