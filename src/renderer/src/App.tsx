// Root React component: top bar with filters and settings, the queue list, and the conversation pane.

import { startTransition, useCallback, useEffect, useMemo, useOptimistic, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { issueDiscussion } from "../../shared/issueDiscussion";
import { DEFAULT_LIST_WIDTH, MIN_LIST_WIDTH, clampListWidth } from "../../shared/layout";
import { SECTION_IDS } from "../../shared/types";
import type {
  Issue,
  AppSnapshot,
  CommentLocation,
  ConversationMessage,
  PrState,
  PermissionTimeoutNotice,
  SaveResult,
  SectionId,
  ThemePreference,
  ToolPermission,
} from "../../shared/types";
import { AddPrDialog } from "./components/AddPrDialog";
import { Toast } from "./components/Toast";
import type { ToastNotice } from "./components/Toast";
import { ConfigDialog } from "./components/ConfigDialog";
import { ConversationPane, type ApprovalChat } from "./components/ConversationPane";
import { GhAuthBanner } from "./components/GhAuthBanner";
import { HotkeysDialog } from "./components/HotkeysDialog";
import { PaneDivider } from "./components/PaneDivider";
import { PostCommentDialog } from "./components/PostCommentDialog";
import { PrList } from "./components/PrList";
import { ProposalsDialog } from "./components/ProposalsDialog";
import { SkillPrContext } from "./useSkillNames";
import { ReviewersDialog } from "./components/ReviewersDialog";
import { Tooltip } from "./components/Tooltip";
import { SettingsIcon } from "./components/icons/SettingsIcon";
import { useAppliedTheme } from "./useAppliedTheme";
import { useReducedMotion } from "./useReducedMotion";
import { NO_VIEWERS, hideViewer, openViewer } from "../../shared/viewers";
import type { ViewerTabs } from "../../shared/viewers";

type StateFilter = "all" | PrState;

/** Messages loaded for one PR, tagged with the PR they belong to. */
interface Conversation {
  /** PR key the messages belong to. */
  key: string;
  /** Messages oldest first. */
  messages: ConversationMessage[];
  issues: Issue[];
}

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string }> = [
  { value: "system", label: "SYS" },
  { value: "light", label: "LIGHT" },
  { value: "dark", label: "DARK" },
];

const BREAK_MESSAGES: readonly string[] = [
  "Go take a break. You’ve earned it.",
  "Go touch grass.",
  "Maybe go write some code instead of just reading it!",
  "Go refill your coffee.",
  "Take a lap. The queue can wait.",
  "Look at something that isn’t a diff.",
];

function EmptyState({
  hasVisibleReviews,
  hasAvailableReviews,
  onAdd,
}: {
  hasVisibleReviews: boolean;
  hasAvailableReviews: boolean;
  onAdd: () => void;
}): ReactElement {
  const [breakMessage] = useState(() => BREAK_MESSAGES[Math.floor(Math.random() * BREAK_MESSAGES.length)]);

  return (
    <div className="empty-state">
      <div className="empty-state-card">
        <div className="empty-state-message">
          {hasVisibleReviews
            ? "Select a review to inspect."
            : hasAvailableReviews
              ? "No reviews match these filters. Try clearing a filter."
              : breakMessage}
        </div>
        <div>
          {hasAvailableReviews && "Or, "}
          <button type="button" className="link-button" aria-haspopup="dialog" onClick={onAdd}>
            {hasAvailableReviews ? "add a new PR to inspect" : <strong>Add a PR to inspect</strong>}
          </button>
          {!hasAvailableReviews && " to get started"}
        </div>
      </div>
    </div>
  );
}

/**
 * Renders the whole app and keeps it in sync with main-process change events.
 *
 * @returns The app element.
 */
