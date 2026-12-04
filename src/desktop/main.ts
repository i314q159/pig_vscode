/*
 * Electron entry point for the standalone PiG desktop app.
 *
 * The renderer is the same chat UI the VS Code webview uses. This process owns
 * the real work: it spawns `pig --mode rpc` through ChatController, answers the
 * webview protocol over IPC, and implements the VS Code APIs ChatController
 * expects through ./vscode-shim.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
} from "electron";
import { exec, execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { ChatController } from "../host/chatController";
import type { HostMessage, SessionInfo } from "../host/protocol";
import { resolveAgentDir } from "../host/sessions";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  PigSettings,
  STARTUP_SETTING_KEYS,
} from "./settings-schema";
import {
  configureShim,
  createExtensionContext,
  Disposable,
  fireConfigurationChange,
  getWorkspacePath,
  setWorkspaceFolder,
  window as shimWindow,
} from "./vscode-shim";

app.setName("PiG");
if (process.platform === "win32") app.setAppUserModelId("com.pig.desktop");
// Follow the Windows app theme; renderers flip prefers-color-scheme with it.
nativeTheme.themeSource = "system";

const appRoot = app.isPackaged ? app.getAppPath() : path.join(__dirname, "..", "..");
const pageDir = path.join(appRoot, "build", "desktop");
const preloadPath = path.join(pageDir, "preload.js");
const userData = app.getPath("userData");
const settingsFile = path.join(userData, "settings.json");
const desktopStateFile = path.join(userData, "desktop-state.json");
const workspaceStateFile = path.join(userData, "workspace-state.json");
const logFile = path.join(userData, "logs", "pig-desktop.log");
const globalStoragePath = path.join(userData, "globalStorage");

/** Native window backdrop, so windows do not flash dark before the page paints. */
function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? "#1f1f1f" : "#ffffff";
}

const WEBVIEW_MESSAGE_TYPES = new Set([
  "ready",
  "send",
  "stop",
  "newSession",
  "resumeSession",
  "listSessions",
  "openDiff",
  "revertEdit",
  "restoreCheckpoint",
  "pickModel",
  "setModel",
  "setThinking",
  "respond",
  "openFile",
  "pickFiles",
  "attachActive",
  "attachFiles",
  "searchFiles",
  "removeContext",
  "command",
  "openSettings",
  "copy",
  "openLink",
  "compact",
  "newSessionWithPrompt",
]);

interface DesktopState {
  lastWorkspace?: string;
  aliases: Record<string, string>;
  archived: string[];
}

interface DiffData {
  title: string;
  before: string;
  after: string;
  path: string;
}

let mainWindow: BrowserWindow | undefined;
let settingsWindow: BrowserWindow | undefined;
let pickerWindow: BrowserWindow | undefined;
let pickerState:
  | {
      items: unknown[];
      display: Array<{ label: string; description?: string; detail?: string }>;
      resolve: (index: number | undefined) => void;
    }
  | undefined;
const diffData = new Map<number, DiffData>();
const diffWindows = new Set<BrowserWindow>();

let controller: ChatController | undefined;
let receiveFromWebview: ((message: unknown) => void) | undefined;
let settings: PigSettings = { ...DEFAULT_SETTINGS };
let desktopState: DesktopState = { aliases: {}, archived: [] };
let workspaceState: Record<string, unknown> = {};
let workspaceStateWrite: Promise<void> = Promise.resolve();
let shuttingDown = false;

/* ------------------------------- Persistence ------------------------------ */

function ensureDirectory(directory: string): void {
  try {
    fs.mkdirSync(directory, { recursive: true });
  } catch {
    /* ignore */
  }
}

function readJsonFile<T>(file: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonFile(file: string, value: unknown): void {
  ensureDirectory(path.dirname(file));
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temporary, file);
}

