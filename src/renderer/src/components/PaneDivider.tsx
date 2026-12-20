// Draggable, keyboard-operable divider that resizes the queue column.

import { useCallback, useEffect, useRef } from "react";
import type { KeyboardEvent, PointerEvent, ReactElement } from "react";

/** Props for the pane divider. */
export interface PaneDividerProps {
  /** Current (already clamped) queue column width in CSS pixels. */
  width: number;
  /** Smallest allowed width, announced as `aria-valuemin`. */
  min: number;
  /** Largest allowed width for the current window, announced as `aria-valuemax`. */
  max: number;
  /** Width restored by double-click. */
  defaultWidth: number;
  /** Shows a temporary width while adjusting, or clears it when the adjustment is canceled. */
  onResize: (width: number | undefined) => void;
  /** Saves the final width once an adjustment ends; the caller clamps it. */
  onCommit: (width: number) => void;
}

/** Keyboard step in pixels; Shift multiplies it by four. */
const KEY_STEP: number = 16;

/**
 * Renders the separator between the queue and the conversation pane.
 *
 * @param props Width, limits, and handlers.
 * @returns The separator element.
 */
export function PaneDivider(props: PaneDividerProps): ReactElement {
  const drag = useRef<{ startX: number; startWidth: number; width: number } | undefined>(undefined);
  // Keyboard adjustments save once on key release so a held arrow key does not rewrite the config file.
  const keyWidth = useRef<number | undefined>(undefined);
  const { onResize } = props;
  const cancelKeyboardResize = useCallback((): void => {
    if (keyWidth.current === undefined) return;
    keyWidth.current = undefined;
    onResize(undefined);
  }, [onResize]);

  useEffect(() => {
    window.addEventListener("blur", cancelKeyboardResize);
    return () => window.removeEventListener("blur", cancelKeyboardResize);
  }, [cancelKeyboardResize]);

  function endDrag(): void {
    const state = drag.current;
    if (!state) return;
    drag.current = undefined;
    document.body.classList.remove("resizing");
    // A click without movement (including each half of a double-click) has nothing to save.
    if (state.width !== state.startWidth) props.onCommit(state.width);
    else props.onResize(undefined);
  }

  return (
    <div
      className="pane-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize queue"
      aria-valuenow={props.width}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      tabIndex={0}
      style={{ left: props.width }}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        // Capture keeps move/up events flowing while the pointer is off the thin divider.
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { startX: event.clientX, startWidth: props.width, width: props.width };
        document.body.classList.add("resizing");
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        const state = drag.current;
        if (!state) return;
        state.width = state.startWidth + event.clientX - state.startX;
        props.onResize(state.width);
      }}
      onPointerUp={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={() => props.onCommit(props.defaultWidth)}
      onBlur={cancelKeyboardResize}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const step: number = event.shiftKey ? KEY_STEP * 4 : KEY_STEP;
        const base: number = keyWidth.current ?? props.width;
        const next: number | undefined =
          event.key === "ArrowLeft"
            ? base - step
            : event.key === "ArrowRight"
              ? base + step
              : event.key === "Home"
                ? props.min
                : event.key === "End"
                  ? props.max
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        keyWidth.current = Math.min(Math.max(next, props.min), props.max);
        props.onResize(keyWidth.current);
      }}
      onKeyUp={() => {
        if (keyWidth.current === undefined) return;
        props.onCommit(keyWidth.current);
        keyWidth.current = undefined;
      }}
    />
  );
}
