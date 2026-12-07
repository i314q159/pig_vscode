import type {
  AssistantBlock,
  AssistantItem,
  ChatContext,
  ChatImage,
  ChatItem,
  DroppedFile,
  FileIconFont,
  FileIconInfo,
  FileMentionItem,
  HostMessage,
  NoteItem,
  RequestItem,
  SessionInfo,
  ToolItem,
  UiState,
  WebviewMessage,
} from "../host/protocol";
import { contextKey } from "../host/protocol";
import { compactDiff, diffLines } from "./diff";
import { escapeText, renderMarkdown } from "./markdown";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void;
  getState(): any;
  setState(state: any): void;
};

const vscode = acquireVsCodeApi();

interface PersistedWebviewState {
  draft?: string;
  contexts?: ChatContext[];
  scrollTop?: number;
  pinnedToBottom?: boolean;
}

const savedState: PersistedWebviewState = vscode.getState() || {};

const logoSrc = document.getElementById("app")?.getAttribute("data-logo") || "";

const messagesEl = document.getElementById("messages") as HTMLElement;
const listEl = document.getElementById("list") as HTMLElement;
const emptyEl = document.getElementById("empty") as HTMLElement;
const jumpEl = document.getElementById("jump") as HTMLButtonElement;
const composerEl = document.getElementById("composer") as HTMLElement;
const contextsEl = document.getElementById("contexts") as HTMLElement;
const addContextEl = document.getElementById("addContext") as HTMLElement | null;
const addButtonEl = document.getElementById("addButton") as HTMLButtonElement | null;
const addMenuEl = document.getElementById("addMenu") as HTMLElement | null;

const imagesEl = document.getElementById("images") as HTMLElement | null;
const sessionPanelEl = document.getElementById("sessionPanel") as HTMLElement | null;
const sessionListEl = document.getElementById("sessionList") as HTMLElement | null;
const sessionPanelCloseEl = document.getElementById("sessionPanelClose") as HTMLButtonElement | null;
const menuEl = document.getElementById("menu") as HTMLElement;
const inputEl = document.getElementById("input") as HTMLTextAreaElement;
const inputPlaceholderEl = document.getElementById("inputPlaceholder") as HTMLElement;
const sendBtn = document.getElementById("send") as HTMLButtonElement;
const sendIcon = document.getElementById("sendIcon") as HTMLElement;
const stopIcon = document.getElementById("stopIcon") as HTMLElement;
const newChatBtn = document.getElementById("newChat") as HTMLButtonElement;
const historyBtn = document.getElementById("history") as HTMLButtonElement;
const settingsBtn = document.getElementById("settings") as HTMLButtonElement;
const settingsMenuEl = document.getElementById("settingsMenu") as HTMLElement;
const sessionNameEl = document.getElementById("sessionName") as HTMLElement;
const modelPickerEl = document.getElementById("modelPicker") as HTMLElement;
const modelTrigger = document.getElementById("modelTrigger") as HTMLButtonElement;
const modelLabelEl = document.getElementById("modelLabel") as HTMLElement;
const modelMenuEl = document.getElementById("modelMenu") as HTMLElement;
const thinkingPickerEl = document.getElementById("thinkingPicker") as HTMLElement;
const thinkingTrigger = document.getElementById("thinkingTrigger") as HTMLButtonElement;
const thinkingLabelEl = document.getElementById("thinkingLabel") as HTMLElement;
const thinkingMenuEl = document.getElementById("thinkingMenu") as HTMLElement;
const statusEl = document.getElementById("status") as HTMLElement;
const usageEl = document.getElementById("usage") as HTMLElement;
const queueEl = document.getElementById("queue") as HTMLElement;
const hintEl = document.getElementById("hint") as HTMLElement;
const toastEl = document.getElementById("toast") as HTMLElement;

let ui: UiState = {
  status: "starting",
  models: [],
  thinkingLevels: ["off", "low", "medium", "high"],
  commands: [],
  queue: { steering: [], followUp: [] },
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
  showThinking: true,
  autoScroll: true,
  autoContext: true,
};

let items: ChatItem[] = [];
const elementById = new Map<string, HTMLElement>();
const liveBlocks = new Map<string, Map<number, AssistantBlock>>();
const openToolState = new Map<string, boolean>();
const openThinkingState = new Map<string, boolean>();
let contexts: ChatContext[] = Array.isArray(savedState.contexts) ? savedState.contexts : [];
/** The host's single automatic chip: the text selected in the editor. */
let autoContext: ChatContext | undefined;
let autoIcon: FileIconInfo | undefined;
/** The exact automatic context the user dismissed; a new one shows again. */
let autoDismissedKey: string | undefined;
/**
 * The automatic selection a manually added chip pushed aside. Set when the user
 * pins a file while that exact selection is showing, so their explicit action
 * wins until the selection moves.
 */
let manualOverrideKey: string | undefined;
/** Whole focused file, offered as a chip the user has to confirm to attach. */
let autoSuggestion: ChatContext | undefined;
/** The suggestion the user turned down; a different file offers again. */
let suggestionDismissedKey: string | undefined;
let images: ChatImage[] = [];
let restoredScroll = false;
let stateSaveTimer: number | undefined;

let menuMode: "slash" | "mention" | null = null;
let menuIndex = 0;
type MenuEntry =
  | { kind: "slash"; name: string; description?: string; builtin?: boolean }
  | { kind: "file"; path: string; icon?: FileIconInfo; recent?: boolean; depth?: number }
  | { kind: "dir"; path: string; depth: number; expanded: boolean; count: number };
let menuEntries: MenuEntry[] = [];
/** Folders whose open/closed state the user changed; the tree remembers it. */
const dirOpenOverrides = new Map<string, boolean>();
/** Files the last empty-query response returned; the tree is rebuilt from them. */
let treeFiles: FileMentionItem[] = [];

let menuApplyOnResults = false;
let mentionStart = -1;
let mentionEnd = -1;
let mentionQuery = "\u0000";
let mentionTimer: number | undefined;
let toastTimer: number | undefined;
let assistantFrame = 0;
const pendingAssistants = new Set<string>();
/** Ticks the "Working · 2m 15s" label while a run is in progress. */
let runTimer: number | undefined;

function div(className: string): HTMLDivElement {
  const element = document.createElement("div");
  element.className = className;
  return element;
}

function isNearBottom(): boolean {
  return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
}

function scrollToBottom(force = false): void {
  if (!force && !isNearBottom()) return;
  messagesEl.scrollTop = messagesEl.scrollHeight;
  jumpEl.classList.add("hidden");
}

function updateJumpButton(): void {
  jumpEl.classList.toggle("hidden", isNearBottom());
}

function saveWebviewState(debounce = false): void {
  if (debounce) {
    if (stateSaveTimer) window.clearTimeout(stateSaveTimer);
    stateSaveTimer = window.setTimeout(() => {
      stateSaveTimer = undefined;
      saveWebviewState();
    }, 250);
    return;
  }
  vscode.setState({
    draft: inputEl.value,
    contexts: contexts.slice(),
    scrollTop: messagesEl.scrollTop,
    pinnedToBottom: isNearBottom(),
  });
}

function formatTokens(value: number | undefined): string {
  const tokens = value || 0;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k`;
  return String(tokens);
}

function formatDuration(ms: number | undefined): string {
  if (ms === undefined || ms === null) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function basename(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function dirname(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  parts.pop();
  return parts.join("/");
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n...(truncated, ${value.length} chars total)`;
}

