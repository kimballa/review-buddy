// Left-pane queue grouped by section, with drag-and-drop ordering within and between sections.

import { Fragment, useId, useState } from "react";
import type { DragEvent, ReactElement, ReactNode } from "react";
import { dropIndex } from "../../../shared/sections";
import { SECTION_IDS, SECTION_TITLES } from "../../../shared/types";
import type { AgentActivity, Chat, SectionId, TrackedPr } from "../../../shared/types";
import { PrRow } from "./PrRow";
import { Tooltip } from "./Tooltip";
import { ArchiveIcon } from "./icons/ArchiveIcon";
import { ChevronRightIcon } from "./icons/ChevronRightIcon";
import { DiscussIcon } from "./icons/DiscussIcon";
import { GitHubIcon } from "./icons/GitHubIcon";

/** Props for the queue list. */
export interface PrListProps {
  /** PRs that pass the current filters, sorted by section then position. */
  prs: TrackedPr[];
  chats: Chat[];
  /** Number of PRs in each section before filtering, for drop-at-end positions. */
  sectionSizes: Record<SectionId, number>;
  /** Selected PR key. */
  selectedKey: string | undefined;
  /** Agent activity keyed by PR. */
  activity: Record<string, AgentActivity>;
  needsApproval: ReadonlySet<string>;
  unseenPermissionTimeouts: ReadonlySet<string>;
  /** Whether to show the Done and Archived Conversations sections. */
  showDone: boolean;
  onAddPr: () => void;
  /** Selects a PR. */
  onSelect: (key: string) => void;
  onArchive: (key: string) => void;
  /** Moves a PR to an index within a section (index in the unfiltered section). */
  onMove: (key: string, section: SectionId, index: number) => void;
}

/** Insertion point under the pointer: a slot in the unfiltered section, as {@link dropIndex} takes. */
interface DropTarget {
  section: SectionId;
  slot: number;
}

/** Neon insertion line; zero-height so it never shifts the rows around it. */
function DropLine(): ReactElement {
  return (
    <div className="drop-slot" role="presentation" aria-hidden="true">
      <div className="drop-line" />
    </div>
  );
}

function SectionContents({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}): ReactElement {
  const [expanded, setExpanded] = useState(true);
  const id = useId();
  return (
    <>
      <button
        className="section-header"
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <span aria-hidden="true">{"//"}</span>
        <span>{title}</span>
        <span className="count">{String(count).padStart(2, "0")}</span>
        <ChevronRightIcon />
      </button>
      <div className="section-body" id={id} data-expanded={expanded} inert={!expanded}>
        <div className="section-clip">{children}</div>
      </div>
    </>
  );
}

