import { useEffect, useRef } from "react";
import type { ReactElement } from "react";

const TOAST_MS = 4_000;

/** Short-lived notice. A popover, so it draws above a modal dialog that contains it. */
export function Toast({ message, onDone }: { message: string; onDone: () => void }): ReactElement {
  const toast = useRef<HTMLDivElement>(null);

  useEffect(() => {
    toast.current?.showPopover();
    const timer = setTimeout(onDone, TOAST_MS);
    return () => clearTimeout(timer);
  }, [onDone]);

  return (
    <div ref={toast} className="toast" popover="manual" role="status">
      {message}
    </div>
  );
}
