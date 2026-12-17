// Electron main-process entry: wires config, state, GitHub, the agent, IPC, and the app window.

import { mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserWindow, app, ipcMain, nativeTheme, shell } from "electron";
import { IPC } from "../shared/api";
import type { ChangeEvent } from "../shared/api";
import { isGithubHttpsUrl } from "../shared/prInput";
import { toSectionId } from "../shared/sections";
import { toThemePreference } from "../shared/theme";
import type { ReviewAgent } from "./agents/agent";
import { CodexAgent } from "./agents/codexAgent";
import { FakeAgent } from "./agents/fakeAgent";
import { captureScreenshots } from "./capture";
import { ConfigFile } from "./config";
import type { AppConfig } from "./config";
import { DemoGitHub, seedDemo } from "./demo";
import { GhCliClient } from "./github";
import type { GitHubClient } from "./github";
import { resolveAppPaths } from "./paths";
import type { AppPaths } from "./paths";
import { ReviewService } from "./reviewService";
import { Store } from "./store";

const DEMO: boolean = process.argv.includes("--demo") || process.env.REVIEWBUDDY_DEMO === "1";

let mainWindow: BrowserWindow | undefined;

function broadcast(prKey?: string): void {
  const event: ChangeEvent = prKey ? { prKey } : {};
  mainWindow?.webContents.send(IPC.changed, event);
}

function demoPaths(): AppPaths {
  // Demo state lives in a throwaway directory so it never touches the real config or database.
  const root: string = join(tmpdir(), `ReviewBuddy-demo-${process.pid}`);
  return resolveAppPaths(
    { XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data") },
    homedir(),
  );
}

function createAgent(config: AppConfig, paths: AppPaths): ReviewAgent {
  if (config.agent.kind === "fake") return new FakeAgent();
  const scratch: string = join(paths.dataDir, "agent-workdir");
  mkdirSync(scratch, { recursive: true });
  return new CodexAgent(config.agent, scratch);
}

async function createService(): Promise<ReviewService> {
  const paths: AppPaths = DEMO ? demoPaths() : resolveAppPaths(process.env, homedir());
  const configFile: ConfigFile = new ConfigFile(paths.configFile);
  let config: AppConfig = configFile.load();
  if (DEMO) {
    config = {
      ...config,
      defaultRepo: "kimballa/review-buddy",
      pollIntervalSeconds: 15,
      theme: toThemePreference(process.env.REVIEWBUDDY_THEME ?? config.theme),
      agent: { ...config.agent, kind: "fake" },
    };
    configFile.save(config);
  }
  const store: Store = new Store(paths.databaseFile);
  const github: GitHubClient = DEMO ? new DemoGitHub() : new GhCliClient();
  if (DEMO && store.listPrs().length === 0) await seedDemo(store);
  nativeTheme.themeSource = config.theme;
  return new ReviewService({
    store,
    github,
    agent: createAgent(config, paths),
    configFile,
    config,
    databasePath: paths.databaseFile,
    demo: DEMO,
    onChange: broadcast,
  });
}

function registerIpc(service: ReviewService): void {
  ipcMain.handle(IPC.getSnapshot, () => service.snapshot());
  ipcMain.handle(IPC.addPr, (_event, input: unknown) => service.addPr(String(input ?? "")));
  ipcMain.handle(IPC.movePr, (_event, key: unknown, section: unknown, index: unknown) => {
    const target = toSectionId(section);
    if (typeof key === "string" && target && typeof index === "number") service.movePr(key, target, index);
  });
  ipcMain.handle(IPC.getMessages, (_event, key: unknown) => service.messages(String(key)));
  ipcMain.handle(IPC.addUserTag, (_event, key: unknown, tag: unknown) =>
    typeof key === "string" && typeof tag === "string"
      ? service.addUserTag(key, tag)
      : { ok: false, error: "Invalid tag request." },
  );
  ipcMain.handle(IPC.removeUserTag, (_event, key: unknown, tag: unknown) => {
    if (typeof key === "string" && typeof tag === "string") service.removeUserTag(key, tag);
  });
  ipcMain.handle(IPC.getPrFiles, (_event, key: unknown) =>
    typeof key === "string" ? service.prFiles(key) : null,
  );
  ipcMain.handle(IPC.sendMessage, (_event, key: unknown, text: unknown) => {
    service.sendMessage(String(key), String(text ?? ""));
  });
  ipcMain.handle(IPC.setTheme, (_event, theme: unknown) => {
    const preference = toThemePreference(theme);
    const result = service.setTheme(preference);
    if (result.ok) nativeTheme.themeSource = preference;
    return result;
  });
  ipcMain.handle(IPC.setListWidth, (_event, width: unknown) => {
    return typeof width === "number" && Number.isFinite(width) ? service.setListWidth(width) : { ok: true };
  });
  ipcMain.handle(IPC.decideProposal, (_event, id: unknown, approve: unknown) => {
    return typeof id === "number" ? service.decideProposal(id, approve === true) : { ok: true };
  });
  ipcMain.handle(IPC.openExternal, async (_event, url: unknown) => {
    if (typeof url === "string" && isGithubHttpsUrl(url)) await shell.openExternal(url);
  });
  ipcMain.handle(IPC.openConfigFile, async () => {
    await shell.openPath(service.snapshot().config.configPath);
  });
  ipcMain.handle(IPC.refreshPr, (_event, key: unknown) => service.pollPr(String(key)));
}

function createWindow(): BrowserWindow {
  const window: BrowserWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    title: "ReviewBuddy",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#07060f" : "#f3f1fa",
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.once("ready-to-show", () => {
    if (!process.env.REVIEWBUDDY_CAPTURE_DIR) window.show();
  });
  // Links never navigate the app window; GitHub links open in the default browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isGithubHttpsUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault();
      if (isGithubHttpsUrl(url)) void shell.openExternal(url);
    }
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }
  return window;
}

void app.whenReady().then(async () => {
  const service: ReviewService = await createService();
  registerIpc(service);
  mainWindow = createWindow();
  service.startPolling();
  const captureDir: string | undefined = process.env.REVIEWBUDDY_CAPTURE_DIR;
  if (captureDir) {
    mainWindow.webContents.once("did-finish-load", () => {
      void captureScreenshots(mainWindow as BrowserWindow, captureDir).finally(() => app.quit());
    });
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
  app.on("before-quit", () => service.stopPolling());
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