function stripTerminalCodes(value: string): string {
  return value
    .replace(/(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g, "")
    .replace(/\u001B[@-_]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

function showToast(level: "info" | "warning" | "error" | "success", message: string): void {
  toastEl.textContent = message;
  toastEl.className = `toast show ${level}`;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.className = "toast hidden";
  }, 4200);
}

function assistantBlocksHtml(item: AssistantItem): string {
  let html = "";
  item.blocks.forEach((block, index) => {
    if (block.type === "thinking") {
      if (!ui.showThinking) return;
      const label = block.streaming ? "Thinking…" : "Thought";
      const key = `${item.id}:${index}`;
      const open = openThinkingState.get(key) ?? false;
      html += `<details class="thinking${block.streaming ? " streaming" : ""}"${open ? " open" : ""} data-key="${key}"><summary><span class="thinking-dot"></span><span>${label}</span></summary><div class="thinking-body" data-block="${index}">${escapeText(
        block.text
      )}</div></details>`;
    } else if (block.text.trim()) {
      html += `<div class="markdown">${renderMarkdown(block.text, block.streaming === true)}</div>`;
    }
  });
  if (item.streaming && !item.blocks.some((block) => block.text.trim())) {
    html += `<div class="typing" aria-label="PiG is typing"><span></span><span></span><span></span></div>`;
  }
  if (item.error) {
    html += `<div class="msg-error">${escapeText(item.error)}</div>`;
  }
  return html;
}

function renderAssistantBody(item: AssistantItem, target: HTMLElement): void {

  const scrolls = new Map<string, { top: number; follow: boolean }>();
  for (const body of target.querySelectorAll<HTMLElement>(".thinking-body[data-block]")) {
    const key = body.dataset.block || "";
    scrolls.set(key, {
      top: body.scrollTop,
      follow: body.scrollHeight - body.scrollTop - body.clientHeight < 24,
    });
  }
  target.innerHTML = assistantBlocksHtml(item);
  for (const details of target.querySelectorAll<HTMLDetailsElement>("details.thinking[data-key]")) {
    details.addEventListener("toggle", () => {
      openThinkingState.set(details.dataset.key || "", details.open);
    });
  }
  for (const body of target.querySelectorAll<HTMLElement>(".thinking-body[data-block]")) {
    const saved = scrolls.get(body.dataset.block || "");
    if (!saved) continue;
    body.scrollTop = saved.follow ? body.scrollHeight : saved.top;
  }
}

function scheduleAssistant(id: string): void {
  pendingAssistants.add(id);
  if (assistantFrame) return;
  assistantFrame = window.requestAnimationFrame(() => {
    assistantFrame = 0;
    const stick = isNearBottom();
    for (const itemId of pendingAssistants) {
      const item = items.find((candidate) => candidate.id === itemId);
      const element = elementById.get(itemId);
      if (!item || item.kind !== "assistant" || !element) continue;
      const body = element.querySelector(".assistant-blocks");
      if (body instanceof HTMLElement) renderAssistantBody(item, body);
    }
    pendingAssistants.clear();
    if (stick && ui.autoScroll) scrollToBottom(true);
  });
}

function buildAssistantItem(item: AssistantItem): HTMLElement {
  const wrap = div("msg assistant");
  wrap.dataset.id = item.id;
  if (logoSrc) {
    const avatar = document.createElement("img");
    avatar.className = "avatar";
    avatar.src = logoSrc;
    avatar.alt = "";
    avatar.setAttribute("aria-hidden", "true");
    wrap.appendChild(avatar);
  } else {
    const fallback = div("avatar avatar-fallback");
    fallback.setAttribute("aria-hidden", "true");
    fallback.textContent = "P";
    wrap.appendChild(fallback);
  }
  const body = div("msg-body");
  const blocks = div("assistant-blocks");
  body.appendChild(blocks);
  wrap.appendChild(body);
  renderAssistantBody(item, blocks);
  return wrap;
}

function buildUserItem(item: Extract<ChatItem, { kind: "user" }>): HTMLElement {
  const wrap = div("msg user");
  wrap.dataset.id = item.id;
  const bubble = div("bubble");
  const text = div("bubble-text");
  text.textContent = item.text;
  bubble.appendChild(text);
  if (item.images?.length) {
    const row = div("bubble-images");
    for (const image of item.images) {
      const img = document.createElement("img");
      img.className = "bubble-image";
      img.src = `data:${image.mimeType};base64,${image.data}`;
      img.alt = image.name || "attached image";
      img.title = image.name || "Attached image";
      row.appendChild(img);
    }
    bubble.appendChild(row);
  }
  if (item.attachments?.length) {
    const row = div("attachment-row");
    for (const attachment of item.attachments) {
      const chip = div("attachment-chip");
      chip.textContent = attachment;
      row.appendChild(chip);
    }
    bubble.appendChild(row);
  }
  if (item.queued) {
    const badge = div("queued-badge");
    badge.textContent = "Queued";
    bubble.appendChild(badge);
  }
  wrap.appendChild(bubble);
  if (item.canRestore) {
    const actions = div("user-actions");
    const restore = document.createElement("button");
    restore.type = "button";
    restore.className = "restore-button";
    restore.textContent = "Restore files to here";
    restore.title = "Roll back the file edits made after this message";
    restore.addEventListener("click", () => {
      vscode.postMessage({ t: "restoreCheckpoint", itemId: item.id });
    });
    actions.appendChild(restore);
    wrap.appendChild(actions);
  }
  return wrap;
}

function toolDisplay(item: ToolItem): { verb: string; target: string; detail?: string; isCode: boolean } {
  const args = item.args || {};
  switch (item.name) {
    case "read":
      return { verb: "Read", target: basename(String(args.path || "file")), detail: String(args.path || ""), isCode: true };
    case "write":
      return { verb: "Write", target: basename(String(args.path || "file")), detail: String(args.path || ""), isCode: true };
    case "edit":
      return { verb: "Edit", target: basename(String(args.path || "file")), detail: String(args.path || ""), isCode: true };
    case "bash":
      return { verb: "Run", target: truncate(String(args.command || ""), 120), isCode: true };
    case "web_search":
      return {
        verb: "Search",
        target: truncate(String(args.query || (Array.isArray(args.queries) ? args.queries[0] : "") || "web"), 100),
        isCode: false,
      };
    case "fetch_content":
      return {
        verb: "Fetch",
        target: truncate(String(args.url || (Array.isArray(args.urls) ? args.urls[0] : "") || "web"), 100),
        isCode: false,
      };
    case "source_check":
      return { verb: "Verify", target: truncate(String(args.claim || "claim"), 100), isCode: false };
    case "get_search_content":
      return { verb: "Read web content", target: String(args.responseId || ""), isCode: false };
    default: {
      const firstValue = Object.values(args).find((value) => typeof value === "string");
      return {
        verb: item.name,
        target: typeof firstValue === "string" ? truncate(firstValue, 100) : "",
        isCode: false,
      };
    }
  }
}

function statusIcon(status: ToolItem["status"]): string {
  if (status === "running" || status === "pending") return `<span class="spinner"></span>`;
  if (status === "error") {
    return `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm2.3 7.2a.75.75 0 0 1-1.06 1.06L8 9.06l-1.24 1.24a.75.75 0 1 1-1.06-1.06L6.94 8 5.7 6.76a.75.75 0 0 1 1.06-1.06L8 6.94l1.24-1.24a.75.75 0 1 1 1.06 1.06L9.06 8l1.24 1.2Z"/></svg>`;
  }
  return `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M13.28 4.22a.75.75 0 0 1 0 1.06l-6 6a.75.75 0 0 1-1.06 0l-3-3a.75.75 0 0 1 1.06-1.06l2.47 2.47 5.47-5.47a.75.75 0 0 1 1.06 0Z"/></svg>`;
}

function appendPre(container: HTMLElement, text: string, className = "tool-output", max = 30_000): void {
  const pre = document.createElement("pre");
  pre.className = className;
  pre.textContent = truncate(stripTerminalCodes(text), max);
  container.appendChild(pre);
}

function buildDiff(before: string, after: string): HTMLElement {
  const wrap = div("diff");
  const rows = compactDiff(diffLines(before, after), 3);
  for (const line of rows) {
    if (line.kind === "gap") {
      const gap = div("diff-gap");
      gap.textContent = `… ${line.text} …`;
      wrap.appendChild(gap);
      continue;
    }
    const row = div(`diff-row ${line.kind}`);
    const sign = document.createElement("span");
    sign.className = "diff-sign";
    sign.textContent = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
    const text = document.createElement("span");
    text.className = "diff-text";
    text.textContent = line.text || " ";
    row.append(sign, text);
    wrap.appendChild(row);
  }
  return wrap;
}

function buildToolBody(item: ToolItem): HTMLElement {
  const body = div("tool-body");
  const args = item.args || {};
  const filePath = typeof args.path === "string" ? args.path : undefined;

  if (item.name === "edit" && Array.isArray(args.edits)) {
    for (const edit of args.edits) {
      const block = div("diff-block");
      const head = div("diff-block-head");
      head.textContent = filePath || "file";
      block.appendChild(head);
      block.appendChild(buildDiff(String(edit.oldText ?? ""), String(edit.newText ?? "")));
      body.appendChild(block);
    }
  } else if (item.name === "write") {
    body.appendChild((() => {
      const pre = document.createElement("pre");
      pre.className = "tool-output code-output";
      pre.textContent = truncate(String(args.content ?? ""), 40_000);
      return pre;
    })());
  }

  if (item.name !== "edit" && item.name !== "write") {
    const keys = Object.keys(args);
    if (keys.length) {
      const argsDetails = document.createElement("details");
      argsDetails.className = "inner-details";
      const summary = document.createElement("summary");
      summary.textContent = "Arguments";
      const pre = document.createElement("pre");
      pre.className = "tool-output args-output";
      pre.textContent = truncate(JSON.stringify(args, null, 2), 8000);
      argsDetails.append(summary, pre);
      body.appendChild(argsDetails);
    }
  }

  if (item.output && item.output.trim()) {
    appendPre(body, item.output, item.name === "bash" ? "tool-output shell-output" : "tool-output", 40_000);
  } else if (item.status === "running") {
    const waiting = div("tool-waiting");
    waiting.textContent = item.name === "bash" ? "Running..." : "Executing...";
    body.appendChild(waiting);
  }

  const actions = div("tool-actions");
  if (filePath) {
    const open = document.createElement("button");
    open.type = "button";
    open.className = "open-file";
    open.dataset.path = filePath;
    const search = item.name === "edit" && Array.isArray(args.edits) ? String(args.edits[0]?.newText || "") : "";
    if (search) open.dataset.search = search;
    open.textContent = "Open in editor";
    actions.appendChild(open);
  }
  if (item.diffAvailable) {
    const diffButton = document.createElement("button");
    diffButton.type = "button";
    diffButton.className = "tool-action diff-action";
    diffButton.textContent = "Open diff";
    diffButton.title = "Compare the file before and after this edit";
    diffButton.addEventListener("click", () => {
      vscode.postMessage({ t: "openDiff", toolCallId: item.toolCallId });
    });
    actions.appendChild(diffButton);
  }
  if (item.revertAvailable && !item.reverted) {
    const revertButton = document.createElement("button");
    revertButton.type = "button";
    revertButton.className = "tool-action revert-action";
    revertButton.textContent = "Revert";
    revertButton.title = "Restore this file to its state before the edit";
    revertButton.addEventListener("click", () => {
      vscode.postMessage({ t: "revertEdit", toolCallId: item.toolCallId });
    });
    actions.appendChild(revertButton);
  }
  if (item.reverted) {
    const badge = document.createElement("span");
    badge.className = "reverted-badge";
    badge.textContent = "Reverted";
    actions.appendChild(badge);
  }
  if (actions.childElementCount) body.appendChild(actions);
  return body;
}

function buildToolItem(item: ToolItem): HTMLElement {
  const wrap = div("msg tool");
  wrap.dataset.id = item.id;
  const display = toolDisplay(item);
  const details = document.createElement("details");
  details.className = `tool-card ${item.status}`;

  details.open = openToolState.get(item.id) ?? false;
  details.addEventListener("toggle", () => openToolState.set(item.id, details.open));

  const summary = document.createElement("summary");
  summary.className = "tool-head";
  summary.innerHTML = `<span class="tool-status">${statusIcon(item.status)}</span><span class="tool-verb">${
    escapeText(display.verb)
  }</span><span class="tool-target${display.isCode ? " mono" : ""}">${escapeText(display.target)}</span><span class="tool-meta">${
    item.status === "error" ? "Failed" : item.status === "running" ? "" : formatDuration(item.durationMs)
  }</span><span class="tool-chevron" aria-hidden="true">›</span>`;
  details.appendChild(summary);
  details.appendChild(buildToolBody(item));
  wrap.appendChild(details);
  return wrap;
}

function buildNoteItem(item: NoteItem): HTMLElement {
  const wrap = div(`msg note ${item.level}`);
  wrap.dataset.id = item.id;
  const card = div("note-card");
  const icon = div("note-icon");
  icon.textContent = item.level === "error" ? "!" : item.level === "warning" ? "!" : item.level === "summary" ? "∑" : "i";
  const body = div("note-body markdown");
  body.innerHTML = renderMarkdown(item.text);
  card.append(icon, body);
  wrap.appendChild(card);
  return wrap;
}

function buildRequestItem(item: RequestItem): HTMLElement {
  const wrap = div("msg request");
  wrap.dataset.id = item.id;
  const card = div(`request-card${item.resolved ? " resolved" : ""}`);
  const title = div("request-title");
  title.textContent = item.title || "PiG needs your confirmation";
  card.appendChild(title);
  if (item.message) {
    const message = div("request-message");
    message.textContent = item.message;
    card.appendChild(message);
  }
  if (item.resolved) {
    const answer = div(`request-answer${item.cancelled ? " cancelled" : ""}`);
    answer.textContent = item.answerLabel || "Done";
    card.appendChild(answer);
    wrap.appendChild(card);
    return wrap;
  }

  const actions = div("request-actions");
  const respond = (payload: { value?: string; confirmed?: boolean; cancelled?: boolean }) => {
    vscode.postMessage({ t: "respond", id: item.requestId, ...payload });
  };

  if (item.method === "select") {
    for (const option of item.options || []) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "primary-button";
      button.textContent = option;
      button.addEventListener("click", () => respond({ value: option }));
      actions.appendChild(button);
    }
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ghost-button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => respond({ cancelled: true }));
    actions.appendChild(cancel);
  } else if (item.method === "confirm") {
    const allow = document.createElement("button");
    allow.type = "button";
    allow.className = "primary-button";
    allow.textContent = "Allow";
    allow.addEventListener("click", () => respond({ confirmed: true }));
    const deny = document.createElement("button");
    deny.type = "button";
    deny.className = "ghost-button";
    deny.textContent = "Deny";
    deny.addEventListener("click", () => respond({ confirmed: false }));
    actions.append(allow, deny);
  } else if (item.method === "input") {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "request-input";
    input.placeholder = item.placeholder || "Enter a value...";
    const submit = document.createElement("button");
    submit.type = "button";
    submit.className = "primary-button";
    submit.textContent = "Submit";
    submit.addEventListener("click", () => respond({ value: input.value }));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        respond({ value: input.value });
      }
    });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ghost-button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => respond({ cancelled: true }));
    actions.append(input, submit, cancel);
    window.setTimeout(() => input.focus(), 30);
  } else if (item.method === "editor") {
    const area = document.createElement("textarea");
    area.className = "request-textarea";
    area.rows = 6;
    area.value = item.prefill || "";
    const submit = document.createElement("button");
    submit.type = "button";
    submit.className = "primary-button";
    submit.textContent = "Submit";
    submit.addEventListener("click", () => respond({ value: area.value }));
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ghost-button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => respond({ cancelled: true }));
    const row = div("request-editor-actions");
    row.append(submit, cancel);
    actions.append(area, row);
  }

  card.appendChild(actions);
  wrap.appendChild(card);
  return wrap;
}