function ChatRow({ chat, list }: { chat: Chat; list: PrListProps }): ReactElement {
  return (
    <div className="chat-entry">
      <button
        className="chat-row"
        type="button"
        aria-pressed={list.selectedKey === chat.key}
        onClick={() => list.onSelect(chat.key)}
      >
        {list.needsApproval.has(chat.key) || list.unseenPermissionTimeouts.has(chat.key) ? "● " : ""}
        {chat.title}
      </button>
      {!chat.done && (
        <Tooltip content="Archive conversation">
          <button
            className="btn icon chat-archive"
            type="button"
            aria-label="Archive conversation"
            onClick={() => list.onArchive(chat.key)}
          >
            <ArchiveIcon />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * Renders the five sections and their rows, handling drag-and-drop moves.
 *
 * @param props List data and handlers.
 * @returns The queue element.
 */
export function PrList(props: PrListProps): ReactElement {
  const [dragKey, setDragKey] = useState<string | undefined>(undefined);
  const [target, setTarget] = useState<DropTarget | undefined>(undefined);
  const byKey: Map<string, TrackedPr> = new Map(props.prs.map((pr) => [pr.key, pr]));
  const dragged: TrackedPr | undefined = dragKey ? byKey.get(dragKey) : undefined;

  function clear(): void {
    setDragKey(undefined);
    setTarget(undefined);
  }

  /** Index the drop would commit to for a slot, or undefined when it is a no-op or nothing is dragged. */
  function indexFor(section: SectionId, slot: number): number | undefined {
    return dragged ? dropIndex(dragged.section, dragged.position, section, slot) : undefined;
  }

  function hover(section: SectionId, slot: number): void {
    if (target?.section !== section || target.slot !== slot) setTarget({ section, slot });
  }

  function drop(section: SectionId, slot: number): void {
    const index: number | undefined = indexFor(section, slot);
    const key: string | undefined = dragged?.key;
    clear();
    if (key && index !== undefined) props.onMove(key, section, index);
  }

  // The line shows only where a drop would actually move the PR, before the first visible row at
  // or after the slot, or at the end of the section when no such row is visible.
  const lineSection: SectionId | undefined =
    target && indexFor(target.section, target.slot) !== undefined ? target.section : undefined;
  const lineBeforeKey: string | undefined =
    lineSection && target
      ? props.prs.find((pr) => pr.section === lineSection && pr.position >= target.slot)?.key
      : undefined;

  const sections: SectionId[] = SECTION_IDS.filter((section) => section !== "done" || props.showDone);
  const archived = props.chats.filter((chat) => chat.done);
  return (
    <nav className="queue" aria-label="Review queue">
      <div className="chats">
        <div className="queue-actions">
          <button className="btn" type="button" aria-haspopup="dialog" onClick={props.onAddPr}>
            <GitHubIcon />
            Track pull request
          </button>
          <button
            className="btn"
            type="button"
            onClick={() => void window.reviewBuddy.newChat().then((key) => props.onSelect(key))}
          >
            <DiscussIcon />
            New conversation
          </button>
        </div>
        {props.chats
          .filter((chat) => !chat.done)
          .map((chat) => (
            <ChatRow key={chat.key} chat={chat} list={props} />
          ))}
      </div>
      {sections.map((section) => {
        const rows: TrackedPr[] = props.prs.filter((pr) => pr.section === section);
        return (
          <section
            key={section}
            className={`section${dragged && target?.section === section ? " drop-target" : ""}`}
            aria-label={SECTION_TITLES[section]}
            onDragOver={(event: DragEvent<HTMLElement>) => {
              if (!dragged) return;
              event.preventDefault();
              hover(section, props.sectionSizes[section]);
            }}
            onDragLeave={(event: DragEvent<HTMLElement>) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(undefined);
            }}
            onDrop={(event: DragEvent<HTMLElement>) => {
              event.preventDefault();
              drop(section, props.sectionSizes[section]);
            }}
          >
            <SectionContents title={SECTION_TITLES[section]} count={rows.length}>
              <div role="listbox" aria-label={`${SECTION_TITLES[section]} PRs`}>
                {rows.length === 0 && <div className="section-empty">— empty —</div>}
                {rows.map((pr) => (
                  <Fragment key={pr.key}>
                    {lineBeforeKey === pr.key && <DropLine />}
                    <PrRow
                      pr={pr}
                      selected={pr.key === props.selectedKey}
                      activity={props.activity[pr.key]}
                      needsApproval={props.needsApproval.has(pr.key)}
                      unseenPermissionTimeout={props.unseenPermissionTimeouts.has(pr.key)}
                      dragging={pr.key === dragKey}
                      onSelect={() => props.onSelect(pr.key)}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", pr.key);
                        setDragKey(pr.key);
                      }}
                      onDragEnd={clear}
                      onDragOver={(event, side) => {
                        event.preventDefault();
                        event.stopPropagation();
                        hover(section, pr.position + (side === "after" ? 1 : 0));
                      }}
                      onDrop={(event, side) => {
                        event.preventDefault();
                        event.stopPropagation();
                        drop(section, pr.position + (side === "after" ? 1 : 0));
                      }}
                    />
                  </Fragment>
                ))}
                {lineSection === section && lineBeforeKey === undefined && <DropLine />}
              </div>
            </SectionContents>
          </section>
        );
      })}
      {props.showDone && archived.length > 0 && (
        <section className="section" aria-label="Archived conversations">
          <SectionContents title="Archived conversations" count={archived.length}>
            {archived.map((chat) => (
              <ChatRow key={chat.key} chat={chat} list={props} />
            ))}
          </SectionContents>
        </section>
      )}
    </nav>
  );
}
