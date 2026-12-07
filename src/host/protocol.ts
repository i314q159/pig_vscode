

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

  contextTokens?: number;
  contextWindow?: number;

  contextPercent?: number;
}

export interface QueueState {
  steering: string[];
  followUp: string[];
}

export interface ChatImage {
  data: string;
  mimeType: string;
  name?: string;
}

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

  canRestore?: boolean;
}

export interface AssistantBlock {
  type: "text" | "thinking";
  text: string;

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

  streaming?: boolean;

  diffAvailable?: boolean;

  revertAvailable?: boolean;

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

  extensionStatus?: string;
  showThinking: boolean;
  autoScroll: boolean;
  /** Whether the composer mirrors the active editor in its automatic chip. */
  autoContext: boolean;
  /** Wall-clock start of the current run; drives the "Working · 2m 15s" timer. */
  runStartedAt?: number;
  error?: string;
}

export interface ChatContext {
  kind: "selection" | "file";
  path: string;
  text?: string;
  startLine?: number;
  endLine?: number;
  languageId?: string;
}

/**
 * Identity of a context chip: one file, and either the whole file or a line
 * range from it. The host and the webview share it so both sides agree on
 * whether a chip is already on screen.
 */
export function contextKey(context: ChatContext): string {
  return `${context.kind}|${context.path}|${context.startLine ?? ""}|${context.endLine ?? ""}`;
}

export interface DroppedFile {
  name: string;

  path?: string;

  text?: string;

  binary?: boolean;
}

export interface FileIconInfo {
  kind: "font" | "image";

  family?: string;
  character?: string;
  color?: string;

  uri?: string;
}

export interface FileIconFont {
  fontId: string;
  family: string;
  uri: string;
  format?: string;
}

export interface FileMentionItem {
  path: string;
  icon?: FileIconInfo;
  /** The file was opened recently; the picker gives it priority and tags it. */
  recent?: boolean;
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
  | {
      t: "mention.results";
      query: string;
      items: FileMentionItem[];
      fonts?: FileIconFont[];
    }
  | { t: "context.add"; context: ChatContext; icon?: FileIconInfo; fonts?: FileIconFont[] }
  | {
      t: "context.auto";
      context?: ChatContext;
      /** Whole file the user is focused on; shown as a chip that must be confirmed. */
      suggestion?: ChatContext;
      icon?: FileIconInfo;
      fonts?: FileIconFont[];
    }
  | { t: "contexts.clear" }
  | { t: "fileIcons.fonts"; fonts: FileIconFont[] }
  | { t: "image.add"; image: ChatImage }
  | { t: "sessions"; sessions: SessionInfo[]; current?: string }
  | { t: "scrollToBottom" };

export type WebviewMessage =
  | { t: "ready" }
  | {
      t: "send";
      text: string;
      contexts?: ChatContext[];
      autoContext?: ChatContext;
      images?: ChatImage[];
    }
  | { t: "clearQueue" }
  | { t: "takeBackQueue" }
  | {
      t: "sendNow";
      text: string;
      contexts?: ChatContext[];
      autoContext?: ChatContext;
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
  | { t: "setAutoContext"; enabled: boolean }
  | { t: "setShowThinking"; enabled: boolean }
  | { t: "respond"; id: string; value?: string; confirmed?: boolean; cancelled?: boolean }
  | { t: "openFile"; path: string; search?: string }
  | { t: "pickFiles" }
  | { t: "attachFiles"; paths?: string[]; files?: DroppedFile[]; fallbackText?: string }
  | { t: "searchFiles"; query: string }
  | { t: "command"; name: string; arg?: string }
  | { t: "openSettings" }
  | { t: "copy"; text: string }
  | { t: "openLink"; url: string }
  | { t: "compact" };
