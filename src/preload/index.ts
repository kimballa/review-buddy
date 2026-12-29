// Preload bridge exposing the typed ReviewBuddy IPC API to the sandboxed renderer.

import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";
import { IPC } from "../shared/api";
import type { ChangeEvent, ReviewBuddyApi } from "../shared/api";
import type { ThemePreference } from "../shared/types";
import type { OpenViewerEvent } from "../shared/viewers";

const api: ReviewBuddyApi = {
  newChat: () => ipcRenderer.invoke(IPC.newChat),
  setChatDone: (key, done) => ipcRenderer.invoke(IPC.setChatDone, key, done),
  showTip: (key) => ipcRenderer.invoke(IPC.showTip, key),
  dismissTip: (key, hide) => ipcRenderer.invoke(IPC.dismissTip, key, hide),
  getSnapshot: () => ipcRenderer.invoke(IPC.getSnapshot),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  saveSettings: (revision, changes) => ipcRenderer.invoke(IPC.saveSettings, revision, changes),
  addPr: (input) => ipcRenderer.invoke(IPC.addPr, input),
  stopTracking: (key) => ipcRenderer.invoke(IPC.stopTracking, key),
  resetConversation: (key, confirmed) => ipcRenderer.invoke(IPC.resetConversation, key, confirmed),
  movePr: (key, toSection, toIndex) => ipcRenderer.invoke(IPC.movePr, key, toSection, toIndex),
  getIssues: (key) => ipcRenderer.invoke(IPC.getIssues, key),
  saveIssue: (key, value, id, headSha, expectedLocation) =>
    ipcRenderer.invoke(IPC.saveIssue, key, value, id, headSha, expectedLocation),
  setAutoApprove: (enabled) => ipcRenderer.invoke(IPC.setAutoApprove, enabled),
  viewToolPermission: (id) => ipcRenderer.invoke(IPC.viewToolPermission, id),
  viewPermissionTimeout: (id) => ipcRenderer.invoke(IPC.viewPermissionTimeout, id),
  viewReviewUpdate: (key, messageId) => ipcRenderer.invoke(IPC.viewReviewUpdate, key, messageId),
  decideTool: (id, allow) => ipcRenderer.invoke(IPC.decideTool, id, allow),
  getMessages: (key) => ipcRenderer.invoke(IPC.getMessages, key),
  getMessageDetails: (key, id) => ipcRenderer.invoke(IPC.getMessageDetails, key, id),
  getPrFiles: (key) => ipcRenderer.invoke(IPC.getPrFiles, key),
  getFileDiff: (key, path) => ipcRenderer.invoke(IPC.getFileDiff, key, path),
  getFileContent: (key, path) => ipcRenderer.invoke(IPC.getFileContent, key, path),
  openInEditor: (key, path, line) => ipcRenderer.invoke(IPC.openInEditor, key, path, line),
  addUserTag: (key, tag) => ipcRenderer.invoke(IPC.addUserTag, key, tag),
  removeUserTag: (key, tag) => ipcRenderer.invoke(IPC.removeUserTag, key, tag),
  sendMessage: (key, text) => ipcRenderer.invoke(IPC.sendMessage, key, text),
  stopTurn: (key, conversationId, turnId) => ipcRenderer.invoke(IPC.stopTurn, key, conversationId, turnId),
  resumeTurns: (key) => ipcRenderer.invoke(IPC.resumeTurns, key),
  startReviewers: (key, id) => ipcRenderer.invoke(IPC.startReviewers, key, id),
  postComment: (key, body, location) => ipcRenderer.invoke(IPC.postComment, key, body, location),
  setTheme: (theme) => ipcRenderer.invoke(IPC.setTheme, theme),
  setShowDone: (showDone) => ipcRenderer.invoke(IPC.setShowDone, showDone),
  setListWidth: (width) => ipcRenderer.invoke(IPC.setListWidth, width),
  decideProposal: (id, approve, scope) => ipcRenderer.invoke(IPC.decideProposal, id, approve, scope),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  listSkills: (key) => ipcRenderer.invoke(IPC.listSkills, key),
  openSkill: (name, key) => ipcRenderer.invoke(IPC.openSkill, name, key),
  openPrompts: () => ipcRenderer.invoke(IPC.openPrompts),
  openMemories: () => ipcRenderer.invoke(IPC.openMemories),
  saveReviewers: (value, baseline) => ipcRenderer.invoke(IPC.saveReviewers, value, baseline),
  openConfigFile: () => ipcRenderer.invoke(IPC.openConfigFile),
  deleteOldConversations: () => ipcRenderer.invoke(IPC.deleteOldConversations),
  refreshPr: (key) => ipcRenderer.invoke(IPC.refreshPr, key),
  recheckGhAuth: () => ipcRenderer.invoke(IPC.recheckGhAuth),
  onChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, change: ChangeEvent): void => listener(change);
    ipcRenderer.on(IPC.changed, handler);
    return () => ipcRenderer.removeListener(IPC.changed, handler);
  },
  onOpenViewer: (listener) => {
    const handler = (_event: IpcRendererEvent, target: OpenViewerEvent): void => listener(target);
    ipcRenderer.on(IPC.openViewer, handler);
    return () => ipcRenderer.removeListener(IPC.openViewer, handler);
  },
  onThemeOverride: (listener) => {
    const handler = (_event: IpcRendererEvent, theme: ThemePreference): void => listener(theme);
    ipcRenderer.on(IPC.themeOverride, handler);
    return () => ipcRenderer.removeListener(IPC.themeOverride, handler);
  },
};

contextBridge.exposeInMainWorld("reviewBuddy", api);
