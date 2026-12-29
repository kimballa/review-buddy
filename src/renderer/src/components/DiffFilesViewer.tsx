// Tab that lists the files the PR changes, each linking to its diff.

import { useContext } from "react";
import type { ReactElement } from "react";
import { usePrFiles, ViewerContext } from "../viewerContext";

export function DiffFilesViewer(): ReactElement {
  const { open } = useContext(ViewerContext);
  const result = usePrFiles();
  return (
    <>
      <div className="viewer-bar">
        <h2 className="viewer-heading">Files changed{result?.ok && ` · ${result.files.length}`}</h2>
      </div>
      <div className="viewer-body" tabIndex={0}>
        {!result && <p className="viewer-note">Loading…</p>}
        {result && !result.ok && <p className="viewer-note">{result.error}</p>}
        {result?.ok && (
          <ul className="diff-files">
            {result.files.map(({ path }) => (
              <li key={path}>
                <button className="link-button" type="button" onClick={() => open({ kind: "diff", path })}>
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