export function App(): ReactElement {
  const [snapshot, setSnapshot] = useState<AppSnapshot | undefined>(undefined);
  const [autoApprove, setOptimisticAutoApprove] = useOptimistic(snapshot?.autoApprove ?? false);
  const [selectedKey, setSelectedKey] = useState<string | undefined>(undefined);
  const [approvalChat, setApprovalChat] = useState<
    ApprovalChat & { key: string; fromApprovalsMenu: boolean }
  >();
  const [reviewUpdate, setReviewUpdate] = useState<{ key: string; messageId: number }>();
  const [presentedReviewUpdate, setPresentedReviewUpdate] = useState<{ key: string; messageId: number }>();
  // The pane can remount when a filter hides the selected PR.
  const revealedApprovalRef = useRef<ApprovalChat | undefined>(undefined);
  const [conversation, setConversation] = useState<Conversation>({ key: "", messages: [], issues: [] });
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [showDoneFilter, setShowDoneFilter] = useState<boolean | undefined>(undefined);
  // The config dialog is open when set; `repo` is the repository it opens at.
  const [configDialog, setConfigDialog] = useState<{ repo?: string }>();
  const [showAgents, setShowAgents] = useState(false);
  const [showHotkeys, setShowHotkeys] = useState(false);
  const [mine, setMine] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [attachments, setAttachments] = useState<Record<string, Issue | undefined>>({});
  // Diff and file tabs by PR, kept here so they stay open while another PR is selected.
  const [viewers, setViewers] = useState<Record<string, ViewerTabs>>({});
  const updateViewers = useCallback((key: string, update: (tabs: ViewerTabs) => ViewerTabs): void => {
    setViewers((current) => ({ ...current, [key]: update(current[key] ?? NO_VIEWERS) }));
  }, []);
  const sendingKeys = useRef(new Set<string>());
  const [commentEditors, setCommentEditors] = useState<
    Map<string, { body: string; location?: CommentLocation; prUrl: string }>
  >(() => new Map());
  const [adding, setAdding] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastNotice>();
  const dismissToast = useCallback(() => setToast(undefined), []);
  const [showProposals, setShowProposals] = useState<boolean>(false);
  const [themeOverride, setThemeOverride] = useState<ThemePreference | undefined>(undefined);
  const [saveError, setSaveError] = useState<string>("");
  const [autoSaveError, setAutoSaveError] = useState<string>("");
  // Width shown while dragging or saving; the saved config value applies when undefined.
  const [pendingListWidth, setPendingListWidth] = useState<number | undefined>(undefined);
  const [windowWidth, setWindowWidth] = useState<number>(window.innerWidth);
  // The gh auth failure episode the user dismissed; a later episode shows the banner again.
  const [dismissedAuthEpisode, setDismissedAuthEpisode] = useState<number>(0);
  const showSaveResult = useCallback(
    (result: SaveResult): void => setSaveError(result.ok ? "" : result.error),
    [],
  );

  const viewReviewUpdate = useCallback(async (key: string, messageId: number): Promise<boolean> => {
    const error = "Could not mark the review update as seen.";
    try {
      if (!(await window.reviewBuddy.viewReviewUpdate(key, messageId))) return false;
      setReviewUpdate((current) =>
        current?.key === key && current.messageId === messageId ? undefined : current,
      );
      setSaveError((current) => (current === error ? "" : current));
      return true;
    } catch {
      setSaveError(error);
      return false;
    }
  }, []);
  const presentReviewUpdate = useCallback((key: string, messageId: number, presenting: boolean): void => {
    setPresentedReviewUpdate((current) => {
      if (presenting) return { key, messageId };
      return current?.key === key && current.messageId === messageId ? undefined : current;
    });
  }, []);

  useAppliedTheme(themeOverride ?? snapshot?.config.theme ?? "system");
  const reducedMotion: boolean = useReducedMotion(snapshot?.config.prefersReducedMotion ?? null);

  const showDone: boolean = showDoneFilter ?? true;
  const chats = (snapshot?.chats ?? []).filter((chat) => showDone || !chat.done);
  const available = (snapshot?.prs ?? []).filter((pr) => showDone || pr.section !== "done");
  const visible = available.filter(
    (pr) =>
      (!mine || pr.mine) &&
      (stateFilter === "all" || pr.state === stateFilter) &&
      (repoFilter === "all" || pr.repo === repoFilter),
  );
  const selected =
    chats.find((chat) => chat.key === selectedKey) ??
    visible.find((pr) => pr.key === selectedKey) ??
    (approvalChat?.fromApprovalsMenu && approvalChat.key === selectedKey
      ? (snapshot?.chats.find((chat) => chat.key === selectedKey) ??
        snapshot?.prs.find((pr) => pr.key === selectedKey))
      : undefined);
  const effectiveKey = selected?.key;
  const selectedRef = useRef<string | undefined>(undefined);

  const loadMessages = useCallback((key: string | undefined): void => {
    if (key)
      void Promise.all([window.reviewBuddy.getMessages(key), window.reviewBuddy.getIssues(key)]).then(
        ([messages, issues]) => {
          if (selectedRef.current === key) setConversation({ key, messages, issues });
        },
      );
  }, []);

  useEffect(() => {
    const load = (): void => {
      void window.reviewBuddy.getSnapshot().then((next: AppSnapshot) => {
        setSnapshot(next);
        setShowDoneFilter((current) => current ?? next.config.showDone);
        // Remember the initial selection so completing it closes the pane without opening another PR.
        setSelectedKey(
          (current) =>
            current ??
            next.prs.find((pr) => pr.section !== "done")?.key ??
            (next.config.showDone ? next.prs[0]?.key : undefined),
        );
      });
      loadMessages(selectedRef.current);
    };
    load();
    const offChanged = window.reviewBuddy.onChanged(load);
    const offTheme = window.reviewBuddy.onThemeOverride(setThemeOverride);
    return () => {
      offChanged();
      offTheme();
    };
  }, [loadMessages]);

  useEffect(() => {
    // Cmd (Ctrl on Windows and Linux) with O tracks a pull request, with T starts a conversation, and with
    // J or K goes to the next or previous PR.
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = navigator.userAgent.includes("Mac") ? event.metaKey : event.ctrlKey;
      if (!mod || event.shiftKey || event.altKey) return;
      const key = event.key.toLowerCase();
      const addPr = key === "o";
      const newChat = key === "t";
      const step = key === "j" ? 1 : key === "k" ? -1 : 0;
      if (!addPr && !newChat && !step) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      event.preventDefault();
      if (addPr) {
        setAdding(true);
        return;
      }
      if (newChat) {
        // A held key would save an empty conversation on every repeat.
        if (event.repeat) return;
        void window.reviewBuddy.newChat().then(setSelectedKey);
        return;
      }
      // The rendered rows give the on-screen order; collapsed sections are inert.
      const rows = [...document.querySelectorAll<HTMLElement>('.queue [role="option"]')].filter(
        (row) => !row.closest("[inert]"),
      );
      const current = rows.findIndex((row) => row.getAttribute("aria-selected") === "true");
      const row = current < 0 ? rows.at(step > 0 ? 0 : -1) : rows[current + step];
      row?.click();
      row?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(
    () =>
      window.reviewBuddy.onOpenViewer(({ prKey, kind, path, range }) =>
        updateViewers(prKey, (tabs) => openViewer(tabs, { kind, path, range })),
      ),
    [updateViewers],
  );

  useEffect(() => {
    const onResize = (): void => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    selectedRef.current = effectiveKey;
    loadMessages(effectiveKey);
  }, [effectiveKey, loadMessages]);

  const repos: string[] = useMemo(
    () => [...new Set((snapshot?.prs ?? []).map((pr) => pr.repo))].sort(),
    [snapshot],
  );
  const sectionSizes: Record<SectionId, number> = useMemo(() => {
    const sizes = Object.fromEntries(SECTION_IDS.map((section) => [section, 0])) as Record<SectionId, number>;
    for (const pr of snapshot?.prs ?? []) sizes[pr.section] += 1;
    return sizes;
  }, [snapshot]);

  const approvalAnnouncements = (
    <div className="approval-announcements" role="status" aria-atomic="false" aria-relevant="additions">
      {snapshot?.permissions.map(({ id, key, tool }) => (
        <div key={id}>
          Approval needed for {key}. {tool}.
        </div>
      ))}
    </div>
  );
  if (!snapshot) return <div className="app">{approvalAnnouncements}</div>;
  const approvalPrs = new Map<string, ToolPermission[]>();
  const unseenApprovalPrs = new Set<string>();
  for (const request of snapshot.permissions) {
    if (request.needsAttention) unseenApprovalPrs.add(request.key);
    const requests = approvalPrs.get(request.key);
    if (requests) requests.push(request);
    else approvalPrs.set(request.key, [request]);
  }
  // Undefined until the selected PR's conversation has loaded.
  const messages: ConversationMessage[] | undefined =
    conversation.key === effectiveKey ? conversation.messages : undefined;
  const conversationKeys = new Set([...snapshot.prs, ...snapshot.chats].map(({ key }) => key));
  const permissionTimeouts = snapshot.unseenPermissionTimeouts.filter(({ key }) => conversationKeys.has(key));
  const timeoutPrs = new Set(permissionTimeouts.map(({ key }) => key));
  const proposalCount = snapshot.proposals.length;
  const proposalBadge = proposalCount > 0 ? <span className="badge-count">{proposalCount}</span> : null;
  const agentName: string = "ReviewBuddy";
  const listWidth: number = clampListWidth(pendingListWidth ?? snapshot.config.listWidth, windowWidth);

  function selectPr(key: string, fromApprovalsMenu = false, selectedTimeout?: PermissionTimeoutNotice): void {
    const requests = approvalPrs.get(key);
    const request = selectedTimeout
      ? undefined
      : (requests?.find(({ needsAttention }) => needsAttention) ??
        (fromApprovalsMenu ? requests?.[0] : undefined));
    const timeout =
      selectedTimeout ??
      (!request && !fromApprovalsMenu ? permissionTimeouts.find((notice) => notice.key === key) : undefined);
    setApprovalChat(
      request
        ? { key, id: request.id, conversationId: request.conversationId, fromApprovalsMenu }
        : timeout && { ...timeout, timedOut: true, fromApprovalsMenu },
    );
    const messageId =
      !request && !timeout && !fromApprovalsMenu
        ? visible.find((pr) => pr.key === key)?.reviewUpdateMessageId
        : undefined;
    setReviewUpdate(messageId === undefined ? undefined : { key, messageId });
    // These are shown in the conversation.
    if (request || timeout || messageId !== undefined) updateViewers(key, hideViewer);
    setSelectedKey(key);
  }

  function commitListWidth(width: number): void {
    const clamped: number = clampListWidth(width, windowWidth);
    setPendingListWidth(clamped);
    void window.reviewBuddy.setListWidth(clamped).then((result: SaveResult) => {
      showSaveResult(result);
      setPendingListWidth((current) => (current === clamped ? undefined : current));
    });
  }

  function setChatDone(key: string, done: boolean): void {
    void window.reviewBuddy.setChatDone(key, done).catch(() => {
      setSaveError(done ? "Could not archive the conversation." : "Could not unarchive the conversation.");
    });
  }

  async function sendDraft(key: string): Promise<void> {
    const draft = drafts[key];
    const text = draft?.trim();
    if (!text || sendingKeys.current.has(key)) return;
    const attachment = attachments[key];
    sendingKeys.current.add(key);
    setSaveError("");
    try {
      const result = await window.reviewBuddy.sendMessage(
        key,
        attachment ? issueDiscussion(attachment, text) : text,
      );
      if (!result.ok) {
        setSaveError(`${key}: ${result.error} Your draft was kept in this window.`);
        return;
      }
      setDrafts((current) => (current[key] === draft ? { ...current, [key]: "" } : current));
      setAttachments((current) => (current[key] === attachment ? { ...current, [key]: undefined } : current));
    } catch {
      setSaveError(
        `Could not confirm that your message for ${key} was sent. Your draft was kept in this window.`,
      );
    } finally {
      sendingKeys.current.delete(key);
    }
  }

  function changeAutoApprove(enabled: boolean): void {
    startTransition(async () => {
      if (!enabled) setOptimisticAutoApprove(false);
      try {
        const saved = await window.reviewBuddy.setAutoApprove(enabled);
        setAutoSaveError(saved.ok ? "" : saved.error);
        const next = await window.reviewBuddy.getSnapshot();
        startTransition(() => setSnapshot(next));
      } catch {
        setAutoSaveError("Could not change Auto mode.");
      }
    });
  }

  function openAddPr(): void {
    setAdding(true);
  }

  return (
    <div className="app" data-cursor={snapshot.config.cursor}>
      {approvalAnnouncements}
      <header className="topbar">
        <span className="logo">
          Review<span className="slash">{"//"}</span>Buddy
        </span>
        {snapshot.demo && <span className="demo-chip">DEMO</span>}
        <Tooltip content="Add a PR">
          <button className="btn primary magenta icon" aria-label="Add a PR" onClick={openAddPr}>
            +
          </button>
        </Tooltip>
        <select
          className="select"
          aria-label="Filter by state"
          value={stateFilter}
          onChange={(event) => setStateFilter(event.target.value as StateFilter)}
        >
          <option value="all">state: all</option>
          <option value="open">open</option>
          <option value="draft">draft</option>
          <option value="merged">merged</option>
          <option value="closed">closed</option>
        </select>
        <select
          className="select"
          aria-label="Filter by repository"
          value={repoFilter}
          onChange={(event) => setRepoFilter(event.target.value)}
        >
          <option value="all">repo: all</option>
          {repos.map((repo) => (
            <option key={repo} value={repo}>
              {repo}
            </option>
          ))}
        </select>
        <label className="toggle">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          mine
        </label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={showDone}
            onChange={(event) => {
              const checked = event.target.checked;
              setShowDoneFilter(checked);
              void window.reviewBuddy.setShowDone(checked).then(showSaveResult);
            }}
          />
          show done
        </label>
        <div className="topbar-controls">
          {(approvalPrs.size > 0 || permissionTimeouts.length > 0) && (
            <>
              <button type="button" className="btn approval-menu-button" popoverTarget="approvals">
                Approvals{" "}
                <span className="badge-count">{snapshot.permissions.length + permissionTimeouts.length}</span>
              </button>
              <div id="approvals" className="popup" popover="auto">
                {[...approvalPrs].map(([key, requests]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={(event) => {
                      event.currentTarget.parentElement?.hidePopover();
                      selectPr(key, true);
                    }}
                  >
                    {key} · {requests.length} pending
                  </button>
                ))}
                {permissionTimeouts.map((notice) => (
                  <button
                    key={notice.id}
                    type="button"
                    onClick={(event) => {
                      event.currentTarget.parentElement?.hidePopover();
                      selectPr(notice.key, true, notice);
                    }}
                  >
                    {notice.key} · Permission escalation timed out
                  </button>
                ))}
              </div>
            </>
          )}
          <Tooltip content="Auto-approve routine issue changes and reviewer launches up to the soft limit. Additional file reads, specialist writes, and edits to user findings beyond status require approval.">
            <label className="switch">
              <input
                type="checkbox"
                role="switch"
                checked={autoApprove}
                onChange={(event) => changeAutoApprove(event.target.checked)}
              />
              Auto
            </label>
          </Tooltip>
          <Tooltip
            content={proposalCount ? "Settings · " + proposalCount + " pending proposals" : "Settings"}
          >
            <button className="btn icon" aria-label="Settings" popoverTarget="settings">
              <SettingsIcon />
            </button>
          </Tooltip>
          {proposalBadge}
          <div
            className="popup"
            id="settings"
            popover="auto"
            onClick={(event) => {
              if (event.target instanceof Element && event.target.closest("button")) {
                event.currentTarget.hidePopover();
              }
            }}
          >
            <button onClick={() => setConfigDialog({})}>Edit config</button>
            <button onClick={() => setShowProposals(true)}>Proposals{proposalBadge}</button>
            <button onClick={() => setShowAgents(true)}>Review agents</button>
            <button onClick={() => setShowHotkeys(true)}>Hotkeys</button>
            <button onClick={() => void window.reviewBuddy.openPrompts().then(setSaveError)}>
              Prompts directory
            </button>
            <button onClick={() => void window.reviewBuddy.openMemories().then(setSaveError)}>
              Memories directory
            </button>
          </div>
          <div className="segmented" role="group" aria-label="Theme">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.value}
                aria-pressed={snapshot.config.theme === option.value}
                onClick={() => {
                  setThemeOverride(undefined);
                  void window.reviewBuddy.setTheme(option.value).then(showSaveResult);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </header>
      <div className="notices">
        {snapshot.ghAuth.problem !== "none" && snapshot.ghAuth.episode !== dismissedAuthEpisode && (
          <GhAuthBanner
            auth={snapshot.ghAuth}
            onDismiss={() => setDismissedAuthEpisode(snapshot.ghAuth.episode)}
            onOpenConfig={() => void window.reviewBuddy.openConfigFile()}
            onCheckAgain={() => window.reviewBuddy.recheckGhAuth()}
          />
        )}
      </div>
      {(autoSaveError || saveError || snapshot.config.configError) && (
        <div className="banner" role="alert">
          <span>⚠ {autoSaveError || saveError || snapshot.config.configError}</span>
          {(autoSaveError || saveError) && (
            <button
              className="btn icon"
              aria-label="Dismiss"
              onClick={() => (autoSaveError ? setAutoSaveError("") : setSaveError(""))}
            >
              ×
            </button>
          )}
        </div>
      )}
      <div className="main" style={{ "--list-width": `${listWidth}px` } as CSSProperties}>
        <PrList
          chats={chats}
          prs={visible.map((pr) =>
            pr.key === effectiveKey &&
            pr.key === presentedReviewUpdate?.key &&
            pr.reviewUpdateMessageId === presentedReviewUpdate.messageId
              ? { ...pr, reviewUpdateMessageId: undefined }
              : pr,
          )}
          sectionSizes={sectionSizes}
          selectedKey={effectiveKey}
          activity={snapshot.activity}
          needsApproval={unseenApprovalPrs}
          unseenPermissionTimeouts={timeoutPrs}
          showDone={showDone}
          onAddPr={openAddPr}
          onSelect={selectPr}
          onArchive={(key) => setChatDone(key, true)}
          onMove={(key, section, index) => void window.reviewBuddy.movePr(key, section, index)}
        />
        <PaneDivider
          width={listWidth}
          min={MIN_LIST_WIDTH}
          max={clampListWidth(Infinity, windowWidth)}
          defaultWidth={DEFAULT_LIST_WIDTH}
          onResize={setPendingListWidth}
          onCommit={commitListWidth}
        />
        {selected ? (
          <SkillPrContext value={selected.key}>
            <ConversationPane
              key={selected.key}
              pr={selected}
              issues={conversation.key === selected.key ? conversation.issues : []}
              attachment={attachments[selected.key]}
              attach={(issue) => setAttachments((current) => ({ ...current, [selected.key]: issue }))}
              onClose={() => selectPr("")}
              onSetChatDone={(done) => setChatDone(selected.key, done)}
              viewers={viewers[selected.key] ?? NO_VIEWERS}
              updateViewers={updateViewers}
              approvalChat={approvalChat}
              revealedApprovalRef={revealedApprovalRef}
              reviewUpdate={reviewUpdate?.key === selected.key ? reviewUpdate : undefined}
              onPresentReviewUpdate={presentReviewUpdate}
              onViewReviewUpdate={viewReviewUpdate}
              messages={messages}
              activity={snapshot.activity[selected.key]}
              permissions={snapshot.permissions.filter(({ key }) => key === selected.key)}
              permissionTimeouts={permissionTimeouts.filter(({ key }) => key === selected.key)}
              agentName={agentName}
              checkoutRepos={snapshot.config.checkoutRepos}
              onAddRepo={(repo) => setConfigDialog({ repo })}
              reducedMotion={reducedMotion}
              draft={drafts[selected.key] ?? ""}
              setDraft={(draft) => setDrafts((current) => ({ ...current, [selected.key]: draft }))}
              onSend={() => void sendDraft(selected.key)}
              onPostComment={(body, location) =>
                "url" in selected &&
                setCommentEditors((editors) =>
                  editors.has(selected.key)
                    ? editors
                    : new Map(editors).set(selected.key, { body, location, prUrl: selected.url }),
                )
              }
            />
          </SkillPrContext>
        ) : (
          <EmptyState
            hasVisibleReviews={visible.length > 0}
            hasAvailableReviews={available.length > 0}
            onAdd={openAddPr}
          />
        )}
      </div>
      {[...commentEditors].map(([key, { body, location, prUrl }]) => (
        <PostCommentDialog
          key={key}
          prKey={key}
          prUrl={prUrl}
          initialBody={body}
          location={location}
          visible={key === effectiveKey}
          onClose={() =>
            setCommentEditors((editors) => {
              const next = new Map(editors);
              next.delete(key);
              return next;
            })
          }
        />
      ))}
      {configDialog && (
        <ConfigDialog
          autoApprove={snapshot.autoApprove}
          focusRepo={configDialog.repo}
          onClose={() => setConfigDialog(undefined)}
          onSaved={(changes) => {
            if (changes.autoApprove !== undefined) setAutoSaveError("");
            setThemeOverride(undefined);
          }}
        />
      )}
      {showHotkeys && <HotkeysDialog onClose={() => setShowHotkeys(false)} />}
      {showAgents && (
        <ReviewersDialog
          agents={snapshot.config.reviewAgents}
          repos={repos}
          onClose={() => setShowAgents(false)}
        />
      )}
      {adding && (
        <AddPrDialog
          defaultRepo={snapshot.config.defaultRepo}
          onClose={(result) => {
            setAdding(false);
            if (!result) return;
            const { key, added } = result;
            setSelectedKey(key);
            setToast(
              added?.length === 0
                ? { kind: "info", message: "Already tracking this stack." }
                : {
                    kind: "success",
                    message: `Now tracking ${added && added.length > 1 ? `${added.length} PRs` : key}.`,
                  },
            );
          }}
        />
      )}
      {toast && <Toast notice={toast} onDone={dismissToast} />}
      {showProposals && (
        <ProposalsDialog
          proposals={snapshot.proposals}
          checkoutRepos={snapshot.config.checkoutRepos}
          onClose={() => setShowProposals(false)}
          onResult={showSaveResult}
        />
      )}
    </div>
  );
}
