// Shared hover/focus tooltip replacing native `title` tooltips, which have a long, untunable delay.

import { cloneElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FocusEvent, MouseEvent, PointerEvent, ReactElement } from "react";
import { placeTooltip } from "../../../shared/tooltipPlacement";
import type { TooltipPlacement } from "../../../shared/tooltipPlacement";

/** Hover or focus time before the tooltip appears. */
const SHOW_DELAY_MS: number = 150;
/** Fade-out time; matches the `tooltip-out` animation in app.css. */
const FADE_MS: number = 100;

let dismissActiveTooltip: (() => void) | undefined;

function tooltipAnchor(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest("[data-tooltip-anchor]") : null;
}

/** Props the tooltip adds to (and chains with) on the element it describes. */
interface AnchorProps {
  onMouseOver?: (event: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (event: MouseEvent<HTMLElement>) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  "data-tooltip-anchor"?: boolean;
  "aria-describedby"?: string;
  "aria-label"?: string;
}

/** Props for a tooltip. */
export interface TooltipProps {
  /** Tooltip text; empty renders the child alone. */
  content: string;
  /** The one element the tooltip describes; its own event handlers still run. */
  children: ReactElement<AnchorProps>;
}

/** The tooltip currently shown, and whether it is fading out. */
interface OpenState {
  anchor: HTMLElement;
  leaving: boolean;
}

/** Positioned tooltip bubble, portaled to the body so containers cannot clip it. */
function Bubble({ id, text, open }: { id: string; text: string; open: OpenState }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  // Measure and place before paint, writing the position straight to the DOM to avoid a flash.
  useLayoutEffect(() => {
    const bubble: HTMLDivElement | null = ref.current;
    if (!bubble) return;
    const place: TooltipPlacement = placeTooltip(
      open.anchor.getBoundingClientRect(),
      bubble.offsetWidth,
      bubble.offsetHeight,
      window.innerWidth,
      window.innerHeight,
    );
    bubble.style.left = `${place.left}px`;
    bubble.style.top = `${place.top}px`;
    bubble.dataset.side = place.side;
  }, [open.anchor, text]);
  return createPortal(
    <div ref={ref} id={id} role="tooltip" className={`tooltip${open.leaving ? " leaving" : ""}`}>
      {text}
    </div>,
    document.body,
  );
}

/**
 * Shows `content` in a themed tooltip after a short hover or keyboard focus on the child, fading
 * in and out. Escape, a click, or leaving the element hides it.
 *
 * @param props Tooltip text and the element it describes.
 * @returns The child, with tooltip handlers attached, plus the tooltip while it is shown.
 */
export function Tooltip({ content, children }: TooltipProps): ReactElement {
  const id: string = useId();
  const [open, setOpen] = useState<OpenState | undefined>(undefined);
  const showTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const dismiss = useCallback((): void => {
    clearTimeout(hideTimer.current);
    setOpen(undefined);
  }, []);

  const show = useCallback(
    (anchor: HTMLElement): void => {
      clearTimeout(hideTimer.current);
      clearTimeout(showTimer.current);
      showTimer.current = setTimeout(() => {
        if (dismissActiveTooltip !== dismiss) dismissActiveTooltip?.();
        dismissActiveTooltip = dismiss;
        setOpen({ anchor, leaving: false });
      }, SHOW_DELAY_MS);
    },
    [dismiss],
  );

  const hide = useCallback((): void => {
    clearTimeout(showTimer.current);
    setOpen((current) => current && { ...current, leaving: true });
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setOpen(undefined), FADE_MS);
  }, []);

  useEffect(
    () => () => {
      clearTimeout(showTimer.current);
      clearTimeout(hideTimer.current);
      if (dismissActiveTooltip === dismiss) dismissActiveTooltip = undefined;
    },
    [dismiss],
  );

  useEffect(() => {
    if (!open || open.leaving) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") hide();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, hide]);

  if (!content) return children;
  const props: AnchorProps = children.props;
  // An accessible name that already says the same thing needs no description.
  const describe: boolean = open !== undefined && props["aria-label"] !== content;
  return (
    <>
      {/* The handlers read timer refs only when events fire; the rule cannot see that through cloneElement. */}
      {/* eslint-disable-next-line react-hooks/refs */}
      {cloneElement(children, {
        "data-tooltip-anchor": true,
        onMouseOver: (event: MouseEvent<HTMLElement>) => {
          props.onMouseOver?.(event);
          // A nested tooltip owns its part of the card. Only transitions between anchors matter.
          const anchor = tooltipAnchor(event.target);
          if (anchor === tooltipAnchor(event.relatedTarget)) return;
          if (anchor === event.currentTarget) show(event.currentTarget);
          else hide();
        },
        onMouseLeave: (event: MouseEvent<HTMLElement>) => {
          props.onMouseLeave?.(event);
          hide();
        },
        onFocus: (event: FocusEvent<HTMLElement>) => {
          props.onFocus?.(event);
          // Keyboard focus only; a mouse click also focuses buttons and should not pop a tooltip.
          if (event.target === event.currentTarget && event.target.matches(":focus-visible")) {
            show(event.currentTarget);
          } else if (tooltipAnchor(event.target) !== event.currentTarget) {
            hide();
          }
        },
        onBlur: (event: FocusEvent<HTMLElement>) => {
          props.onBlur?.(event);
          hide();
        },
        onPointerDown: (event: PointerEvent<HTMLElement>) => {
          props.onPointerDown?.(event);
          hide();
        },
        "aria-describedby": describe ? id : props["aria-describedby"],
      })}
      {open && <Bubble id={id} text={content} open={open} />}
    </>
  );
}
