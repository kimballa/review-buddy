// Approval queue for agent-proposed configuration changes.

import type { ReactElement } from "react";
import type { ConfigProposal, MemoryProposal, MemoryScope, SaveResult } from "../../../shared/types";

/** Props for the proposals dialog. */
export interface ProposalsDialogProps {
  /** Pending proposals, oldest first. */
  proposals: ConfigProposal[];
  /** Lowercase names of repositories with a configured checkout, where memories can be saved. */
  checkoutRepos: string[];
  /** Closes the dialog. */
  onClose: () => void;
  /** Receives the outcome of each decision so the app can show save errors. */
  onResult: (result: SaveResult) => void;
}

const SAVE_LABELS: Record<MemoryScope, string> = {
  repository: "Save for this repo",
  global: "Save globally",
};

/** Approval choices, with the agent's suggestion first; other proposals have a single choice. */
function approvals(
  { value }: ConfigProposal,
  checkoutRepos: string[],
): Array<{ label: string; scope?: MemoryScope }> {
  if (typeof value !== "object" || !("scope" in value)) return [{ label: "Approve" }];
  const { scope, repo }: MemoryProposal = value;
  const other: MemoryScope = scope === "global" ? "repository" : "global";
  return (checkoutRepos.includes(repo.toLowerCase()) ? [scope, other] : ["global" as const]).map(
    (choice) => ({
      label: SAVE_LABELS[choice],
      scope: choice,
    }),
  );
}

/**
 * Lists pending config proposals with approve and reject actions.
 *
 * @param props Proposals and close handler.
 * @returns The dialog overlay.
 */
export function ProposalsDialog({
  proposals,
  checkoutRepos,
  onClose,
  onResult,
}: ProposalsDialogProps): ReactElement {
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proposals-title"
        onKeyDown={(event) => event.key === "Escape" && onClose()}
      >
        <h2 id="proposals-title">Proposals</h2>
        <p>Approving updates your config file or saves the memory.</p>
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
            {typeof proposal.value === "object" && "scope" in proposal.value ? (
              <>
                <h3>
                  {proposal.value.name}
                  {proposal.value.repo && ` · ${proposal.value.repo}`}
                </h3>
                <div style={{ whiteSpace: "pre-wrap" }}>{proposal.value.text}</div>
                {proposal.value.repo && !checkoutRepos.includes(proposal.value.repo.toLowerCase()) && (
                  <p>
                    To save this for {proposal.value.repo} only, first set its working directory in{" "}
                    <strong>Edit config</strong>.
                  </p>
                )}
              </>
            ) : typeof proposal.value === "object" && "instruction" in proposal.value ? (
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
              {approvals(proposal, checkoutRepos).map(({ label, scope }, index) => (
                <button
                  key={label}
                  className={index === 0 ? "btn primary" : "btn"}
                  onClick={() =>
                    void window.reviewBuddy.decideProposal(proposal.id, true, scope).then(onResult)
                  }
                >
                  {label}
                </button>
              ))}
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
