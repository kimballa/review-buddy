// IPC contract between the renderer and the main process, exposed on window.reviewBuddy.

import type {
  Tip,
  Issue,
  IssueFields,
  IssueLocation,
  Reviewer,
  AddPrResult,
  AppSnapshot,
  CommentLocation,
  ConversationMessage,
  DeleteOldResult,
  FileContentResult,
  OpenInEditorResult,
  FileDiffResult,
  MemoryScope,
  MessageDetails,
  PostCommentResult,
  SaveResult,
  SectionId,
  ThemePreference,
} from "./types";
import type { PrFileIndex } from "./codeRefs";
import type { SettingsChanges, SettingsResult } from "./settings";
import type { UserTagCheck } from "./userTags";
import type { OpenViewerEvent } from "./viewers";

/** IPC channel names; the main process registers one handler per invoke channel. */
export const IPC = {
  newChat: "rb:newChat",
  setChatDone: "rb:setChatDone",
  showTip: "rb:showTip",
  dismissTip: "rb:dismissTip",
  getSnapshot: "rb:getSnapshot",
  getSettings: "rb:getSettings",
  saveSettings: "rb:saveSettings",
  addPr: "rb:addPr",
  stopTracking: "rb:stopTracking",
  resetConversation: "rb:resetConversation",
  movePr: "rb:movePr",
  getIssues: "rb:getIssues",
  saveIssue: "rb:saveIssue",
  setAutoApprove: "rb:setAutoApprove",
  viewToolPermission: "rb:viewToolPermission",
  viewPermissionTimeout: "rb:viewPermissionTimeout",
  viewReviewUpdate: "rb:viewReviewUpdate",
  decideTool: "rb:decideTool",
  getMessages: "rb:getMessages",
  getMessageDetails: "rb:getMessageDetails",
  getPrFiles: "rb:getPrFiles",
  getFileDiff: "rb:getFileDiff",
  getFileContent: "rb:getFileContent",
  openInEditor: "rb:openInEditor",
  addUserTag: "rb:addUserTag",
  removeUserTag: "rb:removeUserTag",
  sendMessage: "rb:sendMessage",
  stopTurn: "rb:stopTurn",
  resumeTurns: "rb:resumeTurns",
  startReviewers: "rb:startReviewers",
  postComment: "rb:postComment",
  setTheme: "rb:setTheme",
  setShowDone: "rb:setShowDone",
  setListWidth: "rb:setListWidth",
  decideProposal: "rb:decideProposal",
  openExternal: "rb:openExternal",
  listSkills: "rb:listSkills",
  openSkill: "rb:openSkill",
  openPrompts: "rb:openPrompts",
  openMemories: "rb:openMemories",
  saveReviewers: "rb:saveReviewers",
  openConfigFile: "rb:openConfigFile",
  deleteOldConversations: "rb:deleteOldConversations",
  refreshPr: "rb:refreshPr",
  recheckGhAuth: "rb:recheckGhAuth",
  changed: "rb:changed",
  openViewer: "rb:openViewer",
  themeOverride: "rb:themeOverride",
} as const;

/** Notification that state changed; `prKey` is set when a single PR's conversation changed. */
export interface ChangeEvent {
  /** PR whose messages changed, or undefined for queue-wide changes. */
  prKey?: string;
}

