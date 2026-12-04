/*
 * The small subset of the VS Code API that `src/host/chatController.ts` and
 * `src/host/fileIcons.ts` use, implemented for the Electron main process.
 *
 * esbuild aliases the bare `vscode` import to this file when it bundles the
 * desktop main process; the extension build keeps `vscode` external. The
 * desktop entry point calls `configureShim()` before constructing
 * `ChatController`, so every OS/UI operation is delegated to Electron.
 */
import * as fsPromises from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

export interface ShimHooks {
  getSettings(): Record<string, unknown>;
  getWorkspaceState(key: string): unknown;
  setWorkspaceState(key: string, value: unknown): Promise<void>;
  getAppRoot(): string;
  getGlobalStoragePath(): string;
  isDark(): boolean;
  showToast(level: "info" | "warning" | "error" | "success", message: string): void;
  showWarning(
    message: string,
    detail: string | undefined,
    buttons: string[]
  ): Promise<string | undefined>;
  showOpenDialog(options: {
    canSelectFiles?: boolean;
    canSelectFolders?: boolean;
    canSelectMany?: boolean;
    defaultPath?: string;
    openLabel?: string;
  }): Promise<string[] | undefined>;
  showQuickPick(items: unknown[], options: { placeHolder?: string }): Promise<number | undefined>;
  openPath(filePath: string): Promise<string>;
  openExternal(url: string): Promise<void>;
  writeClipboard(text: string): void;
  openSettings(): void;
  focusMainWindow(): void;
  openDiff(beforePath: string, afterPath: string, title: string): void;
  log(line: string): void;
}

const defaultHooks: ShimHooks = {
  getSettings: () => ({}),
  getWorkspaceState: () => undefined,
  setWorkspaceState: async () => undefined,
  getAppRoot: () => process.cwd(),
  getGlobalStoragePath: () => path.join(os.tmpdir(), "pig-desktop-storage"),
  isDark: () => true,
  showToast: () => undefined,
  showWarning: async () => undefined,
  showOpenDialog: async () => undefined,
  showQuickPick: async () => undefined,
  openPath: async () => "",
  openExternal: async () => undefined,
  writeClipboard: () => undefined,
  openSettings: () => undefined,
  focusMainWindow: () => undefined,
  openDiff: () => undefined,
  log: (line) => console.log(line),
};

let hooks: ShimHooks = defaultHooks;
let workspacePath = os.homedir();

export function configureShim(overrides: Partial<ShimHooks>): void {
  hooks = { ...defaultHooks, ...overrides };
}

export function getWorkspacePath(): string {
  return workspacePath;
}

export function setWorkspaceFolder(directory: string): void {
  workspacePath = directory;
  fireWorkspaceFoldersChanged();
}

/* -------------------------------- Enums ---------------------------------- */

export const StatusBarAlignment = { Left: 1, Right: 2 } as const;
export const ColorThemeKind = {
  Light: 1,
  Dark: 2,
  HighContrast: 3,
  HighContrastLight: 4,
} as const;
export const TextEditorRevealType = {
  Default: 0,
  InCenter: 1,
  InCenterIfOutsideViewport: 2,
  AtTop: 3,
} as const;
export const TextEditorSelectionChangeKind = { Keyboard: 1, Mouse: 2, Command: 3 } as const;

/* ------------------------------- Disposable ------------------------------ */

export class Disposable {
  constructor(private readonly callOnDispose?: () => void) {}
  dispose(): void {
    this.callOnDispose?.();
  }
  static from(...items: Array<{ dispose(): void }>): Disposable {
    return new Disposable(() => {
      for (const item of items) item.dispose();
    });
  }
}

/* ------------------------------ Small models ----------------------------- */

export class Position {
  constructor(public line = 0, public character = 0) {}
}

export class Range {
  constructor(public start: Position, public end: Position) {}
}