function buildItem(item: ChatItem): HTMLElement {
  switch (item.kind) {
    case "user":
      return buildUserItem(item);
    case "assistant":
      return buildAssistantItem(item);
    case "tool":
      return buildToolItem(item);
    case "note":
      return buildNoteItem(item);
    case "request":
      return buildRequestItem(item);
    default:
      return div("msg");
  }
}

function appendItem(item: ChatItem): void {
  const stick = isNearBottom();
  const element = buildItem(item);
  elementById.set(item.id, element);
  element.classList.add("msg-in");
  element.addEventListener("animationend", () => element.classList.remove("msg-in"), { once: true });
  listEl.appendChild(element);
  updateEmptyState();
  if (stick && ui.autoScroll) scrollToBottom(true);
}

function updateItem(item: ChatItem): void {
  const stick = isNearBottom();
  const element = buildItem(item);
  const existing = elementById.get(item.id);
  if (existing) existing.replaceWith(element);
  else listEl.appendChild(element);
  elementById.set(item.id, element);
  updateEmptyState();
  if (stick && ui.autoScroll) scrollToBottom(true);
}

function updateEmptyState(): void {
  emptyEl.classList.toggle("hidden", items.length > 0);
  document.body.classList.toggle("has-messages", items.length > 0);
}

function renderAll(): void {
  listEl.innerHTML = "";
  elementById.clear();
  liveBlocks.clear();
  for (const item of items) {
    const element = buildItem(item);
    elementById.set(item.id, element);
    listEl.appendChild(element);
  }
  updateEmptyState();
  scrollToBottom(true);
}

const THINKING_LABELS: Record<string, string> = {
  off: "Off",
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "X-High",
  max: "Max",
};

const THINKING_TITLES: Record<string, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

interface PickerOption {
  value: string;
  label: string;
  title?: string;
}

const pickers: Picker[] = [];

function closeAllPickers(): void {
  for (const picker of pickers) picker.close();
}

class Picker {
  private options: PickerOption[] = [];
  private selected = "";
  private open = false;
  private items: HTMLButtonElement[] = [];

  constructor(
    private readonly root: HTMLElement,
    private readonly trigger: HTMLButtonElement,
    private readonly labelEl: HTMLElement,
    private readonly menuEl: HTMLElement,
    private readonly onSelect: (value: string) => void
  ) {
    this.trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!this.trigger.disabled) this.toggle();
    });
    this.trigger.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.openMenu();
      } else if (event.key === "Escape" && this.open) {
        event.preventDefault();
        this.close();
      }
    });
    this.menuEl.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.close();
        this.trigger.focus();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.moveFocus(event.key === "ArrowDown" ? 1 : -1);
      }
    });

    this.root.addEventListener("click", (event) => event.stopPropagation());
    pickers.push(this);
  }

  setOptions(options: PickerOption[], selected: string): void {
    this.options = options;
    this.selected = selected;
    if (this.open) this.renderMenu();
  }

  setLabel(text: string): void {
    this.labelEl.textContent = text;
  }

  setTitle(title: string): void {
    this.trigger.title = title;
    this.root.title = title;
  }

  setDisabled(disabled: boolean): void {
    this.trigger.disabled = disabled;
    if (disabled) this.close();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.menuEl.classList.add("hidden");
    this.root.classList.remove("open");
    this.trigger.setAttribute("aria-expanded", "false");
  }

  private toggle(): void {
    if (this.open) this.close();
    else this.openMenu();
  }

  private openMenu(): void {
    if (this.trigger.disabled) return;
    closeAllPickers();
    closeMenu();
    closeSettingsMenu();
    this.open = true;
    this.renderMenu();
    this.menuEl.classList.remove("hidden");
    this.root.classList.add("open");
    this.trigger.setAttribute("aria-expanded", "true");
    this.focusSelected();
  }

  private renderMenu(): void {
    this.menuEl.innerHTML = "";
    this.items = [];
    for (const option of this.options) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "picker-item";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.value === this.selected));
      if (option.value === this.selected) item.classList.add("selected");
      if (option.title) item.title = option.title;
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        this.pick(option);
      });
      const label = document.createElement("span");
      label.className = "picker-item-label";
      label.textContent = option.label;
      const check = document.createElement("span");
      check.className = "check";
      check.textContent = "✓";
      item.append(label, check);
      this.menuEl.appendChild(item);
      this.items.push(item);
    }
  }

  private pick(option: PickerOption): void {
    this.selected = option.value;
    this.setLabel(option.label);
    this.close();
    this.trigger.focus();
    this.onSelect(option.value);
  }

  private focusSelected(): void {
    const index = this.options.findIndex((option) => option.value === this.selected);
    const item = this.items[index >= 0 ? index : 0];
    if (item) {
      item.focus();
      item.scrollIntoView({ block: "nearest" });
    }
  }

  private moveFocus(direction: number): void {
    const current = this.items.indexOf(document.activeElement as HTMLButtonElement);
    const next = Math.min(this.items.length - 1, Math.max(0, current + direction));
    this.items[next]?.focus();
  }
}

function renderModelSelect(): void {
  if (!ui.models.length) {
    modelPicker.setOptions([], "");
    modelPicker.setDisabled(true);
    modelPicker.setLabel(ui.status === "starting" ? "Loading..." : "No models");
    modelPicker.setTitle("Model");
    return;
  }
  const currentKey = ui.model ? `${ui.model.provider}\u0000${ui.model.id}` : "";
  const options: PickerOption[] = ui.models.map((model) => ({
    value: `${model.provider}\u0000${model.id}`,
    label: model.name && model.name !== model.id ? model.name : model.id,
    title: `${model.provider}/${model.id}`,
  }));
  if (currentKey && ui.model && !options.some((option) => option.value === currentKey)) {
    options.push({ value: currentKey, label: ui.model.id, title: ui.model.id });
  }
  modelPicker.setDisabled(false);
  modelPicker.setOptions(options, currentKey);
  const current =
    ui.models.find((model) => `${model.provider}\u0000${model.id}` === currentKey) ||
    (!currentKey ? ui.models[0] : undefined);
  modelPicker.setLabel(current ? current.name || current.id : ui.model?.id || "Model");
  const label = current
    ? `${current.name || current.id}\n${current.provider}/${current.id}`
    : ui.model?.id || "Model";
  modelPicker.setTitle(`Model: ${label}`);
}

function renderThinkingSelect(): void {
  const levels = ui.thinkingLevels.length ? ui.thinkingLevels : ["off", "low", "medium", "high"];
  const current = ui.thinkingLevel || levels[0] || "";
  const options: PickerOption[] = levels.map((level) => ({
    value: level,
    label: THINKING_LABELS[level] || level,
    title: THINKING_TITLES[level] || level,
  }));
  thinkingPicker.setOptions(options, current);
  thinkingPicker.setDisabled(levels.length <= 1);
  thinkingPicker.setLabel(THINKING_LABELS[current] || current || "Thinking");
  thinkingPicker.setTitle(`Thinking effort: ${THINKING_TITLES[current] || current}`);
}

function renderHint(): void {
  if (!hintEl) return;
  hintEl.textContent =
    ui.status === "streaming"
      ? "Enter queues · Ctrl+Enter sends now (interrupts) · Esc stops · ↑ on empty input takes the queue back"
      : "Enter to send · Shift+Enter for newline · @ files · / commands · paste images";
}

function queuedCount(): number {
  return (ui.queue?.steering?.length || 0) + (ui.queue?.followUp?.length || 0);
}

function hasAttachedContext(): boolean {
  return contexts.length > 0;
}

function hasComposerContent(): boolean {
  return inputEl.value.trim().length > 0 || hasAttachedContext() || images.length > 0;
}

function updateSendState(): void {
  const streaming = ui.status === "streaming";
  const ready = hasComposerContent() && !streaming;
  sendBtn.classList.toggle("ready", ready);
  sendBtn.classList.toggle("is-idle", !hasComposerContent() && !streaming);
  sendBtn.setAttribute("aria-disabled", String(!hasComposerContent() && !streaming));
}