/** API the preload script exposes to the renderer. */
export interface ReviewBuddyApi {
  /** Returns the full queue state. */
  newChat(): Promise<string>;
  setChatDone(key: string, done: boolean): Promise<void>;
  showTip(key: string): Promise<Tip | null>;
  dismissTip(key: string, hide: boolean): Promise<void>;
  getSnapshot(): Promise<AppSnapshot>;
  getSettings(): Promise<SettingsResult>;
  saveSettings(revision: string, changes: SettingsChanges): Promise<SaveResult>;
  /** Adds a PR from a bare number (default repo) or a GitHub PR URL. */
  addPr(input: string): Promise<AddPrResult>;
  stopTracking(key: string): Promise<void>;
  /** Starts the PR's review over, asking the user to confirm unless `confirmed`. */
  resetConversation(key: string, confirmed?: boolean): Promise<void>;
  /** Moves a PR to `toIndex` within `toSection`, shifting other items. */
  movePr(key: string, toSection: SectionId, toIndex: number): Promise<void>;
  /** Returns a PR's conversation in chronological order. */
  getIssues(key: string): Promise<Issue[]>;
  saveIssue(
    key: string,
    fields: Partial<IssueFields & Pick<Issue, "status">>,
    id?: number,
    headSha?: string,
    expectedLocation?: IssueLocation,
  ): Promise<SaveResult>;
  setAutoApprove(enabled: boolean): Promise<SaveResult>;
  viewToolPermission(id: number): Promise<boolean>;
  viewPermissionTimeout(id: number): Promise<boolean>;
  viewReviewUpdate(key: string, messageId: number): Promise<boolean>;
  decideTool(id: number, allow: boolean): Promise<void>;
  getMessages(key: string): Promise<ConversationMessage[]>;
  getMessageDetails(key: string, id: number): Promise<MessageDetails | null>;
  /** Returns the PR's changed files for linking code references, or null when unavailable. */
  getPrFiles(key: string): Promise<PrFileIndex | null>;
  /** Returns the diff of one changed file. */
  getFileDiff(key: string, path: string): Promise<FileDiffResult>;
  /** Returns the text of a file, changed or not, at the PR's head. */
  getFileContent(key: string, path: string): Promise<FileContentResult>;
  /** Opens a file, as it is at the PR's head, in the user's editor, at a line if given. */
  openInEditor(key: string, path: string, line?: number): Promise<OpenInEditorResult>;
  /** Adds a tag to a PR; rejects empty, over-long, and duplicate tags. */
  addUserTag(key: string, tag: string): Promise<UserTagCheck>;
  /** Removes a user tag from a PR. */
  removeUserTag(key: string, tag: string): Promise<void>;
  /** Posts a user message; it is queued if the agent is mid-turn. */
  sendMessage(key: string, text: string): Promise<SaveResult>;
  stopTurn(key: string, conversationId: string, turnId: number): Promise<void>;
  resumeTurns(key: string): Promise<void>;
  /** Approves an additional reviewer request in this PR conversation. */
  startReviewers(key: string, requestId: number): Promise<SaveResult>;
  /** Posts a comment on the PR as the signed-in `gh` user. */
  postComment(key: string, body: string, location?: CommentLocation): Promise<PostCommentResult>;
  /** Persists the theme preference to the config file; fails while the file is invalid. */
  setTheme(theme: ThemePreference): Promise<SaveResult>;
  /** Persists whether the review queue shows Done PRs and archived conversations. */
  setShowDone(showDone: boolean): Promise<SaveResult>;
  /** Persists the queue column width to the config file; fails while the file is invalid. */
  setListWidth(width: number): Promise<SaveResult>;
  /** Approves (applies to config) or rejects a pending proposal; fails while the file is invalid. */
  decideProposal(id: number, approve: boolean, scope?: MemoryScope): Promise<SaveResult>;
  /** Opens an https://github.com URL in the default browser; other URLs are ignored. */
  openExternal(url: string): Promise<void>;
  /** Returns the names of the skills that exist, for linking them in prompts. A PR's checkout can add some. */
  listSkills(key?: string): Promise<string[]>;
  /** Opens a skill's `SKILL.md` in the OS default app for Markdown files; unknown names are ignored. */
  openSkill(name: string, key?: string): Promise<void>;
  /** Opens the TOML config file in the OS default editor. */
  openPrompts(): Promise<string>;
  /** Opens the folder of global memories. */
  openMemories(): Promise<string>;
  saveReviewers(value: Reviewer[], baseline: Reviewer[]): Promise<SaveResult>;
  openConfigFile(): Promise<string>;
  /** Applies the saved `delete_after_days` now. */
  deleteOldConversations(): Promise<DeleteOldResult>;
  /** Polls one PR immediately. */
  refreshPr(key: string): Promise<void>;
  /** Reruns `gh auth status`; when gh is healthy the auth banner clears and active PRs are polled. */
  recheckGhAuth(): Promise<void>;
  /** Subscribes to state changes; returns an unsubscribe function. */
  onChanged(listener: (event: ChangeEvent) => void): () => void;
  /** Subscribes to the agent's requests to show a diff or file; returns an unsubscribe function. */
  onOpenViewer(listener: (event: OpenViewerEvent) => void): () => void;
  /** Subscribes to forced theme overrides used by screenshot capture; returns an unsubscribe function. */
  onThemeOverride(listener: (theme: ThemePreference) => void): () => void;
}
