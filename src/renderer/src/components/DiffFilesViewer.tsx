// Tab that lists the files the PR changes, each linking to its diff.

import { useContext, useRef, useState } from "react";
import type { FocusEvent, ReactElement } from "react";
import { usePrFiles, ViewerContext } from "../viewerContext";

export function DiffFilesViewer(): ReactElement {
  const { open } = useContext(ViewerContext);
  const result = usePrFiles();
  const [lastOpened, setLastOpened] = useState("");
  const lastOpenedRef = useRef<HTMLButtonElement>(null);

  /** Continues from the last opened file when the user tabs into the list. */
  function resume({ target, currentTarget, relatedTarget }: FocusEvent<HTMLDivElement>): void {
    if (
      target === currentTarget &&
      !currentTarget.contains(relatedTarget) &&
      currentTarget.matches(":focus-visible")
    )
      lastOpenedRef.current?.focus();
  }

  return (
    <>
      <div className="viewer-bar">
        <h2 className="viewer-heading">Files changed{result?.ok && ` · ${result.files.length}`}</h2>
      </div>
      <div className="viewer-body" tabIndex={0} onFocus={resume}>
        {!result && <p className="viewer-note">Loading…</p>}
        {result && !result.ok && <p className="viewer-note">{result.error}</p>}
        {result?.ok && (
          <ul className="diff-files">
            {result.files.map(({ path }) => (
              <li key={path}>
                <button
                  ref={path === lastOpened ? lastOpenedRef : undefined}
                  className="link-button"
                  type="button"
                  onClick={() => {
                    setLastOpened(path);
                    open({ kind: "diff", path });
                  }}
                >
                  {path}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
