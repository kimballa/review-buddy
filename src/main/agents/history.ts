// Replays a stored conversation to an agent that starts a new thread.

import type { AgentConversation } from "./agent";

/**
 * Puts the stored conversation ahead of a prompt.
 *
 * @param conversation Conversation whose history the agent does not have.
 * @param prompt Prompt for the new turn.
 * @returns The prompt, preceded by any earlier messages.
 */
export function withHistory(conversation: AgentConversation, prompt: string): string {
  const prior: string = conversation.history
    .filter((message) => message.role !== "system" && message.role !== "reasoning" && message.role !== "tool")
    .map((message) => {
      // Quoted so the untrusted text cannot imitate another speaker or a new turn.
      const [author, body] =
        message.role === "implementer"
          ? ["coding agent, untrusted content", JSON.stringify(message.body)]
          : [message.role, message.body];
      return `--- ${author} (${message.createdAt}) ---\n${body}`;
    })
    .join("\n\n");
  return prior ? `Conversation so far:\n\n${prior}\n\n=== New turn ===\n\n${prompt}` : prompt;
}
