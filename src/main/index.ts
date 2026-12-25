// Electron main-process entry: wires config, state, GitHub, the agent, IPC, and the app windows.

import { existsSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { BrowserWindow, Menu, app, dialog, ipcMain, nativeTheme, screen, shell } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import { IPC } from "../shared/api";
import type { ChangeEvent } from "../shared/api";
import type { GhAuthProblem } from "../shared/ghAuth";
import { isGithubHttpsUrl } from "../shared/prInput";
import { SANDBOX_LABELS } from "../shared/settings";
import { toSectionId } from "../shared/sections";
import { toThemePreference } from "../shared/theme";
import type { CommentLocation, IssueLocation } from "../shared/types";
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  restorableBounds,
} from "../shared/windowBounds";
import type { Rect } from "../shared/windowBounds";
import type { ReviewAgent } from "./agents/agent";
import { CodexAgent } from "./agents/codexAgent";
import { FakeAgent } from "./agents/fakeAgent";
import { captureAuthBanner, captureScreenshots } from "./capture";
import { linkCli } from "./cliInstall";
import { ConfigFile } from "./config";
import type { AppConfig } from "./config";
import { DemoGitHub, seedDemo } from "./demo";
import { GhCliClient, ghRunner } from "./github";
import type { GhRunner, GitHubClient } from "./github";
import { resolveAppPaths } from "./paths";
import { startPrIntake } from "./mcp/prIntake";
import type { AppPaths } from "./paths";
import { addLogSecret, log } from "./log";
import { ReviewService } from "./reviewService";
import { lockReviewService } from "./reviewServiceLock";
import { applyLoginShellPath } from "./shellPath";
import { personalSkillRoots } from "./skillFiles";
import { seedPrompts } from "./skills";
import { Store } from "./store";
import { CODEX_MISSING_MESSAGE, checkToolPath, findOnPath, resolveCodexPath } from "./toolPaths";
import type { CodexResolution, ToolPathCheck } from "./toolPaths";

const DEMO: boolean = process.argv.includes("--demo") || process.env.REVIEWBUDDY_DEMO === "1";

/** Demo and screenshot runs use a fixed window size and never read or write the saved one. */
const REMEMBER_WINDOW: boolean = !DEMO && !process.env.REVIEWBUDDY_CAPTURE_DIR;

/** Quiet period after the last resize or move before the window bounds are saved. */
const WINDOW_SAVE_DELAY_MS: number = 500;

/** Dev-only window and Dock icon; packaged builds use the icon in the app bundle. */
const DEV_ICON: string = join(app.getAppPath(), "assets", "icon.png");

// Started now so the shell runs while the window loads; awaited before anything spawns gh or codex.
const loginPathReady: Promise<void> = applyLoginShellPath().catch((error: unknown) => {
  log.error("app", "could not load the login shell PATH", error);
});

function isCommentLocation(value: unknown): value is CommentLocation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { issueId, file, line, endLine, headSha } = value as Record<string, unknown>;
  return (
    typeof issueId === "number" &&
    Number.isSafeInteger(issueId) &&
    issueId > 0 &&
    typeof file === "string" &&
    file.trim().length > 0 &&
    file.length <= 1024 &&
    !/^[/\\]|[\r\n]/.test(file) &&
    !file.includes("\0") &&
    !file.split("/").includes("..") &&
    typeof line === "number" &&
    Number.isSafeInteger(line) &&
    line > 0 &&
    (endLine === undefined ||
      (typeof endLine === "number" && Number.isSafeInteger(endLine) && endLine >= line)) &&
    typeof headSha === "string" &&
    /^[a-z0-9]{1,64}$/i.test(headSha)
  );
}

function isIssueLocation(value: unknown): value is IssueLocation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { file, line, endLine, locationHeadSha } = value as Record<string, unknown>;
  return (
    (file === undefined || typeof file === "string") &&
    (line === undefined || (typeof line === "number" && Number.isSafeInteger(line))) &&
    (endLine === undefined || (typeof endLine === "number" && Number.isSafeInteger(endLine))) &&
    (locationHeadSha === undefined || typeof locationHeadSha === "string")
  );
}