export class Selection extends Range {
  public readonly anchor: Position;
  public readonly active: Position;
  constructor(anchor: Position, active: Position) {
    super(
      new Position(Math.min(anchor.line, active.line), 0),
      new Position(Math.max(anchor.line, active.line), 0)
    );
    this.anchor = anchor;
    this.active = active;
  }
  get isEmpty(): boolean {
    return this.anchor.line === this.active.line && this.anchor.character === this.active.character;
  }
}

export class Uri {
  public raw?: string;

  constructor(public readonly scheme: string, public readonly fsPath: string) {}

  static file(filePath: string): Uri {
    const absolute = path.resolve(filePath);
    return new Uri("file", absolute);
  }

  static parse(value: string, _strict?: boolean): Uri {
    if (/^file:/i.test(value)) {
      try {
        return new Uri("file", fileURLToPath(value));
      } catch {
        return new Uri("file", value.replace(/^file:\/\//i, ""));
      }
    }
    const match = /^([a-z][a-z0-9+.-]*):/i.exec(value);
    if (match) {
      const uri = new Uri(match[1].toLowerCase(), value);
      uri.raw = value;
      return uri;
    }
    return Uri.file(value);
  }

  static joinPath(base: Uri, ...segments: string[]): Uri {
    if (base.scheme === "file") {
      return new Uri("file", path.join(base.fsPath, ...segments.map((segment) => String(segment))));
    }
    const joined = [base.fsPath.replace(/\/+$/, ""), ...segments.map((segment) => String(segment))]
      .filter(Boolean)
      .join("/");
    const uri = new Uri(base.scheme, joined);
    uri.raw = joined;
    return uri;
  }

  get path(): string {
    return this.fsPath;
  }

  toString(): string {
    if (this.raw) return this.raw;
    return this.scheme === "file" ? pathToFileURL(this.fsPath).toString() : this.fsPath;
  }
}

/* ------------------------------- Utilities ------------------------------- */

function readConfigValue(key: string, fallback: unknown): unknown {
  const settings = hooks.getSettings();
  if (key in settings && settings[key] !== undefined) return settings[key];
  return fallback;
}

function toAbsolute(value: string): string {
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(workspacePath, value);
}

function uriFilePath(uri: Uri | string): string {
  return typeof uri === "string" ? toAbsolute(uri) : uri.fsPath;
}

const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "out",
  "build",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  "target",
]);

function ignoredDirectories(exclude: unknown): Set<string> {
  if (typeof exclude !== "string") return IGNORED_DIRECTORIES;
  const match = /\{([^}]+)\}/.exec(exclude);
  if (!match) return IGNORED_DIRECTORIES;
  const names = match[1]
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length ? new Set(names) : IGNORED_DIRECTORIES;
}

async function walkFiles(root: string, maxResults: number, skip: Set<string>): Promise<string[]> {
  const results: string[] = [];
  const stack = [root];
  while (stack.length && results.length < maxResults) {
    const directory = stack.pop()!;
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }>;
    try {
      entries = await fsPromises.readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= maxResults) break;
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue;
        stack.push(absolute);
      } else if (entry.isFile()) {
        results.push(absolute);
      }
    }
  }
  return results;
}

function languageIdFor(filePath: string): string {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescriptreact",
    js: "javascript",
    jsx: "javascriptreact",
    json: "json",
    md: "markdown",
    css: "css",
    html: "html",
    py: "python",
    go: "go",
    rs: "rust",
    java: "java",
    c: "c",
    h: "c",
    cpp: "cpp",
    sh: "shellscript",
    ps1: "powershell",
    yml: "yaml",
    yaml: "yaml",
    xml: "xml",
  };
  return map[extension] || "plaintext";
}

function positionAt(text: string, offset: number): Position {
  const clamped = Math.max(0, Math.min(text.length, offset));
  let line = 0;
  let lineStart = 0;
  for (let index = 0; index < clamped; index += 1) {
    if (text[index] === "\n") {
      line += 1;
      lineStart = index + 1;
    }
  }
  return new Position(line, clamped - lineStart);
}

