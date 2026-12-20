// Finds skill invocations such as `/first-look` or `$security-review` in prompt text.

/** A skill invocation found in text. */
export interface SkillRef {
  /** Offset of the leading `/` or `$`. */
  index: number;
  /** The invocation as written, including its `/` or `$`. */
  text: string;
  /** Skill name without the prefix. */
  skill: string;
}

/** A piece of prompt text: plain, or a reference to a known skill. */
export type SkillSegment = { text: string; skill?: undefined } | { text: string; skill: string };

const SKILL_NAME = /[\w-]+(?::[\w-]+)*/;
/** `/name` or `$name` standing alone: not inside a path, word, or longer token. */
const SKILL_REF = new RegExp(String.raw`(?<![\w/$.\\-])[/$](${SKILL_NAME.source})(?![\w/-]|:[\w-])`, "g");
const FULL_NAME = new RegExp(`^${SKILL_NAME.source}$`);

export function isSkillName(name: string): boolean {
  return FULL_NAME.test(name);
}

/**
 * Finds invocations of known skills. Only names in `known` count, so paths and other slash words
 * are never matched.
 *
 * @param text Prompt text.
 * @param known Names of the skills that exist.
 * @returns The invocations in order of appearance.
 */
export function findSkillRefs(text: string, known: ReadonlySet<string>): SkillRef[] {
  const refs: SkillRef[] = [];
  for (const match of text.matchAll(SKILL_REF)) {
    if (known.has(match[1])) refs.push({ index: match.index, text: match[0], skill: match[1] });
  }
  return refs;
}

/**
 * Splits text into plain and skill-reference segments.
 *
 * @param text Prompt text.
 * @param known Names of the skills that exist.
 * @returns Segments that concatenate back to `text`; a reference's `text` includes its `/` or `$`.
 */
export function splitSkillRefs(text: string, known: ReadonlySet<string>): SkillSegment[] {
  const segments: SkillSegment[] = [];
  let last: number = 0;
  for (const ref of findSkillRefs(text, known)) {
    if (ref.index > last) segments.push({ text: text.slice(last, ref.index) });
    segments.push({ text: ref.text, skill: ref.skill });
    last = ref.index + ref.text.length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return segments;
}