function loadDesktopState(): DesktopState {
  const raw = readJsonFile<Partial<DesktopState>>(desktopStateFile, {});
  const aliases: Record<string, string> = {};
  if (raw.aliases && typeof raw.aliases === "object") {
    for (const [key, value] of Object.entries(raw.aliases)) {
      if (typeof value === "string" && value.trim()) aliases[key] = value;
    }
  }
  return {
    lastWorkspace: typeof raw.lastWorkspace === "string" ? raw.lastWorkspace : undefined,
    aliases,
    archived: Array.isArray(raw.archived)
      ? raw.archived.filter((entry): entry is string => typeof entry === "string")
      : [],
  };
}

function saveDesktopState(): void {
  try {
    writeJsonFile(desktopStateFile, desktopState);
  } catch {
    /* state is best-effort */
  }
}

function logLine(line: string): void {
  const text = String(line);
  try {
    ensureDirectory(path.dirname(logFile));
    fs.appendFileSync(logFile, `${text}\n`, "utf8");
  } catch {
    /* ignore */
  }
  console.log(text);
}

/* ------------------------------ PiG installs ------------------------------ */

const COMMAND_TIMEOUT_MS = 5000;

interface PigInstallInfo {
  path: string;
  version: string;
  source: string;
  active: boolean;
}

interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function runCommand(file: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    const options = {
      timeout: COMMAND_TIMEOUT_MS,
      windowsHide: true,
      encoding: "utf8" as const,
      maxBuffer: 1024 * 1024,
    };
    const callback = (
      error: Error | null,
      stdout: string | Buffer,
      stderr: string | Buffer
    ): void => {
      resolve({
        ok: !error,
        stdout: typeof stdout === "string" ? stdout : "",
        stderr: typeof stderr === "string" ? stderr : "",
      });
    };
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(file)) {
      // Node cannot execFile .cmd shims directly; let cmd.exe parse a quoted line.
      const quote = (value: string): string => `"${value.replace(/"/g, '""')}"`;
      exec([quote(file), ...args.map(quote)].join(" "), options, callback);
      return;
    }
    execFile(file, args, options, callback);
  });
}

function parseVersionText(text: string): string {
  const match = text.match(/\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/);
  if (match) return match[1];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? "";
}

function addInstallCandidate(
  candidates: Map<string, { path: string; source: string }>,
  value: string,
  source: string
): void {
  const candidate = value.trim();
  if (!candidate) return;
  if (path.isAbsolute(candidate)) {
    try {
      if (!fs.statSync(candidate).isFile()) return;
    } catch {
      return;
    }
  }
  const key = path.isAbsolute(candidate)
    ? normalizePathForCompare(candidate)
    : candidate.toLowerCase();
  if (!candidates.has(key)) candidates.set(key, { path: candidate, source });
}

