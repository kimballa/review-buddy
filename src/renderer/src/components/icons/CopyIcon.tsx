import type { ReactElement } from "react";

export function CopyIcon(): ReactElement {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="8.5" height="8.5" rx="1.4" />
      <path d="M3.5 10.5h-.1A1.4 1.4 0 0 1 2 9.1V3.4A1.4 1.4 0 0 1 3.4 2h5.7a1.4 1.4 0 0 1 1.4 1.4v.1" />
    </svg>
  );
}
