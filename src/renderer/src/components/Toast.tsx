import { useEffect, useRef } from "react";
import type { ReactElement } from "react";
import { CheckIcon } from "./icons/CheckIcon";
import { ErrorIcon } from "./icons/ErrorIcon";
import { InfoIcon } from "./icons/InfoIcon";

const TOAST_MS = 4_000;

export interface ToastNotice {
  kind: "success" | "info" | "error";
  message: string;
}

const ICONS: Record<ToastNotice["kind"], () => ReactElement> = {
  success: CheckIcon,
  info: InfoIcon,
  error: ErrorIcon,
};

/** Short-lived notice. A popover, so it draws above a modal dialog that contains it. */
export function Toast({ notice, onDone }: { notice: ToastNotice; onDone: () => void }): ReactElement {
  const toast = useRef<HTMLDivElement>(null);
  const Icon = ICONS[notice.kind];

  useEffect(() => {
    toast.current?.showPopover();
    const timer = setTimeout(onDone, TOAST_MS);
    return () => clearTimeout(timer);
  }, [notice, onDone]);

  return (
    <div ref={toast} className={`toast toast-${notice.kind}`} popover="manual" role="status">
      <Icon />
      {notice.message}
    </div>
  );
}
