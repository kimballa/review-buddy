import { useEffect, useRef, type ReactElement } from "react";

const IS_MAC: boolean = navigator.userAgent.includes("Mac");
const MOD: string = IS_MAC ? "⌘" : "Ctrl+";

const HOTKEYS: [keys: string, action: string, alternate?: string][] = [
  [`${MOD}O`, "Track pull request"],
  [`${MOD}T`, "New conversation"],
  [`${MOD}J`, "Next PR"],
  [`${MOD}K`, "Previous PR"],
  [`${MOD}N`, "New window"],
  [`${MOD}W`, "Close window"],
  ["Enter", "Send message"],
  ["Shift + Enter", "Newline in a message", IS_MAC ? "⌘ Enter" : "Ctrl + Enter"],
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
      className="dialog"
      aria-labelledby="hotkeys-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id="hotkeys-title">Hotkeys</h2>
      <dl className="hotkeys">
        {HOTKEYS.map(([keys, action, alternate]) => (
          <div key={action}>
            <dt>{action}</dt>
            <dd>
              <kbd>{keys}</kbd>
              {alternate && (
                <>
                  <br />
                  <kbd>{alternate}</kbd>
                </>
              )}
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
