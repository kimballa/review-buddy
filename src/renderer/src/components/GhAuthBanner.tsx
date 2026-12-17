// Banner under the top bar explaining that the GitHub CLI must be installed and signed in.

import type { ReactElement } from "react";
import type { GhAuthView } from "../../../shared/ghAuth";
import { Tooltip } from "./Tooltip";

/** Props for the GitHub auth banner. */
export interface GhAuthBannerProps {
  /** Current auth state; the caller renders the banner only while there is a problem. */
  auth: GhAuthView;
  /** Hides the banner until the next failure episode. */
  onDismiss: () => void;
  /** Opens config.toml in the default editor. */
  onOpenConfig: () => void;
}

/**
 * Renders the sign-in or install instructions for `gh` with a dismiss button.
 *
 * @param props Auth state and handlers.
 * @returns The banner.
 */
export function GhAuthBanner({ auth, onDismiss, onOpenConfig }: GhAuthBannerProps): ReactElement {
  return (
    <div className="gh-banner" role="alert">
      <span className="gh-banner-icon" aria-hidden="true">
        ⚠
      </span>
      <div className="gh-banner-text">
        {auth.problem === "missing" ? (
          <>
            <strong>GitHub CLI not found.</strong> ReviewBuddy reads pull requests with <code>gh</code>.
            Install it (<code>brew install gh</code>), run <code>gh auth login</code>, then press Sync. If gh
            is installed somewhere ReviewBuddy cannot find, set <code>gh_path</code> under{" "}
            <code>[tools]</code> in{" "}
            <button className="link-button" onClick={onOpenConfig}>
              config.toml
            </button>{" "}
            to its full path and restart ReviewBuddy.
          </>
        ) : (
          <>
            <strong>GitHub is not signed in.</strong> ReviewBuddy reads pull requests with <code>gh</code>.
            Run <code>gh auth login</code> in a terminal, then press Sync.
          </>
        )}
        {auth.detail && <div className="gh-banner-detail">gh: {auth.detail}</div>}
      </div>
      <Tooltip content="Dismiss">
        <button className="gh-banner-close" aria-label="Dismiss GitHub notice" onClick={onDismiss}>
          ×
        </button>
      </Tooltip>
    </div>
  );
}