function offsetAt(text: string, position: Position): number {
  let offset = 0;
  let line = 0;
  while (line < position.line && offset <= text.length) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return text.length;
    offset = next + 1;
    line += 1;
  }
  return Math.min(text.length, offset + Math.max(0, position.character));
}

/* ---------------------------- Configuration ------------------------------ */

interface ConfigurationChangeEvent {
  affectsConfiguration(section: string): boolean;
}

const configurationListeners = new Set<(event: ConfigurationChangeEvent) => void>();
const workspaceFolderListeners = new Set<(event: { added: unknown[]; removed: unknown[] }) => void>();

export function fireConfigurationChange(changedKeys: string[]): void {
  const event: ConfigurationChangeEvent = {
    affectsConfiguration(section: string): boolean {
      return changedKeys.some((key) => key === section || key.startsWith(`${section}.`));
    },
  };
  for (const listener of configurationListeners) listener(event);
}

export function fireWorkspaceFoldersChanged(): void {
  const event = { added: [], removed: [] };
  for (const listener of workspaceFolderListeners) listener(event);
}

function getConfiguration(section?: string) {
  const prefix = section ? `${section}.` : "";
  return {
    get<T>(key: string, fallback?: T): T | undefined {
      if (section === "workbench" && key === "iconTheme") return undefined;
      return readConfigValue(`${prefix}${key}`, fallback) as T | undefined;
    },
    has(key: string): boolean {
      return `${prefix}${key}` in hooks.getSettings();
    },
    inspect(_key: string) {
      return undefined;
    },
    update(_key: string, _value: unknown) {
      return Promise.resolve();
    },
  };
}

/* ------------------------------- Workspace ------------------------------- */

const workspace = {
  get workspaceFolders(): Array<{ uri: Uri; name: string; index: number }> | undefined {
    return [{ uri: Uri.file(workspacePath), name: path.basename(workspacePath) || workspacePath, index: 0 }];
  },
  getConfiguration,
  onDidChangeConfiguration(listener: (event: ConfigurationChangeEvent) => void): Disposable {
    configurationListeners.add(listener);
    return new Disposable(() => configurationListeners.delete(listener));
  },
  onDidChangeWorkspaceFolders(
    listener: (event: { added: unknown[]; removed: unknown[] }) => void
  ): Disposable {
    workspaceFolderListeners.add(listener);
    return new Disposable(() => workspaceFolderListeners.delete(listener));
  },
  asRelativePath(target: Uri | string, _includeWorkspaceFolder?: boolean): string {
    const absolute = uriFilePath(target);
    const relative = path.relative(workspacePath, absolute);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      return relative ? absolute.replace(/\\/g, "/") : ".";
    }
    return relative.split(path.sep).join("/");
  },
  async findFiles(_include: string, exclude?: string, maxResults = 2000): Promise<Uri[]> {
    const files = await walkFiles(
      workspacePath,
      Math.max(1, maxResults),
      ignoredDirectories(exclude)
    );
    return files.map((file) => Uri.file(file));
  },
  async openTextDocument(uri: Uri): Promise<{
    uri: Uri;
    fileName: string;
    languageId: string;
    lineCount: number;
    getText(range?: Range): string;
    positionAt(offset: number): Position;
    offsetAt(position: Position): number;
  }> {
    const filePath = uriFilePath(uri);
    let text = "";
    try {
      text = await fsPromises.readFile(filePath, "utf8");
    } catch {
      text = "";
    }
    return {
      uri: typeof uri === "string" ? Uri.file(uri) : uri,
      fileName: filePath,
      languageId: languageIdFor(filePath),
      get lineCount() {
        return text.split("\n").length;
      },
      getText(range?: Range): string {
        if (!range) return text;
        return text.slice(offsetAt(text, range.start), offsetAt(text, range.end));
      },
      positionAt(offset: number): Position {
        return positionAt(text, offset);
      },
      offsetAt(position: Position): number {
        return offsetAt(text, position);
      },
    };
  },
  fs: {
    async createDirectory(uri: Uri): Promise<void> {
      await fsPromises.mkdir(uriFilePath(uri), { recursive: true });
    },
    async writeFile(uri: Uri, data: Uint8Array): Promise<void> {
      await fsPromises.mkdir(path.dirname(uriFilePath(uri)), { recursive: true });
      await fsPromises.writeFile(uriFilePath(uri), data);
    },
    async readFile(uri: Uri): Promise<Uint8Array> {
      return new Uint8Array(await fsPromises.readFile(uriFilePath(uri)));
    },
    async delete(uri: Uri, options?: { recursive?: boolean }): Promise<void> {
      await fsPromises.rm(uriFilePath(uri), { recursive: options?.recursive === true, force: true });
    },
    async stat(uri: Uri) {
      const stat = await fsPromises.stat(uriFilePath(uri));
      return { type: stat.isDirectory() ? 2 : 1, ctime: stat.ctimeMs, mtime: stat.mtimeMs, size: stat.size };
    },
    async rename(from: Uri, to: Uri): Promise<void> {
      await fsPromises.rename(uriFilePath(from), uriFilePath(to));
    },
  },
};

