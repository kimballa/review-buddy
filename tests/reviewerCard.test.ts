import { describe, expect, it } from "vitest";

import { reviewerCardStatus } from "../src/shared/reviewerCard";
import type { ConversationMessage } from "../src/shared/types";

const card: ConversationMessage = {
  id: 2,
  prKey: "o/r#7",
  role: "agent",
  body: '```reviewbuddy-additional-reviewers\n{"reviewers":["Docs","API"]}\n```',
  createdAt: "",
  reviewerRequest: "pending",
};
const reply = (id: number, reviewer: string): ConversationMessage => ({
  ...card,
  id,
  reviewer,
  body: "Report",
  reviewerRequest: undefined,
});

describe("reviewerCardStatus", () => {
  it("uses up the card only once every reviewer is running or has replied since", () => {
    expect(reviewerCardStatus(card, [reply(1, "API"), reply(3, "Docs")], [])).toBe("pending");
    expect(reviewerCardStatus(card, [reply(3, "Docs")], ["reviewer:API"])).toBe("running");
    expect(reviewerCardStatus(card, [reply(3, "Docs"), reply(4, "API")], [])).toBe("completed");
  });

  it("keeps a retry available while the card's own replies still need combining", () => {
    const retry: ConversationMessage = { ...card, reviewerRequest: "retry" };
    const own = [reply(3, "Docs"), reply(4, "API")].map((m) => ({ ...m, reviewerRequestId: card.id }));
    expect(reviewerCardStatus(retry, own, [])).toBe("retry");
  });
});
