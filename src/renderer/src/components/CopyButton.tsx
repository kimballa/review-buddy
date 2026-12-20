import { useState, type ComponentPropsWithoutRef, type ReactElement } from "react";
import { CopyIcon } from "./icons/CopyIcon";

interface Props extends Omit<
  ComponentPropsWithoutRef<"button">,
  "children" | "className" | "onClick" | "type"
> {
  text: string;
  label?: string;
  iconOnly?: boolean;
}

export function CopyButton({ text, label = "Copy", iconOnly = false, ...buttonProps }: Props): ReactElement {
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

  return (
    <>
      <button
        {...buttonProps}
        className={iconOnly ? "copy-icon" : "btn"}
        type="button"
        onClick={() => void copy()}
      >
        <CopyIcon />
        {!iconOnly && label}
      </button>
      <span className="copy-status" role="status">
        {buttonProps.disabled || feedback.text !== text ? "" : feedback.status}
      </span>
    </>
  );
}
