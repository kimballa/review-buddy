// A viewer's buttons, which become a menu when the viewer is narrow so that the title keeps its space.

import { useId } from "react";
import type { ReactElement, ReactNode } from "react";

export interface ViewerAction {
  label: string;
  icon?: ReactNode;
  disabled: boolean;
  run: () => void;
}

export function ViewerActions({ actions }: { actions: ViewerAction[] }): ReactElement {
  const menuId = useId();
  const buttons = (className?: string): ReactElement[] =>
    actions.map(({ label, icon, disabled, run }) => (
      <button key={label} className={className} type="button" disabled={disabled} onClick={run}>
        {icon}
        {label}
      </button>
    ));
  return (
    <>
      <div className="viewer-actions">{buttons("btn")}</div>
      <div className="viewer-menu">
        <button
          className="btn"
          type="button"
          disabled={actions.every(({ disabled }) => disabled)}
          popoverTarget={menuId}
        >
          Open
        </button>
        <div
          id={menuId}
          className="popup"
          popover="auto"
          onClick={(event) => event.currentTarget.hidePopover()}
        >
          {buttons()}
        </div>
      </div>
    </>
  );
}
