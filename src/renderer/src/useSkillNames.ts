// Names of the skills that exist, for linking skill invocations in prompts.

import { createContext, useContext, useEffect, useState } from "react";

/** PR on screen, whose checkout can add skills. */
export const SkillPrContext = createContext<string | undefined>(undefined);

/**
 * Fetches the skill names from the main process on mount and whenever `refreshKey` changes.
 *
 * @param refreshKey Any value; a new one refetches, so a skill added meanwhile gets linked.
 * @returns The names; empty until the first fetch finishes.
 */
export function useSkillNames(refreshKey: unknown = undefined): ReadonlySet<string> {
  const key = useContext(SkillPrContext);
  const [names, setNames] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live: boolean = true;
    void window.reviewBuddy
      .listSkills(key)
      .then((list: string[]) => {
        if (live) setNames(new Set(list));
      })
      .catch(() => {
        if (live) setNames(new Set());
      });
    return () => {
      live = false;
    };
  }, [key, refreshKey]);
  return names;
}
