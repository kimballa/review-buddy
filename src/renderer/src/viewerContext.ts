// Lets links and cards anywhere in a PR's content open its diffs and files in tabs.

import { createContext, useEffect, useState } from "react";
import type { FileContentResult, FileDiffResult } from "../../shared/types";
import type { ViewerTarget } from "../../shared/viewers";

export interface ViewerActions {
  prKey: string;
  headSha: string;
  /** Shows a target in the tab it already has, or else in the preview tab, or a permanent one if `preview` is false. */
  open: (target: ViewerTarget, preview?: boolean) => void;
  /** Called after a card loads content that makes the conversation longer. */
  onGrow: () => void;
}

export const ViewerContext = createContext<ViewerActions>({
  prKey: "",
  headSha: "",
  open: () => undefined,
  onGrow: () => undefined,
});

type Failure = { ok: false; error: string };

function useFileResult<Result extends object>(
  load: (key: string, path: string) => Promise<Result | Failure>,
  prKey: string,
  path: string,
  headSha: string,
): Result | Failure | undefined {
  const request = JSON.stringify([prKey, path, headSha]);
  const [loaded, setLoaded] = useState<{ request: string; result: Result | Failure }>();
  useEffect(() => {
    let live = true;
    void load(prKey, path)
      .catch((): Failure => ({ ok: false, error: `Could not load ${path}.` }))
      .then((result) => {
        if (live) setLoaded({ request, result });
      });
    return () => {
      live = false;
    };
  }, [load, prKey, path, request]);
  return loaded?.request === request ? loaded.result : undefined;
}

const loadDiff = (key: string, path: string): Promise<FileDiffResult> =>
  window.reviewBuddy.getFileDiff(key, path);
const loadContent = (key: string, path: string): Promise<FileContentResult> =>
  window.reviewBuddy.getFileContent(key, path);

/** Loads a changed file's diff, again whenever the PR's head moves; undefined while it loads. */
export function useFileDiff(prKey: string, path: string, headSha: string): FileDiffResult | undefined {
  return useFileResult(loadDiff, prKey, path, headSha);
}

/** Loads a file's text at the PR's head, again whenever that moves; undefined while it loads. */
export function useFileContent(prKey: string, path: string, headSha: string): FileContentResult | undefined {
  return useFileResult(loadContent, prKey, path, headSha);
}