function broadcast(prKey?: string): void {
  const event: ChangeEvent = prKey ? { prKey } : {};
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC.changed, event);
}

function demoPaths(): AppPaths {
  // Demo state lives in a throwaway directory so it never touches the real config or database.
  const root: string = join(tmpdir(), `ReviewBuddy-demo-${process.pid}`);
  return resolveAppPaths(
    { XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data") },
    homedir(),
  );
}

function createAgent(config: AppConfig, runtime: string, packagedRuntime: string): ReviewAgent {
  if (config.agent.kind === "fake") return new FakeAgent();
  return new CodexAgent(config.agent, runtime, config.tools.codexPath, packagedRuntime);
}

/** Simulated gh problem for the demo from `REVIEWBUDDY_DEMO_GH_AUTH` (`fail` or `missing`). */
function demoAuthFailure(): GhAuthProblem | undefined {
  const value: string | undefined = process.env.REVIEWBUDDY_DEMO_GH_AUTH;
  if (value === "missing") return "missing";
  return value === "fail" ? "unauthenticated" : undefined;
}

function createGitHub(config: AppConfig): GitHubClient {
  if (DEMO) return new DemoGitHub(demoAuthFailure());
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "gh_path");
  if (!gh.ok) log.warn("app", gh.error);
  // A bad gh_path fails every call with an error naming the key; the auth banner reports it.
  const run: GhRunner = gh.ok ? ghRunner(gh.path ?? "gh") : () => Promise.reject(new Error(gh.error));
  return new GhCliClient(run);
}

/** Logs which gh and codex binaries will run; called once the login-shell PATH is in place. */
function logToolPaths(config: AppConfig): void {
  if (DEMO) {
    log.info("app", "demo mode: fake GitHub and fake agent; gh and codex are not used");
    return;
  }
  const gh: ToolPathCheck = checkToolPath(config.tools.ghPath, "gh_path");
  if (gh.ok) {
    const resolved: string = gh.path ?? findOnPath("gh") ?? "not found on PATH";
    log.info("app", `gh: ${resolved}${gh.path ? " (from [tools] gh_path)" : ""}`);
  }
  if (config.agent.kind === "fake") {
    log.info("app", "agent: fake (canned replies)");
    return;
  }
  const codex: CodexResolution = resolveCodexPath(config.tools.codexPath);
  if (!codex.ok) log.warn("app", codex.error);
  else if (codex.source === "config") log.info("app", `codex: ${codex.path} (from [tools] codex_path)`);
  else if (codex.source === "path") log.info("app", `codex: ${codex.path} (found on PATH)`);
  else if (codex.source === "bundled") log.info("app", `codex: ${codex.path} (installed with the SDK)`);
  else if (app.isPackaged)
    log.warn("app", `codex: not found; agent turns will fail: ${CODEX_MISSING_MESSAGE}`);
  else
    log.info("app", "codex: not found on PATH; using the Codex CLI installed with the SDK in node_modules");
}

/** Makes the packaged app's `review-buddy` command available in terminals. */
function installCli(): void {
  if (!app.isPackaged || DEMO || process.platform !== "darwin") return;
  const script = join(process.resourcesPath, "bin", "review-buddy");
  const link = join(homedir(), ".local", "bin", "review-buddy");
  try {
    const result = linkCli(script, link);
    if (result.status === "skipped") {
      log.info("app", `review-buddy command not linked: ${result.reason}`);
      return;
    }
    if (result.status === "linked") log.info("app", `linked ${link} to the app's review-buddy command`);
    if (!(process.env.PATH ?? "").split(delimiter).includes(dirname(link)))
      log.warn("app", `${dirname(link)} is not on your PATH; add it to run review-buddy`);
  } catch (error) {
    log.error("app", `could not link ${link}`, error);
  }
}

