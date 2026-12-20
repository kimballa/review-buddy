import { useId } from "react";
import type { ReactElement } from "react";
import type { ToolPermission } from "../../../shared/types";

// Keep the display unambiguous even when the native filename is legal but visually deceptive.
function displayPath(path: string): string {
  return JSON.stringify(path).replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Z}]/gu, (character) =>
    character === " " ? character : `\\u{${character.codePointAt(0)!.toString(16).toUpperCase()}}`,
  );
}

export function PermissionCard({ request }: { request: ToolPermission }): ReactElement {
  const heading = useId();
  const decide = (allow: boolean): void => void window.reviewBuddy.decideTool(request.id, allow);
  return (
    <section className="permission" aria-labelledby={heading}>
      <h2 id={heading}>Allow {request.tool}?</h2>
      {request.readPaths ? (
        <>
          <h3>
            {request.readPaths.length} {request.readPaths.length === 1 ? "path" : "paths"}
          </h3>
          <ul className="permission-paths" tabIndex={0} aria-label="Paths to approve">
            {request.readPaths.map((path) => (
              <li key={path}>
                <code dir="ltr">{displayPath(path)}</code>
              </li>
            ))}
          </ul>
          {request.detail && (
            <>
              <h3>Agent’s explanation</h3>
              <pre tabIndex={0}>{request.detail}</pre>
            </>
          )}
        </>
      ) : (
        <pre tabIndex={0}>{request.detail}</pre>
      )}
      <div className="buttons">
        <button className="btn" onClick={() => decide(false)}>
          Deny
        </button>
        <button className="btn primary" onClick={() => decide(true)}>
          {request.scope === "turn" ? "Allow for this turn" : "Allow once"}
        </button>
      </div>
    </section>
  );
}