/** "2m 15s" style elapsed label for the current run; "" when idle. */
function runElapsed(): string {
  const started = ui.runStartedAt;
  if (ui.status !== "streaming" || typeof started !== "number") return "";
  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** Keep the elapsed clock ticking exactly while a run is active. */
function syncRunTimer(): void {
  const running = ui.status === "streaming" && typeof ui.runStartedAt === "number";
  if (!running) {
    if (runTimer !== undefined) {
      window.clearInterval(runTimer);
      runTimer = undefined;
    }
    return;
  }
  if (runTimer !== undefined) return;
  runTimer = window.setInterval(() => {
    if (!runElapsed()) {
      syncRunTimer();
      return;
    }
    // Repaint through renderStatus so the extension's own status text and the
    // elapsed label stay in sync while the clock ticks.
    renderStatus();
  }, 1000);
}

function renderStatus(): void {
  sessionNameEl.textContent = ui.sessionName || "";
  sessionNameEl.title = ui.sessionFile || ui.sessionId || "";

  const streaming = ui.status === "streaming";
  // Defer screen-reader announcements while tokens are streaming in; the
  // transcript is re-rendered many times per second.
  messagesEl.setAttribute("aria-busy", String(streaming));
  sendIcon.classList.toggle("hidden", streaming);
  stopIcon.classList.toggle("hidden", !streaming);
  sendBtn.title = streaming ? "Stop (Esc)" : "Send (Enter)";
  sendBtn.setAttribute("aria-label", streaming ? "Stop" : "Send");
  sendBtn.classList.toggle("is-stop", streaming);
  renderHint();

  let statusText = "";
  if (ui.status === "starting") statusText = "Starting PiG...";
  else if (ui.status === "streaming") statusText = "PiG is working...";
  else if (ui.status === "error") statusText = "PiG error";
  if (ui.extensionStatus) statusText = ui.extensionStatus;
  const elapsed = runElapsed();
  if (elapsed) statusText = `${statusText} ${elapsed}`;
  statusEl.textContent = statusText;
  statusEl.className = `status${ui.status === "error" ? " error" : ""}`;
  syncRunTimer();

  const queued = queuedCount();
  queueEl.classList.toggle("hidden", queued === 0);
  queueEl.textContent = queued ? `Queue ${queued} · clear` : "";
  queueEl.title = queued ? "Click to clear · Ctrl+Enter sends the queue now" : "";
  queueEl.setAttribute("aria-label", queueEl.title);

  const parts: string[] = [];
  if (ui.usage?.total) parts.push(`${formatTokens(ui.usage.total)} tokens`);
  if (ui.usage?.cost) parts.push(`$${ui.usage.cost < 0.01 ? ui.usage.cost.toFixed(4) : ui.usage.cost.toFixed(2)}`);
  if (ui.usage?.contextPercent !== undefined) {
    parts.push(`Context ${ui.usage.contextPercent.toFixed(ui.usage.contextPercent < 1 ? 2 : 0)}%`);
  }
  usageEl.textContent = parts.join(" · ");
  usageEl.title =
    ui.usage?.contextTokens !== undefined && ui.usage?.contextWindow
      ? `${ui.usage.contextTokens} / ${ui.usage.contextWindow} tokens`
      : "";
  updateSendState();
}

function applyStatePatch(patch: Partial<UiState>): void {
  Object.assign(ui, patch);
  if (patch.models || patch.model) renderModelSelect();
  if (patch.thinkingLevels || patch.thinkingLevel) renderThinkingSelect();
  // Presence matters, not truthiness: the host sends `undefined` to clear
  // fields such as sessionName or extensionStatus.
  if (
    "status" in patch ||
    "queue" in patch ||
    "usage" in patch ||
    "extensionStatus" in patch ||
    "sessionName" in patch ||
    "sessionFile" in patch ||
    "sessionId" in patch ||
    "runStartedAt" in patch
  ) {
    renderStatus();
  }
  if ("showThinking" in patch) {
    for (const item of items) {
      if (item.kind === "assistant") updateItem(item);
    }
  }
}

/** Repaint the context chips above the composer. */
function renderContexts(): void {
  for (const previous of Array.from(contextsEl.querySelectorAll(".context-chip"))) previous.remove();
  const chips: Array<{ context: ChatContext; auto: boolean }> = [];
  const automatic = visibleAutoContext();
  if (automatic) chips.push({ context: automatic, auto: true });
  for (const context of visibleContexts(automatic)) chips.push({ context, auto: false });
  // A focused file that is already pinned (or shown as the selection chip) is
  // not offered again.
  const offered =
    autoSuggestion &&
    !contexts.some((existing) => existing.path.toLowerCase() === autoSuggestion!.path.toLowerCase()) &&
    !(automatic && automatic.path.toLowerCase() === autoSuggestion.path.toLowerCase())
      ? autoSuggestion
      : undefined;
  for (const { context, auto } of chips) {
    const chip = div(`context-chip${auto ? " auto" : ""}`);
    chip.dataset.contextKey = contextKey(context);
    if (auto) chip.title = "Follows the selection in the editor";
    if (context.kind === "selection") {
      // A pinned excerpt rather than the whole file; the line range in the
      // label says which lines.
      chip.classList.add("selection");
      const pin = document.createElement("span");
      pin.className = "chip-pin";
      pin.title = "Selected lines";
      pin.innerHTML =
        '<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M11.4 1.8a.8.8 0 0 1 1.1 0l1.7 1.7a.8.8 0 0 1 0 1.1l-2.2 2.2.2 3.1a.8.8 0 0 1-1.4.6L7.6 7.3l-3.2 3.2a.8.8 0 0 1-1-1.2l3.2-3.2L3.4 3a.8.8 0 0 1 .6-1.4l3.1.2 2.2-2.2Z"/></svg>';
      chip.append(pin);
    }
    const icon = fileIcon({
      path: context.path,
      icon: auto ? autoIcon : contextIcons.get(contextIconKey(context)),
    });
    icon.classList.add("chip-file-icon");
    const label = document.createElement("span");
    label.className = "context-label";
    const suffix =
      context.kind === "selection" ? `:${context.startLine ?? "?"}-${context.endLine ?? "?"}` : "";
    label.textContent = `${basename(context.path)}${suffix}`;
    label.title = `${context.kind === "selection" ? "Selection" : "File"}: ${context.path} (click to open)`;
    label.addEventListener("click", () => {
      vscode.postMessage({
        t: "openFile",
        path: context.path,
        search: context.kind === "selection" ? context.text : undefined,
      });
      inputEl.focus();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "context-remove";
    remove.textContent = "×";
    remove.title = auto ? "Dismiss automatic context" : "Remove";
    remove.addEventListener("click", () => {
      if (auto) {
        // Hide exactly this editor context; switching files or making another
        // selection brings the automatic chip back.
        autoDismissedKey = contextKey(context);
        autoContext = undefined;
        autoIcon = undefined;
        renderContexts();
        inputEl.focus();
        return;
      }
      const key = contextKey(context);
      contexts = contexts.filter((existing) => contextKey(existing) !== key);
      if (!contexts.some((existing) => contextIconKey(existing) === contextIconKey(context))) {
        contextIcons.delete(contextIconKey(context));
      }
      renderContexts();
      inputEl.focus();
      saveWebviewState();
    });
    chip.append(icon, label, remove);
    contextsEl.appendChild(chip);
  }
  if (offered) {
    // Suggestion chip: a leading "+" confirms it, the trailing "×" turns it
    // down. It is not part of the message until the user confirms.
    const chip = div("context-chip suggest");
    chip.dataset.contextKey = contextKey(offered);
    chip.title = `${offered.path} — add this file to the context?`;
    const add = document.createElement("button");
    add.type = "button";
    add.className = "context-add suggest-add";
    add.textContent = "+";
    add.title = "Add this file to the context";
    add.addEventListener("click", confirmSuggestion);
    const icon = fileIcon({ path: offered.path, icon: autoIcon });
    icon.classList.add("chip-file-icon");
    const label = document.createElement("span");
    label.className = "context-label";
    label.textContent = basename(offered.path);
    label.title = `${offered.path} (click to open)`;
    label.addEventListener("click", () => {
      vscode.postMessage({ t: "openFile", path: offered.path });
      inputEl.focus();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "context-remove";
    remove.textContent = "×";
    remove.title = "Don't add this file";
    remove.addEventListener("click", dismissSuggestion);
    chip.append(add, icon, label, remove);
    contextsEl.appendChild(chip);
  }
  contextsEl.classList.toggle("hidden", chips.length === 0 && !offered);
  updateSendState();
}

const contextIcons = new Map<string, FileIconInfo>();

function contextIconKey(context: ChatContext): string {
  return context.path.toLowerCase();
}

function flashContextChip(context: ChatContext): void {
  const key = contextKey(context);
  const chip = Array.from(contextsEl.querySelectorAll<HTMLElement>(".context-chip")).find(
    (candidate) => candidate.dataset.contextKey === key
  );
  if (!chip) return;
  chip.classList.remove("flash");
  void chip.offsetWidth;
  chip.classList.add("flash");
  window.setTimeout(() => chip.classList.remove("flash"), 600);
}

/** Mirror the host's single automatic chip: selection first, then the file. */
function applyAutoContext(
  context: ChatContext | undefined,
  icon?: FileIconInfo,
  suggestion?: ChatContext
): void {
  autoIcon = icon;
  if (!context) {
    autoContext = undefined;
    // The editor moved on; allow the same context to show again if it returns.
    autoDismissedKey = undefined;
    manualOverrideKey = undefined;
  } else {
    const key = contextKey(context);
    if (autoDismissedKey && autoDismissedKey !== key) autoDismissedKey = undefined;
    // A moved selection lets the automatic chip take its file back.
    if (manualOverrideKey && manualOverrideKey !== key) manualOverrideKey = undefined;
    if (autoDismissedKey === key) {
      // Still the exact context the user dismissed; keep it hidden.
      autoContext = undefined;
    } else {
      autoContext = context;
    }
  }
  // The focused-file suggestion only appears while there is no selection chip.
  if (!context && suggestion) {
    const key = contextKey(suggestion);
    if (suggestionDismissedKey && suggestionDismissedKey !== key) suggestionDismissedKey = undefined;
    autoSuggestion = suggestionDismissedKey === key ? undefined : suggestion;
  } else {
    autoSuggestion = undefined;
  }
  renderContexts();
}

/** Attach the offered file as a normal chip, then clear the suggestion. */
function confirmSuggestion(): void {
  if (!autoSuggestion) return;
  addContext(autoSuggestion, autoIcon);
  autoSuggestion = undefined;
  renderContexts();
  inputEl.focus();
}

/** Turn down the offered file; the same one stays hidden until focus moves. */
function dismissSuggestion(): void {
  if (!autoSuggestion) return;
  suggestionDismissedKey = contextKey(autoSuggestion);
  autoSuggestion = undefined;
  renderContexts();
  inputEl.focus();
}

function addContext(context: ChatContext, icon?: FileIconInfo): void {
  if (icon) contextIcons.set(contextIconKey(context), icon);
  const key = contextKey(context);
  const existingIndex = contexts.findIndex((existing) => contextKey(existing) === key);
  if (existingIndex >= 0) {
    // Already attached: point at the chip instead of quietly doing nothing.
    flashContextChip(contexts[existingIndex]);
    return;
  }
  // A file contributes at most one chip: attaching the whole file replaces a
  // selection from it, and attaching another selection replaces the previous
  // range.
  const pathKey = context.path.toLowerCase();
  contexts = contexts.filter((existing) => existing.path.toLowerCase() !== pathKey);
  // Pinning a file while its selection chip is showing: the explicit action
  // wins until the selection moves on.
  if (autoContext && autoContext.path.toLowerCase() === pathKey) {
    manualOverrideKey = contextKey(autoContext);
  }
  contexts.push(context);
  renderContexts();
  saveWebviewState();
}

/**
 * The automatic editor chip to show. The selection replaces a manual chip for
 * the same file — unless that chip covers the exact same range, or was added
 * after this selection appeared, in which case the user's own chip wins until
 * the selection moves.
 */
function visibleAutoContext(): ChatContext | undefined {
  if (!autoContext) return undefined;
  const key = contextKey(autoContext);
  const pathKey = autoContext.path.toLowerCase();
  const pinned = contexts.filter((existing) => existing.path.toLowerCase() === pathKey);
  if (!pinned.length) return autoContext;
  // A chip the user added while this selection was showing wins; removing it
  // lets the automatic chip come back without changing the selection.
  if (manualOverrideKey === key) return undefined;
  if (pinned.some((existing) => contextKey(existing) === key)) return undefined;
  return autoContext;
}

/** Manual chips that are actually shown; a visible automatic chip replaces a
 * same-file one, so no file ever contributes two chips. */
function visibleContexts(automatic: ChatContext | undefined): ChatContext[] {
  if (!automatic) return contexts.slice();
  const pathKey = automatic.path.toLowerCase();
  return contexts.filter((context) => context.path.toLowerCase() !== pathKey);
}

/**
 * The automatic editor chip that should ride along with this message, or
 * undefined. A builtin slash command or a shell escape stays a command unless
 * the user pinned context by hand; the chip alone never changes what a command
 * means.
 */
function autoContextForSend(
  text: string,
  automatic: ChatContext | undefined,
  pinned: ChatContext[]
): ChatContext | undefined {
  if (!automatic) return undefined;
  const trimmed = text.trim();
  const slash = /^\/(\S+)/.exec(trimmed);
  const builtin = slash ? BUILTIN_COMMANDS.some((command) => command.name === slash[1]) : false;
  if (!pinned.length && (builtin || trimmed.startsWith("!"))) return undefined;
  return automatic;
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const MAX_TOTAL_IMAGE_BYTES = 9 * 1024 * 1024;
const MAX_IMAGES = 8;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function isImageFile(file: File): boolean {
  const type = (file.type || "").toLowerCase();
  if (type === "image/svg+xml") return false;
  if (IMAGE_MIME_TYPES.has(type)) return true;
  const dot = file.name.lastIndexOf(".");
  const extension = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
  return IMAGE_EXTENSIONS.has(extension);
}

function imageDataUrl(image: ChatImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

function renderImages(): void {
  if (!imagesEl) return;
  imagesEl.innerHTML = "";
  imagesEl.classList.toggle("hidden", images.length === 0);
  images.forEach((image, index) => {
    const chip = div("image-chip");
    const img = document.createElement("img");
    img.src = imageDataUrl(image);
    img.alt = image.name || "attached image";
    img.title = image.name || "Attached image";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "image-remove";
    remove.textContent = "×";
    remove.title = "Remove image";
    remove.addEventListener("click", () => {
      images.splice(index, 1);
      renderImages();
      inputEl.focus();
    });
    chip.append(img, remove);
    imagesEl.appendChild(chip);
  });
  updateSendState();
}

function addImage(image: ChatImage): void {
  const total = images.reduce((sum, existing) => sum + existing.data.length, 0);
  if (images.length >= MAX_IMAGES) {
    showToast("warning", `You can attach up to ${MAX_IMAGES} images.`);
    return;
  }
  if (total + image.data.length > MAX_TOTAL_IMAGE_BYTES) {
    showToast("warning", "The attached images are too large together.");
    return;
  }
  images.push(image);
  renderImages();
}

function readImageFile(file: File): Promise<ChatImage | undefined> {
  if (file.size > MAX_IMAGE_BYTES) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        resolve(undefined);
        return;
      }
      const meta = result.slice(0, comma);
      const mime = /^data:([^;]+);base64$/i.exec(meta)?.[1];
      resolve({
        data: result.slice(comma + 1),
        mimeType: mime || file.type || "image/png",
        name: file.name || "pasted image",
      });
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

function closeSessionPanel(): void {
  sessionPanelEl?.classList.add("hidden");
}

function openSessionPanel(): void {
  if (!sessionPanelEl || !sessionListEl) return;
  sessionPanelEl.classList.remove("hidden");
  sessionListEl.innerHTML = "";
  const loading = div("session-empty");
  loading.textContent = "Loading sessions…";
  sessionListEl.appendChild(loading);
  vscode.postMessage({ t: "listSessions" });
}

function renderSessionList(sessions: SessionInfo[]): void {
  if (!sessionListEl) return;
  sessionListEl.innerHTML = "";
  if (!sessions.length) {
    const empty = div("session-empty");
    empty.textContent = "No saved sessions for this project yet.";
    sessionListEl.appendChild(empty);
    return;
  }
  for (const session of sessions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `session-item${session.current ? " active" : ""}`;
    const title = div("session-title");
    title.textContent =
      session.name || session.preview || basename(session.path).replace(/\.jsonl$/i, "");
    title.title = session.path;
    const meta = div("session-meta");
    meta.textContent = [session.relative || "", session.current ? "current" : ""]
      .filter(Boolean)
      .join(" · ");
    button.append(title, meta);
    button.addEventListener("click", () => {
      closeSessionPanel();
      vscode.postMessage({ t: "resumeSession", path: session.path });
    });
    sessionListEl.appendChild(button);
  }
}

function autoResize(): void {
  inputEl.style.height = "auto";
  const next = Math.min(220, Math.max(32, inputEl.scrollHeight));
  inputEl.style.height = `${next}px`;
  inputPlaceholderEl.classList.toggle("hidden", inputEl.value.length > 0);
}

const BUILTIN_COMMANDS = [
  { name: "new", description: "Start a new session" },
  { name: "compact", description: "Compact the current context" },
  { name: "resume", description: "Resume a previous session" },
  { name: "model", description: "Switch models" },
  { name: "help", description: "List available commands" },
  { name: "settings", description: "Open PiG settings" },
];

function closeMenu(): void {
  menuMode = null;
  menuEntries = [];
  menuIndex = 0;
  menuApplyOnResults = false;
  menuEl.classList.add("hidden");
  menuEl.innerHTML = "";
}

interface FileIconSpec {
  label: string;
  background: string;
  color?: string;
}

const FILE_ICONS: Record<string, FileIconSpec> = {
  ts: { label: "TS", background: "#3178c6" },
  tsx: { label: "TS", background: "#3178c6" },
  mts: { label: "TS", background: "#3178c6" },
  cts: { label: "TS", background: "#3178c6" },
  js: { label: "JS", background: "#d4b106", color: "#1f1f1f" },
  jsx: { label: "JS", background: "#d4b106", color: "#1f1f1f" },
  mjs: { label: "JS", background: "#d4b106", color: "#1f1f1f" },
  cjs: { label: "JS", background: "#d4b106", color: "#1f1f1f" },
  json: { label: "{}", background: "#b8a02c", color: "#1f1f1f" },
  jsonc: { label: "{}", background: "#b8a02c", color: "#1f1f1f" },
  md: { label: "MD", background: "#519aba" },
  mdx: { label: "MD", background: "#519aba" },
  py: { label: "PY", background: "#3572a5" },
  rs: { label: "RS", background: "#b7410e" },
  go: { label: "GO", background: "#00add8", color: "#10242b" },
  java: { label: "J", background: "#b07219" },
  kt: { label: "KT", background: "#a97bff", color: "#1f1f1f" },
  c: { label: "C", background: "#5c6bc0" },
  h: { label: "H", background: "#5c6bc0" },
  cpp: { label: "C+", background: "#5c6bc0" },
  cc: { label: "C+", background: "#5c6bc0" },
  cxx: { label: "C+", background: "#5c6bc0" },
  hpp: { label: "H+", background: "#5c6bc0" },
  cs: { label: "C#", background: "#68217a" },
  css: { label: "#", background: "#519aba" },
  scss: { label: "S", background: "#c6538c" },
  sass: { label: "S", background: "#c6538c" },
  less: { label: "L", background: "#1d365d" },
  html: { label: "<>", background: "#e37933" },
  htm: { label: "<>", background: "#e37933" },
  vue: { label: "V", background: "#41b883", color: "#10242b" },
  svelte: { label: "S", background: "#ff3e00" },
  xml: { label: "<>", background: "#e37933" },
  svg: { label: "SVG", background: "#a074c4" },
  png: { label: "IMG", background: "#a074c4" },
  jpg: { label: "IMG", background: "#a074c4" },
  jpeg: { label: "IMG", background: "#a074c4" },
  gif: { label: "IMG", background: "#a074c4" },
  webp: { label: "IMG", background: "#a074c4" },
  ico: { label: "IMG", background: "#a074c4" },
  bmp: { label: "IMG", background: "#a074c4" },
  sh: { label: "$", background: "#4e9a06" },
  bash: { label: "$", background: "#4e9a06" },
  zsh: { label: "$", background: "#4e9a06" },
  fish: { label: "$", background: "#4e9a06" },
  ps1: { label: "PS", background: "#012456" },
  bat: { label: "B", background: "#4e9a06" },
  cmd: { label: "B", background: "#4e9a06" },
  yml: { label: "Y", background: "#9d6db3" },
  yaml: { label: "Y", background: "#9d6db3" },
  toml: { label: "T", background: "#9d6db3" },
  ini: { label: "I", background: "#9d6db3" },
  conf: { label: "C", background: "#6d8086" },
  env: { label: "ENV", background: "#6d8086" },
  sql: { label: "DB", background: "#dad8d8", color: "#1f1f1f" },
  rb: { label: "RB", background: "#701516" },
  php: { label: "PH", background: "#4f5d95" },
  swift: { label: "SW", background: "#f05138" },
  lua: { label: "LU", background: "#000080" },
  lock: { label: "LK", background: "#6e7681" },
  txt: { label: "T", background: "#6e7681" },
};

const loadedIconFonts = new Set<string>();

function ensureFileIconFonts(fonts: FileIconFont[]): void {
  for (const font of fonts) {
    if (!font.fontId || loadedIconFonts.has(font.fontId)) continue;
    loadedIconFonts.add(font.fontId);
    const style = document.createElement("style");
    style.dataset.pigFileIconFont = font.fontId;
    style.textContent = `@font-face{font-family:"${font.family}";src:url("${font.uri}") format("${
      font.format || "woff"
    }");font-display:block;}`;
    document.head.appendChild(style);
  }
}

function fileIcon(entry: { path: string; icon?: FileIconInfo }): HTMLElement {
  const resolved = entry.icon;
  if (resolved?.kind === "font" && resolved.family && resolved.character) {
    const glyph = document.createElement("span");
    glyph.className = "menu-file-icon glyph";
    glyph.style.fontFamily = `"${resolved.family}"`;
    if (resolved.color) glyph.style.color = resolved.color;
    glyph.textContent = resolved.character;
    return glyph;
  }
  if (resolved?.kind === "image" && resolved.uri) {
    const image = document.createElement("img");
    image.className = "menu-file-icon image";
    image.src = resolved.uri;
    image.alt = "";
    image.loading = "lazy";
    return image;
  }

  const name = basename(entry.path).toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  const icon = document.createElement("span");
  icon.className = "menu-file-icon";
  const spec = FILE_ICONS[ext];
  if (spec) {
    icon.textContent = spec.label;
    icon.style.background = spec.background;
    if (spec.color) icon.style.color = spec.color;
    if (spec.label.length > 2) icon.classList.add("wide");
    return icon;
  }
  icon.classList.add("plain");
  icon.innerHTML =
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" opacity=".85" d="M4.5 1.5h4.6L12.5 4.9v9.1a.5.5 0 0 1-.5.5H4.5a.5.5 0 0 1-.5-.5v-12a.5.5 0 0 1 .5-.5Z"/><path fill="currentColor" opacity=".45" d="M9.3 2.4v2.8h2.8L9.3 2.4Z"/></svg>';
  return icon;
}

/** File icon, basename, muted directory and the "recently opened" marker. */
function appendFileOption(
  row: HTMLElement,
  entry: { path: string; icon?: FileIconInfo; recent?: boolean; depth?: number }
): void {
  // Inside the tree the folder rows already show where a file lives, so the
  // path suffix is dropped and the row is indented to sit under its folder.
  const depth = entry.depth;
  const inTree = depth !== undefined;
  if (inTree) row.style.paddingLeft = `${9 + depth * 12 + 15}px`;
  const label = div("menu-file");
  const name = document.createElement("span");
  name.className = "menu-file-name";
  name.textContent = basename(entry.path);
  name.title = entry.path;
  label.append(name);
  const dir = dirname(entry.path);
  if (dir && !inTree) {
    const directory = document.createElement("span");
    directory.className = "menu-file-dir";
    directory.textContent = dir;
    label.append(directory);
  }
  row.append(fileIcon(entry), label);
  if (entry.recent) {
    const recent = document.createElement("span");
    recent.className = "menu-recent";
    recent.title = "Recently opened";
    recent.innerHTML =
      '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path fill="currentColor" d="M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm0 1.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Zm0 1.5a.75.75 0 0 1 .75.75v2.44l1.72 1.15a.75.75 0 1 1-.83 1.25L7.5 8.55A.75.75 0 0 1 7.25 8V5.75A.75.75 0 0 1 8 5Z"/></svg>';
    row.append(recent);
  }
}

/** Folder glyph for a tree row; open when the folder is expanded. */
function folderIcon(expanded: boolean): HTMLElement {
  const icon = document.createElement("span");
  icon.className = `menu-folder-icon${expanded ? " expanded" : ""}`;
  icon.innerHTML = expanded
    ? '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" opacity=".85" d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3.4l1.3 1.5h6.3a1 1 0 0 1 1 1V6H1.5V3.5Z"/><path fill="currentColor" opacity=".55" d="M1.5 6.8h13.6l-1.2 6a1 1 0 0 1-1 .8H3.6a1 1 0 0 1-1-.8l-1.1-6Z"/></svg>'
    : '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" opacity=".85" d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3.4l1.3 1.5h6.3a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7.5Z"/></svg>';
  return icon;
}

/** Chevron for a tree row; points down when the folder is expanded. */
function chevronIcon(expanded: boolean): HTMLElement {
  const chevron = document.createElement("span");
  chevron.className = `menu-chevron${expanded ? " expanded" : ""}`;
  chevron.innerHTML =
    '<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M6 4.2 10.2 8 6 11.8Z"/></svg>';
  return chevron;
}

/** A folder row in the `@` tree: chevron, folder icon, name, file count. */
function appendDirOption(row: HTMLElement, entry: Extract<MenuEntry, { kind: "dir" }>): void {
  row.style.paddingLeft = `${9 + entry.depth * 12}px`;
  row.classList.add("dir-row");
  row.title = `${entry.path} (${entry.count} ${entry.count === 1 ? "file" : "files"})`;
  const label = div("menu-file");
  const name = document.createElement("span");
  name.className = "menu-file-name";
  name.textContent = basename(entry.path);
  label.append(name);
  row.append(chevronIcon(entry.expanded), folderIcon(entry.expanded), label);
}

interface TreeNode {
  name: string;
  path: string;
  dirs: Map<string, TreeNode>;
  files: FileMentionItem[];
  /** Files in this folder and everything under it. */
  count: number;
}

function newTreeNode(name: string, nodePath: string): TreeNode {
  return { name, path: nodePath, dirs: new Map(), files: [], count: 0 };
}

/** Build the folder tree from a flat file list; folders sort before files. */
function buildTree(files: FileMentionItem[]): TreeNode {
  const root = newTreeNode("", "");
  for (const file of files) {
    const parts = file.path.split(/[\\/]/).filter(Boolean);
    let node = root;
    node.count += 1;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const name = parts[index];
      let child = node.dirs.get(name);
      if (!child) {
        child = newTreeNode(name, parts.slice(0, index + 1).join("/"));
        node.dirs.set(name, child);
      }
      child.count += 1;
      node = child;
    }
    node.files.push(file);
  }
  return root;
}

/**
 * Flatten the tree into rows, skipping closed folders. Only the top level is
 * open by default, so the list stays short and the deeper levels are a click
 * away; whatever the user toggles is remembered in `dirOpenOverrides`.
 */
function flattenTree(node: TreeNode, depth: number, out: MenuEntry[]): void {
  const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const dir of dirs) {
    const expanded = dirOpenOverrides.get(dir.path) ?? depth === 0;
    out.push({ kind: "dir", path: dir.path, depth, expanded, count: dir.count });
    if (expanded) flattenTree(dir, depth + 1, out);
  }
  for (const file of [...node.files].sort((a, b) => a.path.localeCompare(b.path))) {
    out.push({ kind: "file", path: file.path, icon: file.icon, recent: file.recent, depth });
  }
}

/** First row a keyboard user should land on: a file if there is one. */
function firstSelectableIndex(): number {
  const index = menuEntries.findIndex((entry) => entry.kind !== "dir");
  return index >= 0 ? index : 0;
}

/** Next selectable row, skipping folder rows, wrapping around the list. */
function stepSelectable(from: number, direction: 1 | -1): number {
  if (!menuEntries.length) return from;
  for (let step = 1; step <= menuEntries.length; step += 1) {
    const index = (from + direction * step + menuEntries.length * step) % menuEntries.length;
    if (menuEntries[index].kind !== "dir") return index;
  }
  return from;
}

/** Index of the first visible file row, or -1 when every row is a folder. */
function firstFileIndex(): number {
  return menuEntries.findIndex((entry) => entry.kind === "file");
}

/**
 * Open folders until a file row is visible. Used when Enter was pressed before
 * the tree arrived: the deferred selection must land on a file instead of
 * collapsing whichever folder happens to be the first row.
 */
function revealFirstFile(): number {
  let index = firstFileIndex();
  while (index < 0) {
    const closed = menuEntries.find(
      (entry): entry is Extract<MenuEntry, { kind: "dir" }> =>
        entry.kind === "dir" && !entry.expanded
    );
    if (!closed) break;
    dirOpenOverrides.set(closed.path, true);
    rebuildTree();
    index = firstFileIndex();
  }
  return index;
}

function renderMenu(): void {
  menuEl.innerHTML = "";
  if (!menuMode || !menuEntries.length) {
    menuEl.classList.add("hidden");
    return;
  }
  menuEl.classList.remove("hidden");
  menuEntries.forEach((entry, index) => {
    const row = div(`menu-row${index === menuIndex ? " active" : ""}`);
    row.setAttribute("role", "option");
    if (entry.kind === "slash") {
      const name = document.createElement("span");
      name.className = "menu-name";
      name.textContent = `/${entry.name}`;
      const description = document.createElement("span");
      description.className = "menu-desc";
      description.textContent = entry.description || (entry.builtin ? "" : "PiG command");
      row.append(name, description);
    } else if (entry.kind === "dir") {
      row.setAttribute("aria-expanded", String(entry.expanded));
      appendDirOption(row, entry);
    } else {
      appendFileOption(row, entry);
    }
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("click", () => applyMenuEntry(index));
    menuEl.appendChild(row);
  });
  const active = menuEl.querySelector(".menu-row.active");
  if (active) active.scrollIntoView({ block: "nearest" });
}

function showSlashMenu(query: string): void {
  const needle = query.toLowerCase();
  const entries: MenuEntry[] = [];
  for (const builtin of BUILTIN_COMMANDS) {
    if (!needle || builtin.name.toLowerCase().includes(needle)) {
      entries.push({ kind: "slash", name: builtin.name, description: builtin.description, builtin: true });
    }
  }
  for (const command of ui.commands) {
    if (entries.some((entry) => entry.kind === "slash" && entry.name === command.name)) continue;
    if (!needle || command.name.toLowerCase().includes(needle)) {
      entries.push({ kind: "slash", name: command.name, description: command.description });
    }
  }
  menuEntries = entries.slice(0, 30);
  menuIndex = 0;

  if (!menuEntries.length) {
    closeMenu();
    return;
  }
  menuMode = "slash";
  renderMenu();
}

function showMentionMenu(query: string): void {
  menuMode = "mention";

  if (query !== mentionQuery) {
    menuEntries = [];
    menuIndex = 0;
    menuApplyOnResults = false;
    menuEl.innerHTML = "";
    menuEl.classList.add("hidden");
  }
  mentionQuery = query;
  if (mentionTimer) window.clearTimeout(mentionTimer);
  mentionTimer = window.setTimeout(() => {
    vscode.postMessage({ t: "searchFiles", query });
  }, 120);
}

/** Rebuild the rows from the last empty-query response, keeping the selection. */
function rebuildTree(): void {
  const previous = menuEntries[menuIndex];
  const previousPath = previous && previous.kind !== "slash" ? previous.path : undefined;
  menuEntries = [];
  flattenTree(buildTree(treeFiles), 0, menuEntries);
  const kept = previousPath
    ? menuEntries.findIndex((entry) => entry.kind !== "slash" && entry.path === previousPath)
    : -1;
  menuIndex = kept >= 0 ? kept : firstSelectableIndex();
  renderMenu();
}

function applyMenuEntry(index: number): void {
  const entry = menuEntries[index];
  if (!entry) return;
  if (entry.kind === "dir") {
    // Folders toggle in place; the menu stays open so the tree can be walked.
    dirOpenOverrides.set(entry.path, !entry.expanded);
    rebuildTree();
    return;
  }
  if (entry.kind === "slash") {
    if (entry.builtin) {
      inputEl.value = "";
      autoResize();
      closeMenu();
      vscode.postMessage({ t: "send", text: `/${entry.name}` });
    } else {
      const caret = inputEl.selectionStart ?? inputEl.value.length;
      const value = inputEl.value;
      const at = value.slice(0, caret).lastIndexOf("/");
      const start = at >= 0 ? at : caret;
      const next = `${value.slice(0, start)}/${entry.name} ${value.slice(caret)}`;
      inputEl.value = next;
      const position = start + entry.name.length + 2;
      inputEl.setSelectionRange(position, position);
      autoResize();
      closeMenu();
    }
    return;
  }

  const caret = inputEl.selectionStart ?? inputEl.value.length;
  const value = inputEl.value;
  const start = mentionStart >= 0 ? mentionStart : value.lastIndexOf("@", caret);
  const end = Math.max(caret, mentionEnd);
  if (start >= 0) {
    inputEl.value = `${value.slice(0, start)}${value.slice(end)}`.replace(/\s+$/, " ");
    autoResize();
  }
  addContext({ kind: "file", path: entry.path }, entry.icon);
  closeMenu();
  inputEl.focus();
}

function insertText(text: string, at?: number): void {
  const start = at ?? inputEl.selectionStart ?? inputEl.value.length;
  const end = at ?? inputEl.selectionEnd ?? start;
  const value = inputEl.value;
  inputEl.value = `${value.slice(0, start)}${text}${value.slice(end)}`;
  const position = start + text.length;
  inputEl.setSelectionRange(position, position);
  autoResize();
  updateSendState();
  inputEl.focus();
  saveWebviewState();
}

function updateMenusFromInput(): void {
  const caret = inputEl.selectionStart ?? inputEl.value.length;
  const before = inputEl.value.slice(0, caret);

  const slash = /^\/([a-zA-Z0-9:_-]*)$/.exec(before);
  if (slash) {
    mentionStart = -1;
    mentionEnd = -1;
    showSlashMenu(slash[1]);
    return;
  }

  const mention = /(^|[\s(])@([^\s@]*)$/.exec(before);
  if (mention) {
    mentionStart = before.lastIndexOf("@");
    mentionEnd = caret;
    menuMode = "mention";
    showMentionMenu(mention[2]);
    return;
  }

  closeMenu();
}

function flushComposer(target: "send" | "sendNow"): void {
  const value = inputEl.value;
  // Ctrl+Enter on an empty composer still flushes the queue while a run is
  // active; plain Enter only queues once there is something to send. The
  // automatic editor chip alone never makes an empty composer sendable.
  const sendsQueue = target === "sendNow" && ui.status === "streaming" && queuedCount() > 0;
  if (!value.trim() && !hasAttachedContext() && images.length === 0 && !sendsQueue) return;
  // Send exactly what the chip row shows: a visible automatic chip replaces a
  // manual chip for the same file, so that file contributes one context.
  const automatic = visibleAutoContext();
  const pinned = visibleContexts(automatic);
  vscode.postMessage({
    t: target,
    text: value,
    contexts: pinned,
    autoContext: autoContextForSend(value, automatic, pinned),
    images: images.slice(),
  });
  inputEl.value = "";
  contexts = [];
  images = [];
  renderContexts();
  renderImages();
  autoResize();
  closeMenu();
  inputEl.focus();
  saveWebviewState();
}

function submit(): void {
  flushComposer("send");
}

function submitNow(): void {
  flushComposer("sendNow");
}

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  const message = event.data;
  if (!message || typeof (message as any).t !== "string") return;
  switch (message.t) {
    case "snapshot":
      ui = message.state;
      items = message.items;
      liveBlocks.clear();
      renderAll();
      if (!restoredScroll) {
        restoredScroll = true;
        if (typeof savedState.scrollTop === "number" && savedState.pinnedToBottom === false) {
          messagesEl.scrollTop = savedState.scrollTop;
          updateJumpButton();
        }
        savedState.scrollTop = undefined;
        savedState.pinnedToBottom = undefined;
      }
      renderModelSelect();
      renderThinkingSelect();
      renderStatus();
      break;
    case "state.patch":
      applyStatePatch(message.patch);
      break;
    case "items.add":
      for (const item of message.items) {
        items.push(item);
        appendItem(item);
      }
      break;
    case "item.update": {
      const index = items.findIndex((candidate) => candidate.id === message.item.id);
      if (index >= 0) items[index] = message.item;
      else items.push(message.item);
      if (message.item.kind === "assistant") liveBlocks.delete(message.item.id);
      updateItem(message.item);
      break;
    }
    case "items.clear":
      items = [];
      listEl.innerHTML = "";
      elementById.clear();
      liveBlocks.clear();
      images = [];
      renderImages();
      updateEmptyState();
      break;
    case "assistant.delta": {
      const item = items.find((candidate) => candidate.id === message.id);
      if (!item || item.kind !== "assistant") return;
      let blocks = liveBlocks.get(message.id);
      if (!blocks) {
        blocks = new Map();
        liveBlocks.set(message.id, blocks);
      }
      let block = blocks.get(message.blockIndex);
      if (!block || message.start) {
        block = { type: message.blockType, text: "" };
        blocks.set(message.blockIndex, block);
      }
      if (message.delta) block.text += message.delta;
      block.streaming = message.end ? false : true;
      item.streaming = true;
      item.blocks = [...blocks.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, value]) => ({ ...value }));
      scheduleAssistant(message.id);
      break;
    }
    case "toast":
      showToast(message.level, message.message);
      break;
    case "insertText":
      insertText(message.text);
      break;
    case "focusComposer":
      inputEl.focus();
      break;
    case "mention.results":
      ensureFileIconFonts(message.fonts || []);
      if (menuMode === "mention" && message.query === mentionQuery) {
        if (!message.items.length) {
          closeMenu();
          break;
        }
        if (mentionQuery) {
          // A typed query keeps the host's relevance ranking, which a tree
          // would destroy: show the best matches flat.
          menuEntries = message.items.map((item) => ({
            kind: "file",
            path: item.path,
            icon: item.icon,
            recent: item.recent,
          }));
          menuIndex = 0;
          renderMenu();
        } else {
          treeFiles = message.items;
          rebuildTree();
        }
        if (menuApplyOnResults) {
          menuApplyOnResults = false;
          const index = revealFirstFile();
          if (index >= 0) applyMenuEntry(index);
        }
      }
      break;
    case "fileIcons.fonts":
      ensureFileIconFonts(message.fonts);
      break;
    case "context.add":
      ensureFileIconFonts(message.fonts || []);
      addContext(message.context, message.icon);
      inputEl.focus();
      break;
    case "context.auto":
      ensureFileIconFonts(message.fonts || []);
      applyAutoContext(message.context, message.icon, message.suggestion);
      break;
    case "contexts.clear":
      contexts = [];
      renderContexts();
      saveWebviewState();
      break;
    case "image.add":
      addImage(message.image);
      inputEl.focus();
      break;
    case "sessions":
      if (sessionPanelEl && !sessionPanelEl.classList.contains("hidden")) {
        renderSessionList(message.sessions);
      }
      break;
    case "scrollToBottom":
      scrollToBottom(true);
      break;
    default:
      break;
  }
});

const MAX_TEXT_ATTACHMENT = 512 * 1024;

const TEXT_ATTACHMENT_EXTENSIONS = new Set([
  ".c", ".cc", ".cfg", ".conf", ".cpp", ".cs", ".css", ".csv", ".env", ".go", ".gradle",
  ".h", ".hpp", ".html", ".ini", ".java", ".js", ".json", ".jsonc", ".jsx", ".kt", ".less",
  ".log", ".lua", ".md", ".mjs", ".php", ".properties", ".ps1", ".py", ".rb", ".rs", ".sass",
  ".scss", ".sh", ".sql", ".svg", ".svelte", ".swift", ".toml", ".ts", ".tsx", ".txt", ".vue",
  ".xml", ".yaml", ".yml",
]);

function isTextAttachment(file: File): boolean {
  const dot = file.name.lastIndexOf(".");
  const extension = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
  if (TEXT_ATTACHMENT_EXTENSIONS.has(extension)) return true;
  const type = (file.type || "").toLowerCase();
  return (
    type.startsWith("text/") ||
    type === "application/json" ||
    type === "application/xml" ||
    type === "image/svg+xml" ||
    (type.startsWith("image/") && type.endsWith("+xml")) ||
    type.endsWith("+xml")
  );
}

function fileUriList(data: DataTransfer): string[] {
  const paths: string[] = [];
  for (const line of data.getData("text/uri-list").split(/\r?\n/)) {
    const value = line.trim();
    if (value && !value.startsWith("#") && /^file:\/\//i.test(value)) paths.push(value);
  }
  return paths;
}

function codeFilesList(data: DataTransfer): string[] {
  const raw = data.getData("CodeFiles");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function lookedLikeFilePaths(text: string): string[] | undefined {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  if (!lines.length || lines.length > 50) return undefined;
  return lines.every((line) => /^(file:\/\/|[a-z]:[\\/]|\/)/i.test(line)) ? lines : undefined;
}

function dataTransferFiles(data: DataTransfer): File[] {
  const files = Array.from(data.files || []);
  for (const item of Array.from(data.items || [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file && !files.includes(file)) files.push(file);
  }
  return files;
}

async function attachFromDataTransfer(data: DataTransfer, fallbackText?: string): Promise<void> {
  const paths = [...fileUriList(data), ...codeFilesList(data)];
  if (fallbackText) {
    const candidates = lookedLikeFilePaths(fallbackText);
    if (candidates) paths.push(...candidates);
  }
  const files: DroppedFile[] = [];
  let localImages = 0;
  for (const file of dataTransferFiles(data)) {
    const nativePath = (file as File & { path?: string }).path || "";
    if (typeof nativePath === "string" && nativePath) {
      paths.push(nativePath);
      continue;
    }
    if (isImageFile(file)) {
      const image = await readImageFile(file);
      if (image) {
        addImage(image);
        localImages += 1;
      } else {
        showToast("warning", `${file.name || "That image"} is too large (limit 8 MB).`);
      }
      continue;
    }
    if (file.size > MAX_TEXT_ATTACHMENT || !isTextAttachment(file)) {
      files.push({ name: file.name, binary: true });
      continue;
    }
    try {
      const text = await file.text();
      files.push({ name: file.name, text, binary: text.includes("\u0000") });
    } catch {
      files.push({ name: file.name, binary: true });
    }
  }
  if (!paths.length && !files.length && !fallbackText) {
    if (!localImages) showToast("warning", "No files found to attach.");
    return;
  }
  vscode.postMessage({ t: "attachFiles", paths, files, fallbackText });
}

function hasFileDrag(data: DataTransfer | null): boolean {
  if (!data) return false;
  const types = Array.from(data.types || []);
  return types.includes("Files") || types.includes("CodeFiles");
}

inputEl.addEventListener("paste", (event) => {
  const data = event.clipboardData;
  if (!data) return;
  const hasFiles = dataTransferFiles(data).length > 0;
  const hasFileUris = fileUriList(data).length > 0 || codeFilesList(data).length > 0;
  const pathText = hasFiles || hasFileUris ? undefined : lookedLikeFilePaths(data.getData("text/plain") || "");
  if (!hasFiles && !hasFileUris && !pathText) return;
  event.preventDefault();
  void attachFromDataTransfer(data, pathText ? data.getData("text/plain") : undefined);
});

let dragDepth = 0;
composerEl.addEventListener("dragenter", (event) => {
  if (!hasFileDrag(event.dataTransfer)) return;
  event.preventDefault();
  dragDepth += 1;
  composerEl.classList.add("drop-active");
});
composerEl.addEventListener("dragover", (event) => {
  if (!hasFileDrag(event.dataTransfer)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
});
composerEl.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) composerEl.classList.remove("drop-active");
});
composerEl.addEventListener("drop", (event) => {
  const data = event.dataTransfer;
  if (!data) return;
  const hasRefs =
    dataTransferFiles(data).length > 0 ||
    fileUriList(data).length > 0 ||
    codeFilesList(data).length > 0;
  dragDepth = 0;
  composerEl.classList.remove("drop-active");
  if (!hasRefs) return;
  event.preventDefault();
  void attachFromDataTransfer(data);
});

queueEl.addEventListener("click", () => {
  if (queueEl.classList.contains("hidden")) return;
  vscode.postMessage({ t: "clearQueue" });
});

sendBtn.addEventListener("click", () => {
  if (ui.status === "streaming") {
    vscode.postMessage({ t: "stop" });
    return;
  }
  if (!hasComposerContent()) {
    inputEl.focus();
    return;
  }
  submit();
});

newChatBtn.addEventListener("click", () => vscode.postMessage({ t: "command", name: "newChat" }));
historyBtn.addEventListener("click", () => {
  if (!sessionPanelEl || sessionPanelEl.classList.contains("hidden")) openSessionPanel();
  else closeSessionPanel();
});
sessionPanelCloseEl?.addEventListener("click", () => {
  closeSessionPanel();
  inputEl.focus();
});
settingsBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  if (settingsMenuEl.classList.contains("hidden")) openSettingsMenu();
  else closeSettingsMenu();
});

document.addEventListener("click", (event) => {
  if (!sessionPanelEl || sessionPanelEl.classList.contains("hidden")) return;
  const target = event.target as Node | null;
  if (target && (sessionPanelEl.contains(target) || historyBtn.contains(target))) return;
  closeSessionPanel();
});

document.addEventListener("keydown", (event) => {
  // The composer and pickers handle their own Escape first and preventDefault.
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (!settingsMenuEl.classList.contains("hidden")) {
    event.preventDefault();
    closeSettingsMenu();
    settingsBtn.focus();
    return;
  }
  if (addMenuEl && !addMenuEl.classList.contains("hidden")) {
    event.preventDefault();
    closeAddMenu();
    inputEl.focus();
    return;
  }
  if (sessionPanelEl && !sessionPanelEl.classList.contains("hidden")) {
    event.preventDefault();
    closeSessionPanel();
    return;
  }
  if (ui.status === "streaming") {
    event.preventDefault();
    vscode.postMessage({ t: "stop" });
  }
});

inputEl.addEventListener("input", () => {
  closeAddMenu();
  autoResize();
  updateMenusFromInput();
  updateSendState();
  saveWebviewState();
});

inputEl.addEventListener("keydown", (event) => {
  if (event.isComposing) return;

  // Ctrl/Cmd+Enter sends the draft and the queue right away, interrupting
  // the running turn. Plain Enter only queues while a run is in progress.
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    submitNow();
    return;
  }

  if (
    event.key === "ArrowUp" &&
    !menuMode &&
    !inputEl.value &&
    queuedCount() > 0
  ) {
    event.preventDefault();
    vscode.postMessage({ t: "takeBackQueue" });
    return;
  }

  if (menuMode) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (menuEntries.length) {
        menuIndex = stepSelectable(menuIndex, event.key === "ArrowDown" ? 1 : -1);
        renderMenu();
      }
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      // Expand or collapse a folder row; on file rows the key keeps moving
      // the caret in the composer like it always did.
      const entry = menuEntries[menuIndex];
      if (entry?.kind === "dir") {
        event.preventDefault();
        const expand = event.key === "ArrowRight";
        if (expand !== entry.expanded) {
          dirOpenOverrides.set(entry.path, expand);
          rebuildTree();
        }
        return;
      }
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      if (menuEntries.length) {
        applyMenuEntry(menuIndex);
      } else if (menuMode === "mention") {

        menuApplyOnResults = true;
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
      return;
    }
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    submit();
    return;
  }
  // Open popovers close before Escape is allowed to stop the run.
  if (event.key === "Escape" && !settingsMenuEl.classList.contains("hidden")) {
    event.preventDefault();
    closeSettingsMenu();
    return;
  }
  if (event.key === "Escape" && addMenuEl && !addMenuEl.classList.contains("hidden")) {
    event.preventDefault();
    closeAddMenu();
    return;
  }
  // The session panel closes before Escape is allowed to stop the run.
  const panelOpen = !!sessionPanelEl && !sessionPanelEl.classList.contains("hidden");
  if (event.key === "Escape" && !panelOpen && ui.status === "streaming") {
    event.preventDefault();
    vscode.postMessage({ t: "stop" });
  }
});

