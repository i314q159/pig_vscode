import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { FileIconTheme } from "./fileIcons";
import { PigRpcClient } from "./pigRpc";
import {
  AssistantItem,
  ChatContext,
  ChatImage,
  ChatItem,
  contextKey,
  DroppedFile,
  HostMessage,
  ModelInfo,
  RequestItem,
  SessionInfo,
  SlashCommand,
  ToolItem,
  UiState,
  UsageInfo,
  UserItem,
  WebviewMessage,
} from "./protocol";
import { listSessions, relativeTime, resolveAgentDir } from "./sessions";

const DEFAULT_USAGE: UsageInfo = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
  cost: 0,
};

let itemCounter = 0;
function nextId(prefix: string): string {
  itemCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${itemCounter.toString(36)}`;
}

function normalizeModel(raw: any): ModelInfo | undefined {
  if (!raw) return undefined;
  const id = typeof raw.id === "string" ? raw.id : typeof raw.modelId === "string" ? raw.modelId : "";
  const provider = typeof raw.provider === "string" ? raw.provider : "";
  if (!id) return undefined;
  return {
    provider,
    id,
    name: typeof raw.name === "string" && raw.name ? raw.name : undefined,
    contextWindow: typeof raw.contextWindow === "number" ? raw.contextWindow : undefined,
    reasoning: raw.reasoning === true,
  };
}

function contentToText(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: any) => block && (block.type === "text" || typeof block.text === "string"))
    .map((block: any) => block.text || "")
    .join("\n");
}

function toolResultText(result: any): string {
  if (!result) return "";
  if (typeof result === "string") return result;
  const text = contentToText(result.content);
  if (text) return text;
  if (typeof result.structuredContent === "string") return result.structuredContent;
  if (result.structuredContent && typeof result.structuredContent.output === "string") {
    return result.structuredContent.output;
  }
  return "";
}

function messageText(message: any): string {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  return contentToText(message.content);
}

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function imageMimeType(filePath: string): string | undefined {
  return IMAGE_MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()];
}

function messageImages(message: any): ChatImage[] {
  if (!message || !Array.isArray(message.content)) return [];
  const images: ChatImage[] = [];
  for (const block of message.content) {
    if (block?.type === "image" && typeof block.data === "string") {
      images.push({
        data: block.data,
        mimeType: typeof block.mimeType === "string" && block.mimeType ? block.mimeType : "image/png",
      });
    }
  }
  return images;
}

interface EditSnapshot {
  toolCallId: string;
  anchorId?: string;
  absPath: string;
  displayPath: string;

  before: string | null;
  after: string | null;
  valid: boolean;
  reverted: boolean;
  at: number;
}

interface FileReadResult {
  ok: boolean;
  exists: boolean;
  text: string | null;
}

export class ChatController {
  private readonly client = new PigRpcClient();
  private readonly disposeListeners: vscode.Disposable[] = [];
  private webview?: vscode.Webview;
  private webviewReady = false;
  private readyWaiters: Array<() => void> = [];
  private pendingForReady: HostMessage[] = [];
  private started?: Promise<void>;
  private disposing = false;
  private restarting = false;

  private cwd: string;
  private agentDir: string;

  private items: ChatItem[] = [];
  private state: UiState = {
    status: "idle",
    models: [],
    thinkingLevels: ["off", "low", "medium", "high"],
    commands: [],
    queue: { steering: [], followUp: [] },
    usage: { ...DEFAULT_USAGE },
    showThinking: true,
    autoScroll: true,
    autoContext: true,
  };

  private currentAssistant?: {
    itemId: string;
    item: AssistantItem;
    blocks: Map<number, { type: "text" | "thinking"; text: string; done?: boolean }>;
  };
  private toolItemIds = new Map<string, string>();
  private bashItemIds = new Map<string, string>();
  private requestItems = new Map<string, RequestItem>();
  private fileList?: string[];
  private fileIcons?: FileIconTheme;
  private extensionStatus = new Map<string, string>();
  private viewVisible = false;
  /** Last editor the user had focus in; the chat view takes focus away from it. */
  private trackedEditor?: vscode.TextEditor;
  /** Workspace-relative paths, most recently opened first, for the file picker. */
  private recentFiles: string[] = [];
  /** Signature of the automatic chip the webview is currently showing. */
  private autoContextSignature?: string;
  private autoSelectionTimer?: NodeJS.Timeout;

  private editSnapshots = new Map<string, EditSnapshot>();

  private activeAnchorId?: string;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
    private readonly statusBar: vscode.StatusBarItem
  ) {
    const folder = vscode.workspace.workspaceFolders?.[0];
    this.cwd = folder ? folder.uri.fsPath : os.homedir();
    const config = vscode.workspace.getConfiguration("pig");
    this.agentDir = resolveAgentDir(config.get<string>("agentDir", ""));
    this.state.cwd = this.cwd;
    this.state.showThinking = config.get<boolean>("showThinking", true);
    this.state.autoScroll = config.get<boolean>("autoScroll", true);

    this.client.on("event", (event: any) => this.handleEvent(event));
    this.client.on("stderr", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) this.output.appendLine(line);
      }
    });
    this.client.on("exit", (code: number | null) => {
      if (this.disposing || this.restarting) return;
      this.updateStatus("error", `pig process exited${code !== null ? ` (code ${code})` : ""}`);
      const tail = this.client.stderrTail();
      this.pushNote("error", `PiG process exited.${tail ? `\n\n\`\`\`\n${tail}\n\`\`\`` : ""}`);
      this.started = undefined;
    });
    this.client.on("protocolError", (message: string) => this.output.appendLine(message));
    this.client.on("error", (error: Error) => this.output.appendLine(`[pig] ${error.message}`));

    this.disposeListeners.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("workbench.iconTheme")) this.fileIcons = undefined;
        if (!event.affectsConfiguration("pig")) return;
        const updated = vscode.workspace.getConfiguration("pig");
        this.state.showThinking = updated.get<boolean>("showThinking", true);
        this.state.autoScroll = updated.get<boolean>("autoScroll", true);
        this.agentDir = resolveAgentDir(updated.get<string>("agentDir", ""));
        this.post({ t: "state.patch", patch: { showThinking: this.state.showThinking, autoScroll: this.state.autoScroll } });
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        const folderNow = vscode.workspace.workspaceFolders?.[0];
        if (folderNow) {
          this.cwd = folderNow.uri.fsPath;
          this.state.cwd = this.cwd;

          this.fileList = undefined;
          this.fileIcons = undefined;
          this.post({ t: "state.patch", patch: { cwd: this.cwd } });
        }
      }),
      // The @ mention picker caches the file list for fast fuzzy search.
      // Invalidate it when files appear, disappear, or move so freshly
      // created or deleted files are discoverable without a reload.
      vscode.workspace.onDidCreateFiles(() => {
        this.fileList = undefined;
      }),
      vscode.workspace.onDidDeleteFiles(() => {
        this.fileList = undefined;
      }),
      vscode.workspace.onDidRenameFiles(() => {
        this.fileList = undefined;
      }),
      // Track the editor the user was last in and the files they opened: the
      // chat view reports no `activeTextEditor` while it holds focus, and the
      // file picker puts recently opened files first.
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) {
          this.trackedEditor = editor;
          this.noteRecentFile(editor.document.uri);
        }
        this.postAutoContext();
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => {
        if (this.trackedEditor?.document.isClosed) this.trackedEditor = undefined;
        this.postAutoContext();
      }),
      // Dragging a selection fires continuously; wait until the mouse settles.
      vscode.window.onDidChangeTextEditorSelection(() => this.scheduleAutoContext()),
      vscode.window.tabGroups.onDidChangeTabs(() => this.postAutoContext())
    );

    this.trackedEditor = vscode.window.activeTextEditor;
    const visible = vscode.window.visibleTextEditors;
    for (let index = visible.length - 1; index >= 0; index -= 1) {
      if (visible[index] !== this.trackedEditor) this.noteRecentFile(visible[index].document.uri);
    }
    this.noteRecentFile(this.trackedEditor?.document.uri);
  }

  async dispose(): Promise<void> {
    this.disposing = true;
    if (this.autoSelectionTimer) clearTimeout(this.autoSelectionTimer);
    for (const listener of this.disposeListeners) listener.dispose();
    await this.client.stop();
    this.statusBar.dispose();
  }

  attach(webview: vscode.Webview): void {
    this.webview = webview;
    this.webviewReady = false;
    this.autoContextSignature = undefined;
    void this.ensureFileIconTheme()?.ensureLoaded();
    this.disposeListeners.push(
      webview.onDidReceiveMessage((message: WebviewMessage) => {
        void this.handleWebviewMessage(message).catch((error) => {
          this.output.appendLine(`[webview] ${message.t} failed: ${String(error)}`);
        });
      })
    );
  }

  detach(): void {
    this.webview = undefined;
    this.webviewReady = false;
    this.fileIcons = undefined;
    this.viewVisible = false;
    this.autoContextSignature = undefined;
  }

  setViewVisible(visible: boolean): void {
    this.viewVisible = visible;
    if (visible) this.postAutoContext(true);
  }

  get sessionFile(): string | undefined {
    return this.state.sessionFile;
  }

  private post(message: HostMessage): void {
    if (this.webviewReady && this.webview) {
      void this.webview.postMessage(message);
    }
  }

  private postWhenReady(message: HostMessage): void {
    if (this.webviewReady) this.post(message);
    else this.pendingForReady.push(message);
  }

  private contextMessage(context: ChatContext): HostMessage {
    const icons = this.ensureFileIconTheme();
    const icon = icons?.iconFor(context.path);
    const fonts = icons?.fontInfos();
    // A chip the user asked for; the automatic editor chip has its own slot
    // and is owned by the host.
    return {
      t: "context.add",
      context,
      icon,
      fonts: fonts?.length ? fonts : undefined,
    };
  }

  private onWebviewReady(): void {
    this.webviewReady = true;
    this.post({ t: "snapshot", state: this.snapshotState(), items: this.items });
    const fonts = this.ensureFileIconTheme()?.fontInfos();
    if (fonts?.length) this.post({ t: "fileIcons.fonts", fonts });
    for (const message of this.pendingForReady.splice(0)) {
      this.post(message);
    }
    // The webview never persists the automatic chip; replay what the editor
    // currently holds so a reload picks the context straight back up.
    this.postAutoContext(true);
    for (const resolve of this.readyWaiters.splice(0)) resolve();
    if (!this.started && !this.disposing) {
      void this.ensureStarted().catch((error) => this.reportStartError(error));
    }
  }

  private async waitForWebviewReady(timeoutMs = 2500): Promise<void> {
    if (this.webviewReady) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private snapshotState(): UiState {
    return { ...this.state, usage: { ...this.state.usage }, queue: { ...this.state.queue } };
  }

  private async reveal(): Promise<void> {
    await vscode.commands.executeCommand("pig.chatView.focus");
    await this.waitForWebviewReady();
  }

  async focus(): Promise<void> {
    await this.reveal();
    this.post({ t: "focusComposer" });
    void this.ensureStarted().catch((error) => this.reportStartError(error));
  }

  async addSelectionToChat(): Promise<void> {
    const editor = this.contextEditor();
    if (!editor || editor.selection.isEmpty) {
      void vscode.window.showInformationMessage("Select some text in the editor first.");
      return;
    }
    await this.reveal();
    const context = this.selectionContext(editor);
    if (context) this.postWhenReady(this.contextMessage(context));
    this.postWhenReady({ t: "focusComposer" });
  }

  async sendSelectionTask(task: "explain" | "fix"): Promise<void> {
    const editor = this.contextEditor();
    if (!editor || editor.selection.isEmpty) {
      void vscode.window.showInformationMessage("Select some text in the editor first.");
      return;
    }
    const context = this.selectionContext(editor);
    await this.reveal();
    if (!context) return;
    const prompt =
      task === "explain"
        ? "Explain this selected code: what it does, its key logic, and any potential pitfalls."
        : "Find and fix issues in this selected code while preserving its behavior. First describe what you plan to change.";
    await this.sendPrompt(prompt, [context]);
  }

  async pickModelQuickPick(): Promise<void> {
    await this.ensureStarted().catch((error) => this.reportStartError(error));
    if (!this.state.models.length) {
      void vscode.window.showInformationMessage("PiG has not returned any models yet.");
      return;
    }
    const items = this.state.models.map((model) => ({
      label: model.name || model.id,
      description: model.provider ? `${model.provider}/${model.id}` : model.id,
      detail: model.contextWindow ? `Context window ${Math.round(model.contextWindow / 1000)}k` : undefined,
      model,
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: "Select a PiG model",
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return;
    await this.applyModel(picked.model.provider, picked.model.id);
  }

  async abort(): Promise<void> {
    if (!this.client.running) return;
    try {
      await this.client.request("abort", {}, 15_000);
    } catch (error) {
      this.output.appendLine(`abort failed: ${String(error)}`);
    }
  }

  async openSettings(): Promise<void> {
    await vscode.commands.executeCommand(
      "workbench.action.openSettings",
      `@ext:${this.context.extension.id}`
    );
  }

  async restart(): Promise<void> {
    this.restarting = true;
    try {
      await this.client.stop();
    } finally {
      this.restarting = false;
    }
    this.started = undefined;
    this.toolItemIds.clear();
    this.bashItemIds.clear();
    this.requestItems.clear();
    this.editSnapshots.clear();
    this.activeAnchorId = undefined;
    this.extensionStatus.clear();
    this.currentAssistant = undefined;
    this.items = [];
    this.post({ t: "items.clear" });
    this.updateState({
      status: "idle",
      sessionId: undefined,
      sessionName: undefined,
      sessionFile: undefined,
      queue: { steering: [], followUp: [] },
      usage: { ...DEFAULT_USAGE },
      extensionStatus: undefined,
      error: undefined,
    });
    this.pushNote("info", "PiG process restarted.");
    void this.ensureStarted().catch((error) => this.reportStartError(error));
  }

  private ensureStarted(): Promise<void> {
    if (this.started) return this.started;
    this.started = this.startInternal().catch((error) => {
      this.started = undefined;
      throw error;
    });
    return this.started;
  }

  private async startInternal(): Promise<void> {
    if (this.disposing) return;
    const config = vscode.workspace.getConfiguration("pig");
    const executable = this.resolveExecutable(config.get<string>("executablePath", "pig"));
    const extraArgs = config.get<string[]>("extraArgs", []) || [];
    const model = config.get<string>("model", "").trim();
    const configuredAgentDir = config.get<string>("agentDir", "").trim();
    const thinking = config.get<string>("thinkingLevel", "").trim();

    this.agentDir = resolveAgentDir(configuredAgentDir);
    this.updateState({ status: "starting", error: undefined, cwd: this.cwd });

    const args: string[] = [...extraArgs];
    if (model) args.push("--model", model);
    if (configuredAgentDir) args.push("--agent-dir", configuredAgentDir);
    const trustFlag = await this.resolveTrustFlag();
    if (trustFlag) args.push(trustFlag);

    this.output.appendLine(
      `[start] ${executable} --mode rpc ${args.join(" ")}  (cwd: ${this.cwd})`
    );

    await this.client.start({
      executable,
      args,
      cwd: this.cwd,
      env: this.buildEnv(),
    });

    const settle = async (fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (error) {
        this.output.appendLine(`[startup] ${String(error)}`);
      }
    };

    await settle(() => this.refreshSessionMeta());
    await settle(() => this.refreshModels());
    await settle(() => this.refreshCommands());
    await settle(() => this.refreshThinkingLevels());

    if (thinking && this.client.running) {
      try {
        await this.client.request("set_thinking_level", { level: thinking });
        await this.refreshSessionMeta();
      } catch (error) {
        this.output.appendLine(`[startup] set_thinking_level failed: ${String(error)}`);
      }
    }

    if (!this.client.running) {
      throw new Error(this.client.stderrTail() || "Failed to start PiG process.");
    }

    this.updateStatus("idle");
  }

  private reportStartError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.output.appendLine(`[start error] ${message}`);
    this.updateState({ status: "error", error: message });
    this.pushNote(
      "error",
      `Could not start PiG: ${message}\n\nMake sure the \`pig\` executable is on PATH, or set \`pig.executablePath\`.`
    );
  }

  private resolveExecutable(configured: string): string {
    const value = configured.trim() || "pig";
    if (value !== "pig") return value;
    const candidates = [
      path.join(os.homedir(), "bin", "pig", "pig.exe"),
      path.join(os.homedir(), "bin", "pig", "pig"),
      path.join(os.homedir(), "bin", "pig"),
      path.join(os.homedir(), ".local", "bin", "pig"),
    ];
    for (const candidate of candidates) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
      }
    }
    return value;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    const separator = process.platform === "win32" ? ";" : ":";
    const additions = [
      path.join(os.homedir(), "bin", "pig"),
      path.join(os.homedir(), "bin"),
      path.join(os.homedir(), ".local", "bin"),
      "/usr/local/bin",
      "/opt/homebrew/bin",
    ];
    env.PATH = [process.env.PATH || "", ...additions].filter(Boolean).join(separator);
    return env;
  }

  private protectedInputs(): string[] {
    return [
      ".pig/settings.json",
      ".pig/mcp.json",
      ".pig/extensions",
      ".pig/skills",
      ".pig/prompts",
      ".pig/themes",
      ".pig/SYSTEM.md",
      ".pig/APPEND_SYSTEM.md",
      ".agents/skills",
    ];
  }

  private async resolveTrustFlag(): Promise<string | undefined> {
    const config = vscode.workspace.getConfiguration("pig");
    const mode = config.get<string>("projectTrust", "ask");
    if (mode === "always") return "--approve";
    if (mode === "never") return "--no-approve";
    if (!this.protectedInputs().some((rel) => fs.existsSync(path.join(this.cwd, rel)))) {
      return undefined;
    }
    if (this.hasSavedPigTrust(this.cwd)) return undefined;

    const key = `pig.trust:${this.cwd.toLowerCase()}`;
    const saved = this.context.workspaceState.get<boolean>(key);
    if (saved !== undefined) return saved ? "--approve" : "--no-approve";

    const choice = await vscode.window.showWarningMessage(
      `PiG: Workspace "${path.basename(this.cwd)}" contains .pig project configuration (which may include extension code, skills, and prompts). Load these project-level settings?`,
      { modal: true, detail: "RPC mode cannot show PiG's own trust prompt, so the question is asked here. Your choice will be remembered for this workspace." },
      "Trust and load",
      "Do not trust"
    );
    if (choice === undefined) return undefined;
    const trusted = choice === "Trust and load";
    await this.context.workspaceState.update(key, trusted);
    return trusted ? "--approve" : "--no-approve";
  }

  private hasSavedPigTrust(cwd: string): boolean {
    try {
      const file = path.join(this.agentDir, "trust.json");
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const target = path.resolve(cwd).toLowerCase();
      for (const [key, value] of Object.entries(raw)) {
        if (value !== true) continue;
        const resolved = path.resolve(key).toLowerCase();
        if (target === resolved || target.startsWith(resolved + path.sep)) return true;
      }
    } catch {
    }
    return false;
  }

  private noteRecentFile(uri: vscode.Uri | undefined): void {
    if (!uri || uri.scheme !== "file") return;
    const relative = vscode.workspace.asRelativePath(uri, false);
    const key = relative.toLowerCase();
    this.recentFiles = [relative, ...this.recentFiles.filter((path) => path.toLowerCase() !== key)].slice(
      0,
      12
    );
  }

  /**
   * The editor a context action should read from. VS Code hands back no
   * `activeTextEditor` while the chat view or the terminal holds focus, so fall
   * back to the last editor the user was in and then to the editor area's
   * active tab.
   */
  private contextEditor(): vscode.TextEditor | undefined {
    try {
      const active = vscode.window.activeTextEditor;
      if (active) {
        this.trackedEditor = active;
        return active;
      }
      const tracked = this.trackedEditor;
      if (tracked && !tracked.document.isClosed) {
        const live = this.visibleEditorFor(tracked.document.uri);
        if (live) return live;
      }
      this.trackedEditor = undefined;
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      const uri =
        input instanceof vscode.TabInputText
          ? input.uri
          : input instanceof vscode.TabInputTextDiff
            ? input.modified
            : undefined;
      if (!uri || uri.scheme !== "file") return undefined;
      return this.visibleEditorFor(uri);
    } catch {
      // An editor can be disposed between the event and this read (closing a
      // tab, reloading the workspace); the next action picks up the new state.
      return undefined;
    }
  }

  private visibleEditorFor(uri: vscode.Uri): vscode.TextEditor | undefined {
    const key = uri.toString();
    return vscode.window.visibleTextEditors.find(
      (editor) => editor.document.uri.toString() === key
    );
  }

  /**
   * The automatic chip mirrors the mouse selection only: no selection, no chip.
   * Attaching a whole file is always an explicit choice by the user.
   */
  private currentAutoContext(): ChatContext | undefined {
    try {
      const editor = this.contextEditor();
      if (!editor || editor.document.isClosed) return undefined;
      if (editor.document.uri.scheme !== "file") return undefined;
      return this.selectionContext(editor);
    } catch {
      // Editors can be disposed between the event and this read; the next
      // event picks up the new state.
      return undefined;
    }
  }

  /**
   * The whole file the user is focused on, offered as a chip that only enters
   * the prompt once the user confirms it. The selection chip keeps priority:
   * while text is selected the user is looking at an excerpt, not the file.
   */
  private currentFocusedFile(): ChatContext | undefined {
    try {
      const editor = this.contextEditor();
      if (!editor || editor.document.isClosed) return undefined;
      if (editor.document.uri.scheme !== "file") return undefined;
      if (!editor.selection.isEmpty) return undefined;
      return {
        kind: "file",
        path: vscode.workspace.asRelativePath(editor.document.uri, false),
        languageId: editor.document.languageId,
      };
    } catch {
      return undefined;
    }
  }

  private scheduleAutoContext(): void {
    if (this.autoSelectionTimer) clearTimeout(this.autoSelectionTimer);
    this.autoSelectionTimer = setTimeout(() => {
      this.autoSelectionTimer = undefined;
      this.postAutoContext();
    }, 200);
  }

  /**
   * Keep the single automatic chip in sync with the editor. The chip is owned
   * by the host and re-sent whenever the editor, the selection, or the set of
   * visible tabs changes; the webview only mirrors it.
   */
  private postAutoContext(force = false): void {
    if (!this.viewVisible || !this.webview) return;
    // Auto Mode off: the composer stops mirroring the editor, so the chip goes
    // away until the user turns it back on.
    const context = this.state.autoContext ? this.currentAutoContext() : undefined;
    // With no selection the focused file is offered instead, but only as a
    // suggestion the webview shows with an "add" action; it never rides along
    // until the user confirms it.
    const suggestion = this.state.autoContext && !context ? this.currentFocusedFile() : undefined;
    // The selection text is part of the signature so an edit inside the
    // selected range refreshes the chip instead of sending stale text.
    const signature = context
      ? `${contextKey(context)}\u0000${context.text ?? ""}`
      : suggestion
        ? `file\u0000${contextKey(suggestion)}`
        : "";
    if (!force && signature === (this.autoContextSignature ?? "")) return;
    this.autoContextSignature = signature || undefined;
    if (!this.webviewReady) return;
    const icons = context || suggestion ? this.ensureFileIconTheme() : undefined;
    const iconPath = context?.path ?? suggestion?.path;
    const icon = iconPath ? icons?.iconFor(iconPath) : undefined;
    // Omit empty fields: postMessage drops `undefined` object properties, so
    // this is exactly what the webview receives either way.
    this.post({
      t: "context.auto",
      ...(context ? { context } : {}),
      ...(suggestion ? { suggestion } : {}),
      ...(icon ? { icon } : {}),
      fonts: icons?.fontInfos(),
    });
  }

  private selectionContext(editor: vscode.TextEditor): ChatContext | undefined {
    const document = editor.document;
    const selection = editor.selection;
    const text = document.getText(selection);
    if (!text) return undefined;
    const relative = vscode.workspace.asRelativePath(document.uri, false);
    // A selection that stops at the start of a line does not include that
    // line; report the last line that actually has selected text.
    const endLine =
      selection.end.character === 0 && selection.end.line > selection.start.line
        ? selection.end.line
        : selection.end.line + 1;
    return {
      kind: "selection",
      path: relative,
      text,
      startLine: selection.start.line + 1,
      endLine,
      languageId: document.languageId,
    };
  }

  /**
   * The automatic editor chip the webview asked to include, refreshed from the
   * editor so a selection or edit made after the webview last heard from us is
   * what actually gets sent. The fresh selection replaces a manually pinned
   * chip for the same file instead of being dropped behind it.
   */
  private resolveAutoContext(autoContext: ChatContext | undefined): ChatContext | undefined {
    if (!autoContext) return undefined;
    const fresh = this.currentAutoContext();
    return fresh && fresh.path.toLowerCase() === autoContext.path.toLowerCase()
      ? fresh
      : autoContext;
  }

  private async handleWebviewMessage(message: WebviewMessage): Promise<void> {
    switch (message.t) {
      case "ready":
        this.onWebviewReady();
        return;
      case "send":
        // The automatic chip mirrors the selection, not the last message:
        // bring it back if the editor still has one.
        this.postAutoContext(true);
        await this.sendPrompt(
          message.text,
          message.contexts || [],
          message.images || [],
          message.autoContext
        );
        return;
      case "clearQueue":
        await this.clearQueue();
        return;
      case "takeBackQueue":
        await this.takeBackQueue();
        return;
      case "sendNow":
        this.postAutoContext(true);
        await this.sendNow(
          message.text,
          message.contexts || [],
          message.images || [],
          message.autoContext
        );
        return;
      case "stop":
        await this.abort();
        return;
      case "newSession":
        await this.newSession();
        return;
      case "resumeSession":
        await this.resumeSession(message.path);
        return;
      case "listSessions":
        await this.postSessions();
        return;
      case "openDiff":
        await this.openEditDiff(message.toolCallId);
        return;
      case "revertEdit":
        await this.revertEdit(message.toolCallId, true);
        return;
      case "restoreCheckpoint":
        await this.restoreCheckpoint(message.itemId);
        return;
      case "pickModel":
        await this.pickModelQuickPick();
        return;
      case "setModel":
        await this.applyModel(message.provider, message.id);
        return;
      case "setThinking":
        await this.applyThinking(message.level);
        return;
      case "setAutoContext":
        this.updateState({ autoContext: message.enabled });
        // The chip itself is owned here, so push the new state (or its removal)
        // instead of waiting for the next editor event.
        this.postAutoContext(true);
        return;
      case "setShowThinking":
        this.updateState({ showThinking: message.enabled });
        return;
      case "respond":
        this.answerRequest(message.id, message);
        return;
      case "openFile":
        await this.openFileInEditor(message.path, message.search);
        return;
      case "pickFiles":
        await this.pickFiles();
        return;
      case "attachFiles":
        await this.attachFiles(message.paths || [], message.files || [], message.fallbackText);
        return;
      case "searchFiles":
        await this.searchFiles(message.query);
        return;
      case "command":
        await this.runUiCommand(message.name, message.arg);
        return;
      case "openSettings":
        await this.openSettings();
        return;
      case "copy":
        await vscode.env.clipboard.writeText(message.text);
        return;
      case "openLink":
        if (/^https?:\/\//i.test(message.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(message.url));
        }
        return;
      case "compact":
        await this.compact();
        return;
      default:
        return;
    }
  }

  private async runUiCommand(name: string, arg?: string): Promise<void> {
    switch (name) {
      case "newChat":
        await this.newSession();
        return;
      case "history":
        await this.resumeSession();
        return;
      case "pickModel":
        await this.pickModelQuickPick();
        return;
      case "openSettings":
        await this.openSettings();
        return;
      case "restart":
        await this.restart();
        return;
      case "focusEditor":
        await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
        return;
      case "truncate":
        return;
      default:
        this.output.appendLine(`[ui] unknown command ${name} ${arg || ""}`);
    }
  }

  async sendPrompt(
    text: string,
    contexts: ChatContext[] = [],
    images: ChatImage[] = [],
    autoContext?: ChatContext
  ): Promise<void> {
    const original = text.trim();
    const attachedImages: ChatImage[] = [];
    let imageBudget = 9 * 1024 * 1024;
    for (const image of images.slice(0, 8)) {
      if (!image || typeof image.data !== "string" || !image.data) continue;
      if (image.data.length > imageBudget) continue;
      attachedImages.push(image);
      imageBudget -= image.data.length;
    }
    const droppedImages = images.length - attachedImages.length;
    // Only manual chips are "pinned" context: they can turn a slash command or
    // a shell escape into a model prompt. The automatic editor chip rides along
    // with real prompts but never changes what a command means.
    const automatic = this.resolveAutoContext(autoContext);
    // The selection wins over a pinned chip for the same file; the message
    // never carries both, so the model does not get the file twice.
    const pinned = automatic
      ? contexts.filter((context) => context.path.toLowerCase() !== automatic.path.toLowerCase())
      : contexts;
    const allContexts = automatic ? [automatic, ...pinned] : pinned;
    if (!original && allContexts.length === 0 && attachedImages.length === 0) return;

    try {
      await this.ensureStarted();
    } catch (error) {
      this.reportStartError(error);
      return;
    }

    if (pinned.length === 0 && attachedImages.length === 0 && original.startsWith("/")) {
      if (await this.handleBuiltinSlash(original)) return;
    }
    if (pinned.length === 0 && attachedImages.length === 0 && original.startsWith("!")) {
      await this.runBash(original);
      return;
    }

    const streaming = this.state.status === "streaming";
    const promptText = original || (attachedImages.length ? "Describe the attached image." : "");
    const message = await this.buildPromptMessage(promptText, allContexts);
    const userItem: UserItem = {
      kind: "user",
      id: nextId("user"),
      text: original || (attachedImages.length ? "(Image attached)" : "(Selected code attached)"),
      attachments: allContexts.map((context) =>
        context.kind === "selection"
          ? `${context.path}:${context.startLine ?? "?"}-${context.endLine ?? "?"}`
          : context.path
      ),
      images: attachedImages.length ? attachedImages : undefined,
      queued: streaming,
    };
    this.pushItem(userItem);
    if (droppedImages > 0) {
      this.pushNote(
        "warning",
        `${droppedImages} attached image${droppedImages === 1 ? " was" : "s were"} skipped because the prompt is too large.`
      );
    }
    if (streaming) this.updateStatus("streaming");
    else this.activeAnchorId = userItem.id;

    const payload: Record<string, any> = { message };
    if (attachedImages.length) {
      payload.images = attachedImages.map((image) => ({
        type: "image",
        data: image.data,
        mimeType: image.mimeType,
      }));
    }
    // One queue, like Claude Code: a message sent during a run is queued and
    // delivered at the next boundary PiG reaches (after the current tool batch,
    // or when the turn settles). Ctrl+Enter is the explicit "send now" escape.
    if (streaming) payload.streamingBehavior = "steer";

    try {
      const data = streaming
        ? await this.client.request("steer", payload, 120_000)
        : await this.client.request("prompt", payload, 120_000);
      if (data?.disposition === "handled") {
        this.pushNote("info", "This message was handled by a PiG extension command.");
      }
      if (data?.disposition === "queued") {
        userItem.queued = true;
        this.replaceItem(userItem);
      }
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      this.pushNote("error", `Failed to send: ${messageText}`);
      this.updateStatus(this.client.running ? "idle" : "error", messageText);
    }
  }

  private async clearQueue(): Promise<void> {
    if (!this.client.running) return;
    try {
      await this.client.request("clear_queue", {}, 15_000);
    } catch (error) {
      this.output.appendLine(`[clear_queue] ${String(error)}`);
    }
  }

  /**
   * Take the queued messages out of PiG and return their text. Clearing before
   * interrupting guarantees a queued message is never both recovered here and
   * auto-sent by PiG after the turn settles.
   */
  private async takeQueuedTexts(): Promise<string[]> {
    if (!this.client.running) return [];
    let data: any;
    try {
      data = await this.client.request("clear_queue", {}, 15_000);
    } catch (error) {
      this.output.appendLine(`[clear_queue] ${String(error)}`);
      return [];
    }
    const steering: unknown[] = Array.isArray(data?.steering) ? data.steering : [];
    const followUp: unknown[] = Array.isArray(data?.followUp) ? data.followUp : [];
    this.updateState({ queue: { steering: [], followUp: [] } });
    return [...steering, ...followUp].filter(
      (entry): entry is string => typeof entry === "string" && entry.trim().length > 0
    );
  }

  private unflagQueued(): void {
    for (const item of this.items) {
      if (item.kind === "user" && item.queued) {
        item.queued = false;
        this.post({ t: "item.update", item });
      }
    }
  }

  /**
   * Claude-Code-style "send now": the queued messages and the draft go out
   * immediately, which means interrupting the turn that is currently running.
   */
  async sendNow(
    text: string,
    contexts: ChatContext[] = [],
    images: ChatImage[] = [],
    autoContext?: ChatContext
  ): Promise<void> {
    if (this.state.status !== "streaming") {
      await this.sendPrompt(text, contexts, images, autoContext);
      return;
    }
    const queued = await this.takeQueuedTexts();
    await this.abort();
    this.currentAssistant = undefined;
    this.updateStatus("idle");
    this.unflagQueued();
    const combined = [...queued, text.trim()].filter(Boolean).join("\n\n");
    if (!combined && contexts.length === 0 && images.length === 0) return;
    if (queued.length) {
      this.pushNote(
        "info",
        `Interrupted the run and sent it together with ${queued.length} queued message${
          queued.length === 1 ? "" : "s"
        }.`
      );
    }
    await this.sendPrompt(combined, contexts, images, autoContext);
  }

  async takeBackQueue(): Promise<void> {
    const queued = await this.takeQueuedTexts();
    if (!queued.length) return;
    this.unflagQueued();
    this.post({ t: "insertText", text: queued.join("\n\n") });
  }

  private async handleBuiltinSlash(input: string): Promise<boolean> {
    const [name] = input.slice(1).split(/\s+/, 1);
    switch (name) {
      case "new":
      case "clear":
        await this.newSession();
        return true;
      case "compact":
        await this.compact();
        return true;
      case "resume":
      case "history":
        await this.resumeSession();
        return true;
      case "model":
        await this.pickModelQuickPick();
        return true;
      case "settings":
        await this.openSettings();
        return true;
      case "help":
        this.pushNote(
          "info",
          [
            "**Available PiG commands**",
            "",
            "- `/new` or `/clear` — start a new session",
            "- `/compact` — compact the context",
            "- `/resume` — resume a previous session",
            "- `/model` — switch models",
            "- `/settings` — open settings",
            "- `!command` — run a shell command in PiG (`!!` is not added to context)",
            "- `@file` — reference a workspace file",
            "",
            "Other `/commands` are sent to PiG as-is (for example extension commands /websearch, /skill:...).",
          ].join("\n")
        );
        return true;
      default:
        return false;
    }
  }

  private async buildPromptMessage(text: string, contexts: ChatContext[]): Promise<string> {
    const blocks: string[] = [];
    let budget = 400_000;

    const explicitPaths = new Set(contexts.map((context) => context.path.toLowerCase()));
    for (const mention of this.mentionedPaths(text)) {
      if (explicitPaths.has(mention.toLowerCase())) continue;
      if (budget <= 0) break;
      const absolute = path.isAbsolute(mention) ? mention : path.join(this.cwd, mention);
      try {
        const stat = await fsPromises.stat(absolute);
        if (!stat.isFile()) continue;
        let content = await fsPromises.readFile(absolute, "utf8");
        if (content.slice(0, 4096).includes("\u0000")) continue;
        if (content.length > 60_000) content = `${content.slice(0, 60_000)}\n...(truncated)`;
        if (content.length > budget) content = `${content.slice(0, Math.max(0, budget))}\n...(truncated)`;
        const block = `<file path="${mention}">\n${content}\n</file>`;
        blocks.push(block);
        budget -= block.length;
      } catch {
      }
    }
    for (const context of contexts.slice(0, 12)) {
      if (budget <= 0) break;
      if (context.kind === "selection" && context.text !== undefined) {
        const tag = `<selection path="${context.path}" lines="${context.startLine ?? "?"}-${
          context.endLine ?? "?"
        }">`;
        const lang = context.languageId || "";
        let content = context.text;
        if (content.length > 120_000) content = `${content.slice(0, 120_000)}\n...(truncated)`;
        if (content.length > budget) content = `${content.slice(0, Math.max(0, budget))}\n...(truncated)`;
        const block = `${tag}\n\`\`\`${lang}\n${content}\n\`\`\`\n</selection>`;
        blocks.push(block);
        budget -= block.length;
        continue;
      }
      if (context.kind === "file" && context.text !== undefined) {
        let content = context.text;
        if (content.length > 120_000) content = `${content.slice(0, 120_000)}\n...(truncated)`;
        if (content.length > budget) content = `${content.slice(0, Math.max(0, budget))}\n...(truncated)`;
        const block = `<file path="${context.path}">\n${content}\n</file>`;
        blocks.push(block);
        budget -= block.length;
        continue;
      }
      // Prefer the open editor buffer so unsaved edits are what the model sees,
      // then fall back to the file on disk for files that are not open.
      const buffered = context.kind === "file" ? this.bufferTextFor(context.path) : undefined;
      if (buffered !== undefined) {
        let content = buffered;
        if (content.length > 120_000) content = `${content.slice(0, 120_000)}\n...(truncated)`;
        if (content.length > budget) content = `${content.slice(0, Math.max(0, budget))}\n...(truncated)`;
        const block = `<file path="${context.path}">\n${content}\n</file>`;
        blocks.push(block);
        budget -= block.length;
        continue;
      }
      const absolute = path.isAbsolute(context.path)
        ? context.path
        : path.join(this.cwd, context.path);
      try {
        const stat = await fsPromises.stat(absolute);
        if (!stat.isFile()) continue;
        let content = await fsPromises.readFile(absolute, "utf8");
        if (content.slice(0, 4096).includes("\u0000")) {
          blocks.push(`<file path="${context.path}">(binary file, skipped)</file>`);
          continue;
        }
        if (content.length > 120_000) content = `${content.slice(0, 120_000)}\n...(truncated)`;
        if (content.length > budget) content = `${content.slice(0, Math.max(0, budget))}\n...(truncated)`;
        const block = `<file path="${context.path}">\n${content}\n</file>`;
        blocks.push(block);
        budget -= block.length;
      } catch (error) {
        blocks.push(`<file path="${context.path}">(could not read: ${String(error)})</file>`);
      }
    }
    if (!blocks.length) return text;
    return `${blocks.join("\n\n")}\n\n${text}`;
  }

  /** The live editor buffer for a workspace path, so unsaved edits are included. */
  private bufferTextFor(relativePath: string): string | undefined {
    const absolute = path.isAbsolute(relativePath)
      ? relativePath
      : path.join(this.cwd, relativePath);
    let target: string;
    try {
      target = vscode.Uri.file(absolute).toString();
    } catch {
      return undefined;
    }
    const document = vscode.workspace.textDocuments.find(
      (candidate) => candidate.uri.toString() === target
    );
    return document ? document.getText() : undefined;
  }

  private mentionedPaths(text: string): string[] {
    const found = new Set<string>();
    const pattern = /(^|[\s(])@([^\s@`"'<>]+)/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const candidate = match[2].replace(/[),.;:!?]+$/, "");
      if (!candidate || candidate.includes("://") || candidate.length > 400) continue;
      found.add(candidate);
    }
    return [...found];
  }

  private async runBash(input: string): Promise<void> {
    const excludeFromContext = input.startsWith("!!");
    const command = input.slice(excludeFromContext ? 2 : 1).trim();
    if (!command) return;

    try {
      await this.ensureStarted();
    } catch (error) {
      this.reportStartError(error);
      return;
    }

    this.pushItem({
      kind: "user",
      id: nextId("user"),
      text: `!${command}`,
    });

    const item: ToolItem = {
      kind: "tool",
      id: nextId("tool"),
      toolCallId: "",
      name: "bash",
      args: { command },
      status: "running",
      output: "",
      streaming: true,
    };
    this.pushItem(item);

    const runWasActive = this.state.status === "streaming";
    const { id, promise } = this.client.begin("bash", { command, excludeFromContext }, 0);
    item.toolCallId = id;
    this.bashItemIds.set(id, item.id);
    this.updateStatus("streaming");

    try {
      const data = await promise;
      const finalItem = this.findToolItem(item.id);
      if (finalItem) {
        if (typeof data?.output === "string" && data.output) finalItem.output = data.output;
        finalItem.status = data?.cancelled ? "error" : (data?.exitCode ?? 0) === 0 ? "ok" : "error";
        finalItem.isError = finalItem.status === "error";
        finalItem.streaming = false;
        this.replaceItem(finalItem);
      }
    } catch (error) {
      const finalItem = this.findToolItem(item.id);
      if (finalItem) {
        finalItem.status = "error";
        finalItem.isError = true;
        finalItem.streaming = false;
        finalItem.output = `${finalItem.output || ""}\n${String(error)}`.trim();
        this.replaceItem(finalItem);
      }
    }
    this.bashItemIds.delete(id);
    if (!runWasActive) this.updateStatus("idle");
  }

  async newSession(): Promise<void> {
    try {
      await this.ensureStarted();
    } catch (error) {
      this.reportStartError(error);
      return;
    }
    try {
      await this.client.request("new_session", {}, 120_000);
    } catch (error) {
      this.pushNote("error", `Failed to create a new session: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.resetConversation();
    await Promise.allSettled([this.refreshSessionMeta(), this.refreshCommands(), this.refreshThinkingLevels()]);
    void this.refreshStats();
    void this.postSessions();
  }

  private async postSessions(): Promise<void> {
    const sessions = await listSessions(this.agentDir, this.cwd, 40);
    const current = this.state.sessionFile;
    const currentKey = current ? path.resolve(current).toLowerCase() : undefined;
    const infos: SessionInfo[] = sessions.map((session) => ({
      path: session.path,
      id: session.id,
      name: session.name,
      preview: session.firstUserMessage,
      cwd: session.cwd,
      mtime: session.mtime,
      relative: relativeTime(session.mtime),
      current: currentKey !== undefined && path.resolve(session.path).toLowerCase() === currentKey,
    }));
    this.postWhenReady({ t: "sessions", sessions: infos, current });
  }

  async resumeSession(sessionPath?: string): Promise<void> {
    try {
      await this.ensureStarted();
    } catch (error) {
      this.reportStartError(error);
      return;
    }

    let target = sessionPath;
    if (!target) {
      const sessions = await listSessions(this.agentDir, this.cwd);
      if (!sessions.length) {
        void vscode.window.showInformationMessage("No PiG sessions found for this project yet.");
        return;
      }
      const picks = sessions.map((session) => {
        const label = session.name || session.firstUserMessage || path.basename(session.path, ".jsonl");
        return {
          label: label.slice(0, 90),
          description: relativeTime(session.mtime),
          detail: session.path,
          session,
        };
      });
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: "Select a PiG session to resume",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!picked) return;
      target = picked.detail;
    }

    try {
      await this.client.request("switch_session", { sessionPath: target }, 0);
    } catch (error) {
      this.pushNote("error", `Failed to resume session: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.resetConversation(false);
    await this.reloadMessages();
    await Promise.allSettled([this.refreshSessionMeta(), this.refreshCommands()]);
    void this.refreshStats();
    void this.postSessions();
    this.updateStatus("idle");
  }

  private resetConversation(clearTodos = true): void {
    this.items = [];
    this.toolItemIds.clear();
    this.bashItemIds.clear();
    this.requestItems.clear();
    this.editSnapshots.clear();
    this.activeAnchorId = undefined;
    this.currentAssistant = undefined;
    this.extensionStatus.clear();
    this.post({ t: "items.clear" });
    this.updateState({
      status: "idle",
      sessionName: undefined,
      sessionFile: undefined,
      sessionId: undefined,
      queue: { steering: [], followUp: [] },
      usage: { ...DEFAULT_USAGE },
      extensionStatus: undefined,
      error: undefined,
    });
    if (!clearTodos) this.post({ t: "scrollToBottom" });
  }

  async compact(): Promise<void> {
    try {
      await this.ensureStarted();
    } catch (error) {
      this.reportStartError(error);
      return;
    }
    const noteId = nextId("note");
    this.pushItem({ kind: "note", id: noteId, level: "info", text: "Compacting context..." });
    try {
      const data = await this.client.request("compact", {}, 0);
      this.replaceItem({
        kind: "note",
        id: noteId,
        level: "summary",
        text: `Context compacted. Before: ~${data?.tokensBefore ?? "?"} tokens; after: ~${
          data?.estimatedTokensAfter ?? "?"
        } tokens.${data?.summary ? `\n\n${data.summary}` : ""}`,
      });
      void this.refreshStats();
    } catch (error) {
      this.replaceItem({
        kind: "note",
        id: noteId,
        level: "error",
        text: `Compaction failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  private async reloadMessages(): Promise<void> {
    let messages: any[] = [];
    try {
      const data = await this.client.request("get_messages", {}, 60_000);
      messages = Array.isArray(data) ? data : data?.messages || [];
    } catch (error) {
      this.pushNote("error", `Failed to read session messages: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const rebuilt = this.rebuildFromMessages(messages);
    this.items = rebuilt.items;
    this.toolItemIds = rebuilt.toolItemIds;
    this.post({ t: "snapshot", state: this.snapshotState(), items: this.items });
  }

  private rebuildFromMessages(messages: any[]): { items: ChatItem[]; toolItemIds: Map<string, string> } {
    const items: ChatItem[] = [];
    const toolItemIds = new Map<string, string>();
    const results = new Map<string, any>();
    for (const message of messages) {
      if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
        results.set(message.toolCallId, message);
      }
    }

    const addTool = (toolCallId: string, name: string, args: any) => {
      const result = results.get(toolCallId);
      const id = nextId("tool");
      toolItemIds.set(toolCallId, id);
      items.push({
        kind: "tool",
        id,
        toolCallId,
        name,
        args: args && typeof args === "object" ? args : {},
        status: result ? (result.isError ? "error" : "ok") : "ok",
        output: result ? toolResultText(result) : undefined,
        isError: result?.isError === true,
        durationMs: result?.durationMs,
      });
    };

    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      switch (message.role) {
        case "user": {
          const text = messageText(message);
          const images = messageImages(message);
          if (text.trim() || images.length) {
            items.push({
              kind: "user",
              id: nextId("user"),
              text: text.trim() ? text : "(Image attached)",
              images: images.length ? images : undefined,
            });
          }
          break;
        }
        case "assistant": {
          const blocks = (message.content || [])
            .filter((block: any) => block && (block.type === "text" || block.type === "thinking"))
            .map((block: any) => ({
              type: block.type === "thinking" ? "thinking" : "text",
              text: block.type === "thinking" ? block.thinking || "" : block.text || "",
            }))
            .filter((block: any) => block.text);
          if (blocks.length) {
            items.push({
              kind: "assistant",
              id: nextId("assistant"),
              blocks,
              stopReason: message.stopReason,
              error:
                message.stopReason === "error"
                  ? message.errorMessage || "Model request failed"
                  : undefined,
            });
          }
          for (const block of message.content || []) {
            if (block?.type === "toolCall") {
              addTool(block.id, block.name, block.arguments);
            }
          }
          break;
        }
        case "toolResult": {
          if (!toolItemIds.has(message.toolCallId)) {
            addTool(message.toolCallId, message.toolName || "tool", {});
          }
          break;
        }
        case "bashExecution": {
          if (!message.excludeFromContext) {
            items.push({
              kind: "tool",
              id: nextId("tool"),
              toolCallId: nextId("bash"),
              name: "bash",
              args: { command: message.command },
              status: message.exitCode === 0 ? "ok" : "error",
              output: message.output,
              isError: message.exitCode !== 0,
            });
          }
          break;
        }
        case "compactionSummary": {
          items.push({
            kind: "note",
            id: nextId("note"),
            level: "summary",
            text: `Context compacted (~${message.tokensBefore ?? "?"} tokens before).`,
          });
          break;
        }
        case "branchSummary": {
          if (message.summary) {
            items.push({
              kind: "note",
              id: nextId("note"),
              level: "summary",
              text: message.summary,
            });
          }
          break;
        }
        case "custom": {
          if (message.display) {
            const text = messageText(message);
            if (text.trim()) {
              items.push({ kind: "note", id: nextId("note"), level: "info", text });
            }
          }
          break;
        }
        default:
          break;
      }
    }
    return { items, toolItemIds };
  }

  private async refreshSessionMeta(): Promise<void> {
    const data = await this.client.request("get_state", {}, 30_000);
    const model = normalizeModel(data?.model);
    this.updateState({
      sessionId: data?.sessionId,
      sessionName: data?.sessionName,
      sessionFile: data?.sessionFile,
      model: model ? { provider: model.provider, id: model.id } : this.state.model,
      thinkingLevel: data?.thinkingLevel,
      queue: {
        steering: data?.steeringQueue || this.state.queue.steering,
        followUp: data?.followUpQueue || this.state.queue.followUp,
      },
    });
    if (model) {
      const known = this.state.models.some(
        (item) => item.id === model.id && item.provider === model.provider
      );
      if (!known) {
        this.updateState({ models: [...this.state.models, model] });
      }
    }
  }

  private async refreshModels(): Promise<void> {
    const data = await this.client.request("get_available_models", {}, 30_000);
    const list = (Array.isArray(data) ? data : data?.models || [])
      .map((raw: any) => normalizeModel(raw))
      .filter(Boolean) as ModelInfo[];

    const seen = new Set<string>();
    const models = list.filter((model) => {
      const key = `${model.provider}/${model.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    this.updateState({ models });
  }

  private async refreshCommands(): Promise<void> {
    const data = await this.client.request("get_commands", {}, 30_000);
    const commands: SlashCommand[] = (data?.commands || [])
      .filter((command: any) => command && typeof command.name === "string")
      .map((command: any) => ({
        name: command.name,
        description: command.description,
        source: command.source,
      }));
    this.updateState({ commands });
  }

  private async refreshThinkingLevels(): Promise<void> {
    try {
      const data = await this.client.request("get_available_thinking_levels", {}, 15_000);
      const levels = data?.levels || data?.availableLevels || data?.available || [];
      if (Array.isArray(levels) && levels.length) {
        this.updateState({ thinkingLevels: levels.map((level: any) => String(level)) });
      }
    } catch {
    }
  }

  private async refreshStats(): Promise<void> {
    if (!this.client.running) return;
    try {
      const data = await this.client.request("get_session_stats", {}, 30_000);
      const tokens = data?.tokens || {};
      const context = data?.contextUsage || {};
      this.updateState({
        usage: {
          input: tokens.input || 0,
          output: tokens.output || 0,
          cacheRead: tokens.cacheRead || 0,
          cacheWrite: tokens.cacheWrite || 0,
          total: tokens.total || 0,
          cost: typeof data?.cost === "number" ? data.cost : 0,
          contextTokens: context.tokens,
          contextWindow: context.contextWindow,
          contextPercent: typeof context.percent === "number" ? context.percent : undefined,
        },
      });
    } catch {
    }
  }

  private async applyModel(provider: string, id: string): Promise<void> {
    try {
      await this.ensureStarted();
      await this.client.request("set_model", { provider, modelId: id }, 60_000);
      this.updateState({ model: { provider, id } });
      await this.refreshThinkingLevels();
      await this.refreshSessionMeta();
    } catch (error) {
      this.pushNote("error", `Failed to switch model: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async applyThinking(level: string): Promise<void> {
    try {
      await this.ensureStarted();
      await this.client.request("set_thinking_level", { level }, 30_000);
      this.updateState({ thinkingLevel: level });
    } catch (error) {
      this.pushNote("error", `Failed to set thinking level: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private handleEvent(event: any): void {
    if (!event || typeof event.type !== "string") return;
    if (this.output) {

      if (event.type === "error" || event.type === "extension_error") {
        this.output.appendLine(`[event] ${JSON.stringify(event).slice(0, 2000)}`);
      }
    }
    switch (event.type) {
      case "agent_start":
        this.updateStatus("streaming");
        this.clearFirstQueuedUser();
        return;
      case "agent_end":
        if (event.willRetry) this.pushNote("warning", "Run ended; PiG will retry automatically.");
        return;
      case "agent_settled":
        this.currentAssistant = undefined;
        this.updateStatus("idle");
        void this.refreshStats();
        return;
      case "turn_start":
        return;
      case "message_start":
        if (event.message?.role === "assistant") this.beginAssistant();
        return;
      case "message_update":
        this.handleAssistantUpdate(event);
        return;
      case "message_end":
        this.handleMessageEnd(event.message);
        return;
      case "tool_execution_start":
        this.addOrUpdateTool(event.toolCallId, event.toolName, event.args || {}, "running");
        this.captureBeforeEdit(event.toolCallId, event.toolName, event.args || {});
        return;
      case "tool_execution_update": {
        const text = toolResultText(event.partialResult);
        this.updateTool(event.toolCallId, { output: text, streaming: true });
        return;
      }
      case "tool_execution_end": {
        const result = event.result;
        const output = toolResultText(result);
        const error = event.isError === true || result?.isError === true;
        this.updateTool(event.toolCallId, {
          status: error ? "error" : "ok",
          isError: error,
          output,
          durationMs: event.durationMs,
          details: result?.details,
          streaming: false,
        });
        this.finishEditSnapshot(event.toolCallId);
        return;
      }
      case "bash_execution_update": {
        const itemId = this.bashItemIds.get(event.id);
        if (itemId) {
          const item = this.findToolItem(itemId);
          if (item) {
            item.output = `${item.output || ""}${event.delta || ""}`;
            this.replaceItem(item);
          }
        }
        return;
      }
      case "queue_update":
        this.updateState({ queue: { steering: event.steering || [], followUp: event.followUp || [] } });
        return;
      case "thinking_level_changed":
        this.updateState({ thinkingLevel: event.level });
        return;
      case "session_info_changed":
        this.updateState({ sessionName: event.name });
        return;
      case "compaction_start":
        this.pushItem({ kind: "note", id: nextId("note"), level: "info", text: "Compacting context..." });
        return;
      case "compaction_end":
        this.pushNote(
          event.error ? "error" : "summary",
          event.error ? `Compaction failed: ${event.error}` : "Context compacted automatically."
        );
        void this.refreshStats();
        return;
      case "auto_retry_start":
        this.pushNote(
          "warning",
          `Request failed, retrying (${event.attempt ?? "?"}/${event.maxAttempts ?? "?"})...`
        );
        return;
      case "auto_retry_end":
        if (event.success === false) this.pushNote("error", "Automatic retry failed.");
        return;
      case "extension_error":
        this.pushNote("error", `PiG extension error: ${event.error || event.message || "Unknown error"}`);
        return;
      case "extension_ui_request":
        this.handleUiRequest(event);
        return;
      case "error":
        this.pushNote("error", `PiG error: ${event.error || event.message || JSON.stringify(event)}`);
        this.updateStatus("idle");
        return;
      default:
        return;
    }
  }

  private beginAssistant(): void {
    const item: AssistantItem = {
      kind: "assistant",
      id: nextId("assistant"),
      blocks: [],
      streaming: true,
    };
    this.currentAssistant = { itemId: item.id, item, blocks: new Map() };
    this.pushItem(item);
  }

  private syncAssistantItem(): void {
    const current = this.currentAssistant;
    if (!current) return;
    current.item.blocks = [...current.blocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, block]) => ({ type: block.type, text: block.text, streaming: !block.done }));
  }

  private handleAssistantUpdate(event: any): void {
    const current = this.currentAssistant;
    if (!current) return;
    const update = event.assistantMessageEvent;
    if (!update || typeof update.type !== "string") return;
    const index = typeof update.contentIndex === "number" ? update.contentIndex : 0;
    const isText = update.type.startsWith("text_");
    const isThinking = update.type.startsWith("thinking_");
    if (!isText && !isThinking) return;
    const type: "text" | "thinking" = isText ? "text" : "thinking";

    if (update.type.endsWith("_start")) {
      current.blocks.set(index, { type, text: "" });
      this.syncAssistantItem();
      this.post({
        t: "assistant.delta",
        id: current.itemId,
        blockIndex: index,
        blockType: type,
        delta: "",
        start: true,
      });
      return;
    }
    if (update.type.endsWith("_delta")) {
      let block = current.blocks.get(index);
      if (!block) {
        block = { type, text: "" };
        current.blocks.set(index, block);
        this.post({
          t: "assistant.delta",
          id: current.itemId,
          blockIndex: index,
          blockType: type,
          delta: "",
          start: true,
        });
      }
      const delta = typeof update.delta === "string" ? update.delta : "";
      block.text += delta;
      this.syncAssistantItem();
      this.post({
        t: "assistant.delta",
        id: current.itemId,
        blockIndex: index,
        blockType: type,
        delta,
      });
      return;
    }
    if (update.type.endsWith("_end")) {
      const block = current.blocks.get(index);
      if (block) {
        if (typeof update.content === "string") block.text = update.content;
        block.done = true;
      }
      this.syncAssistantItem();
      this.post({
        t: "assistant.delta",
        id: current.itemId,
        blockIndex: index,
        blockType: type,
        delta: "",
        end: true,
      });
    }
  }

  private handleMessageEnd(message: any): void {
    if (!message || typeof message !== "object") return;
    if (message.role === "assistant") {
      const blocks = (message.content || [])
        .filter((block: any) => block && (block.type === "text" || block.type === "thinking"))
        .map((block: any) => ({
          type: block.type === "thinking" ? ("thinking" as const) : ("text" as const),
          text: block.type === "thinking" ? block.thinking || "" : block.text || "",
          streaming: false,
        }))
        .filter((block: any) => block.text);

      const current = this.currentAssistant;
      let itemId = current?.itemId;
      if (!itemId || !this.items.some((item) => item.id === itemId)) {
        const created = {
          kind: "assistant" as const,
          id: nextId("assistant"),
          blocks: [],
          streaming: true,
        };
        this.pushItem(created);
        itemId = created.id;
      }
      const item = this.items.find((candidate) => candidate.id === itemId);
      if (item && item.kind === "assistant") {
        item.blocks = blocks;
        item.streaming = false;
        item.stopReason = message.stopReason;
        if (message.stopReason === "error") {
          item.error = message.errorMessage || "Model request failed";
        } else if (message.stopReason === "aborted") {
          item.error = message.errorMessage || "Stopped";
        }
        this.replaceItem(item);
      }
      for (const block of message.content || []) {
        if (block?.type === "toolCall") {
          this.addOrUpdateTool(block.id, block.name, block.arguments || {}, "pending");

          this.captureBeforeEdit(block.id, block.name, block.arguments || {});
        }
      }
      this.currentAssistant = undefined;

      if (message.usage) {
        const usage = message.usage;
        this.updateState({
          usage: {
            ...this.state.usage,
            input: this.state.usage.input + (usage.input || 0),
            output: this.state.usage.output + (usage.output || 0),
            cacheRead: this.state.usage.cacheRead + (usage.cacheRead || 0),
            cacheWrite: this.state.usage.cacheWrite + (usage.cacheWrite || 0),
            total: this.state.usage.total + (usage.totalTokens || 0),
            cost: this.state.usage.cost + (usage.cost?.total || 0),
          },
        });
      }
      return;
    }
    if (message.role === "custom" && message.display) {
      const text = messageText(message);
      if (text.trim()) this.pushNote("info", text);
    }
  }

  private addOrUpdateTool(
    toolCallId: string,
    name: string,
    args: Record<string, any>,
    status: ToolItem["status"]
  ): void {
    if (!toolCallId) toolCallId = nextId("call");
    const existingId = this.toolItemIds.get(toolCallId);
    if (existingId) {
      const item = this.findToolItem(existingId);
      if (item) {
        item.name = name || item.name;
        item.args = args || item.args;
        if (status !== "pending" || item.status === "pending") item.status = status;
        this.replaceItem(item);
      }
      return;
    }
    const item: ToolItem = {
      kind: "tool",
      id: nextId("tool"),
      toolCallId,
      name: name || "tool",
      args: args && typeof args === "object" ? args : {},
      status,
    };
    this.toolItemIds.set(toolCallId, item.id);
    this.pushItem(item);
  }

  private updateTool(toolCallId: string, patch: Partial<ToolItem>): void {
    const itemId = this.toolItemIds.get(toolCallId);
    if (!itemId) {
      if (!toolCallId) return;
      this.addOrUpdateTool(toolCallId, "tool", {}, patch.status || "running");
    }
    const id = this.toolItemIds.get(toolCallId);
    const item = id ? this.findToolItem(id) : undefined;
    if (!item) return;
    Object.assign(item, patch);
    this.replaceItem(item);
  }

  private findToolItem(id: string): ToolItem | undefined {
    return this.items.find((item) => item.id === id && item.kind === "tool") as
      | ToolItem
      | undefined;
  }

  private readTextFileSync(filePath: string): FileReadResult {
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
        return { ok: false, exists: true, text: null };
      }
      const buffer = fs.readFileSync(filePath);
      if (buffer.includes(0)) return { ok: false, exists: true, text: null };
      return { ok: true, exists: true, text: buffer.toString("utf8") };
    } catch (error: any) {
      if (error?.code === "ENOENT") return { ok: true, exists: false, text: null };
      return { ok: false, exists: false, text: null };
    }
  }

  private captureBeforeEdit(
    toolCallId: string,
    toolName: string,
    args: Record<string, any>
  ): void {
    if (toolName !== "edit" && toolName !== "write") return;
    if (!toolCallId || this.editSnapshots.has(toolCallId)) return;
    const raw = typeof args?.path === "string" ? args.path : "";
    if (!raw) return;
    const absPath = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(this.cwd, raw);
    const read = this.readTextFileSync(absPath);
    if (!read.ok) return;
    if (toolName === "edit" && Array.isArray(args.edits)) {
      const oldTexts = args.edits
        .map((edit: any) => (typeof edit?.oldText === "string" ? edit.oldText : ""))
        .filter(Boolean);
      if (oldTexts.length && read.text !== null && !oldTexts.every((text: string) => read.text!.includes(text))) {

        return;
      }
    }
    this.editSnapshots.set(toolCallId, {
      toolCallId,
      anchorId: this.activeAnchorId,
      absPath,
      displayPath: this.displayPathFor(absPath),
      before: read.exists ? read.text : null,
      after: null,
      valid: false,
      reverted: false,
      at: Date.now(),
    });
  }

  private finishEditSnapshot(toolCallId: string): void {
    const snapshot = this.editSnapshots.get(toolCallId);
    if (!snapshot || snapshot.valid) return;
    const read = this.readTextFileSync(snapshot.absPath);
    if (!read.ok) {
      this.editSnapshots.delete(toolCallId);
      return;
    }
    snapshot.after = read.exists ? read.text : null;
    snapshot.valid = snapshot.before !== snapshot.after;
    if (!snapshot.valid) {
      this.editSnapshots.delete(toolCallId);
      return;
    }
    this.updateTool(toolCallId, { diffAvailable: true, revertAvailable: true });
    if (snapshot.anchorId) this.markAnchorRestorable(snapshot.anchorId);
  }

  private displayPathFor(absPath: string): string {
    try {
      const relative = vscode.workspace.asRelativePath(vscode.Uri.file(absPath), false);
      return relative && relative !== absPath ? relative : path.basename(absPath);
    } catch {
      return path.basename(absPath);
    }
  }

  private markAnchorRestorable(anchorId: string): void {
    const anchor = this.items.find(
      (item) => item.id === anchorId && item.kind === "user"
    ) as UserItem | undefined;
    if (!anchor) return;
    const canRestore = [...this.editSnapshots.values()].some(
      (snapshot) => snapshot.anchorId === anchorId && snapshot.valid && !snapshot.reverted
    );
    if (anchor.canRestore !== canRestore) {
      anchor.canRestore = canRestore;
      this.replaceItem(anchor);
    }
  }

  private refreshAnchorRestorability(): void {
    for (const item of this.items) {
      if (item.kind === "user") this.markAnchorRestorable(item.id);
    }
  }

  private async openEditDiff(toolCallId: string): Promise<void> {
    const snapshot = this.editSnapshots.get(toolCallId);
    if (!snapshot || !snapshot.valid) {
      void vscode.window.showInformationMessage("The original contents of this edit are no longer available.");
      return;
    }
    try {
      const dir = vscode.Uri.joinPath(this.context.globalStorageUri, "diffs");
      await vscode.workspace.fs.createDirectory(dir);
      const extension = path.extname(snapshot.absPath) || ".txt";
      const stem = toolCallId.replace(/[^a-zA-Z0-9_-]/g, "_");
      const beforeUri = vscode.Uri.joinPath(dir, `${stem}-before${extension}`);
      const afterUri = vscode.Uri.joinPath(dir, `${stem}-after${extension}`);
      await vscode.workspace.fs.writeFile(beforeUri, Buffer.from(snapshot.before ?? "", "utf8"));
      await vscode.workspace.fs.writeFile(afterUri, Buffer.from(snapshot.after ?? "", "utf8"));
      await vscode.commands.executeCommand(
        "vscode.diff",
        beforeUri,
        afterUri,
        `${snapshot.displayPath} (PiG edit)`
      );
    } catch (error) {
      this.pushNote(
        "error",
        `Could not open the diff: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async revertEdit(toolCallId: string, ask: boolean): Promise<boolean> {
    const snapshot = this.editSnapshots.get(toolCallId);
    if (!snapshot || !snapshot.valid) return false;
    if (snapshot.reverted) return true;

    const current = this.readTextFileSync(snapshot.absPath);
    if (!current.ok) {
      if (ask) this.pushNote("error", `Cannot read ${snapshot.displayPath} to revert it.`);
      return false;
    }
    const currentText = current.exists ? current.text : null;
    if (currentText !== snapshot.after) {
      if (!ask) {
        this.output.appendLine(`[revert] skipped ${snapshot.displayPath}: changed after the edit`);
        return false;
      }
      const pick = await vscode.window.showWarningMessage(
        `${snapshot.displayPath} changed after this edit. Revert it anyway?`,
        { modal: true },
        "Revert"
      );
      if (pick !== "Revert") return false;
    }

    try {
      if (snapshot.before === null) {
        await fsPromises.rm(snapshot.absPath, { force: true });
      } else {
        await fsPromises.writeFile(snapshot.absPath, snapshot.before, "utf8");
      }
    } catch (error) {
      if (ask) {
        this.pushNote(
          "error",
          `Could not revert ${snapshot.displayPath}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      return false;
    }

    snapshot.reverted = true;
    this.updateTool(toolCallId, { reverted: true, revertAvailable: false });
    if (snapshot.anchorId) this.markAnchorRestorable(snapshot.anchorId);
    if (ask) {
      this.pushNote("success", `Restored ${snapshot.displayPath} to its state before this edit.`);
    }
    return true;
  }

  private async restoreCheckpoint(itemId: string): Promise<void> {
    const anchorIndexes = new Map<string, number>();
    this.items.forEach((item, index) => {
      if (item.kind === "user") anchorIndexes.set(item.id, index);
    });
    const startIndex = this.items.findIndex((item) => item.id === itemId);
    if (startIndex < 0) return;

    const snapshots = [...this.editSnapshots.values()]
      .filter(
        (snapshot) =>
          snapshot.valid &&
          !snapshot.reverted &&
          snapshot.anchorId !== undefined &&
          (anchorIndexes.get(snapshot.anchorId) ?? -1) >= startIndex
      )
      .sort((a, b) => b.at - a.at);
    if (!snapshots.length) {
      void vscode.window.showInformationMessage("No file edits can be restored from this message.");
      return;
    }

    const files = [...new Set(snapshots.map((snapshot) => snapshot.displayPath))];
    const pick = await vscode.window.showWarningMessage(
      `Restore ${files.length} file${files.length === 1 ? "" : "s"} to their state before this message?`,
      { modal: true, detail: files.slice(0, 12).join("\n") + (files.length > 12 ? "\n…" : "") },
      "Restore"
    );
    if (pick !== "Restore") return;

    let restored = 0;
    let skipped = 0;
    for (const snapshot of snapshots) {
      if (await this.revertEdit(snapshot.toolCallId, false)) restored += 1;
      else skipped += 1;
    }
    this.refreshAnchorRestorability();
    if (restored) {
      this.pushNote(
        skipped ? "warning" : "success",
        `Restored ${restored} file edit${restored === 1 ? "" : "s"} to the state before this message.${
          skipped ? ` Skipped ${skipped} because the file changed since.` : ""
        }`
      );
    } else {
      this.pushNote("warning", "Nothing was restored because the files changed since those edits.");
    }
  }

  private handleUiRequest(request: any): void {
    const method = request.method;
    if (method === "select" || method === "confirm" || method === "input" || method === "editor") {
      const item: RequestItem = {
        kind: "request",
        id: nextId("request"),
        requestId: request.id,
        method,
        title: request.title || "",
        message: request.message,
        options: Array.isArray(request.options) ? request.options : undefined,
        placeholder: request.placeholder,
        prefill: request.prefill,
        timeout: request.timeout,
      };
      this.requestItems.set(request.id, item);
      this.pushItem(item);
      return;
    }
    if (method === "notify") {
      this.pushNote(request.notifyType === "error" ? "error" : request.notifyType === "warning" ? "warning" : "info", request.message || "");
      return;
    }
    if (method === "setStatus") {
      if (request.statusText) this.extensionStatus.set(request.statusKey || "status", request.statusText);
      else this.extensionStatus.delete(request.statusKey || "status");
      const text = [...this.extensionStatus.values()].join(" · ");
      this.updateState({ extensionStatus: text || undefined });
      return;
    }
    if (method === "set_editor_text") {
      if (typeof request.text === "string") {
        this.postWhenReady({ t: "insertText", text: request.text });
        this.postWhenReady({ t: "focusComposer" });
      }
      return;
    }
    if (method === "setTitle" || method === "setWidget") {
      this.output.appendLine(`[ui] ${method}: ${JSON.stringify(request).slice(0, 500)}`);
      return;
    }
    this.output.appendLine(`[ui] unhandled method: ${method}`);
  }

  private answerRequest(
    requestId: string,
    answer: { value?: string; confirmed?: boolean; cancelled?: boolean }
  ): void {
    const item = this.requestItems.get(requestId);
    const response: Record<string, any> = { type: "extension_ui_response", id: requestId };
    if (answer.cancelled) {
      response.cancelled = true;
    } else if (item?.method === "confirm") {
      response.confirmed = answer.confirmed === true;
    } else {
      response.value = answer.value ?? "";
    }
    this.client.respondUi(response);

    if (item) {
      item.resolved = true;
      item.cancelled = answer.cancelled === true;
      item.answerLabel = answer.cancelled
        ? "Cancelled"
        : item.method === "confirm"
        ? answer.confirmed
          ? "Allowed"
          : "Denied"
        : answer.value || "(empty)";
      this.replaceItem(item);
      this.requestItems.delete(requestId);
    }
  }

  private async openFileInEditor(filePath: string, search?: string): Promise<void> {
    const absolute = path.isAbsolute(filePath) ? filePath : path.join(this.cwd, filePath);
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(absolute));
      this.noteRecentFile(document.uri);
      const editor = await vscode.window.showTextDocument(document, { preview: true });
      if (search) {
        const index = document.getText().indexOf(search.slice(0, 300));
        if (index >= 0) {
          const position = document.positionAt(index);
          editor.selection = new vscode.Selection(position, position);
          editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
        }
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not open file ${filePath}: ${String(error)}`);
    }
  }

  private async pickFiles(): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: true,
      defaultUri: folder?.uri,
      openLabel: "Add to conversation",
    });
    if (!picked?.length) return;
    await this.attachFiles(picked.map((uri) => uri.fsPath), []);
  }

  private fileUriFrom(raw: string): vscode.Uri | undefined {
    const value = raw.trim();
    if (!value) return undefined;
    if (/^file:/i.test(value)) {
      try {
        const uri = vscode.Uri.parse(value, true);
        return uri.scheme === "file" ? uri : undefined;
      } catch {
        return undefined;
      }
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return undefined;
    if (path.isAbsolute(value)) return vscode.Uri.file(value);
    const folder = vscode.workspace.workspaceFolders?.[0];
    return folder ? vscode.Uri.joinPath(folder.uri, value) : vscode.Uri.file(path.join(this.cwd, value));
  }

  private async attachFiles(paths: string[], files: DroppedFile[], fallbackText?: string): Promise<void> {
    const seen = new Set<string>();
    let added = 0;
    let skipped = 0;

    const addPath = async (raw: string): Promise<void> => {
      const uri = this.fileUriFrom(raw);
      if (!uri) {
        skipped += 1;
        return;
      }
      let stat: Awaited<ReturnType<typeof fsPromises.stat>>;
      try {
        stat = await fsPromises.stat(uri.fsPath);
        if (!stat.isFile()) {
          skipped += 1;
          return;
        }
      } catch {
        skipped += 1;
        return;
      }
      const mimeType = imageMimeType(uri.fsPath);
      if (mimeType) {
        if (stat.size > 8 * 1024 * 1024) {
          skipped += 1;
          return;
        }
        try {
          const buffer = await fsPromises.readFile(uri.fsPath);
          this.postWhenReady({
            t: "image.add",
            image: {
              data: buffer.toString("base64"),
              mimeType,
              name: path.basename(uri.fsPath),
            },
          });
          added += 1;
        } catch {
          skipped += 1;
        }
        return;
      }
      const relative = vscode.workspace.asRelativePath(uri, false);
      const key = relative.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      this.postWhenReady(this.contextMessage({ kind: "file", path: relative }));
      added += 1;
    };

    for (const raw of paths.slice(0, 20)) {
      await addPath(raw);
    }

    for (const file of files.slice(0, 20)) {
      if (file.path) {
        await addPath(file.path);
        continue;
      }
      if (file.binary || typeof file.text !== "string" || file.text.includes("\u0000")) {
        skipped += 1;
        continue;
      }
      const name = (file.name || "dropped file").trim() || "dropped file";
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      this.postWhenReady(
        this.contextMessage({ kind: "file", path: name, text: file.text.slice(0, 500_000) })
      );
      added += 1;
    }

    if (!added) {

      if (fallbackText) {
        this.postWhenReady({ t: "insertText", text: fallbackText });
      } else {
        this.postWhenReady({
          t: "toast",
          level: "warning",
          message: skipped ? "No readable files were attached." : "No files were attached.",
        });
      }
    }
    this.postWhenReady({ t: "focusComposer" });
  }

  private ensureFileIconTheme(): FileIconTheme | undefined {
    if (!this.webview) return undefined;
    if (!this.fileIcons) {
      const webview = this.webview;
      this.fileIcons = new FileIconTheme((uri) => webview.asWebviewUri(uri));
    }
    return this.fileIcons;
  }

  private async workspaceFiles(): Promise<string[]> {
    if (this.fileList) return this.fileList;
    const found = await vscode.workspace.findFiles(
      "**/*",
      "**/{node_modules,.git,dist,out,build,.venv,venv,__pycache__,.next,target}/**",
      6000
    );
    this.fileList = found.map((uri) => vscode.workspace.asRelativePath(uri, false)).sort();
    return this.fileList;
  }

  private async searchFiles(query: string): Promise<void> {
    const files = await this.workspaceFiles();
    const needle = query.toLowerCase();
    const recentRank = new Map(this.recentFiles.map((path, index) => [path.toLowerCase(), index]));
    const scored: Array<{ path: string; score: number; recent: boolean }> = [];
    for (const file of files) {
      const lower = file.toLowerCase();
      const base = lower.split(/[\\/]/).pop() || lower;
      const rank = recentRank.get(lower);
      let score = 0;
      if (!needle) {
        // An empty query lists recently opened files first, then the rest of
        // the workspace in alphabetical order.
        score = rank !== undefined ? 1000 - rank : 1;
      } else if (base.startsWith(needle)) score = 100;
      else if (base.includes(needle)) score = 60;
      else if (lower.includes(needle)) score = 30;
      else if (fuzzyMatch(lower, needle)) score = 10;
      if (score > 0) scored.push({ path: file, score, recent: rank !== undefined });
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // With no query there is no relevance to break ties by, so list the rest
      // of the workspace alphabetically instead of by path length.
      if (!needle) return a.path.localeCompare(b.path);
      return a.path.length - b.path.length || a.path.localeCompare(b.path);
    });
    const icons = this.ensureFileIconTheme();
    if (icons) await icons.ensureLoaded().catch(() => undefined);
    // An empty query builds the folder tree, so it needs the whole workspace
    // rather than the best 50 matches; a query keeps the relevance ranking.
    const limit = needle ? 50 : 2000;
    const items = scored.slice(0, limit).map((entry) => {
      const icon = icons?.iconFor(entry.path);
      return {
        path: entry.path,
        icon,
        recent: !needle && entry.recent,
      };
    });
    this.post({ t: "mention.results", query, items, fonts: icons?.fontInfos() });
  }

  private updateStatus(status: UiState["status"], error?: string): void {
    this.updateState({ status, error });
    this.updateStatusBar();
  }

  private updateState(patch: Partial<UiState>): void {
    const next: Partial<UiState> = { ...patch };
    // The elapsed-time indicator belongs to the run, so its clock starts with
    // the first streaming status and clears as soon as the run is over.
    if (next.status !== undefined && next.status !== this.state.status && !("runStartedAt" in next)) {
      next.runStartedAt = next.status === "streaming" ? Date.now() : undefined;
    }
    Object.assign(this.state, next);
    this.post({ t: "state.patch", patch: next });
    if (next.status !== undefined) this.updateStatusBar();
  }

  private updateStatusBar(): void {
    if (this.state.status === "streaming") {
      this.statusBar.text = "$(loading~spin) PiG";
      this.statusBar.tooltip = "PiG is working - click to open chat";
    } else if (this.state.status === "error") {
      this.statusBar.text = "$(error) PiG";
      this.statusBar.tooltip = this.state.error || "PiG error";
    } else {
      this.statusBar.text = "PiG";
      this.statusBar.tooltip = `PiG — ${this.cwd}`;
    }
    this.statusBar.show();
  }

  private pushItem(item: ChatItem): void {
    this.items.push(item);
    this.post({ t: "items.add", items: [item] });
  }

  private replaceItem(item: ChatItem): void {
    const index = this.items.findIndex((candidate) => candidate.id === item.id);
    if (index >= 0) this.items[index] = item;
    else this.items.push(item);
    this.post({ t: "item.update", item });
  }

  private pushNote(level: "info" | "warning" | "error" | "success" | "summary", text: string): void {
    this.pushItem({ kind: "note", id: nextId("note"), level, text });
  }

  private clearFirstQueuedUser(): void {
    const item = this.items.find(
      (candidate) => candidate.kind === "user" && candidate.queued
    ) as UserItem | undefined;
    if (item) {
      item.queued = false;
      this.replaceItem(item);
      this.activeAnchorId = item.id;
    }
  }
}

function fuzzyMatch(haystack: string, needle: string): boolean {
  let index = 0;
  for (const character of needle) {
    index = haystack.indexOf(character, index);
    if (index < 0) return false;
    index += 1;
  }
  return true;
}
