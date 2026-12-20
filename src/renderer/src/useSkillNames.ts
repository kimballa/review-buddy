// Names of the skills that exist, for linking skill invocations in prompts.

import { useEffect, useState } from "react";

/**
 * Fetches the skill names from the main process on mount and whenever `refreshKey` changes.
 *
 * @param refreshKey Any value; a new one refetches, so a skill added meanwhile gets linked.
 * @returns The names; empty until the first fetch finishes.
 */
export function useSkillNames(refreshKey: unknown = undefined): ReadonlySet<string> {
  const [names, setNames] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live: boolean = true;
    void window.reviewBuddy
      .listSkills()
      .then((list: string[]) => {
        if (live) setNames(new Set(list));
      })
      .catch(() => {
        if (live) setNames(new Set());
      });
    return () => {
      live = false;
    };
  }, [refreshKey]);
  return names;
}
