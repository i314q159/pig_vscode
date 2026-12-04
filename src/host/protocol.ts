/**
 * Types shared by the extension host and the chat webview.
 * This file must stay free of runtime imports so the webview bundle can use it.
 */

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
}

export interface SlashCommand {
  name: string;
  description?: string;
  source?: string;
}

export interface UsageInfo {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  cost: number;
  /** Tokens currently in the model context, when known. */
  contextTokens?: number;
  contextWindow?: number;
  /** 0..100 */
  contextPercent?: number;
}

export interface QueueState {
  steering: string[];
  followUp: string[];
}

/** A base64-encoded image the user attached to a prompt. */
export interface ChatImage {
  data: string;
  mimeType: string;
  name?: string;
}

/** A persisted PiG session shown in the history panel. */
export interface SessionInfo {
  path: string;
  id?: string;
  name?: string;
  preview?: string;
  cwd?: string;
  mtime: number;
  relative?: string;
  current?: boolean;
}

export type ChatItem =
  | UserItem
  | AssistantItem
  | ToolItem
  | NoteItem
  | RequestItem;

export interface UserItem {
  kind: "user";
  id: string;
  text: string;
  attachments?: string[];
  images?: ChatImage[];
  queued?: boolean;
  /** True when file edits made by this turn can still be rolled back. */
  canRestore?: boolean;
}

export interface AssistantBlock {
  type: "text" | "thinking";
  text: string;
  /** True while this block is still streaming. */
  streaming?: boolean;
}

export interface AssistantItem {
  kind: "assistant";
  id: string;
  blocks: AssistantBlock[];
  streaming?: boolean;
  stopReason?: string;
  error?: string;
}

export type ToolStatus = "pending" | "running" | "ok" | "error";

export interface ToolItem {
  kind: "tool";
  id: string;
  toolCallId: string;
  name: string;
  args: Record<string, any>;
  status: ToolStatus;
  output?: string;
  isError?: boolean;
  durationMs?: number;
  details?: any;
  /** true while the tool streams partial output */
  streaming?: boolean;
  /** The host captured before/after contents for this edit. */
  diffAvailable?: boolean;
  /** The edit can be rolled back to its pre-edit state. */
  revertAvailable?: boolean;
  /** The edit has already been rolled back. */
  reverted?: boolean;
}

export type NoteLevel = "info" | "warning" | "error" | "success" | "summary";

export interface NoteItem {
  kind: "note";
  id: string;
  level: NoteLevel;
  text: string;
}

export interface RequestItem {
  kind: "request";
  id: string;
  requestId: string;
  method: "select" | "confirm" | "input" | "editor";
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
  resolved?: boolean;
  answerLabel?: string;
  cancelled?: boolean;
}

export interface UiState {
  status: "starting" | "idle" | "streaming" | "error";
  cwd?: string;
  sessionId?: string;
  sessionName?: string;
  sessionFile?: string;
  models: ModelInfo[];
  model?: { provider: string; id: string };
  thinkingLevel?: string;
  thinkingLevels: string[];
  commands: SlashCommand[];
  queue: QueueState;
  usage: UsageInfo;
  /** Status text set by an extension through ctx.ui.setStatus. */
  extensionStatus?: string;
  showThinking: boolean;
  autoScroll: boolean;
  error?: string;
}

/* ----------------------------- Context items ----------------------------- */

export interface ChatContext {
  kind: "selection" | "file";
  path: string;
  text?: string;
  startLine?: number;
  endLine?: number;
  languageId?: string;
  /** Added automatically from the editor selection; replaced on the next selection. */
  auto?: boolean;
}

/** A file pasted or dropped into the composer. */
export interface DroppedFile {
  name: string;
  /** Absolute path when the host provided one. */
  path?: string;
  /** Text contents when no path was available (webview-side file read). */
  text?: string;
  /** True for files that could not be read as text. */
  binary?: boolean;
}

/* --------------------------- Host -> webview ---------------------------- */

/** File icon resolved from the user's active file icon theme. */
export interface FileIconInfo {
  kind: "font" | "image";
  /** Font glyph icons. */
  family?: string;
  character?: string;
  color?: string;
  /** Image icons (SVG/PNG). */
  uri?: string;
}

/** Font backing the icon theme's glyph icons. */
export interface FileIconFont {
  fontId: string;
  family: string;
  uri: string;
  format?: string;
}

export interface FileMentionItem {
  path: string;
  icon?: FileIconInfo;
}

export type HostMessage =
  | { t: "snapshot"; state: UiState; items: ChatItem[] }
  | { t: "status"; status: UiState["status"]; error?: string }
  | { t: "state.patch"; patch: Partial<UiState> }
  | { t: "items.add"; items: ChatItem[] }
  | { t: "item.update"; item: ChatItem }
  | { t: "items.clear" }
  | {
      t: "assistant.delta";
      id: string;
      blockIndex: number;
      blockType: "text" | "thinking";
      delta: string;
      start?: boolean;
      end?: boolean;
    }
  | { t: "toast"; level: "info" | "warning" | "error" | "success"; message: string }
  | { t: "insertText"; text: string }
  | { t: "focusComposer" }
  | { t: "mention.results"; query: string; items: FileMentionItem[]; fonts?: FileIconFont[] }
  | { t: "context.add"; context: ChatContext }
  | { t: "image.add"; image: ChatImage }
  | { t: "sessions"; sessions: SessionInfo[]; current?: string }
  | { t: "scrollToBottom" };

/* --------------------------- Webview -> host ---------------------------- */

export type WebviewMessage =
  | { t: "ready" }
  | {
      t: "send";
      text: string;
      contexts?: ChatContext[];
      images?: ChatImage[];
    }
  | { t: "stop" }
  | { t: "newSession" }
  | { t: "resumeSession"; path?: string }
  | { t: "listSessions" }
  | { t: "openDiff"; toolCallId: string }
  | { t: "revertEdit"; toolCallId: string }
  | { t: "restoreCheckpoint"; itemId: string }
  | { t: "pickModel" }
  | { t: "setModel"; provider: string; id: string }
  | { t: "setThinking"; level: string }
  | { t: "respond"; id: string; value?: string; confirmed?: boolean; cancelled?: boolean }
  | { t: "openFile"; path: string; search?: string }
  | { t: "pickFiles" }
  | { t: "attachActive"; target: "file" | "selection" }
  | { t: "attachFiles"; paths?: string[]; files?: DroppedFile[]; fallbackText?: string }
  | { t: "searchFiles"; query: string }
  | { t: "removeContext"; path: string }
  | { t: "command"; name: string; arg?: string }
  | { t: "openSettings" }
  | { t: "copy"; text: string }
  | { t: "openLink"; url: string }
  | { t: "compact" }
  | { t: "newSessionWithPrompt"; text: string };