/* -------------------------------- Window --------------------------------- */

interface FakeTextEditor {
  document: unknown;
  selection: Selection;
  revealRange(): void;
}

let activeEditor: FakeTextEditor | undefined;

const RISKY_EXTENSIONS = new Set([
  ".exe",
  ".bat",
  ".cmd",
  ".com",
  ".msi",
  ".ps1",
  ".sh",
  ".bash",
  ".zsh",
  ".vbs",
  ".js",
  ".mjs",
  ".cjs",
  ".scr",
]);

async function confirmRiskyOpen(filePath: string): Promise<void> {
  if (!RISKY_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return;
  const answer = await hooks.showWarning(
    `Open ${path.basename(filePath)}?`,
    "This file can run code. PiG opens it with the system default application.",
    ["Open", "Cancel"]
  );
  if (answer !== "Open") throw new Error("Cancelled.");
}

const windowApi = {
  get activeTextEditor(): FakeTextEditor | undefined {
    return activeEditor;
  },
  get activeColorTheme(): { kind: number } {
    return { kind: hooks.isDark() ? ColorThemeKind.Dark : ColorThemeKind.Light };
  },
  showInformationMessage(message: string, ..._items: unknown[]): Promise<undefined> {
    hooks.showToast("info", String(message));
    return Promise.resolve(undefined);
  },
  showErrorMessage(message: string, ..._items: unknown[]): Promise<undefined> {
    hooks.showToast("error", String(message));
    return Promise.resolve(undefined);
  },
  async showWarningMessage(message: string, ...args: unknown[]): Promise<string | undefined> {
    let detail: string | undefined;
    const items: string[] = [];
    for (const arg of args) {
      if (typeof arg === "string") items.push(arg);
      else if (arg && typeof arg === "object" && "detail" in arg) {
        const candidate = (arg as { detail?: unknown }).detail;
        if (typeof candidate === "string") detail = candidate;
      }
    }
    if (!items.length) {
      hooks.showToast("warning", String(message));
      return undefined;
    }
    return hooks.showWarning(String(message), detail, items);
  },
  async showQuickPick<T>(items: T[], options: { placeHolder?: string } = {}): Promise<T | undefined> {
    if (!Array.isArray(items) || !items.length) return undefined;
    const index = await hooks.showQuickPick(items, options);
    return index === undefined ? undefined : items[index];
  },
  async showOpenDialog(options: {
    canSelectFiles?: boolean;
    canSelectFolders?: boolean;
    canSelectMany?: boolean;
    defaultUri?: Uri;
    openLabel?: string;
  }): Promise<Uri[] | undefined> {
    const paths = await hooks.showOpenDialog({
      canSelectFiles: options?.canSelectFiles,
      canSelectFolders: options?.canSelectFolders,
      canSelectMany: options?.canSelectMany,
      defaultPath: options?.defaultUri?.fsPath,
      openLabel: options?.openLabel,
    });
    if (!paths || !paths.length) return undefined;
    return paths.map((file) => Uri.file(file));
  },
  async showTextDocument(document: { uri: Uri; fileName: string }): Promise<FakeTextEditor> {
    const filePath = document.uri.fsPath;
    await confirmRiskyOpen(filePath);
    const error = await hooks.openPath(filePath);
    if (error) throw new Error(error);
    activeEditor = {
      document,
      selection: new Selection(new Position(0, 0), new Position(0, 0)),
      revealRange(): void {
        /* no line jump outside VS Code */
      },
    };
    return activeEditor;
  },
  onDidChangeTextEditorSelection(_listener: (event: unknown) => void): Disposable {
    return new Disposable();
  },
  createOutputChannel(name: string) {
    return {
      name,
      append(value: string): void {
        hooks.log(String(value));
      },
      appendLine(value: string): void {
        hooks.log(String(value));
      },
      clear(): void {
        /* no-op */
      },
      show(): void {
        /* no-op */
      },
      hide(): void {
        /* no-op */
      },
      dispose(): void {
        /* no-op */
      },
    };
  },
  createStatusBarItem(_alignment?: number, _priority?: number) {
    return {
      text: "",
      tooltip: "",
      command: undefined as string | undefined,
      show(): void {
        /* no-op */
      },
      hide(): void {
        /* no-op */
      },
      dispose(): void {
        /* no-op */
      },
    };
  },
};

/* ------------------------------- Commands -------------------------------- */

const commands = {
  async executeCommand<T = unknown>(command: string, ...args: unknown[]): Promise<T | undefined> {
    switch (command) {
      case "pig.chatView.focus":
        hooks.focusMainWindow();
        return undefined;
      case "workbench.action.openSettings":
        hooks.openSettings();
        return undefined;
      case "workbench.action.focusActiveEditorGroup":
        return undefined;
      case "vscode.diff": {
        const before = args[0] as Uri;
        const after = args[1] as Uri;
        const title = typeof args[2] === "string" ? args[2] : "PiG edit";
        if (before && after) hooks.openDiff(before.fsPath, after.fsPath, title);
        return undefined;
      }
      default:
        hooks.log(`[command] unhandled ${command}`);
        return undefined;
    }
  },
};

/* --------------------------------- Env ----------------------------------- */

const env = {
  appName: "PiG",
  clipboard: {
    async writeText(text: string): Promise<void> {
      hooks.writeClipboard(String(text));
    },
  },
  async openExternal(uri: Uri | string): Promise<void> {
    const value = typeof uri === "string" ? uri : uri.toString();
    if (!/^https?:/i.test(value)) throw new Error("Only http(s) links can be opened.");
    await hooks.openExternal(value);
  },
};

const extensions = { all: [] as unknown[] };

/* ------------------------------- Extension ------------------------------- */

export function createExtensionContext(): Record<string, unknown> {
  const state = {
    get<T>(key: string, fallback?: T): T | undefined {
      const value = hooks.getWorkspaceState(key);
      return value === undefined ? fallback : (value as T);
    },
    async update(key: string, value: unknown): Promise<void> {
      await hooks.setWorkspaceState(key, value);
    },
    keys(): string[] {
      return [];
    },
  };
  const appRoot = hooks.getAppRoot();
  const storagePath = hooks.getGlobalStoragePath();
  return {
    subscriptions: [],
    workspaceState: state,
    globalState: state,
    extensionUri: Uri.file(appRoot),
    extensionPath: appRoot,
    globalStorageUri: Uri.file(storagePath),
    storageUri: Uri.file(storagePath),
    secrets: {
      async get(): Promise<undefined> {
        return undefined;
      },
      async store(): Promise<void> {
        /* no-op */
      },
      async delete(): Promise<void> {
        /* no-op */
      },
      onDidChange: new Disposable(),
    },
  };
}

export const window = windowApi;
export { workspace, commands, env, extensions };