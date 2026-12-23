import { useEffect, useRef, type ReactElement } from "react";

const MOD: string = navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl+";

const HOTKEYS: [keys: string, action: string][] = [
  [`${MOD}O`, "Track pull request"],
  [`${MOD}T`, "New conversation"],
  [`${MOD}J`, "Next PR"],
  [`${MOD}K`, "Previous PR"],
  [`${MOD}N`, "New window"],
  [`${MOD}W`, "Close window"],
  ["Enter", "Send message"],
  ["Shift+Enter", "New line in a message"],
  [`${MOD}Enter`, "New line, or send with an issue attached"],
];

/** Lists the keyboard shortcuts. */
export function HotkeysDialog({ onClose }: { onClose: () => void }): ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="dialog small"
      aria-labelledby="hotkeys-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id="hotkeys-title">Hotkeys</h2>
      <dl className="hotkeys">
        {HOTKEYS.map(([keys, action]) => (
          <div key={action}>
            <dt>{action}</dt>
            <dd>
              <kbd>{keys}</kbd>
            </dd>
          </div>
        ))}
      </dl>
      <div className="buttons">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
