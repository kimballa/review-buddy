// Validation rules for tags the user adds to a PR.

/** Longest allowed user tag, in characters. */
export const MAX_USER_TAG_LENGTH: number = 32;

/** Outcome of validating a proposed user tag. */
export type UserTagCheck = { ok: true; tag: string } | { ok: false; error: string };

/**
 * Checks a proposed tag against a PR's existing tags.
 *
 * @param input Tag as typed; surrounding whitespace is ignored.
 * @param userTags The PR's current user tags.
 * @param agentTag The agent's triage tag, or empty.
 * @returns The trimmed tag, or why it is rejected (empty, too long, or already on the PR in any case).
 */
export function checkUserTag(input: string, userTags: readonly string[], agentTag: string): UserTagCheck {
  const tag: string = input.trim();
  if (!tag) return { ok: false, error: "Enter a tag." };
  if (tag.length > MAX_USER_TAG_LENGTH) {
    return { ok: false, error: `Tags are at most ${MAX_USER_TAG_LENGTH} characters.` };
  }
  const lower: string = tag.toLowerCase();
  if (lower === "mine") return { ok: false, error: "The mine tag is assigned automatically." };
  if ([...userTags, agentTag].some((existing: string) => existing.toLowerCase() === lower)) {
    return { ok: false, error: `This PR already has the tag "${tag}".` };
  }
  return { ok: true, tag };
}
