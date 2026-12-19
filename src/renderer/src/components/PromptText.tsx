// Prompt text with skill invocations such as `/first-look` or `$security-review` linked to their files.

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { splitSkillRefs } from "../../../shared/skillRefs";
import { Tooltip } from "./Tooltip";

/** Props for the prompt text. */
export interface PromptTextProps {
  /** Prompt text as sent to the agent. */
  text: string;
}

/**
 * Renders prompt text, turning each reference to an existing skill into a link that opens the
 * skill's file in the editor the OS uses for Markdown.
 *
 * @param props Prompt text.
 * @returns The text with skill links.
 */
export function PromptText({ text }: PromptTextProps): ReactElement {
  const [known, setKnown] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live: boolean = true;
    void window.reviewBuddy.listSkills().then((names: string[]) => {
      if (live) setKnown(new Set(names));
    });
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      {splitSkillRefs(text, known).map((segment, index) =>
        segment.skill ? (
          <Tooltip key={index} content="Open skill file">
            <a
              href="#skill"
              className="skill-ref"
              onClick={(event) => {
                event.preventDefault();
                void window.reviewBuddy.openSkill(segment.skill);
              }}
            >
              {segment.text}
            </a>
          </Tooltip>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}