inputEl.addEventListener("blur", () => {
  window.setTimeout(() => {
    if (!menuEl.matches(":hover")) closeMenu();
  }, 150);
});

const modelPicker = new Picker(modelPickerEl, modelTrigger, modelLabelEl, modelMenuEl, (value) => {
  const [provider, id] = value.split("\u0000");
  if (provider !== undefined && id !== undefined) {
    vscode.postMessage({ t: "setModel", provider, id });
  }
});

const thinkingPicker = new Picker(
  thinkingPickerEl,
  thinkingTrigger,
  thinkingLabelEl,
  thinkingMenuEl,
  (value) => {
    vscode.postMessage({ t: "setThinking", level: value });
  }
);

/**
 * The topbar gear opens a small settings popover instead of jumping straight
 * to VS Code's settings: it carries the two session toggles the chat owns
 * (automatic selection context and thinking display) plus the settings link.
 */
interface SettingsToggle {
  key: "autoContext" | "showThinking";
  label: string;
  hint: string;
}

const SETTINGS_TOGGLES: SettingsToggle[] = [
  {
    key: "autoContext",
    label: "Follow editor",
    hint: "Attach selections, suggest files",
  },
  {
    key: "showThinking",
    label: "Show thinking",
    hint: "Display the model's reasoning",
  },
];

