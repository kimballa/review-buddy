import { useState, type ReactElement } from "react";
import { Tooltip } from "./Tooltip";
import { CopyIcon } from "./icons/CopyIcon";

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
      <CopyIcon />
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