async function pathCandidates(name: string): Promise<string[]> {
  const win = process.platform === "win32";
  const result = await runCommand(win ? "where" : "which", win ? [name] : ["-a", name]);
  if (!result.ok) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

async function npmGlobalCandidates(): Promise<Array<{ path: string; source: string }>> {
  const win = process.platform === "win32";
  const npm = win ? "npm.cmd" : "npm";
  const [prefix, root] = await Promise.all([
    runCommand(npm, ["prefix", "-g"]),
    runCommand(npm, ["root", "-g"]),
  ]);
  const directories = new Set<string>();
  for (const result of [prefix, root]) {
    if (!result.ok) continue;
    for (const line of result.stdout.split(/\r?\n/)) {
      const value = line.trim();
      if (value) directories.add(value);
    }
  }
  const results: Array<{ path: string; source: string }> = [];
  for (const directory of directories) {
    if (win) {
      for (const name of ["pig.cmd", "pig.exe", "pig"]) {
        results.push({ path: path.join(directory, name), source: "npm (global)" });
      }
    } else {
      results.push(
        { path: path.join(directory, "bin", "pig"), source: "npm (global)" },
        { path: path.join(directory, ".bin", "pig"), source: "npm (global)" },
        { path: path.join(directory, "pig"), source: "npm (global)" }
      );
    }
  }
  return results;
}

function commonInstallCandidates(): Array<{ path: string; source: string }> {
  const home = os.homedir();
  const results: Array<{ path: string; source: string }> = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    const userProfile = process.env.USERPROFILE || home;
    results.push(
      { path: path.join(home, ".pig", "bin", "pig.exe"), source: "~/.pig" },
      { path: path.join(home, ".pig", "pig.exe"), source: "~/.pig" },
      { path: path.join(userProfile, "bin", "pig", "pig.exe"), source: "Common location" },
      { path: path.join(userProfile, ".local", "bin", "pig.exe"), source: "Common location" },
      { path: path.join(localAppData, "Programs", "PiG", "pig.exe"), source: "Common location" },
      { path: path.join(localAppData, "Programs", "pig", "pig.exe"), source: "Common location" },
      { path: path.join(localAppData, "Programs", "PiG", "bin", "pig.exe"), source: "Common location" },
      { path: path.join(programFiles, "PiG", "pig.exe"), source: "Common location" },
      { path: path.join(programFiles, "pig", "pig.exe"), source: "Common location" },
      { path: path.join(appData, "npm", "pig.cmd"), source: "npm (global)" },
      { path: path.join(appData, "npm", "pig.exe"), source: "npm (global)" }
    );
  } else {
    results.push(
      { path: path.join(home, ".pig", "bin", "pig"), source: "~/.pig" },
      { path: path.join(home, ".pig", "pig"), source: "~/.pig" },
      { path: path.join(home, ".local", "bin", "pig"), source: "Common location" },
      { path: path.join(home, ".local", "share", "pig", "pig"), source: "Common location" },
      { path: path.join(home, "bin", "pig", "pig"), source: "Common location" },
      { path: "/usr/local/bin/pig", source: "Common location" },
      { path: "/usr/bin/pig", source: "Common location" },
      { path: "/opt/homebrew/bin/pig", source: "Common location" },
      { path: "/snap/bin/pig", source: "Common location" }
    );
  }
  return results;
}

function installKey(value: string): string {
  return path.isAbsolute(value) ? normalizePathForCompare(value) : value.toLowerCase();
}

async function detectPigInstalls(): Promise<{
  installs: PigInstallInfo[];
  configured: string;
}> {
  const configured = (settings["pig.executablePath"] || "").trim() || "pig";
  const configuredIsPath = path.isAbsolute(configured);
  const hasCustomName = !configuredIsPath && configured.toLowerCase() !== "pig";
  const candidates = new Map<string, { path: string; source: string }>();

  if (configuredIsPath) addInstallCandidate(candidates, configured, "Configured");

  const lookupNames = hasCustomName ? ["pig", configured] : ["pig"];
  const [pathLists, npmEntries] = await Promise.all([
    Promise.all(lookupNames.map((name) => pathCandidates(name))),
    npmGlobalCandidates(),
  ]);
  const pathEntries = pathLists[0] ?? [];
  const configuredEntries = pathLists[1] ?? [];
  for (const entry of pathEntries) addInstallCandidate(candidates, entry, "PATH");
  for (const entry of npmEntries) addInstallCandidate(candidates, entry.path, entry.source);
  for (const entry of commonInstallCandidates()) {
    addInstallCandidate(candidates, entry.path, entry.source);
  }
  if (hasCustomName) {
    for (const entry of configuredEntries) addInstallCandidate(candidates, entry, "Configured");
    if (!configuredEntries.length) addInstallCandidate(candidates, configured, "Configured");
  } else if (!configuredIsPath && !pathEntries.length) {
    addInstallCandidate(candidates, configured, "Configured");
  }

  const checked = await Promise.all(
    [...candidates.values()].map(async (candidate): Promise<PigInstallInfo | undefined> => {
      const result = await runCommand(candidate.path, ["--version"]);
      if (!result.ok) return undefined;
      return {
        path: candidate.path,
        version: parseVersionText(`${result.stdout}\n${result.stderr}`),
        source: candidate.source,
        active: false,
      };
    })
  );

  let installs = checked.filter((entry): entry is PigInstallInfo => Boolean(entry));
  const configuredKey = installKey(configured);
  let activeIndex = installs.findIndex((entry) => installKey(entry.path) === configuredKey);
  if (activeIndex < 0 && !configuredIsPath) {
    activeIndex = installs.findIndex((entry) => entry.source === "Configured");
    if (activeIndex < 0) activeIndex = installs.findIndex((entry) => entry.source === "PATH");
  }
  if (activeIndex >= 0) installs[activeIndex].active = true;
  installs = installs.sort(
    (left, right) =>
      Number(right.active) - Number(left.active) || left.path.localeCompare(right.path)
  );
  return { installs, configured };
}