const CHECK_ICON =
  '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M13.03 4.22a.75.75 0 0 1 .07 1.06l-5.4 6.25a.75.75 0 0 1-1.1.03L3.4 8.45a.75.75 0 1 1 1.06-1.06l2.56 2.47 4.9-5.67a.75.75 0 0 1 1.06-.07Z"/></svg>';

function closeSettingsMenu(): void {
  settingsMenuEl.classList.add("hidden");
  settingsMenuEl.innerHTML = "";
  settingsBtn.setAttribute("aria-expanded", "false");
}

function setSetting(key: SettingsToggle["key"], enabled: boolean): void {
  // Reflect the click immediately; the host echoes the new state in a patch.
  ui[key] = enabled;
  renderSettingsMenu();
  if (key === "autoContext") vscode.postMessage({ t: "setAutoContext", enabled });
  else vscode.postMessage({ t: "setShowThinking", enabled });
}

function renderSettingsMenu(): void {
  settingsMenuEl.innerHTML = "";
  for (const toggle of SETTINGS_TOGGLES) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "add-menu-item";
    row.setAttribute("role", "menuitemcheckbox");
    row.setAttribute("aria-checked", String(ui[toggle.key]));
    row.title = toggle.hint;
    const check = document.createElement("span");
    check.className = `menu-check${ui[toggle.key] ? " checked" : ""}`;
    check.innerHTML = CHECK_ICON;
    const label = document.createElement("span");
    label.className = "add-menu-label";
    label.textContent = toggle.label;
    const hint = document.createElement("span");
    hint.className = "add-menu-hint";
    hint.textContent = toggle.hint;
    row.append(check, label, hint);
    // Keep the composer focused while the menu is used.
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("click", (event) => {
      event.stopPropagation();
      setSetting(toggle.key, !ui[toggle.key]);
    });
    settingsMenuEl.appendChild(row);
  }
  settingsMenuEl.appendChild(div("menu-divider"));
  const open = document.createElement("button");
  open.type = "button";
  open.className = "add-menu-item";
  open.setAttribute("role", "menuitem");
  const check = div("menu-check");
  const label = document.createElement("span");
  label.className = "add-menu-label";
  label.textContent = "Open PiG settings";
  open.append(check, label);
  open.addEventListener("click", (event) => {
    event.stopPropagation();
    closeSettingsMenu();
    vscode.postMessage({ t: "openSettings" });
  });
  settingsMenuEl.appendChild(open);
}

