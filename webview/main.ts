import type {
  AssistantBlock,
  AssistantItem,
  ChatContext,
  ChatItem,
  HostMessage,
  NoteItem,
  RequestItem,
  ToolItem,
  UiState,
  WebviewMessage,
} from "../src/protocol";
import { compactDiff, diffLines } from "./diff";
import { escapeText, renderMarkdown } from "./markdown";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void;
  getState(): any;
  setState(state: any): void;
};

const vscode = acquireVsCodeApi();

/* --------------------------------- Elements -------------------------------- */

const messagesEl = document.getElementById("messages") as HTMLElement;
const listEl = document.getElementById("list") as HTMLElement;
const emptyEl = document.getElementById("empty") as HTMLElement;
const jumpEl = document.getElementById("jump") as HTMLButtonElement;
const composerEl = document.getElementById("composer") as HTMLElement;
const contextsEl = document.getElementById("contexts") as HTMLElement;
const menuEl = document.getElementById("menu") as HTMLElement;
const inputEl = document.getElementById("input") as HTMLTextAreaElement;
const inputPlaceholderEl = document.getElementById("inputPlaceholder") as HTMLElement;
const sendBtn = document.getElementById("send") as HTMLButtonElement;
const sendIcon = document.getElementById("sendIcon") as HTMLElement;
const stopIcon = document.getElementById("stopIcon") as HTMLElement;
const attachBtn = document.getElementById("attach") as HTMLButtonElement;
const newChatBtn = document.getElementById("newChat") as HTMLButtonElement;
const historyBtn = document.getElementById("history") as HTMLButtonElement;
const settingsBtn = document.getElementById("settings") as HTMLButtonElement;
const sessionNameEl = document.getElementById("sessionName") as HTMLElement;
const modelSelect = document.getElementById("model") as HTMLSelectElement;
const thinkingSelect = document.getElementById("thinking") as HTMLSelectElement;
const statusEl = document.getElementById("status") as HTMLElement;
const usageEl = document.getElementById("usage") as HTMLElement;
const queueEl = document.getElementById("queue") as HTMLElement;
const toastEl = document.getElementById("toast") as HTMLElement;
const hintEl = document.getElementById("hint") as HTMLElement;

/* ---------------------------------- State ---------------------------------- */

let ui: UiState = {
  status: "starting",
  models: [],
  thinkingLevels: ["off", "low", "medium", "high"],
  commands: [],
  queue: { steering: [], followUp: [] },
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
  showThinking: true,
  autoScroll: true,
};

let items: ChatItem[] = [];
const elementById = new Map<string, HTMLElement>();
const liveBlocks = new Map<string, Map<number, AssistantBlock>>();
const openToolState = new Map<string, boolean>();
let contexts: ChatContext[] = [];

let menuMode: "slash" | "mention" | null = null;
let menuIndex = 0;
type MenuEntry =
  | { kind: "slash"; name: string; description?: string; builtin?: boolean }
  | { kind: "file"; path: string };
let menuEntries: MenuEntry[] = [];
let mentionStart = -1;
let mentionEnd = -1;
let mentionQuery = "\u0000";
let mentionTimer: number | undefined;
let toastTimer: number | undefined;
let assistantFrame = 0;
const pendingAssistants = new Set<string>();