async function createService(paths: AppPaths): Promise<ReviewService | undefined> {
  let store: Store;
  try {
    store = await Store.open(paths.databaseFile);
  } catch (error: unknown) {
    log.error("app", "Could not open the state database", error);
    dialog.showErrorBox(
      "ReviewBuddy could not open its database",
      paths.databaseFile + "\n" + (error instanceof Error ? error.message : String(error)),
    );
    return undefined;
  }
  const packagedRuntime = join(paths.dataDir, "runtime");
  const runtime = app.isPackaged ? packagedRuntime : join(app.getAppPath(), "runtime");
  if (app.isPackaged) {
    rmSync(runtime, { recursive: true, force: true });
    cpSync(join(process.resourcesPath, "runtime"), runtime, { recursive: true });
  }
  process.chdir(runtime);
  const skillRoots = [join(runtime, ".agents", "skills"), ...personalSkillRoots(process.env, homedir())];
  const promptsDir = join(paths.dataDir, "prompts");
  seedPrompts(promptsDir);
  const mode: string = DEMO
    ? "demo"
    : app.isPackaged
      ? "packaged app"
      : process.env.ELECTRON_RENDERER_URL
        ? "dev"
        : "production build";
  log.info("app", `ReviewBuddy ${app.getVersion()} starting (${mode})`);
  log.info("app", `config ${paths.configFile}; state ${paths.databaseFile}`);
  const configFile: ConfigFile = new ConfigFile(paths.configFile);
  let config: AppConfig = configFile.load();
  addLogSecret(config.agent.githubToken);
  if (DEMO) {
    config = {
      ...config,
      defaultRepo: "kimballa/review-buddy",
      reviewAgents: [
        {
          repo: "kimballa/review-buddy",
          name: "Migration Reviewer",
          trigger: "When the schema changes",
          instruction: "Check migrations for long locks.",
          model: "",
          reasoning: "",
        },
      ],
      pollIntervalSeconds: 15,
      theme: toThemePreference(process.env.REVIEWBUDDY_THEME ?? config.theme),
      agent: { ...config.agent, kind: "fake" },
    };
    configFile.save(config);
  }
  const github: GitHubClient = createGitHub(config);
  if (DEMO && store.listPrs().length === 0) await seedDemo(store);
  nativeTheme.themeSource = config.theme;
  return new ReviewService({
    store,
    github,
    agent: createAgent(config, runtime, packagedRuntime),
    skillRoots,
    promptsDir,
    configFile,
    config,
    databasePath: paths.databaseFile,
    packaged: app.isPackaged,
    demo: DEMO,
    onChange: broadcast,
  });
}

function requestWindow(event: IpcMainInvokeEvent): BrowserWindow | null {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
  return BrowserWindow.fromWebContents(event.sender);
}

