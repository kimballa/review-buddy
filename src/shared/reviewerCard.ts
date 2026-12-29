// Which reviewers on an approval card have already been launched.

import { parseDirectives } from "./directives";
import { reviewerConversationId, type ConversationMessage, type ReviewerRequestStatus } from "./types";

/**
 * Whether a reviewer is running now, or has replied since the card was posted. The card's own replies
 * do not count: they still need combining, which a retry does.
 */
export function reviewerState(
  name: string,
  messages: readonly ConversationMessage[],
  cardId: number,
  running: readonly string[],
): "running" | "completed" | undefined {
  if (running.includes(reviewerConversationId(name))) return "running";
  const replied = messages.some(
    (m) => m.id > cardId && m.reviewerRequestId !== cardId && m.role === "agent" && m.reviewer === name,
  );
  return replied ? "completed" : undefined;
}

/** The card's status, counting reviewers that were launched without using its button. */
export function reviewerCardStatus(
  card: ConversationMessage,
  messages: readonly ConversationMessage[],
  running: readonly string[],
): ReviewerRequestStatus | undefined {
  const status = card.reviewerRequest;
  if (status !== "pending" && status !== "retry") return status;
  const states = (parseDirectives(card.body).additionalReviewers ?? []).map((name) =>
    reviewerState(name, messages, card.id, running),
  );
  if (!states.length || !states.every(Boolean)) return status;
  return states.includes("running") ? "running" : "completed";
}
