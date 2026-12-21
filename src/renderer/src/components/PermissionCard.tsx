import { useId, useRef } from "react";
import type { ReactElement, Ref } from "react";
import type { ToolPermission } from "../../../shared/types";

import { useAcknowledgeWhenVisible } from "../useAcknowledgeWhenVisible";

// Keep the display unambiguous even when the native filename is legal but visually deceptive.
function displayPath(path: string): string {
  return JSON.stringify(path).replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Z}]/gu, (character) =>
    character === " " ? character : `\\u{${character.codePointAt(0)!.toString(16).toUpperCase()}}`,
  );
}

export function PermissionCard({
  request,
  ref,
}: {
  request: ToolPermission;
  ref?: Ref<HTMLElement>;
}): ReactElement {
  const heading = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { id, needsAttention } = request;

  useAcknowledgeWhenVisible(
    headingRef,
    needsAttention ? id : undefined,
    window.reviewBuddy.viewToolPermission,
  );

  const decide = (allow: boolean): void => void window.reviewBuddy.decideTool(request.id, allow);
  return (
    <section className="permission" data-permission-id={id} aria-labelledby={heading} ref={ref} tabIndex={-1}>
      <h2 id={heading} ref={headingRef}>
        Allow {request.tool}?
      </h2>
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