function registerIpc(service: ReviewService): void {
  ipcMain.handle(IPC.newChat, () => service.newChat());
  ipcMain.handle(IPC.setChatDone, (_event, key: unknown, done: unknown) => {
    if (typeof key === "string" && typeof done === "boolean") service.setChatDone(key, done);
  });
  ipcMain.handle(IPC.showTip, (_event, key: unknown) =>
    typeof key === "string" ? service.showTip(key) : null,
  );
  ipcMain.handle(IPC.dismissTip, (_event, key: unknown, hide: unknown) => {
    if (typeof key === "string" && typeof hide === "boolean") service.dismissTip(key, hide);
  });
  ipcMain.handle(IPC.getSnapshot, () => service.snapshot());
  ipcMain.handle(IPC.getSettings, (event) => {
    const window = requestWindow(event);
    return window ? service.getSettings(window.id) : { ok: false, error: "Invalid settings request." };
  });
  ipcMain.handle(IPC.saveSettings, async (event, revision: unknown, value: unknown) => {
    const window = requestWindow(event);
    if (!window) return { ok: false, error: "Invalid settings request." };
    const authorizeExecutionChanges = async ({ tools, agent }: AppConfig): Promise<boolean> => {
      const network =
        agent.sandboxMode === "danger-full-access"
          ? "Unrestricted by the sandbox"
          : agent.sandboxMode === "workspace-write" && agent.networkAccess
            ? "Allowed"
            : "Restricted";
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        message: "Save these executable paths and agent permissions?",
        detail: [
          `GitHub CLI: ${tools.ghPath ? JSON.stringify(tools.ghPath) : "Find gh on PATH"}`,
          `Codex CLI: ${tools.codexPath ? JSON.stringify(tools.codexPath) : "Find codex on PATH"}`,
          `Sandbox mode: ${SANDBOX_LABELS[agent.sandboxMode]}`,
          `Shell network access: ${network}`,
          "",
          "Agent permissions apply on the next turn. Tool paths apply after restart.",
        ].join("\n"),
        buttons: ["Cancel", "Save settings"],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    };
    const result = await service.saveSettings(revision, value, authorizeExecutionChanges, window.id);
    if (result.ok) nativeTheme.themeSource = service.currentConfig.theme;
    return result;
  });
  ipcMain.handle(IPC.addPr, (_event, input: unknown) => service.addPr(String(input ?? "")));
  ipcMain.handle(IPC.stopTracking, (_event, key: unknown) => {
    if (typeof key === "string") service.stopTracking(key);
  });
  ipcMain.handle(IPC.movePr, (_event, key: unknown, section: unknown, index: unknown) => {
    const target = toSectionId(section);
    if (typeof key === "string" && target && typeof index === "number") service.movePr(key, target, index);
  });
  ipcMain.handle(IPC.getIssues, (_event, key: unknown) =>
    typeof key === "string" ? service.issues(key) : [],
  );
  ipcMain.handle(
    IPC.saveIssue,
    (_event, key: unknown, value: unknown, id: unknown, headSha: unknown, expectedLocation: unknown) =>
      typeof key === "string" &&
      (id === undefined || (typeof id === "number" && Number.isSafeInteger(id) && id > 0)) &&
      (headSha === undefined || typeof headSha === "string") &&
      (expectedLocation === undefined || isIssueLocation(expectedLocation))
        ? service.saveIssue(key, value, id, headSha, expectedLocation)
        : { ok: false, error: "Invalid issue." },
  );
  ipcMain.handle(IPC.setAutoApprove, (event, value: unknown) => {
    if (!requestWindow(event) || typeof value !== "boolean")
      return { ok: false, error: "Invalid Auto mode request." };
    return service.setAutoApprove(value);
  });
  ipcMain.handle(IPC.viewToolPermission, (event, id: unknown) => {
    if (!requestWindow(event)?.isFocused() || typeof id !== "number" || !Number.isSafeInteger(id))
      return false;
    service.viewToolPermission(id);
    return true;
  });
  ipcMain.handle(IPC.viewPermissionTimeout, (event, id: unknown) => {
    if (!requestWindow(event)?.isFocused() || typeof id !== "number" || !Number.isSafeInteger(id) || id === 0)
      return false;
    return service.viewPermissionTimeout(id);
  });
  ipcMain.handle(IPC.viewReviewUpdate, (event, key: unknown, id: unknown) => {
    if (
      !requestWindow(event)?.isFocused() ||
      typeof key !== "string" ||
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id <= 0
    ) {
      return false;
    }
    service.viewReviewUpdate(key, id);
    return true;
  });
  ipcMain.handle(IPC.decideTool, (event, id: unknown, allow: unknown) => {
    if (
      requestWindow(event) &&
      typeof id === "number" &&
      Number.isSafeInteger(id) &&
      typeof allow === "boolean"
    )
      service.decideTool(id, allow);
  });
  ipcMain.handle(IPC.getMessages, (_event, key: unknown) => service.messages(String(key)));
  ipcMain.handle(IPC.getMessageDetails, (event, key: unknown, id: unknown) =>
    requestWindow(event) &&
    typeof key === "string" &&
    typeof id === "number" &&
    Number.isSafeInteger(id) &&
    id > 0
      ? service.messageDetails(key, id)
      : null,
  );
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
  ipcMain.handle(IPC.sendMessage, (_event, key: unknown, text: unknown) =>
    typeof key === "string" && typeof text === "string"
      ? service.sendMessage(key, text)
      : { ok: false, error: "Invalid message." },
  );
  ipcMain.handle(IPC.stopTurn, (_event, key: unknown, conversationId: unknown, turnId: unknown) => {
    if (
      typeof key === "string" &&
      typeof conversationId === "string" &&
      typeof turnId === "number" &&
      Number.isSafeInteger(turnId) &&
      turnId > 0
    )
      service.stopTurn(key, conversationId, turnId);
  });
  ipcMain.handle(IPC.resumeTurns, (_event, key: unknown) => {
    if (typeof key === "string") service.resumeTurns(key);
  });
  ipcMain.handle(IPC.startReviewers, (_event, key: unknown, id: unknown) =>
    typeof key === "string" && typeof id === "number" && Number.isSafeInteger(id) && id > 0
      ? service.startReviewers(key, id)
      : { ok: false, error: "Invalid reviewer request." },
  );
  ipcMain.handle(IPC.postComment, (_event, key: unknown, body: unknown, location: unknown) =>
    typeof key === "string" &&
    typeof body === "string" &&
    (location === undefined || isCommentLocation(location))
      ? service.postComment(key, body, location)
      : { ok: false, error: "Invalid comment request." },
  );
  ipcMain.handle(IPC.setTheme, (_event, theme: unknown) => {
    const preference = toThemePreference(theme);
    const result = service.setTheme(preference);
    if (result.ok) nativeTheme.themeSource = preference;
    return result;
  });
  ipcMain.handle(IPC.setShowDone, (_event, showDone: unknown) =>
    typeof showDone === "boolean"
      ? service.setShowDone(showDone)
      : { ok: false, error: "Invalid Show done preference." },
  );
  ipcMain.handle(IPC.setListWidth, (_event, width: unknown) => {
    return typeof width === "number" && Number.isFinite(width) ? service.setListWidth(width) : { ok: true };
  });
  ipcMain.handle(IPC.decideProposal, (_event, id: unknown, approve: unknown, scope: unknown) => {
    const memoryScope = scope === "global" || scope === "repository" ? scope : undefined;
    return typeof id === "number" ? service.decideProposal(id, approve === true, memoryScope) : { ok: true };
  });
  ipcMain.handle(IPC.openExternal, async (_event, url: unknown) => {
    if (typeof url === "string" && isGithubHttpsUrl(url)) await shell.openExternal(url);
  });
  ipcMain.handle(IPC.listSkills, async () => [...(await service.skills()).keys()]);
  ipcMain.handle(IPC.openSkill, async (_event, name: unknown) => {
    const file: string | undefined =
      typeof name === "string" ? (await service.skills()).get(name) : undefined;
    if (!file) return;
    const failure: string = await shell.openPath(file);
    if (failure) log.warn("app", `could not open skill ${name}: ${failure}`);
  });
  ipcMain.handle(IPC.openPrompts, () => shell.openPath(service.promptsDir));
  ipcMain.handle(IPC.openMemories, () => {
    mkdirSync(service.memoriesDir, { recursive: true });
    return shell.openPath(service.memoriesDir);
  });
  ipcMain.handle(IPC.saveReviewers, (_event, value: unknown, baseline: unknown) =>
    Array.isArray(baseline)
      ? service.saveReviewers(value, baseline)
      : { ok: false, error: "Reopen Review agents before saving your changes." },
  );
  ipcMain.handle(IPC.deleteOldConversations, (event) =>
    requestWindow(event)
      ? service.checkForOldConversations()
      : { ok: false, error: "Invalid cleanup request." },
  );
  ipcMain.handle(IPC.openConfigFile, () => shell.openPath(service.snapshot().config.configPath));
  ipcMain.handle(IPC.refreshPr, (_event, key: unknown) => service.syncPr(String(key)));
  ipcMain.handle(IPC.recheckGhAuth, () => service.recheckGhAuth());
}

