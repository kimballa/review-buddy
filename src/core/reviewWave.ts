import type { PrDetails } from "./skills";
import type { ChatDelivery } from "./agents/agent";
import type { ReviewedDiff } from "../shared/types";

export interface ReviewSnapshot {
  details: PrDetails & { headSha: string; baseSha?: string };
  patch: string;
}

/** One queued PR turn owns all specialist work it starts. */
export class ReviewWave {
  readonly parent = new AbortController();
  readonly specialists = new AbortController();
  readonly names = new Set<string>();
  readonly pending = new Set<Promise<unknown>>();
  readonly reviewers = new Map<string, { id: number; controller: AbortController }>();
  noTip = false;
  parentRunning = false;
  recovering = false;
  /** Answering the coding agent, whose untrusted message must not lead to any writes. */
  readOnlyTools = false;
  chatDelivery?: ChatDelivery;
  stopTimedOut = false;
  snapshot?: Promise<ReviewSnapshot>;
  /** Comparison that the main agent's line numbers refer to. */
  reviewed?: ReviewedDiff;
  requestId?: number;
  stoppedTracking = false;
  private grace?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(
    public head: string,
    readonly id: number,
  ) {}

  get canStop(): boolean {
    return !this.parent.signal.aborted && (this.parentRunning || this.reviewers.size > 0);
  }

  /** A cancelled tool must not wait on GitHub or launch when a late response arrives. */
  async pinnedSnapshot(signal: AbortSignal, load: () => Promise<ReviewSnapshot>): Promise<ReviewSnapshot> {
    signal.throwIfAborted();
    this.snapshot ??= load();
    const snapshot = this.snapshot;
    return new Promise((resolve, reject) => {
      const cancelled = () => reject(signal.reason);
      signal.addEventListener("abort", cancelled, { once: true });
      void snapshot.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancelled));
    });
  }

  /** Keep polling while the old head drains. Bound both specialist and final triage waits. */
  superseded(): void {
    if (this.grace) return;
    this.grace = setTimeout(() => this.specialists.abort(), 60_000);
    this.deadline = setTimeout(() => this.parent.abort(), 90_000);
  }

  async finish(): Promise<void> {
    clearTimeout(this.grace);
    clearTimeout(this.deadline);
    this.parent.abort();
    this.specialists.abort();
    await Promise.allSettled(this.pending);
  }
}
