import { useEffect, useId, useRef } from "react";
import type { ReactElement, Ref } from "react";
import type { ToolPermission } from "../../../shared/types";

const VIEW_RETRY_MS = 1000;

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

  useEffect(() => {
    const element = headingRef.current;
    if (!needsAttention || !element) return;
    let active = true;
    let acknowledging = false;
    let retry: number | undefined;
    const canObserve = (): boolean => document.visibilityState === "visible" && document.hasFocus();
    const retryObservation = (): void => {
      if (!active) return;
      retry = window.setTimeout(() => {
        acknowledging = false;
        observe();
      }, VIEW_RETRY_MS);
    };
    // The heading can come fully into view even when the card is taller than the approval list.
    const modalIsOpen = (): boolean =>
      document.querySelector("dialog:modal, .overlay:not([hidden])") !== null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.intersectionRatio !== 1 || !canObserve()) return;
        observer.disconnect();
        if (modalIsOpen()) {
          modalObserver.observe(document.body, {
            subtree: true,
            childList: true,
            attributeFilter: ["open", "hidden"],
          });
          return;
        }
        acknowledging = true;
        void window.reviewBuddy.viewToolPermission(id).then((viewed) => {
          if (!viewed) retryObservation();
        }, retryObservation);
      },
      { threshold: 1 },
    );
    const observe = (): void => {
      observer.disconnect();
      modalObserver.disconnect();
      if (!acknowledging && canObserve()) observer.observe(element);
    };
    // Closing a modal can reveal the heading without changing its intersection.
    const modalObserver = new MutationObserver(() => {
      if (!modalIsOpen()) observe();
    });
    observe();
    document.addEventListener("visibilitychange", observe);
    window.addEventListener("focus", observe);
    window.addEventListener("blur", observe);
    return () => {
      active = false;
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", observe);
      window.removeEventListener("focus", observe);
      window.removeEventListener("blur", observe);
      observer.disconnect();
      modalObserver.disconnect();
    };
  }, [id, needsAttention]);

  const decide = (allow: boolean): void => void window.reviewBuddy.decideTool(request.id, allow);
  return (
    <section className="permission" aria-labelledby={heading} ref={ref} tabIndex={-1}>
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