function openSettingsMenu(): void {
  closeAddMenu();
  closeAllPickers();
  closeMenu();
  renderSettingsMenu();
  settingsMenuEl.classList.remove("hidden");
  settingsBtn.setAttribute("aria-expanded", "true");
}

/**
 * The "+" in the composer toolbar mirrors Claude Code's add menu: "Attach
 * file" opens the OS file dialog, "Mention file" types "@" into the composer
 * and opens the same file picker as the keyboard shortcut.
 */
interface AddAction {
  id: string;
  label: string;
  hint: string;
  icon: string;
  run: () => void;
}

const ADD_ACTIONS: AddAction[] = [
  {
    id: "upload",
    label: "Attach file",
    hint: "From your computer",
    icon: '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 13v2.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5V13"/><path d="M10 3v9.5M6.2 7.3 10 3.5l3.8 3.8"/></svg>',
    run: () => vscode.postMessage({ t: "pickFiles" }),
  },
  {
    id: "mention",
    label: "Mention file",
    hint: "From this project",
    icon: '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 3.5H6.5A2.5 2.5 0 0 0 4 6v8a2.5 2.5 0 0 0 2.5 2.5h7A2.5 2.5 0 0 0 16 14V6a2.5 2.5 0 0 0-2.5-2.5Z"/><path d="M7.5 7.5h5M7.5 10.5h5M7.5 13.5h2.5"/></svg>',
    run: () => insertMention(),
  },
];

