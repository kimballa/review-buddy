// Renderer globals: the preload-provided ReviewBuddy API.

import type { ReviewBuddyApi } from "../../shared/api";

declare global {
  interface Window {
    /** IPC bridge installed by the preload script. */
    reviewBuddy: ReviewBuddyApi;
  }
}

export {};