/* --------------------------------- Helpers --------------------------------- */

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

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n...(truncated, ${value.length} chars total)`;
}

function showToast(level: "info" | "warning" | "error" | "success", message: string): void {
  toastEl.textContent = message;
  toastEl.className = `toast show ${level}`;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.className = "toast hidden";
  }, 4200);
}

/* ------------------------------- Markdown/UI ------------------------------- */

function assistantBlocksHtml(item: AssistantItem): string {
  let html = "";
  for (const block of item.blocks) {
    if (block.type === "thinking") {
      if (!ui.showThinking) continue;
      const label = block.streaming ? "Thinking..." : "Thought";
      html += `<details class="thinking"><summary><span class="thinking-dot"></span><span>${label}</span></summary><div class="thinking-body">${escapeText(
        block.text
      )}</div></details>`;
    } else if (block.text.trim()) {
      html += `<div class="markdown">${renderMarkdown(block.text)}</div>`;
    }
  }
  if (item.streaming && !item.blocks.some((block) => block.text.trim())) {
    html += `<div class="typing" aria-label="PiG is typing"><span></span><span></span><span></span></div>`;
  }
  if (item.error) {
    html += `<div class="msg-error">${escapeText(item.error)}</div>`;
  }
  return html;
}

function renderAssistantBody(item: AssistantItem, target: HTMLElement): void {
  target.innerHTML = assistantBlocksHtml(item);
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
  wrap.innerHTML = `<div class="avatar" aria-hidden="true">P</div><div class="msg-body"><div class="assistant-blocks"></div></div>`;
  const body = wrap.querySelector(".assistant-blocks");
  if (body instanceof HTMLElement) renderAssistantBody(item, body);
  return wrap;
}

function buildUserItem(item: Extract<ChatItem, { kind: "user" }>): HTMLElement {
  const wrap = div("msg user");
  wrap.dataset.id = item.id;
  const bubble = div("bubble");
  const text = div("bubble-text");
  text.textContent = item.text;
  bubble.appendChild(text);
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
  pre.textContent = truncate(text, max);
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

  if (filePath) {
    const open = document.createElement("button");
    open.type = "button";
    open.className = "open-file";
    open.dataset.path = filePath;
    const search = item.name === "edit" && Array.isArray(args.edits) ? String(args.edits[0]?.newText || "") : "";
    if (search) open.dataset.search = search;
    open.textContent = "Open in editor";
    body.appendChild(open);
  }
  return body;
}

function buildToolItem(item: ToolItem): HTMLElement {
  const wrap = div("msg tool");
  wrap.dataset.id = item.id;
  const display = toolDisplay(item);
  const details = document.createElement("details");
  details.className = `tool-card ${item.status}`;
  const defaultOpen =
    item.status === "running" || item.status === "error" || item.name === "edit" || item.name === "write";
  if (!openToolState.has(item.id) && defaultOpen) openToolState.set(item.id, true);
  details.open = openToolState.has(item.id) ? !!openToolState.get(item.id) : defaultOpen;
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

/* --------------------------------- Controls -------------------------------- */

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

function setSelectTitle(select: HTMLSelectElement, text: string): void {
  select.title = text;
  const wrap = select.closest(".select-wrap");
  if (wrap instanceof HTMLElement) wrap.title = text;
}

function renderModelSelect(): void {
  modelSelect.innerHTML = "";
  if (!ui.models.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = ui.status === "starting" ? "Loading..." : "No models";
    modelSelect.appendChild(option);
    modelSelect.disabled = true;
    setSelectTitle(modelSelect, option.textContent || "");
    return;
  }
  modelSelect.disabled = false;
  const currentKey = ui.model ? `${ui.model.provider}\u0000${ui.model.id}` : "";
  let matched = false;
  for (const model of ui.models) {
    const option = document.createElement("option");
    option.value = `${model.provider}\u0000${model.id}`;
    option.textContent = model.name && model.name !== model.id ? model.name : model.id;
    option.title = `${model.provider}/${model.id}`;
    if (option.value === currentKey) matched = true;
    modelSelect.appendChild(option);
  }
  if (!matched && ui.model) {
    const option = document.createElement("option");
    option.value = currentKey;
    option.textContent = `${ui.model.id}`;
    modelSelect.appendChild(option);
  }
  if (currentKey) modelSelect.value = currentKey;
  const current = ui.models.find((model) => `${model.provider}\u0000${model.id}` === currentKey);
  const label = current ? `${current.name || current.id}\n${current.provider}/${current.id}` : ui.model?.id || "Model";
  setSelectTitle(modelSelect, `Model: ${label}`);
}

function renderThinkingSelect(): void {
  thinkingSelect.innerHTML = "";
  const levels = ui.thinkingLevels.length ? ui.thinkingLevels : ["off", "low", "medium", "high"];
  for (const level of levels) {
    const option = document.createElement("option");
    option.value = level;
    option.textContent = THINKING_LABELS[level] || level;
    option.title = THINKING_TITLES[level] || level;
    thinkingSelect.appendChild(option);
  }
  if (ui.thinkingLevel) thinkingSelect.value = ui.thinkingLevel;
  thinkingSelect.disabled = levels.length <= 1;
  const current = ui.thinkingLevel || levels[0] || "";
  setSelectTitle(thinkingSelect, `Thinking effort: ${THINKING_TITLES[current] || current}`);
}

function renderStatus(): void {
  sessionNameEl.textContent = ui.sessionName || "";
  sessionNameEl.title = ui.sessionFile || ui.sessionId || "";

  const streaming = ui.status === "streaming";
  sendIcon.classList.toggle("hidden", streaming);
  stopIcon.classList.toggle("hidden", !streaming);
  sendBtn.title = streaming ? "Stop (Esc)" : "Send (Enter)";
  sendBtn.setAttribute("aria-label", streaming ? "Stop" : "Send");
  sendBtn.classList.toggle("is-stop", streaming);

  let statusText = "";
  if (ui.status === "starting") statusText = "Starting PiG...";
  else if (ui.status === "streaming") statusText = "PiG is working...";
  else if (ui.status === "error") statusText = "PiG error";
  if (ui.extensionStatus) statusText = ui.extensionStatus;
  statusEl.textContent = statusText;
  statusEl.className = `status${ui.status === "error" ? " error" : ""}`;

  const queued = (ui.queue?.steering?.length || 0) + (ui.queue?.followUp?.length || 0);
  queueEl.classList.toggle("hidden", queued === 0);
  queueEl.textContent = queued ? `Queue ${queued}` : "";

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
}

function applyStatePatch(patch: Partial<UiState>): void {
  Object.assign(ui, patch);
  if (patch.models || patch.model) renderModelSelect();
  if (patch.thinkingLevels || patch.thinkingLevel) renderThinkingSelect();
  if (patch.status !== undefined || patch.queue || patch.usage || patch.extensionStatus !== undefined) {
    renderStatus();
  }
  if (patch.sessionName !== undefined) {
    sessionNameEl.textContent = ui.sessionName || "";
  }
}

function renderContexts(): void {
  contextsEl.innerHTML = "";
  contextsEl.classList.toggle("hidden", contexts.length === 0);
  contexts.forEach((context, index) => {
    const chip = div("context-chip");
    const label = document.createElement("span");
    label.className = "context-label";
    const suffix =
      context.kind === "selection" ? `:${context.startLine ?? "?"}-${context.endLine ?? "?"}` : "";
    label.textContent = `${context.kind === "selection" ? "Selection" : "File"} ${basename(context.path)}${suffix}`;
    label.title = context.path;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "context-remove";
    remove.textContent = "×";
    remove.title = "Remove";
    remove.addEventListener("click", () => {
      contexts.splice(index, 1);
      renderContexts();
      inputEl.focus();
    });
    chip.append(label, remove);
    contextsEl.appendChild(chip);
  });
}

function addContext(context: ChatContext): void {
  const key = `${context.kind}|${context.path}|${context.startLine ?? ""}|${context.endLine ?? ""}`;
  if (contexts.some((existing) => `${existing.kind}|${existing.path}|${existing.startLine ?? ""}|${existing.endLine ?? ""}` === key)) {
    return;
  }
  contexts.push(context);
  renderContexts();
}

function autoResize(): void {
  inputEl.style.height = "auto";
  const next = Math.min(220, Math.max(24, inputEl.scrollHeight));
  inputEl.style.height = `${next}px`;
  inputPlaceholderEl.classList.toggle("hidden", inputEl.value.length > 0);
}

/* ---------------------------------- Menus ---------------------------------- */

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
  menuEl.classList.add("hidden");
  menuEl.innerHTML = "";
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
    } else {
      const icon = document.createElement("span");
      icon.className = "menu-icon";
      icon.textContent = "▤";
      const name = document.createElement("span");
      name.className = "menu-name file";
      name.textContent = entry.path;
      row.append(icon, name);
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
  menuMode = "slash";
  menuEntries = entries.slice(0, 30);
  menuIndex = 0;
  renderMenu();
}

function showMentionMenu(query: string): void {
  menuMode = "mention";
  // Keep the previous results visible while the debounce runs.
  if (query !== mentionQuery) {
    menuEntries = [];
    menuIndex = 0;
    menuEl.innerHTML = "";
    menuEl.classList.remove("hidden");
  }
  mentionQuery = query;
  if (mentionTimer) window.clearTimeout(mentionTimer);
  mentionTimer = window.setTimeout(() => {
    vscode.postMessage({ t: "searchFiles", query });
  }, 120);
}

function applyMenuEntry(index: number): void {
  const entry = menuEntries[index];
  if (!entry) return;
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
  // File mention: turn it into a context chip so paths with spaces still work.
  const caret = inputEl.selectionStart ?? inputEl.value.length;
  const value = inputEl.value;
  const start = mentionStart >= 0 ? mentionStart : value.lastIndexOf("@", caret);
  const end = Math.max(caret, mentionEnd);
  if (start >= 0) {
    inputEl.value = `${value.slice(0, start)}${value.slice(end)}`.replace(/\s+$/, " ");
    autoResize();
  }
  addContext({ kind: "file", path: entry.path });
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
  inputEl.focus();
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

/* ---------------------------------- Sending -------------------------------- */

function submit(): void {
  const value = inputEl.value;
  if (!value.trim() && contexts.length === 0) return;
  vscode.postMessage({ t: "send", text: value, contexts: contexts.slice() });
  inputEl.value = "";
  contexts = [];
  renderContexts();
  autoResize();
  closeMenu();
  inputEl.focus();
}

/* -------------------------------- Host events ------------------------------- */

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  const message = event.data;
  if (!message || typeof (message as any).t !== "string") return;
  switch (message.t) {
    case "snapshot":
      ui = message.state;
      items = message.items;
      liveBlocks.clear();
      renderAll();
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
      if (menuMode === "mention" && message.query === mentionQuery) {
        menuEntries = message.items.map((path) => ({ kind: "file", path }));
        menuIndex = 0;
        renderMenu();
      }
      break;
    case "context.add":
      addContext(message.context);
      inputEl.focus();
      break;
    case "scrollToBottom":
      scrollToBottom(true);
      break;
    default:
      break;
  }
});

/* -------------------------------- DOM events -------------------------------- */

sendBtn.addEventListener("click", () => {
  if (ui.status === "streaming") {
    vscode.postMessage({ t: "stop" });
    return;
  }
  submit();
});

attachBtn.addEventListener("click", () => vscode.postMessage({ t: "pickFiles" }));
newChatBtn.addEventListener("click", () => vscode.postMessage({ t: "command", name: "newChat" }));
historyBtn.addEventListener("click", () => vscode.postMessage({ t: "command", name: "history" }));
settingsBtn.addEventListener("click", () => vscode.postMessage({ t: "openSettings" }));

inputEl.addEventListener("input", () => {
  autoResize();
  updateMenusFromInput();
});

inputEl.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (menuMode && menuEntries.length) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      menuIndex = (menuIndex + 1) % menuEntries.length;
      renderMenu();
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      menuIndex = (menuIndex - 1 + menuEntries.length) % menuEntries.length;
      renderMenu();
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      applyMenuEntry(menuIndex);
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
  if (event.key === "Escape" && ui.status === "streaming") {
    event.preventDefault();
    vscode.postMessage({ t: "stop" });
  }
});

inputEl.addEventListener("blur", () => {
  window.setTimeout(() => {
    if (!menuEl.matches(":hover")) closeMenu();
  }, 150);
});

modelSelect.addEventListener("change", () => {
  const [provider, id] = modelSelect.value.split("\u0000");
  if (provider !== undefined && id !== undefined) {
    vscode.postMessage({ t: "setModel", provider, id });
    setSelectTitle(modelSelect, `Model: ${modelSelect.selectedOptions[0]?.textContent || id}\n${provider}/${id}`);
  }
});

thinkingSelect.addEventListener("change", () => {
  vscode.postMessage({ t: "setThinking", level: thinkingSelect.value });
  const level = thinkingSelect.value;
  setSelectTitle(thinkingSelect, `Thinking effort: ${THINKING_TITLES[level] || level}`);
});

messagesEl.addEventListener("scroll", updateJumpButton);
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
  if (!composerEl.contains(event.target as Node)) closeMenu();
});

/* ---------------------------------- Init ----------------------------------- */

renderModelSelect();
renderThinkingSelect();
renderStatus();
renderContexts();
autoResize();
updateEmptyState();
vscode.postMessage({ t: "ready" });