let installScan: Promise<{ installs: PigInstallInfo[]; configured: string }> | undefined;

function listPigInstalls(): Promise<{ installs: PigInstallInfo[]; configured: string }> {
  if (!installScan) {
    installScan = detectPigInstalls().finally(() => {
      installScan = undefined;
    });
  }
  return installScan;
}

function currentAgentDir(): string {
  return resolveAgentDir(settings["pig.agentDir"]);
}

function sessionsRoot(): string {
  return path.join(currentAgentDir(), "sessions");
}

function normalizePathForCompare(value: string): string {
  return path.resolve(value).toLowerCase();
}

function sessionPathIsValid(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  const absolute = path.resolve(value);
  if (!absolute.toLowerCase().endsWith(".jsonl")) return false;
  const root = path.resolve(sessionsRoot());
  return (
    normalizePathForCompare(absolute) === normalizePathForCompare(root) ||
    normalizePathForCompare(absolute).startsWith(`${normalizePathForCompare(root)}${path.sep}`)
  );
}

/* -------------------------------- Webview -------------------------------- */

function sendHostMessage(message: HostMessage): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("pig:host-message", message);
  }
}

function injectWebviewMessage(message: Record<string, unknown>): void {
  receiveFromWebview?.(message);
}

function createDesktopWebview() {
  return {
    cspSource: "",
    asWebviewUri<T>(uri: T): T {
      return uri;
    },
    onDidReceiveMessage(callback: (message: unknown) => void): Disposable {
      receiveFromWebview = callback;
      return new Disposable(() => {
        if (receiveFromWebview === callback) receiveFromWebview = undefined;
      });
    },
    async postMessage(message: unknown): Promise<boolean> {
      sendHostMessage(message as HostMessage);
      return true;
    },
  };
}

/* --------------------------------- Dialogs -------------------------------- */

async function showWarning(
  message: string,
  detail: string | undefined,
  buttons: string[]
): Promise<string | undefined> {
  const options = {
    type: "warning" as const,
    message,
    detail,
    buttons: [...buttons, "Cancel"],
    defaultId: 0,
    cancelId: buttons.length,
    noLink: true,
  };
  const result = mainWindow
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options);
  return result.response < buttons.length ? buttons[result.response] : undefined;
}

async function showOpenDialog(options: {
  canSelectFiles?: boolean;
  canSelectFolders?: boolean;
  canSelectMany?: boolean;
  defaultPath?: string;
  openLabel?: string;
}): Promise<string[] | undefined> {
  const properties: Array<"openFile" | "openDirectory" | "multiSelections" | "createDirectory"> = [];
  if (options.canSelectFolders) properties.push("openDirectory", "createDirectory");
  else properties.push("openFile");
  if (options.canSelectMany) properties.push("multiSelections");
  const dialogOptions = {
    properties,
    defaultPath: options.defaultPath,
    buttonLabel: options.openLabel,
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);
  return result.canceled || !result.filePaths.length ? undefined : result.filePaths;
}