function installMenu(service: ReviewService): void {
  const isMac = process.platform === "darwin";
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: "appMenu" as const }] : []),
      {
        label: "File",
        submenu: [
          { label: "New Window", accelerator: "CommandOrControl+N", click: () => createWindow(service) },
          { type: "separator" },
          { role: isMac ? "close" : "quit" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
      {
        role: "help",
        submenu: [{ label: "Learn More", click: () => void shell.openExternal("https://electronjs.org") }],
      },
    ]),
  );
}

function rememberWindowState(window: BrowserWindow, service: ReviewService): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = (): void => {
    clearTimeout(timer);
    timer = undefined;
    // Normal bounds, so un-maximizing after a restart returns to the size the user last chose.
    service.saveWindowState(window.getNormalBounds(), window.isMaximized());
  };
  // Resizes and moves arrive for every pixel of a drag; save once the window settles.
  const saveSoon = (): void => {
    clearTimeout(timer);
    timer = setTimeout(save, WINDOW_SAVE_DELAY_MS);
  };
  window.on("resize", saveSoon);
  window.on("move", saveSoon);
  window.on("maximize", save);
  window.on("unmaximize", save);
  window.on("close", save);
  window.on("closed", () => clearTimeout(timer));
}

function createWindow(service: ReviewService): BrowserWindow {
  const previous = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const previousBounds = previous?.getNormalBounds();
  const workAreas: Rect[] = screen.getAllDisplays().map((display) => display.workArea);
  const bounds = previousBounds
    ? restorableBounds({ ...previousBounds, x: previousBounds.x + 24, y: previousBounds.y + 24 }, workAreas)
    : REMEMBER_WINDOW
      ? restorableBounds(service.currentConfig.window, workAreas)
      : undefined;
  const maximize = !previous && REMEMBER_WINDOW && service.currentConfig.window.maximized;
  const window: BrowserWindow = new BrowserWindow({
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    ...bounds,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    title: "ReviewBuddy",
    ...(!app.isPackaged && existsSync(DEV_ICON) ? { icon: DEV_ICON } : {}),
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
  const windowId = window.id;
  window.once("closed", () => service.discardSettingsDraft(windowId));
  window.once("ready-to-show", () => {
    if (process.env.REVIEWBUDDY_CAPTURE_DIR) return;
    if (maximize) window.maximize();
    window.show();
    // Registered only after the saved state is applied, so restoring it cannot overwrite it.
    if (REMEMBER_WINDOW) rememberWindowState(window, service);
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
  if (process.platform === "darwin" && !app.isPackaged && existsSync(DEV_ICON)) app.dock?.setIcon(DEV_ICON);
  const paths = DEMO ? demoPaths() : resolveAppPaths(process.env, homedir());
  try {
    const lock = lockReviewService(paths.databaseFile);
    if (!lock) {
      log.info("app", "ReviewBuddy is already running with this database");
      return app.quit();
    }
    app.on("quit", () => lock.close());
  } catch (error) {
    log.error("app", "could not lock the state database for ReviewBuddy", error);
    dialog.showErrorBox("ReviewBuddy could not start", paths.databaseFile + "\n" + String(error));
    return app.quit();
  }
  const service = await createService(paths);
  if (!service) return app.quit();
  registerIpc(service);
  installMenu(service);
  const window = createWindow(service);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(service);
  });
  app.on("before-quit", () => service.close());
  const captureDir: string | undefined = process.env.REVIEWBUDDY_CAPTURE_DIR;
  if (captureDir) {
    window.webContents.once("did-finish-load", () => {
      const capture = process.env.REVIEWBUDDY_DEMO_GH_AUTH ? captureAuthBanner : captureScreenshots;
      void capture(window, captureDir).then(
        () => app.quit(),
        (error: unknown) => {
          log.error("app", "screenshot capture failed", error);
          app.exit(1);
        },
      );
    });
  }
  await loginPathReady;
  installCli();
  logToolPaths(service.currentConfig);
  void service.checkGhAuth();
  service.startPolling();
  try {
    const stopIntake = await startPrIntake(paths.databaseFile, {
      trackPr: (ref) => service.trackPr(ref),
      respondToIssue: (ref, issueId, message) => service.respondToIssue(ref, issueId, message),
    });
    app.on("before-quit", stopIntake);
  } catch (error) {
    log.error("app", "could not start MCP PR intake", error);
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
