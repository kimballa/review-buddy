// Maps conversation-composer key presses to submit or newline actions.

/** Key-event fields the composer decision depends on. */
export interface ComposerKeyEvent {
  /** `KeyboardEvent.key`. */
  key: string;
  /** True while an input method editor is composing text. */
  isComposing: boolean;
  /** Legacy key code; 229 marks IME processing in browsers that do not set `isComposing`. */
  keyCode: number;
  /** Cmd on macOS. */
  metaKey: boolean;
  /** Ctrl. */
  ctrlKey: boolean;
  /** Shift. */
  shiftKey: boolean;
}

/** What the composer should do with a key press. */
export type ComposerKeyAction = "submit" | "newline" | "none";

/**
 * Decides how the composer handles a key press: Enter submits, and Cmd/Ctrl/Shift+Enter inserts a newline.
 *
 * @param event Key event fields.
 * @returns "submit" or "newline" for Enter presses outside IME composition; otherwise "none" (default handling).
 */
export function composerKeyAction(event: ComposerKeyEvent): ComposerKeyAction {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return "none";
  return event.metaKey || event.ctrlKey || event.shiftKey ? "newline" : "submit";
}