async function openPicker(
  items: unknown[],
  options: { placeHolder?: string }
): Promise<number | undefined> {
  if (!mainWindow || mainWindow.isDestroyed()) return undefined;
  if (pickerState) {
    const previous = pickerState;
    pickerState = undefined;
    previous.resolve(undefined);
    pickerWindow?.destroy();
  }
  if (pickerWindow && !pickerWindow.isDestroyed()) pickerWindow.destroy();

  const display = items.map((item) => {
    const value = item as { label?: unknown; description?: unknown; detail?: unknown };
    return {
      label: String(value?.label ?? ""),
      description: value?.description ? String(value.description) : undefined,
      detail: value?.detail ? String(value.detail) : undefined,
    };
  });

  const win = new BrowserWindow({
    width: 560,
    height: 460,
    parent: mainWindow,
    modal: true,
    show: false,
    backgroundColor: windowBackground(),
    title: options.placeHolder || "PiG",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  pickerWindow = win;
  let settled = false;

  return new Promise<number | undefined>((resolve) => {
    const finish = (index: number | undefined) => {
      if (settled) return;
      settled = true;
      pickerState = undefined;
      if (!win.isDestroyed()) win.destroy();
      resolve(index);
    };

    pickerState = { items, display, resolve: finish };
    win.once("ready-to-show", () => win.show());
    win.on("closed", () => {
      if (pickerWindow === win) pickerWindow = undefined;
      finish(undefined);
    });
    win.loadFile(path.join(pageDir, "picker.html"));
  });
}

/* --------------------------------- Windows -------------------------------- */

function hardenWebContents(webContents: Electron.WebContents): void {
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  webContents.on("will-navigate", (event, url) => {
    const allowed = pathToFileURL(appRoot).toString();
    if (!url.startsWith(allowed)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
  webContents.on("will-attach-webview", (event) => event.preventDefault());
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    backgroundColor: windowBackground(),
    icon: path.join(appRoot, "media", "pig-icon.png"),
    title: "PiG",
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  hardenWebContents(win.webContents);
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  void win.loadFile(path.join(pageDir, "shell", "index.html"));
  return win;
}

function openSettingsWindow(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const win = new BrowserWindow({
    width: 720,
    height: 720,
    minWidth: 560,
    minHeight: 480,
    parent: mainWindow,
    show: false,
    backgroundColor: windowBackground(),
    title: "PiG Settings",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  settingsWindow = win;
  hardenWebContents(win.webContents);
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (settingsWindow === win) settingsWindow = undefined;
  });
  void win.loadFile(path.join(pageDir, "settings.html"));
}

function openDiffWindow(beforePath: string, afterPath: string, title: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let before = "";
  let after = "";
  try {
    before = fs.readFileSync(beforePath, "utf8");
    after = fs.readFileSync(afterPath, "utf8");
  } catch (error) {
    sendHostMessage({
      t: "toast",
      level: "error",
      message: `Could not read the diff files: ${String(error)}`,
    });
    return;
  }

  const win = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 640,
    minHeight: 420,
    parent: mainWindow,
    show: false,
    backgroundColor: windowBackground(),
    title,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  diffWindows.add(win);
  diffData.set(win.webContents.id, { title, before, after, path: beforePath });
  hardenWebContents(win.webContents);
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    diffData.delete(win.webContents.id);
    diffWindows.delete(win);
  });
  void win.loadFile(path.join(pageDir, "diff.html"));
}

/* ------------------------------- Workspace -------------------------------- */

function isDirectory(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return fs.statSync(value).isDirectory();
  } catch {
    return false;
  }
}

async function resolveInitialWorkspace(): Promise<string> {
  if (isDirectory(desktopState.lastWorkspace)) return desktopState.lastWorkspace!;
  const result = await dialog.showOpenDialog({
    title: "Choose a folder for PiG",
    properties: ["openDirectory", "createDirectory"],
  });
  const picked = result.canceled ? "" : result.filePaths[0];
  return picked && isDirectory(picked) ? picked : os.homedir();
}

async function pickWorkspace(): Promise<{ ok: boolean; cwd?: string; error?: string }> {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Open folder in PiG",
    properties: ["openDirectory", "createDirectory"],
  });
  const picked = result.canceled ? "" : result.filePaths[0];
  if (!picked || !isDirectory(picked)) return { ok: false };

  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: "question",
    message: `Switch PiG to "${picked}"?`,
    detail: "PiG will restart and the current chat will be cleared.",
    buttons: ["Switch folder", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (confirmation.response !== 0) return { ok: false };

  desktopState.lastWorkspace = picked;
  saveDesktopState();
  setWorkspaceFolder(picked);
  try {
    await controller?.restart();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  injectWebviewMessage({ t: "listSessions" });
  return { ok: true, cwd: picked };
}

/* --------------------------------- Menu ----------------------------------- */

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "File",
      submenu: [
        { label: "Open Folder…", accelerator: "CmdOrCtrl+O", click: () => void pickWorkspace() },
        { type: "separator" },
        { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => openSettingsWindow() },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "PiG on GitHub",
          click: () => void shell.openExternal("https://github.com/i314q159/pig_vscode"),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------------------------------- IPC ----------------------------------- */

function isMainSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return !!mainWindow && !mainWindow.isDestroyed() && event.sender.id === mainWindow.webContents.id;
}

function isSettingsSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return (
    !!settingsWindow &&
    !settingsWindow.isDestroyed() &&
    event.sender.id === settingsWindow.webContents.id
  );
}

function isPickerSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return (
    !!pickerWindow && !pickerWindow.isDestroyed() && event.sender.id === pickerWindow.webContents.id
  );
}

