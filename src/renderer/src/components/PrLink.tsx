// Link text such as "owner/repo#N" that opens the PR on GitHub in the default browser.

import type { ReactElement } from "react";
import { Tooltip } from "./Tooltip";

/** Props for a PR link. */
export interface PrLinkProps {
  /** PR URL; only https github.com URLs are opened (enforced by the main process). */
  url: string;
  /** Full PR key, used in the accessible label. */
  prKey: string;
  /** Visible text, e.g. the full key or a shortened `repo#N`. */
  text: string;
}

/**
 * Renders a keyboard-focusable link that opens the PR externally instead of navigating the app.
 *
 * @param props URL, key, and visible text.
 * @returns The link element.
 */
export function PrLink({ url, prKey, text }: PrLinkProps): ReactElement {
  return (
    <Tooltip content={url}>
      <a
        className="pr-link"
        href={url}
        aria-label={`Open ${prKey} on GitHub`}
        draggable={false}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void window.reviewBuddy.openExternal(url);
        }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {text}
      </a>
    </Tooltip>
  );
}
