import { useContext } from "react";
import type { ReactElement, ReactNode } from "react";
import { SkillPrContext } from "../useSkillNames";
import { Tooltip } from "./Tooltip";

/** Opens a skill's file in the editor the OS uses for Markdown. */
export function SkillLink({
  skill,
  className,
  children,
}: {
  skill: string;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const key = useContext(SkillPrContext);
  return (
    <Tooltip content="Open skill file">
      <a
        href="#skill"
        className={className}
        onClick={(event) => {
          event.preventDefault();
          void window.reviewBuddy.openSkill(skill, key);
        }}
      >
        {children}
      </a>
    </Tooltip>
  );
}
