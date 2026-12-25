// Stands in for the agent when none can be chosen safely, so the rest of the app keeps working.

import type { AgentReply, ReviewAgent } from "./agent";

export class UnavailableAgent implements ReviewAgent {
  readonly name: string = "Agent";

  /**
   * @param platform Platform that was asked for, or `unknown`.
   * @param reason Shown in the conversation each time a turn is attempted.
   */
  constructor(
    readonly platform: ReviewAgent["platform"],
    private readonly reason: string,
  ) {}

  runTurn(): Promise<AgentReply> {
    return Promise.reject(new Error(this.reason));
  }
}
