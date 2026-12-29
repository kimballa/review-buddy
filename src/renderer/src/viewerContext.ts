// Lets links and cards anywhere in a PR's content open its diffs and files in tabs.

import { createContext, useContext, useEffect, useState } from "react";
import type { PrFile } from "../../shared/codeRefs";
import type { FileContentResult, FileDiffResult, ReviewedDiff } from "../../shared/types";
import { comparePaths } from "../../shared/viewers";
import type { ViewerTarget } from "../../shared/viewers";

export interface ViewerActions {
  prKey: string;
  headSha: string;
  baseSha: string;
  /** Shows a target in the tab it already has, or else in the preview tab, or a permanent one if `preview` is false. */
  open: (target: ViewerTarget, preview?: boolean) => void;
  /** Called after a card loads content that makes the conversation longer. */
  onGrow: () => void;
}

export const ViewerContext = createContext<ViewerActions>({
  prKey: "",
  headSha: "",
  baseSha: "",
  open: () => undefined,
  onGrow: () => undefined,
});

/** Comparison that line numbers in the surrounding message refer to. */
export const ReviewedContext = createContext<ReviewedDiff | undefined>(undefined);

type Failure = { ok: false; error: string };

function useFileResult<Result extends object>(
  load: (key: string, path: string) => Promise<Result | Failure>,
  prKey: string,
  path: string,
  headSha: string,
  baseSha = "",
): Result | Failure | undefined {
  const request = JSON.stringify([prKey, path, headSha]);
  const [loaded, setLoaded] = useState<{ request: string; result: Result | Failure }>();
  useEffect(() => {
    let live = true;
    void load(prKey, path)
      .catch((): Failure => ({ ok: false, error: `Could not load ${path || "this PR's files"}.` }))
      .then((result) => {
        if (live) setLoaded({ request, result });
      });
    return () => {
      live = false;
    };
  }, [load, prKey, path, request, baseSha]);
  return loaded?.request === request ? loaded.result : undefined;
}

const loadDiff = (key: string, path: string): Promise<FileDiffResult> =>
  window.reviewBuddy.getFileDiff(key, path);
const loadContent = (key: string, path: string): Promise<FileContentResult> =>
  window.reviewBuddy.getFileContent(key, path);
const loadFiles = async (key: string): Promise<{ ok: true; files: PrFile[] } | Failure> => {
  const index = await window.reviewBuddy.getPrFiles(key);
  return index
    ? { ok: true, files: index.files.toSorted((a, b) => comparePaths(a.path, b.path)) }
    : { ok: false, error: "Could not load this PR's files. Reopen this tab to try again." };
};

/** Lists the PR's changed files, again whenever its head or base moves; undefined while they load. */
export function usePrFiles(): { ok: true; files: PrFile[] } | Failure | undefined {
  const { prKey, headSha, baseSha } = useContext(ViewerContext);
  return useFileResult(loadFiles, prKey, "", headSha, baseSha);
}

/**
 * Loads a changed file's diff, again whenever the PR's head or base moves; undefined while it loads. The
 * base often moves without changing the diff, so the old diff stays up meanwhile.
 */
export function useFileDiff(path: string): FileDiffResult | undefined {
  const { prKey, headSha, baseSha } = useContext(ViewerContext);
  return useFileResult(loadDiff, prKey, path, headSha, baseSha);
}

/** Loads a file's text at the PR's head, again whenever that moves; undefined while it loads. */
export function useFileContent(prKey: string, path: string, headSha: string): FileContentResult | undefined {
  return useFileResult(loadContent, prKey, path, headSha);
}