function closeAddMenu(): void {
  if (!addMenuEl) return;
  addMenuEl.classList.add("hidden");
  addMenuEl.innerHTML = "";
  addButtonEl?.setAttribute("aria-expanded", "false");
}

function openAddMenu(): void {
  if (!addMenuEl) return;
  closeSettingsMenu();
  closeAllPickers();
  closeMenu();
  addMenuEl.innerHTML = "";
  for (const action of ADD_ACTIONS) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "add-menu-item";
    row.title = action.hint;
    row.setAttribute("role", "menuitem");
    const icon = document.createElement("span");
    icon.className = "add-menu-icon";
    icon.innerHTML = action.icon;
    const label = document.createElement("span");
    label.className = "add-menu-label";
    label.textContent = action.label;
    const hint = document.createElement("span");
    hint.className = "add-menu-hint";
    hint.textContent = action.hint;
    row.append(icon, label, hint);
    // mousedown would blur the composer before the action can type into it.
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("click", (event) => {
      event.stopPropagation();
      closeAddMenu();
      action.run();
    });
    addMenuEl.appendChild(row);
  }
  addMenuEl.classList.remove("hidden");
  addButtonEl?.setAttribute("aria-expanded", "true");
}

/** Type "@" at the caret and open the same picker as typing it by hand. */
function insertMention(): void {
  const focused = document.activeElement === inputEl;
  const start = focused ? inputEl.selectionStart ?? inputEl.value.length : inputEl.value.length;
  const end = focused ? inputEl.selectionEnd ?? start : start;
  const value = inputEl.value;
  const before = value.slice(0, start);
  // Already typing an @ query: just reopen the picker instead of "@@".
  const tokenStart =
    Math.max(before.lastIndexOf(" "), before.lastIndexOf("\n"), before.lastIndexOf("(")) + 1;
  if (!before.slice(tokenStart).startsWith("@")) {
    const insert = before && !/[\s(]$/.test(before) ? " @" : "@";
    inputEl.value = `${before}${insert}${value.slice(end)}`;
    const position = start + insert.length;
    inputEl.setSelectionRange(position, position);
    autoResize();
    updateSendState();
    saveWebviewState();
  }
  inputEl.focus();
  updateMenusFromInput();
}

addButtonEl?.addEventListener("mousedown", (event) => event.preventDefault());
addButtonEl?.addEventListener("click", (event) => {
  event.stopPropagation();
  if (!addMenuEl || addMenuEl.classList.contains("hidden")) openAddMenu();
  else {
    closeAddMenu();
    inputEl.focus();
  }
});

addMenuEl?.addEventListener("keydown", (event) => {
  const rows = Array.from(addMenuEl.querySelectorAll<HTMLButtonElement>(".add-menu-item"));
  const index = rows.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "Escape") {
    event.preventDefault();
    closeAddMenu();
    inputEl.focus();
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!rows.length) return;
    const step = event.key === "ArrowDown" ? 1 : -1;
    rows[(index + step + rows.length) % rows.length]?.focus();
  }
});

messagesEl.addEventListener("scroll", () => {
  updateJumpButton();
  saveWebviewState(true);
});
jumpEl.addEventListener("click", () => scrollToBottom(true));

emptyEl.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const suggestion = target.closest(".suggestion") as HTMLElement | null;
  if (!suggestion) return;
  const prompt = suggestion.dataset.prompt;
  if (prompt) {
    inputEl.value = prompt;
    submit();
  }
});

listEl.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const copyButton = target.closest(".copy-code") as HTMLElement | null;
  if (copyButton) {
    const pre = copyButton.closest(".code-block")?.querySelector("pre");
    if (pre) {
      vscode.postMessage({ t: "copy", text: pre.textContent || "" });
      copyButton.textContent = "Copied";
      window.setTimeout(() => {
        copyButton.textContent = "Copy";
      }, 1600);
    }
    return;
  }
  const openButton = target.closest(".open-file") as HTMLElement | null;
  if (openButton?.dataset.path) {
    vscode.postMessage({
      t: "openFile",
      path: openButton.dataset.path,
      search: openButton.dataset.search,
    });
    return;
  }
  const anchor = target.closest("a") as HTMLAnchorElement | null;
  if (anchor) {
    const href = anchor.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
      event.preventDefault();
      vscode.postMessage({ t: "openLink", url: href });
    }
  }
});

document.addEventListener("click", (event) => {
  closeAllPickers();
  const target = event.target as Node;
  if (!addContextEl?.contains(target)) closeAddMenu();
  if (!composerEl.contains(target)) closeMenu();
  if (!settingsBtn.contains(target) && !settingsMenuEl.contains(target)) closeSettingsMenu();
});

inputEl.value = savedState.draft || "";
renderModelSelect();
renderThinkingSelect();
renderStatus();
renderContexts();
autoResize();
updateEmptyState();

function syncComposerHeight(): void {
  document.documentElement.style.setProperty(
    "--pig-composer-height",
    `${composerEl.offsetHeight}px`
  );
}

if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(syncComposerHeight).observe(composerEl);
}
syncComposerHeight();

vscode.postMessage({ t: "ready" });
