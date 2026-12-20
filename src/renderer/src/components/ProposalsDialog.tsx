// Approval queue for agent-proposed configuration changes.

import type { ReactElement } from "react";
import type { ConfigProposal, SaveResult } from "../../../shared/types";

/** Props for the proposals dialog. */
export interface ProposalsDialogProps {
  /** Pending proposals, oldest first. */
  proposals: ConfigProposal[];
  /** Closes the dialog. */
  onClose: () => void;
  /** Receives the outcome of each decision so the app can show save errors. */
  onResult: (result: SaveResult) => void;
}

/**
 * Lists pending config proposals with approve and reject actions.
 *
 * @param props Proposals and close handler.
 * @returns The dialog overlay.
 */
export function ProposalsDialog({ proposals, onClose, onResult }: ProposalsDialogProps): ReactElement {
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proposals-title"
        onKeyDown={(event) => event.key === "Escape" && onClose()}
      >
        <h2 id="proposals-title">Config proposals</h2>
        <p>Approving writes the change to your config file.</p>
        {proposals.length === 0 && <p>Nothing pending.</p>}
        {proposals.map((proposal) => (
          <div className="proposal-item" key={proposal.id}>
            <div className="mono">
              {proposal.key}
              {proposal.prKey && (
                <span style={{ color: "var(--text-faint)" }}>
                  {" "}
                  · from {proposal.prKey.startsWith("chat:") ? "standalone chat" : proposal.prKey}
                </span>
              )}
            </div>
            {typeof proposal.value === "object" && "instruction" in proposal.value ? (
              <>
                <h3>
                  {proposal.value.name} · {proposal.value.repo}
                </h3>
                <p>
                  <strong>When to run</strong> {proposal.value.trigger}
                </p>
                <div style={{ whiteSpace: "pre-wrap" }}>{proposal.value.instruction}</div>
              </>
            ) : typeof proposal.value === "object" && "path" in proposal.value ? (
              <p>
                Allow reviews of <strong>{proposal.value.repo}</strong> to read{" "}
                <code>{proposal.value.path}</code>.
              </p>
            ) : (
              <div className="value">{JSON.stringify(proposal.value)}</div>
            )}
            <div>{proposal.reason}</div>
            <div className="buttons" style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button
                className="btn primary"
                onClick={() => void window.reviewBuddy.decideProposal(proposal.id, true).then(onResult)}
              >
                Approve
              </button>
              <button
                className="btn"
                onClick={() => void window.reviewBuddy.decideProposal(proposal.id, false).then(onResult)}
              >
                Reject
              </button>
            </div>
          </div>
        ))}
        <div className="buttons">
          <button className="btn" onClick={onClose} autoFocus>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
