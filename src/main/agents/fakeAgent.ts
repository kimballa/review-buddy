// Deterministic canned agent used for demo mode, tests, and machines without Codex credentials.

import { setTimeout } from "node:timers/promises";
import type { AgentConversation, AgentReply, ReviewAgent } from "./agent";

/** Fake agent that answers after a short delay with canned, directive-bearing markdown. */
export class FakeAgent implements ReviewAgent {
  /** @inheritdoc */
  readonly name: string = "FakeAgent";
  readonly platform = "fake";
  private readonly delayMs: number;

  /**
   * Creates a fake agent.
   *
   * @param delayMs Simulated thinking time per turn.
   */
  constructor(delayMs: number = 1200) {
    this.delayMs = delayMs;
  }

  /** @inheritdoc */
  async runTurn(conversation: AgentConversation, prompt: string): Promise<AgentReply> {
    conversation.signal?.throwIfAborted();
    conversation.onChatDelivery?.("accepted");
    await setTimeout(this.delayMs, undefined, { signal: conversation.signal });
    if (conversation.reviewerNames) {
      return {
        text: JSON.stringify({ reviewers: conversation.reviewerNames }),
        threadId: conversation.threadId,
      };
    }
    if (prompt.startsWith("[skill:specialist]"))
      return { text: "The backfill may block writes. Check the table size.", threadId: "" };
    return { text: cannedReply(conversation.prKey, prompt), threadId: `fake-${conversation.prKey}` };
  }
}

function cannedReply(prKey: string, prompt: string): string {
  if (prompt.includes("[skill:follow-up]")) {
    return [
      `### Follow-up on ${prKey}`,
      "",
      "The new commits address **2 of 3** of your threads. The remaining one",
      "(`validate_quantity` still accepts negative volumes) was marked resolved but the patch does",
      "not change that branch — worth a reply.",
      "",
      "```diff",
      "-    if volume is None:",
      "+    if volume is None or volume < 0:",
      '         raise ValueError("volume required")',
      "```",
      "",
      "```reviewbuddy-classification",
      JSON.stringify({
        section: "quickGlance",
        tag: "Mechanical",
        recommendation: "quickGlance",
        reason: "Was Needs review: small corrections implement your feedback; one thread needs a check.",
        summary: "",
      }),
      "```",
    ].join("\n");
  }
  if (prompt.includes("[skill:first-look]")) {
    return [
      `### First look at ${prKey}`,
      "",
      "**Shape:** Complex · **Flags:** schema change, API endpoint",
      "",
      "Adds a `orders.status` column and a `POST /orders/{id}/charge` action.",
      "Read closely: the migration backfills in one transaction.",
      "",
      "**Files worth your direct attention**",
      "",
      "- `src/orders/service.py` — new state machine",
      "- `db/migrations/0412_order_status.sql`",
      "",
      "```python",
      "def charge_order(order: Order) -> None:",
      '    if order.status != "approved":',
      "        raise InvalidTransition(order.status)",
      "```",
      "",
      "```reviewbuddy-questions",
      JSON.stringify({ questions: ["Is the backfill safe on the prod table size?"] }),
      "```",
      "",
      "```reviewbuddy-classification",
      JSON.stringify({
        section: "needsReview",
        tag: "Schema or API endpoints",
        recommendation: "needsReview",
        reason: "Adds a DB column and a new REST action; the backfill needs a careful read.",
        summary:
          "Adds order status tracking: one migration, one new REST action, and a service-layer state machine.",
      }),
      "```",
      "",
      "```reviewbuddy-config-proposal",
      JSON.stringify({
        key: "personal_code_paths",
        value: ["src/orders/"],
        reason: "You have reviewed every orders change this month.",
      }),
      "```",
    ].join("\n");
  }
  return [
    "Good question. Looking at the backscroll, the risky part is the migration.",
    "",
    "```sql",
    "ALTER TABLE orders ADD COLUMN status TEXT NOT NULL DEFAULT 'draft';",
    "```",
    "",
    "I would ask for a batched backfill before approving.",
  ].join("\n");
}