function registerIpc(): void {
  ipcMain.on("pig:webview-message", (event, message) => {
    if (!isMainSender(event)) return;
    if (!message || typeof message !== "object") return;
    const type = (message as { t?: unknown }).t;
    if (typeof type !== "string" || !WEBVIEW_MESSAGE_TYPES.has(type)) return;
    receiveFromWebview?.(message);
  });

  ipcMain.handle("pig:session:meta:get", (event) => {
    if (!isMainSender(event)) return { aliases: {}, archived: [] };
    return { aliases: desktopState.aliases, archived: desktopState.archived };
  });

  ipcMain.handle("pig:session:rename", async (event, payload) => {
    if (!isMainSender(event)) return { ok: false, error: "Not allowed." };
    const value = payload as { path?: unknown; name?: unknown };
    if (!sessionPathIsValid(value?.path) || typeof value?.name !== "string") {
      return { ok: false, error: "Invalid session." };
    }
    const name = value.name.trim().slice(0, 200);
    if (!name) return { ok: false, error: "The name is empty." };

    const target = path.resolve(value.path);
    const current = controller?.sessionFile;
    if (current && normalizePathForCompare(current) === normalizePathForCompare(target)) {
      try {
        await controller!.renameCurrentSession(name);
        delete desktopState.aliases[target];
        saveDesktopState();
        injectWebviewMessage({ t: "listSessions" });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    desktopState.aliases[target] = name;
    saveDesktopState();
    injectWebviewMessage({ t: "listSessions" });
    return { ok: true };
  });

  ipcMain.handle("pig:session:archive", (event, payload) => {
    if (!isMainSender(event)) return { ok: false, error: "Not allowed." };
    const value = payload as { path?: unknown; archived?: unknown };
    if (!sessionPathIsValid(value?.path)) return { ok: false, error: "Invalid session." };
    const target = path.resolve(value.path);
    const archived = new Set(desktopState.archived);
    if (value.archived === true) archived.add(target);
    else archived.delete(target);
    desktopState.archived = [...archived];
    saveDesktopState();
    injectWebviewMessage({ t: "listSessions" });
    return { ok: true };
  });

  ipcMain.handle("pig:session:delete", async (event, payload) => {
    if (!isMainSender(event)) return { ok: false, error: "Not allowed." };
    const value = payload as { path?: unknown };
    if (!sessionPathIsValid(value?.path)) return { ok: false, error: "Invalid session." };
    const target = path.resolve(value.path);

    try {
      if (!controller) return { ok: false, error: "PiG is not running." };
      const current = controller.sessionFile;
      if (current && normalizePathForCompare(current) === normalizePathForCompare(target)) {
        await controller.newSession();
        const after = controller.sessionFile;
        if (after && normalizePathForCompare(after) === normalizePathForCompare(target)) {
          return { ok: false, error: "Could not leave the current session. Restart PiG and try again." };
        }
      }
      await shell.trashItem(target);
      delete desktopState.aliases[target];
      desktopState.archived = desktopState.archived.filter(
        (entry) => normalizePathForCompare(entry) !== normalizePathForCompare(target)
      );
      saveDesktopState();
      injectWebviewMessage({ t: "listSessions" });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle("pig:workspace:pick", (event) => {
    if (!isMainSender(event)) return { ok: false, error: "Not allowed." };
    return pickWorkspace();
  });

  ipcMain.handle("pig:app:restart", async (event) => {
    if (!isMainSender(event)) return { ok: false };
    await controller?.restart();
    return { ok: true };
  });

  ipcMain.handle("pig:settings:get", (event) => {
    if (!isSettingsSender(event)) return { values: settings, workspace: getWorkspacePath() };
    return { values: settings, workspace: getWorkspacePath() };
  });

  ipcMain.handle("pig:settings:save", (event, payload) => {
    if (!isSettingsSender(event)) return { ok: false, error: "Not allowed." };
    const next = normalizeSettings((payload as { values?: unknown })?.values);
    const changed = (Object.keys(DEFAULT_SETTINGS) as Array<keyof PigSettings>).filter(
      (key) => JSON.stringify(next[key]) !== JSON.stringify(settings[key])
    );
    try {
      writeJsonFile(settingsFile, next);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    settings = next;
    const restartRequired = changed.some((key) =>
      STARTUP_SETTING_KEYS.includes(key as keyof PigSettings)
    );
    if (changed.length) fireConfigurationChange(changed);
    return { ok: true, restartRequired };
  });

  ipcMain.handle("pig:settings:browse", async (event, payload) => {
    if (!isSettingsSender(event)) return { path: undefined };
    const kind = (payload as { kind?: unknown })?.kind;
    const result = await dialog.showOpenDialog(settingsWindow!, {
      title: kind === "directory" ? "Choose a directory" : "Choose the pig executable",
      properties: kind === "directory" ? ["openDirectory"] : ["openFile"],
    });
    return { path: result.canceled ? undefined : result.filePaths[0] };
  });

  ipcMain.handle("pig:settings:restart", async (event) => {
    if (!isSettingsSender(event)) return { ok: false };
    await controller?.restart();
    return { ok: true };
  });

  ipcMain.on("pig:settings:close", (event) => {
    if (!isSettingsSender(event)) return;
    settingsWindow?.close();
  });

  ipcMain.handle("pig:installs:list", (event) => {
    if (!isSettingsSender(event)) {
      return { installs: [], configured: settings["pig.executablePath"] };
    }
    return listPigInstalls();
  });

  ipcMain.handle("pig:installs:use", (event, payload) => {
    if (!isSettingsSender(event)) return { ok: false, error: "Not allowed." };
    const value = (payload as { path?: unknown })?.path;
    if (typeof value !== "string") return { ok: false, error: "Invalid install." };
    const target = value.trim();
    if (!target || target.length > 4096 || target.includes("\0")) {
      return { ok: false, error: "Invalid install." };
    }
    if (path.isAbsolute(target)) {
      try {
        if (!fs.statSync(target).isFile()) {
          return { ok: false, error: "That executable no longer exists." };
        }
      } catch {
        return { ok: false, error: "That executable no longer exists." };
      }
    } else if (/[\\/]/.test(target)) {
      return { ok: false, error: "Enter an absolute path or a command on PATH." };
    }

    const changed = target !== settings["pig.executablePath"];
    const next: PigSettings = { ...settings, "pig.executablePath": target };
    try {
      writeJsonFile(settingsFile, next);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    settings = next;
    if (changed) fireConfigurationChange(["pig.executablePath"]);
    return { ok: true, restartRequired: changed, path: target };
  });

  ipcMain.handle("pig:installs:reveal", (event, payload) => {
    if (!isSettingsSender(event)) return { ok: false, error: "Not allowed." };
    const value = (payload as { path?: unknown })?.path;
    if (typeof value !== "string" || !path.isAbsolute(value) || value.length > 4096) {
      return { ok: false, error: "Only installed files can be revealed." };
    }
    try {
      if (!fs.statSync(value).isFile()) {
        return { ok: false, error: "That file no longer exists." };
      }
      shell.showItemInFolder(value);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle("pig:picker:get", (event) => {
    if (!isPickerSender(event) || !pickerState) return { items: [] };
    return {
      title: "",
      placeHolder: "",
      items: pickerState.display,
    };
  });

  ipcMain.on("pig:picker:choose", (event, payload) => {
    if (!isPickerSender(event) || !pickerState) return;
    const index = (payload as { index?: unknown })?.index;
    if (typeof index !== "number" || !Number.isInteger(index)) return;
    if (index < 0 || index >= pickerState.items.length) return;
    const chosen = pickerState.items[index];
    pickerState.resolve(index);
    void chosen;
  });

  ipcMain.on("pig:picker:cancel", (event) => {
    if (!isPickerSender(event) || !pickerState) return;
    pickerState.resolve(undefined);
  });

  ipcMain.handle("pig:diff:get", (event) => {
    return diffData.get(event.sender.id) ?? null;
  });
}

/* ------------------------------- Bootstrap -------------------------------- */

function startController(): void {
  const context = createExtensionContext();
  const output = shimWindow.createOutputChannel("PiG");
  const statusBar = shimWindow.createStatusBarItem(1, 100);
  controller = new ChatController(context as never, output as never, statusBar as never);
  controller.attach(createDesktopWebview() as never);
  controller.setViewVisible(true);
}

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const win of [...diffWindows]) {
    if (!win.isDestroyed()) win.destroy();
  }
  diffData.clear();
  pickerWindow?.destroy();
  settingsWindow?.destroy();
  controller?.detach();
  await controller?.dispose();
  controller = undefined;
}

async function bootstrap(): Promise<void> {
  ensureDirectory(userData);
  ensureDirectory(globalStoragePath);
  ensureDirectory(path.dirname(logFile));

  settings = normalizeSettings(readJsonFile<unknown>(settingsFile, DEFAULT_SETTINGS));
  desktopState = loadDesktopState();
  workspaceState = readJsonFile<Record<string, unknown>>(workspaceStateFile, {});

  const workspace = await resolveInitialWorkspace();
  desktopState.lastWorkspace = workspace;
  saveDesktopState();

  configureShim({
    getSettings: () => settings as unknown as Record<string, unknown>,
    getWorkspaceState: (key) => workspaceState[key],
    setWorkspaceState: (key, value) => {
      workspaceState[key] = value;
      workspaceStateWrite = workspaceStateWrite
        .then(() => writeJsonFile(workspaceStateFile, workspaceState))
        .catch(() => undefined);
      return workspaceStateWrite;
    },
    getAppRoot: () => appRoot,
    getGlobalStoragePath: () => globalStoragePath,
    isDark: () => nativeTheme.shouldUseDarkColors,
    showToast: (level, message) => sendHostMessage({ t: "toast", level, message }),
    showWarning,
    showOpenDialog,
    showQuickPick: openPicker,
    openPath: (filePath) => shell.openPath(filePath),
    openExternal: (url) => shell.openExternal(url),
    writeClipboard: (text) => clipboard.writeText(text),
    openSettings: () => openSettingsWindow(),
    focusMainWindow: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    },
    openDiff: (before, after, title) => openDiffWindow(before, after, title),
    log: logLine,
  });
  setWorkspaceFolder(workspace);

  startController();
  registerIpc();
  buildMenu();
  mainWindow = createMainWindow();

  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on("before-quit", (event) => {
    if (shuttingDown) return;
    event.preventDefault();
    void shutdown().finally(() => {
      shuttingDown = true;
      app.quit();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.whenReady().then(() => {
    nativeTheme.on("updated", () => {
      const color = windowBackground();
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.setBackgroundColor(color);
      }
    });
    void bootstrap().catch((error) => {
      logLine(`[startup] ${error instanceof Error ? error.stack || error.message : String(error)}`);
      dialog.showErrorBox("PiG could not start", String(error));
      app.quit();
    });
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
    });
  });
}

export type { SessionInfo };