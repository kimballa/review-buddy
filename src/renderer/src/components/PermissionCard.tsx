import { useId } from "react";
import type { ReactElement } from "react";
import type { ToolPermission } from "../../../shared/types";

export function PermissionCard({ request }: { request: ToolPermission }): ReactElement {
  const heading = useId();
  const decide = (allow: boolean): void => void window.reviewBuddy.decideTool(request.id, allow);
  return (
    <section className="permission" aria-labelledby={heading}>
      <h2 id={heading}>Allow {request.tool}?</h2>
      <pre tabIndex={0}>{request.detail}</pre>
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
