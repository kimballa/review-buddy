import Fuse from "fuse.js";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { isSkillName } from "../../shared/skillRefs";
import { skillQuery, type SkillQuery } from "../../shared/skillInvocations";

interface SkillPicker {
  menu: ReactElement | null;
  listId?: string;
  activeId?: string;
  edit: (box: HTMLTextAreaElement) => void;
  select: (box: HTMLTextAreaElement) => void;
  close: () => void;
  handleKey: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

export function useSkillPicker(
  boxRef: RefObject<HTMLTextAreaElement | null>,
  skills: ReadonlySet<string>,
  setDraft: (draft: string) => void,
): SkillPicker {
  const id = useId();
  const [token, setToken] = useState<SkillQuery | null>(null);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const names = useMemo(() => [...skills].filter(isSkillName).sort(), [skills]);
  const fuse = useMemo(() => new Fuse(names, { threshold: 0.4, ignoreLocation: true }), [names]);
  const matches = useMemo(
    () => (!token ? [] : token.query ? fuse.search(token.query).map((hit) => hit.item) : names),
    [token, names, fuse],
  );
  const index = active < matches.length ? active : 0;
  const open = matches.length > 0;

  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index, matches]);

  function close(): void {
    setToken(null);
  }
  function edit(box: HTMLTextAreaElement): void {
    setDraft(box.value);
    setToken(skillQuery(box.value, box.selectionStart));
    setActive(0);
  }
  function select(box: HTMLTextAreaElement): void {
    if (
      token &&
      (box.selectionStart !== box.selectionEnd || box.selectionStart !== token.start + 1 + token.query.length)
    )
      close();
  }
  function choose(name: string): void {
    const box = boxRef.current;
    if (!box || !token) return;
    const space = token.end === box.value.length ? " " : "";
    box.setRangeText("/" + name + space, token.start, token.end, "end");
    setDraft(box.value);
    close();
  }
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open || event.nativeEvent.isComposing || event.keyCode === 229) return false;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        setActive((index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
        break;
      case "Enter":
      case "Tab":
        choose(matches[index]);
        break;
      case "Escape":
        close();
        break;
      default:
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return {
    edit,
    select,
    close,
    handleKey,
    listId: open ? id : undefined,
    activeId: open ? id + "-" + index : undefined,
    menu: open ? (
      <div
        className="skill-picker"
        ref={list}
        id={id}
        role="listbox"
        aria-label="Skills"
        onMouseDown={(event) => event.preventDefault()}
      >
        {matches.map((name, i) => (
          <div
            key={name}
            role="option"
            id={id + "-" + i}
            aria-selected={i === index}
            onMouseMove={() => setActive(i)}
            onClick={() => choose(name)}
          >
            /{name}
          </div>
        ))}
      </div>
    ) : null,
  };
}
