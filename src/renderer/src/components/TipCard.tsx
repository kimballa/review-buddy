import { useLayoutEffect, useEffect, useState, type ReactElement } from "react";
import type { Tip } from "../../../shared/types";

const tips: Record<Tip, string> = {
  mcp: "Use /setup-mcp to let Codex or Claude Code read your ReviewBuddy findings.",
  checkout: "Send /connect-repo with the local checkout path so ReviewBuddy can inspect this repository.",
  reviewers: "Try /propose-reviewers to design specialist reviewers for this codebase.",
  platform:
    "Codex and Claude are both installed. Switch between them under Edit config → Agent → Platform, then restart.",
};

export function TipCard({
  conversation,
  follow,
  lastReply,
}: {
  conversation: string;
  follow: () => void;
  lastReply?: number;
}): ReactElement | null {
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => {
    let active = true;
    void window.reviewBuddy.showTip(conversation).then((value) => {
      if (active) setTip(value);
    });
    return () => {
      active = false;
    };
  }, [conversation, lastReply]);
  useLayoutEffect(() => {
    if (tip) follow();
  }, [tip, follow]);
  function dismiss(hide: boolean): void {
    void window.reviewBuddy.dismissTip(conversation, hide).then(() => setTip(null));
  }
  if (!tip) return null;
  return (
    <aside className="motd">
      <span>
        <strong>Tip</strong> {tips[tip]}
      </span>
      <button className="btn" onClick={() => dismiss(false)}>
        Dismiss
      </button>
      <button className="btn" onClick={() => dismiss(true)}>
        Don't show this again
      </button>
    </aside>
  );
}
