import { useState, type ReactElement } from "react";
import { Tooltip } from "./Tooltip";

interface Props {
  text: string;
  label?: string;
  disabled?: boolean;
  iconOnly?: boolean;
}

export function CopyButton({ text, label = "Copy", disabled, iconOnly = false }: Props): ReactElement {
  const [feedback, setFeedback] = useState({ text, status: "" });
  if (feedback.text !== text) setFeedback({ text, status: "" });

  async function copy(): Promise<void> {
    const attempt = { text, status: "" };
    setFeedback(attempt);
    let status: string;
    try {
      await navigator.clipboard.writeText(text);
      status = "Copied";
    } catch {
      status = "Could not copy";
    }
    setFeedback((current) => (current === attempt ? { text, status } : current));
  }

  const button = (
    <button
      className={iconOnly ? "copy-icon" : "btn"}
      type="button"
      aria-label={iconOnly ? "Copy to clipboard" : undefined}
      disabled={disabled}
      onClick={() => void copy()}
    >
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
      {!iconOnly && label}
    </button>
  );

  return (
    <>
      {iconOnly ? <Tooltip content="Copy to clipboard">{button}</Tooltip> : button}
      <span className="copy-status" role="status">
        {disabled || feedback.text !== text ? "" : feedback.status}
      </span>
    </>
  );
}
