/*
 * Demo host for the standalone PiG chat page.
 *
 * The chat UI in ../build/vscode/chat.js is the real webview bundle. In VS Code the
 * extension host answers its postMessage calls; here this file plays that role:
 * it implements acquireVsCodeApi, keeps conversations in localStorage, and
 * streams canned replies so the UI can be explored in a normal browser.
 */
(function () {
  "use strict";

  // Electron provides window.pigDesktop and ./host.js takes over. This file
  // only runs the browser-only demo (npm run app).
  if (window.pigDesktop) return;

  const STORE_KEY = "pig-app-conversations-v1";
  const WEBVIEW_STATE_KEY = "pig-app-webview-state";
  const COLLAPSE_KEY = "pig-app-sidebar-collapsed";
  const SIDEBAR_WIDTH_KEY = "pig-demo-sidebar-width";
  const SIDEBAR_MIN_WIDTH = 180;
  const SIDEBAR_MAX_WIDTH = 520;
  const SIDEBAR_DEFAULT_WIDTH = 252;
  const CONTEXT_WINDOW = 200000;
  const MAX_ATTACHMENT = 512 * 1024;
  const HOUR = 3600 * 1000;
  const DAY = 24 * HOUR;

  const MODELS = [
    { provider: "demo", id: "pig-demo", name: "PiG Demo", contextWindow: CONTEXT_WINDOW, reasoning: true },
    { provider: "demo", id: "pig-fast", name: "PiG Fast", contextWindow: CONTEXT_WINDOW, reasoning: false },
  ];
  const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"];
  const COMMANDS = [
    { name: "review", description: "Review uncommitted changes", source: "demo" },
    { name: "explain", description: "Explain the active file", source: "demo" },
    { name: "tests", description: "Suggest tests for the active file", source: "demo" },
  ];
  const DEMO_FILES = [
    "package.json",
    "tsconfig.json",
    "tsconfig.desktop.json",
    "README.md",
    "scripts/esbuild.js",
    "scripts/build-desktop.js",
    "scripts/build-desktop.ps1",
    "scripts/build-vscode.ps1",
    "scripts/serve-demo.js",
    "src/extension/extension.ts",
    "src/extension/chatViewProvider.ts",
    "src/host/chatController.ts",
    "src/host/protocol.ts",
    "src/host/pigRpc.ts",
    "src/host/sessions.ts",
    "src/host/fileIcons.ts",
    "src/webview/main.ts",
    "src/webview/style.css",
    "src/webview/markdown.ts",
    "src/webview/diff.ts",
    "src/desktop/main.ts",
    "src/desktop/preload.ts",
    "src/desktop/vscode-shim.ts",
    "src/desktop/shell/index.html",
    "src/desktop/shell/app.css",
    "src/desktop/shell/host.js",
    "src/desktop/shell/demo-host.js",
    "media/pig-icon.png",
    "media/pig.svg",
  ];

  const DEMO_ACTIVE = {
    path: "src/host/chatController.ts",
    languageId: "typescript",
    text: [
      "  private updateStatus(status: UiState[\"status\"], error?: string): void {",
      "    const patch: Partial<UiState> = { status };",
      "    if (error) patch.error = error;",
      "    else if (status !== \"error\") patch.error = undefined;",
      "    this.post({ t: \"state.patch\", patch });",
      "  }",
    ].join("\n"),
    startLine: 1859,
    endLine: 1865,
  };

  let counter = 0;
  function uid(prefix) {
    counter += 1;
    return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`;
  }

  function makeUsage(input, output, cost) {
    const total = input + output;
    return {
      input,
      output,
      cacheRead: 0,
      cacheWrite: 0,
      total,
      cost,
      contextTokens: total,
      contextWindow: CONTEXT_WINDOW,
      contextPercent: (total / CONTEXT_WINDOW) * 100,
    };
  }

  function emptyUsage() {
    return makeUsage(0, 0, 0);
  }

  function md() {
    return Array.prototype.slice.call(arguments).join("\n");
  }

  function basename(path) {
    const value = String(path || "");
    const index = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
    return index >= 0 ? value.slice(index + 1) : value;
  }

  function truncate(text, limit) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
  }

  /* -------------------------------- Seed data ------------------------------- */

  function seedStore() {
    const now = Date.now();
    const rpcText = md(
      "PiG runs as a child process in **RPC mode**, and the two sides exchange JSON lines over stdio.",
      "",
      "- `src/host/pigRpc.ts` spawns `pig --mode rpc`",
      "- `src/host/chatController.ts` maps events to chat items",
      "- `src/host/protocol.ts` is the only shared surface",
      "",
      "```ts",
      "const child = spawn(executable, [\"--mode\", \"rpc\"]);",
      "child.stdout.on(\"data\", (chunk) => parseLines(chunk));",
      "```",
      "",
      "That keeps the webview transport-agnostic — it never sees a process handle."
    );
    const pickerText = md(
      "Done — both pickers now live in the composer toolbar, right of the **+** button.",
      "",
      "- the model picker lists `provider/model` pairs from `UiState.models`",
      "- the thinking picker only enables when the model supports reasoning",
      "- both open upward so they never cover the input",
      "",
      "The only file touched was `src/webview/main.ts`; the protocol stayed unchanged."
    );
    const attachText = md(
      "Attachments now work three ways:",
      "",
      "1. **+ → Current file / Current selection** for the active editor",
      "2. **Paste** a file or a list of absolute paths",
      "3. **Drag & drop** from the explorer or the OS",
      "",
      "Each one becomes a `ChatContext` chip above the composer and is embedded as a `<file>` or `<selection>` block when the message is sent."
    );

    return {
      activeId: "demo-new",
      model: { provider: "demo", id: "pig-demo" },
      thinkingLevel: "medium",
      conversations: [
        {
          id: "demo-new",
          title: "New chat",
          createdAt: now,
          updatedAt: now,
          usage: emptyUsage(),
          items: [],
        },
        {
          id: "demo-rpc",
          title: "How does the RPC bridge work?",
          createdAt: now - 2 * HOUR,
          updatedAt: now - 2 * HOUR,
          usage: makeUsage(8240, 412, 0.0041),
          items: [
            {
              kind: "user",
              id: "seed-user-rpc",
              text: "How does the extension talk to the PiG process? Keep it short.",
            },
            {
              kind: "assistant",
              id: "seed-assistant-rpc",
              stopReason: "end",
              blocks: [
                {
                  type: "thinking",
                  text: "The user wants the short version. I'll trace extension → RPC → webview and point at the shared protocol file.",
                },
                { type: "text", text: rpcText },
              ],
            },
          ],
        },
        {
          id: "demo-pickers",
          title: "Move the pickers into the composer",
          createdAt: now - 26 * HOUR,
          updatedAt: now - 26 * HOUR,
          usage: makeUsage(12980, 1860, 0.0124),
          items: [
            {
              kind: "user",
              id: "seed-user-pickers",
              text: "Can the model picker and the thinking picker move into the composer toolbar?",
            },
            {
              kind: "assistant",
              id: "seed-assistant-pickers",
              stopReason: "end",
              blocks: [
                {
                  type: "thinking",
                  text: "This is a UI-only change. The pickers already exist as a reusable class, so I can mount two more instances in the composer toolbar.",
                },
                { type: "text", text: pickerText },
              ],
            },
            {
              kind: "tool",
              id: "seed-tool-pickers",
              toolCallId: "call-demo-1",
              name: "edit",
              args: { path: "src/webview/main.ts" },
              status: "ok",
              output: "Updated src/webview/main.ts (+38 −12)",
              durationMs: 64,
            },
          ],
        },
        {
          id: "demo-attachments",
          title: "Attach files to a message",
          createdAt: now - 3 * DAY,
          updatedAt: now - 3 * DAY,
          usage: makeUsage(15420, 2310, 0.0168),
          items: [
            {
              kind: "user",
              id: "seed-user-attach",
              text: "I want to paste a file into the chat and have PiG read it.",
              attachments: ["chatController.ts:1859-1865"],
            },
            {
              kind: "assistant",
              id: "seed-assistant-attach",
              stopReason: "end",
              blocks: [
                {
                  type: "thinking",
                  text: "The webview can read pasted File objects directly. For VS Code explorer drags, the host already has filesystem access, so route paths through the extension.",
                },
                { type: "text", text: attachText },
              ],
            },
          ],
        },
        {
          id: "demo-archived",
          title: "Old experiment: prompt presets",
          createdAt: now - 12 * DAY,
          updatedAt: now - 12 * DAY,
          archived: true,
          usage: makeUsage(4210, 640, 0.0048),
          items: [
            {
              kind: "user",
              id: "seed-user-archived",
              text: "Draft a few prompt presets for common refactors.",
            },
            {
              kind: "assistant",
              id: "seed-assistant-archived",
              stopReason: "end",
              blocks: [
                {
                  type: "text",
                  text: md(
                    "Parked for later. Three presets worth trying:",
                    "",
                    "- **Rename safely** — find every reference before editing",
                    "- **Extract helper** — pull a repeated block into one function",
                    "- **Add tests first** — describe the behavior, then change it"
                  ),
                },
              ],
            },
          ],
        },
      ],
    };
  }

  /* ------------------------------- Persistence ------------------------------ */

  function sanitize(store) {
    if (!store || !Array.isArray(store.conversations) || !store.conversations.length) return null;
    for (const conv of store.conversations) {
      if (!Array.isArray(conv.items)) conv.items = [];
      if (typeof conv.title !== "string" || !conv.title) conv.title = "New chat";
      if (typeof conv.createdAt !== "number") conv.createdAt = Date.now();
      if (typeof conv.updatedAt !== "number") conv.updatedAt = conv.createdAt;
      if (!conv.usage) conv.usage = emptyUsage();
      conv.archived = conv.archived === true;
      // A reload can interrupt a demo stream; drop the half-written reply.
      conv.items = conv.items.filter((item) => {
        if (!item || typeof item !== "object") return false;
        if (item.kind === "assistant") {
          item.streaming = false;
          const blocks = Array.isArray(item.blocks) ? item.blocks : [];
          for (const block of blocks) block.streaming = false;
          return blocks.some((block) => block && String(block.text || "").trim());
        }
        return true;
      });
    }
    return store;
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return null;
      const parsed = sanitize(JSON.parse(raw));
      if (!parsed) return null;
      if (!MODELS.some((model) => model.provider === parsed.model?.provider && model.id === parsed.model?.id)) {
        parsed.model = { provider: "demo", id: "pig-demo" };
      }
      if (!THINKING_LEVELS.includes(parsed.thinkingLevel)) parsed.thinkingLevel = "medium";
      return parsed;
    } catch {
      return null;
    }
  }

  const store = loadStore() || seedStore();
  let activeId = store.activeId;
  if (!store.conversations.some((conv) => conv.id === activeId)) activeId = store.conversations[0].id;
  store.activeId = activeId;

  function save() {
    try {
      store.activeId = activeId;
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch {
      // Storage can be unavailable (private mode) or full; the demo still runs.
    }
  }

  function activeConversation() {
    let conv = store.conversations.find((candidate) => candidate.id === activeId);
    if (!conv) {
      conv = { id: uid("c"), title: "New chat", createdAt: Date.now(), updatedAt: Date.now(), items: [], usage: emptyUsage() };
      store.conversations.push(conv);
      activeId = conv.id;
    }
    return conv;
  }

  /* --------------------------------- Bridge --------------------------------- */

  function sendToUi(message) {
    window.dispatchEvent(new MessageEvent("message", { data: message }));
  }

  function showToast(level, message) {
    sendToUi({ t: "toast", level, message });
  }

  window.acquireVsCodeApi = function acquireVsCodeApi() {
    return {
      getState() {
        try {
          const raw = localStorage.getItem(WEBVIEW_STATE_KEY);
          return raw ? JSON.parse(raw) : undefined;
        } catch {
          return undefined;
        }
      },
      setState(state) {
        try {
          localStorage.setItem(WEBVIEW_STATE_KEY, JSON.stringify(state));
        } catch {
          // Ignore storage failures.
        }
      },
      postMessage(message) {
        host.receive(message);
      },
    };
  };

  /* --------------------------------- Sidebar -------------------------------- */

  const shell = document.getElementById("appShell");
  const sessionList = document.getElementById("sessionList");
  const sessionMenu = document.getElementById("sessionMenu");
  const bulkEl = document.getElementById("sessionsBulk");
  const bulkAll = document.getElementById("bulkAll");
  const bulkCount = document.getElementById("bulkCount");
  const archivedCount = document.getElementById("archivedCount");
  const viewChatsBtn = document.getElementById("viewChats");
  const viewArchivedBtn = document.getElementById("viewArchived");
  const selectBtn = document.getElementById("sessionsSelect");
  const footText = document.getElementById("sessionsFootText");

  let sidebarView = "chats";
  let selecting = false;
  const selected = new Set();
  let menuConvId = null;

  function setCollapsed(collapsed) {
    shell.classList.toggle("collapsed", collapsed);
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      // Ignore storage failures.
    }
  }

  function isCollapsed() {
    return shell.classList.contains("collapsed");
  }

  function startOfDay(ts) {
    const date = new Date(ts);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  function groupLabel(ts) {
    const today = startOfDay(Date.now());
    const day = startOfDay(ts);
    if (day === today) return "Today";
    if (day === today - DAY) return "Yesterday";
    if (today - day < 7 * DAY) return "Previous 7 days";
    return "Older";
  }

  function relativeTime(ts) {
    const diff = Math.max(0, Date.now() - ts);
    const today = startOfDay(Date.now());
    if (diff < 45 * 1000) return "just now";
    if (diff < HOUR) return `${Math.max(1, Math.round(diff / 60000))} min ago`;
    if (startOfDay(ts) === today) {
      return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    if (startOfDay(ts) === today - DAY) return "Yesterday";
    if (diff < 7 * DAY) return `${Math.round(diff / DAY)} days ago`;
    return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function visibleConversations() {
    return store.conversations
      .filter((conv) => (sidebarView === "archived" ? conv.archived === true : conv.archived !== true))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function archivedTotal() {
    return store.conversations.filter((conv) => conv.archived === true).length;
  }

  function renderSidebar() {
    if (!sessionList) return;
    sessionList.textContent = "";
    sessionList.classList.toggle("selecting", selecting);

    const conversations = visibleConversations();
    if (!conversations.length) {
      const empty = document.createElement("p");
      empty.className = "session-empty";
      empty.textContent =
        sidebarView === "archived"
          ? "No archived conversations. Archive chats you want to keep out of the list."
          : "No chats yet. Start one below.";
      sessionList.appendChild(empty);
    }

    let currentGroup = "";
    for (const conv of conversations) {
      const label = groupLabel(conv.updatedAt);
      if (label !== currentGroup) {
        currentGroup = label;
        const heading = document.createElement("div");
        heading.className = "session-group";
        heading.textContent = label;
        sessionList.appendChild(heading);
      }

      const row = document.createElement("div");
      row.className = `session-row${conv.id === activeId ? " active" : ""}`;
      row.dataset.id = conv.id;

      const checkWrap = document.createElement("span");
      checkWrap.className = "session-check-wrap";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "session-check";
      check.checked = selected.has(conv.id);
      check.setAttribute("aria-label", `Select ${conv.title}`);
      check.addEventListener("click", (event) => event.stopPropagation());
      check.addEventListener("change", () => {
        if (check.checked) selected.add(conv.id);
        else selected.delete(conv.id);
        syncBulkBar();
        row.classList.toggle("is-selected", check.checked);
      });
      checkWrap.appendChild(check);

      const button = document.createElement("button");
      button.type = "button";
      button.className = `session-item${conv.archived ? " is-archived" : ""}`;
      button.title = conv.title;
      const title = document.createElement("span");
      title.className = "session-item-title";
      title.textContent = conv.title;
      const meta = document.createElement("span");
      meta.className = "session-item-meta";
      meta.textContent = conv.items.length ? relativeTime(conv.updatedAt) : "No messages yet";
      button.append(title, meta);
      button.addEventListener("click", () => {
        if (selecting) {
          check.checked = !check.checked;
          check.dispatchEvent(new Event("change"));
          return;
        }
        activateConversation(conv.id);
      });

      const more = document.createElement("button");
      more.type = "button";
      more.className = "session-more";
      more.title = "More actions";
      more.setAttribute("aria-label", `Actions for ${conv.title}`);
      more.innerHTML =
        '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z"/></svg>';
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        openSessionMenu(conv.id, more);
      });

      // Right-clicking anywhere on the row opens the same actions menu.
      row.addEventListener("contextmenu", (event) => {
        if (selecting) return;
        event.preventDefault();
        openSessionMenu(conv.id, more, { x: event.clientX, y: event.clientY });
      });

      row.append(checkWrap, button, more);
      sessionList.appendChild(row);
    }

    // Tabs + bulk bar state.
    viewChatsBtn?.classList.toggle("is-active", sidebarView === "chats");
    viewArchivedBtn?.classList.toggle("is-active", sidebarView === "archived");
    viewChatsBtn?.setAttribute("aria-selected", String(sidebarView === "chats"));
    viewArchivedBtn?.setAttribute("aria-selected", String(sidebarView === "archived"));
    const archived = archivedTotal();
    if (archivedCount) {
      archivedCount.textContent = String(archived);
      archivedCount.classList.toggle("hidden", archived === 0);
    }
    selectBtn?.classList.toggle("is-active", selecting);
    bulkEl?.classList.toggle("hidden", !selecting);
    if (footText) {
      footText.textContent =
        sidebarView === "archived"
          ? "Archived chats are kept in this browser"
          : "Demo · saved in this browser";
    }
    syncBulkBar();
  }

  function syncBulkBar() {
    if (!bulkCount || !bulkAll) return;
    const total = visibleConversations().length;
    bulkCount.textContent = `${selected.size} selected`;
    bulkAll.checked = total > 0 && selected.size === total;
    bulkAll.indeterminate = selected.size > 0 && selected.size < total;
    const archiveBtn = document.getElementById("bulkArchive");
    const deleteBtn = document.getElementById("bulkDelete");
    if (archiveBtn) archiveBtn.textContent = sidebarView === "archived" ? "Restore" : "Archive";
    if (archiveBtn) archiveBtn.disabled = selected.size === 0;
    if (deleteBtn) deleteBtn.disabled = selected.size === 0;
  }

  function setView(view) {
    sidebarView = view === "archived" ? "archived" : "chats";
    selecting = false;
    selected.clear();
    closeSessionMenu();
    renderSidebar();
  }

  function setSelecting(on) {
    selecting = Boolean(on) && visibleConversations().length > 0;
    selected.clear();
    closeSessionMenu();
    renderSidebar();
  }

  /* ------------------------------ Row actions ------------------------------- */

  function closeSessionMenu() {
    menuConvId = null;
    sessionMenu?.classList.add("hidden");
    if (sessionMenu) sessionMenu.textContent = "";
  }

  function openSessionMenu(id, anchor, position) {
    if (!sessionMenu) return;
    const conv = store.conversations.find((candidate) => candidate.id === id);
    if (!conv) return;
    menuConvId = id;
    sessionMenu.textContent = "";
    const entries = [
      { label: "Rename…", run: () => promptRename(conv) },
      {
        label: conv.archived ? "Restore" : "Archive",
        run: () => (conv.archived ? restoreConversations([conv.id]) : archiveConversations([conv.id])),
      },
      { label: "Delete", danger: true, run: () => confirmDelete([conv.id]) },
    ];
    for (const entry of entries) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = entry.label;
      if (entry.danger) button.className = "danger";
      button.addEventListener("click", () => {
        closeSessionMenu();
        entry.run();
      });
      sessionMenu.appendChild(button);
    }
    sessionMenu.classList.remove("hidden");
    const rect = anchor.getBoundingClientRect();
    const width = sessionMenu.offsetWidth || 150;
    const height = sessionMenu.offsetHeight || 110;
    const left = position ? position.x : rect.right - width;
    const top = position ? position.y + 2 : rect.bottom + 3;
    sessionMenu.style.left = `${Math.max(6, Math.min(left, window.innerWidth - width - 6))}px`;
    sessionMenu.style.top = `${Math.max(6, Math.min(top, window.innerHeight - height - 6))}px`;
  }

  function promptRename(conv) {
    showDialog({
      title: "Rename conversation",
      message: "Give this chat a name you'll recognize later.",
      input: conv.title,
      confirmLabel: "Rename",
      onConfirm(value) {
        const title = String(value || "").trim();
        if (!title) return;
        conv.title = title;
        if (conv.id === activeId) sendToUi({ t: "state.patch", patch: { sessionName: title } });
        updateDocumentTitle(activeConversation());
        save();
        renderSidebar();
        showToast("success", "Renamed.");
      },
    });
  }

  function archiveConversations(ids) {
    const list = store.conversations.filter((conv) => ids.includes(conv.id));
    if (!list.length) return;
    for (const conv of list) conv.archived = true;
    // Don't leave the chat pane showing a chat that just left the list.
    if (sidebarView === "chats" && ids.includes(activeId)) {
      const next = visibleConversations()[0];
      if (next) {
        activeId = next.id;
        store.activeId = next.id;
        showConversationInUi(next);
      } else {
        const fresh = {
          id: uid("c"),
          title: "New chat",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          items: [],
          usage: emptyUsage(),
          archived: false,
        };
        store.conversations.push(fresh);
        activeId = fresh.id;
        store.activeId = fresh.id;
        showConversationInUi(fresh);
      }
    }
    afterBulkChange(ids, `Archived ${list.length} chat${list.length === 1 ? "" : "s"}.`);
  }

  function restoreConversations(ids) {
    const list = store.conversations.filter((conv) => ids.includes(conv.id));
    if (!list.length) return;
    for (const conv of list) conv.archived = false;
    afterBulkChange(ids, `Restored ${list.length} chat${list.length === 1 ? "" : "s"}.`);
  }

  function deleteConversations(ids) {
    const list = store.conversations.filter((conv) => ids.includes(conv.id));
    if (!list.length) return;
    const activeRemoved = ids.includes(activeId);
    if (stream && ids.includes(stream.conv.id)) cancelStream(false);
    store.conversations = store.conversations.filter((conv) => !ids.includes(conv.id));
    if (!store.conversations.length) {
      store.conversations.push({
        id: uid("c"),
        title: "New chat",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        items: [],
        usage: emptyUsage(),
        archived: false,
      });
    }
    if (activeRemoved) {
      const next =
        visibleConversations()[0] ||
        store.conversations.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0];
      activeId = next.id;
      store.activeId = activeId;
      showConversationInUi(next);
    }
    afterBulkChange(ids, `Deleted ${list.length} chat${list.length === 1 ? "" : "s"}.`);
  }

  function afterBulkChange(ids, message) {
    for (const id of ids) selected.delete(id);
    selecting = false;
    save();
    renderSidebar();
    showToast("success", message);
  }

  function confirmDelete(ids) {
    const count = ids.length;
    showDialog({
      title: count === 1 ? "Delete conversation?" : `Delete ${count} conversations?`,
      message: "This removes the chat from this browser. It can't be undone.",
      confirmLabel: "Delete",
      danger: true,
      onConfirm() {
        deleteConversations(ids);
      },
    });
  }

  /* --------------------------------- Dialog --------------------------------- */

  const dialogEl = document.getElementById("dialog");
  const dialogTitle = document.getElementById("dialogTitle");
  const dialogMessage = document.getElementById("dialogMessage");
  const dialogInput = document.getElementById("dialogInput");
  const dialogConfirm = document.getElementById("dialogConfirm");
  const dialogCancel = document.getElementById("dialogCancel");
  let dialogSubmit = null;

  function showDialog(options) {
    if (!dialogEl) return;
    dialogTitle.textContent = options.title || "";
    dialogMessage.textContent = options.message || "";
    dialogMessage.classList.toggle("hidden", !options.message);
    const withInput = typeof options.input === "string";
    dialogInput.classList.toggle("hidden", !withInput);
    if (withInput) dialogInput.value = options.input;
    dialogConfirm.textContent = options.confirmLabel || "OK";
    dialogConfirm.classList.toggle("danger", Boolean(options.danger));
    dialogConfirm.classList.toggle("primary", !options.danger);
    dialogEl.classList.remove("hidden");
    dialogSubmit = (value) => {
      hideDialog();
      options.onConfirm?.(value);
    };
    if (withInput) {
      dialogInput.focus();
      dialogInput.select();
    } else {
      dialogConfirm.focus();
    }
  }

  function hideDialog() {
    dialogEl?.classList.add("hidden");
    dialogSubmit = null;
  }

  dialogConfirm?.addEventListener("click", () => dialogSubmit?.(dialogInput.value));
  dialogCancel?.addEventListener("click", hideDialog);
  dialogInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      dialogSubmit?.(dialogInput.value);
    }
  });
  dialogEl?.addEventListener("mousedown", (event) => {
    if (event.target === dialogEl) hideDialog();
  });

  function wireSidebar() {
    document.getElementById("newConversation")?.addEventListener("click", newConversation);
    document.getElementById("sessionsCollapse")?.addEventListener("click", () => setCollapsed(true));
    document.getElementById("sessionsOpen")?.addEventListener("click", () => setCollapsed(false));
    selectBtn?.addEventListener("click", () => setSelecting(!selecting));
    viewChatsBtn?.addEventListener("click", () => setView("chats"));
    viewArchivedBtn?.addEventListener("click", () => setView("archived"));
    document.getElementById("bulkCancel")?.addEventListener("click", () => setSelecting(false));
    document.getElementById("bulkArchive")?.addEventListener("click", () => {
      const ids = Array.from(selected);
      if (!ids.length) return;
      if (sidebarView === "archived") restoreConversations(ids);
      else archiveConversations(ids);
    });
    document.getElementById("bulkDelete")?.addEventListener("click", () => {
      const ids = Array.from(selected);
      if (ids.length) confirmDelete(ids);
    });
    bulkAll?.addEventListener("change", () => {
      selected.clear();
      if (bulkAll.checked) for (const conv of visibleConversations()) selected.add(conv.id);
      renderSidebar();
    });

    document.addEventListener("click", (event) => {
      if (sessionMenu && !sessionMenu.classList.contains("hidden")) {
        if (!sessionMenu.contains(event.target)) closeSessionMenu();
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (dialogEl && !dialogEl.classList.contains("hidden")) {
          hideDialog();
          return;
        }
        if (sessionMenu && !sessionMenu.classList.contains("hidden")) {
          closeSessionMenu();
          return;
        }
        if (selecting) setSelecting(false);
      }
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setCollapsed(!isCollapsed());
      }
    });
    window.addEventListener("resize", closeSessionMenu);
    wireSidebarResizer();
  }

  function clampSidebarWidth(value) {
    return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(value)));
  }

  function applySidebarWidth(width) {
    shell?.style.setProperty("--sidebar-width", `${clampSidebarWidth(width)}px`);
  }

  function readSidebarWidth() {
    try {
      const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
      return Number.isFinite(stored) && stored > 0 ? stored : SIDEBAR_DEFAULT_WIDTH;
    } catch {
      return SIDEBAR_DEFAULT_WIDTH;
    }
  }

  function persistSidebarWidth(width) {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clampSidebarWidth(width)));
    } catch {
      // Ignore storage failures.
    }
  }

  /** Drag the divider between the sidebar and chat pane to resize the sidebar. */
  function wireSidebarResizer() {
    const resizer = document.getElementById("sessionsResizer");
    const sidebar = document.getElementById("sessions");
    if (!resizer || !sidebar || !shell) return;

    applySidebarWidth(readSidebarWidth());

    let startX = 0;
    let startWidth = 0;
    let dragging = false;

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove("dragging");
      shell.classList.remove("resizing");
      persistSidebarWidth(sidebar.getBoundingClientRect().width);
    };

    resizer.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      startX = event.clientX;
      startWidth = sidebar.getBoundingClientRect().width;
      resizer.classList.add("dragging");
      shell.classList.add("resizing");
      try {
        resizer.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is best-effort.
      }
    });

    resizer.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      applySidebarWidth(startWidth + (event.clientX - startX));
    });

    resizer.addEventListener("pointerup", () => finish());
    resizer.addEventListener("pointercancel", finish);
    resizer.addEventListener("lostpointercapture", finish);

    resizer.addEventListener("dblclick", () => {
      applySidebarWidth(SIDEBAR_DEFAULT_WIDTH);
      persistSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    });
  }

  function narrowWindow() {
    return window.matchMedia("(max-width: 760px)").matches;
  }

  function openSidebar() {
    setCollapsed(false);
    renderSidebar();
  }

  /* ------------------------------ Conversation ------------------------------ */

  function uiState(conv) {
    return {
      status: stream && stream.conv.id === conv.id ? "streaming" : "idle",
      cwd: "D:\\github_d\\pig_vscode",
      sessionId: conv.id,
      sessionName: conv.title,
      sessionFile: `demo://conversations/${conv.id}`,
      models: MODELS,
      model: store.model,
      thinkingLevel: store.thinkingLevel,
      thinkingLevels: THINKING_LEVELS,
      commands: COMMANDS,
      queue: { steering: [], followUp: [] },
      usage: conv.usage || emptyUsage(),
      extensionStatus: "",
      showThinking: true,
      autoScroll: true,
    };
  }

  function sendSnapshot() {
    const conv = activeConversation();
    sendToUi({ t: "snapshot", state: uiState(conv), items: conv.items.slice() });
    updateDocumentTitle(conv);
  }

  function updateDocumentTitle(conv) {
    document.title = conv && conv.title && conv.title !== "New chat" ? `${conv.title} — PiG` : "PiG";
  }

  function showConversationInUi(conv) {
    sendToUi({ t: "items.clear" });
    if (conv.items.length) sendToUi({ t: "items.add", items: conv.items.slice() });
    sendToUi({
      t: "state.patch",
      patch: { status: "idle", sessionName: conv.title, usage: conv.usage || emptyUsage(), error: undefined },
    });
    updateDocumentTitle(conv);
    sendToUi({ t: "scrollToBottom" });
  }

  function activateConversation(id) {
    if (id === activeId && !stream) {
      if (narrowWindow()) setCollapsed(true);
      sendToUi({ t: "focusComposer" });
      return;
    }
    cancelStream(false);
    const conv = store.conversations.find((candidate) => candidate.id === id);
    if (!conv) return;
    activeId = id;
    store.activeId = id;
    showConversationInUi(conv);
    save();
    renderSidebar();
    if (narrowWindow()) setCollapsed(true);
  }

  function newConversation() {
    cancelStream(false);
    let conv = store.conversations.find(
      (candidate) => candidate.items.length === 0 && candidate.title === "New chat" && !candidate.archived
    );
    if (!conv) {
      conv = {
        id: uid("c"),
        title: "New chat",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        items: [],
        usage: emptyUsage(),
        archived: false,
      };
      store.conversations.push(conv);
    }
    activeId = conv.id;
    store.activeId = conv.id;
    if (sidebarView !== "chats") sidebarView = "chats";
    selecting = false;
    selected.clear();
    showConversationInUi(conv);
    save();
    renderSidebar();
    if (narrowWindow()) setCollapsed(true);
    sendToUi({ t: "focusComposer" });
  }

  function compactConversation() {
    const conv = activeConversation();
    const note = {
      kind: "note",
      id: uid("n"),
      level: "summary",
      text: "Context compacted (demo). Earlier turns are summarized for the model.",
    };
    conv.items.push(note);
    conv.updatedAt = Date.now();
    sendToUi({ t: "items.add", items: [note] });
    save();
    renderSidebar();
  }

  /* --------------------------------- Sending -------------------------------- */

  function contextLabel(context) {
    if (!context) return "context";
    const suffix = context.kind === "selection" ? `:${context.startLine ?? "?"}-${context.endLine ?? "?"}` : "";
    return `${basename(context.path)}${suffix}`;
  }

  function titleFrom(text) {
    const value = String(text || "")
      .replace(/[`*_#>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!value) return "New chat";
    return value.length > 48 ? `${value.slice(0, 47)}…` : value;
  }

  function handleSlash(text, conv) {
    const name = text.slice(1).split(/\s+/)[0].toLowerCase();
    switch (name) {
      case "new":
        newConversation();
        return true;
      case "resume":
      case "history":
        openSidebar();
        showToast("info", "Pick a conversation from the sidebar.");
        return true;
      case "model":
        showToast("info", "Use the model picker in the composer.");
        return true;
      case "settings":
        showToast("info", "Settings live in VS Code; the browser demo uses this page's defaults.");
        return true;
      case "compact":
        compactConversation();
        return true;
      case "help": {
        const note = {
          kind: "note",
          id: uid("n"),
          level: "info",
          text: "Commands: /new · /resume · /model · /compact · /help. Type @ to reference a file.",
        };
        conv.items.push(note);
        conv.updatedAt = Date.now();
        sendToUi({ t: "items.add", items: [note] });
        save();
        renderSidebar();
        return true;
      }
      case "review":
      case "explain":
      case "tests":
        return false;
      default:
        showToast("warning", `Unknown command /${name}`);
        return true;
    }
  }

  function handleSend(message) {
    const conv = activeConversation();
    if (stream) {
      showToast("info", "PiG is still replying — press Stop first.");
      return;
    }
    const text = String(message.text || "");
    const contexts = Array.isArray(message.contexts) ? message.contexts : [];
    const trimmed = text.trim();
    if (trimmed.startsWith("/") && handleSlash(trimmed, conv)) return;
    if (!trimmed && contexts.length === 0) return;

    const user = { kind: "user", id: uid("u"), text: trimmed };
    if (contexts.length) user.attachments = contexts.map(contextLabel);
    conv.items.push(user);
    if (conv.title === "New chat") conv.title = titleFrom(trimmed || contextLabel(contexts[0]));
    conv.updatedAt = Date.now();
    sendToUi({ t: "items.add", items: [user] });
    sendToUi({ t: "state.patch", patch: { sessionName: conv.title } });
    updateDocumentTitle(conv);
    save();
    renderSidebar();
    startReply(conv, trimmed, contexts);
  }

  /* -------------------------------- Streaming ------------------------------- */

  function composeThinking(prompt, contexts) {
    const attached = contexts.length
      ? ` They also attached ${contexts.length} context item${contexts.length === 1 ? "" : "s"}, so I should account for that.`
      : "";
    if (/review/i.test(prompt)) {
      return `This is a review request. I'll scan the working tree diff first, then group findings by risk and keep the list short.${attached}`;
    }
    if (/test/i.test(prompt)) {
      return `This is about tests. I'll check what the composer does today and propose cases for the tricky paths — empty sends, file drops, and Stop mid-stream.${attached}`;
    }
    if (/overview|project|structure/i.test(prompt)) {
      return `They want a project overview. I'll walk the directories, identify the extension/webview split, and summarize the stack.${attached}`;
    }
    return `The user asked: "${truncate(prompt || "an attachment", 90)}". Let me check the relevant files first, then outline the smallest change. I'll keep the reply concrete.${attached}`;
  }

  function composeReply(prompt, contexts) {
    if (/review/i.test(prompt)) {
      return md(
        "I reviewed the working tree. Three things stand out:",
        "",
        "1. **Attachments can outlive their file** — `ChatContext.text` is captured at attach time, so an edited file is sent stale. Re-reading on send would be safer.",
        "2. **The new sidebar is demo-only** — `src/desktop/shell/demo-host.js` keeps conversations in `localStorage`; there is no cap on stored items yet.",
        "3. **Streaming needs a cancel path** — Stop clears the timer, but a partially streamed assistant item should be finalized explicitly.",
        "",
        "```ts",
        "// finalize whatever streamed before the abort",
        "assistant.streaming = false;",
        "assistant.stopReason = \"aborted\";",
        "```",
        "",
        "Nothing here blocks a release; the first two are follow-ups."
      );
    }
    if (/test/i.test(prompt)) {
      return md(
        "A focused test pass for the composer would cover:",
        "",
        "- sending with **no text but one context chip**",
        "- pasting a file path vs. a real `File`",
        "- auto-selection replacing the previous `auto` chip",
        "- Stop mid-stream leaving the partial reply intact",
        "",
        "```ts",
        "it(\"replaces the previous auto selection\", () => {",
        "  addContext({ kind: \"selection\", path: \"a.ts\", startLine: 1, endLine: 2, auto: true });",
        "  addContext({ kind: \"selection\", path: \"b.ts\", startLine: 3, endLine: 4, auto: true });",
        "  expect(contexts.filter((c) => c.auto)).toHaveLength(1);",
        "});",
        "```",
        "",
        "I can wire these into the webview test harness next."
      );
    }
    if (/overview|project|structure/i.test(prompt)) {
      return md(
        "Here's the shape of this project:",
        "",
        "**PiG Agent** is a VS Code extension that wraps the PiG coding agent in a chat view.",
        "",
        "- `src/extension/extension.ts` — activation and commands",
        "- `src/host/pigRpc.ts` — JSON-lines bridge to `pig --mode rpc`",
        "- `src/host/chatController.ts` — session state, tools, requests",
        "- `src/webview/main.ts` — the chat UI",
        "- `src/desktop/` — the Electron app and this standalone browser demo",
        "",
        "The extension host owns the process and the webview only knows `src/host/protocol.ts`, so the two sides stay decoupled."
      );
    }
    if (/rpc|process|bridge/i.test(prompt)) {
      return md(
        "PiG runs as a child process in **RPC mode**, and the two sides exchange JSON lines over stdio.",
        "",
        "- `src/host/pigRpc.ts` spawns `pig --mode rpc`",
        "- `src/host/chatController.ts` maps events to chat items",
        "- `src/host/protocol.ts` is the only shared surface",
        "",
        "```ts",
        "const child = spawn(executable, [\"--mode\", \"rpc\"]);",
        "child.stdout.on(\"data\", (chunk) => parseLines(chunk));",
        "```",
        "",
        "That keeps the webview transport-agnostic — it never sees a process handle."
      );
    }
    const attachmentNote = contexts.length
      ? `I can see the ${contexts.length === 1 ? "attachment" : `${contexts.length} attachments`} above, so the next step can start from that code.`
      : "Tell me which file to start from and I'll keep the first change small.";
    return md(
      "Here's how I'd approach that:",
      "",
      "1. **Find the entry point** — start where the feature is wired up and follow the data.",
      "2. **Trace the types** — the webview and extension host only share `src/host/protocol.ts`.",
      "3. **Make the smallest change** — then verify with `npm run typecheck` and a quick manual pass.",
      "",
      "```ts",
      "// small, focused edits beat sweeping rewrites",
      "export function applyPatch(source: string, patch: Patch): string {",
      "  return patch.apply(source);",
      "}",
      "```",
      "",
      attachmentNote
    );
  }

  function chunkText(text, wordsPerChunk) {
    const parts = String(text).split(/(\s+)/);
    const chunks = [];
    let buffer = "";
    let words = 0;
    for (const part of parts) {
      if (!part) continue;
      buffer += part;
      if (/\S/.test(part)) words += 1;
      if (words >= wordsPerChunk) {
        chunks.push(buffer);
        buffer = "";
        words = 0;
      }
    }
    if (buffer) chunks.push(buffer);
    return chunks;
  }

  function startReply(conv, prompt, contexts) {
    const thinking = composeThinking(prompt, contexts);
    const reply = composeReply(prompt, contexts);
    const assistant = { kind: "assistant", id: uid("a"), blocks: [], streaming: true };
    conv.items.push(assistant);
    conv.updatedAt = Date.now();
    sendToUi({ t: "items.add", items: [assistant] });
    sendToUi({ t: "state.patch", patch: { status: "streaming" } });
    renderSidebar();

    const baseInputChars =
      prompt.length +
      contexts.reduce((total, context) => total + String(context.text || context.path || "").length, 0) +
      1200;

    const ops = [];
    const thinkingChunks = chunkText(thinking, 3);
    thinkingChunks.forEach((delta, index) => {
      ops.push({
        type: "thinking",
        delta,
        start: index === 0,
        end: index === thinkingChunks.length - 1,
      });
    });
    const textChunks = chunkText(reply, 3);
    textChunks.forEach((delta, index) => {
      ops.push({
        type: "text",
        delta,
        start: index === 0,
        end: index === textChunks.length - 1,
      });
    });

    const run = {
      conv,
      assistant,
      ops,
      index: 0,
      timer: undefined,
      thinkingText: "",
      text: "",
      baseInputChars,
      aborted: false,
    };
    stream = run;
    run.timer = window.setTimeout(() => stepReply(run), 320);
  }

  function usageDuring(run) {
    const outputChars = run.thinkingText.length + run.text.length;
    return makeUsage(
      Math.max(1, Math.round(run.baseInputChars / 4)),
      Math.max(0, Math.round(outputChars / 4)),
      0
    );
  }

  function stepReply(run) {
    if (stream !== run || run.aborted) return;
    if (run.index >= run.ops.length) {
      finishReply(run);
      return;
    }
    const op = run.ops[run.index];
    run.index += 1;

    if (op.type === "thinking") {
      run.thinkingText += op.delta;
      sendToUi({
        t: "assistant.delta",
        id: run.assistant.id,
        blockIndex: 0,
        blockType: "thinking",
        delta: op.delta,
        start: op.start,
        end: op.end,
      });
    } else {
      run.text += op.delta;
      sendToUi({
        t: "assistant.delta",
        id: run.assistant.id,
        blockIndex: 1,
        blockType: "text",
        delta: op.delta,
        start: op.start,
        end: op.end,
      });
    }

    if (run.index % 5 === 0) {
      const usage = usageDuring(run);
      usage.cost = Number((usage.total * 0.000003).toFixed(4));
      sendToUi({ t: "state.patch", patch: { usage } });
    }

    const delay = op.type === "thinking" ? 22 : 30;
    run.timer = window.setTimeout(() => stepReply(run), delay);
  }

  function finalizeBlocks(run) {
    const blocks = [];
    if (run.thinkingText.trim()) blocks.push({ type: "thinking", text: run.thinkingText });
    if (run.text.trim()) blocks.push({ type: "text", text: run.text });
    return blocks;
  }

  function finishReply(run) {
    if (stream !== run) return;
    stream = null;
    const { conv, assistant } = run;
    const blocks = finalizeBlocks(run);
    assistant.blocks = blocks.length ? blocks : [{ type: "text", text: "_(empty reply)_" }];
    assistant.streaming = false;
    assistant.stopReason = "end";

    const usage = usageDuring(run);
    usage.cost = Number((usage.total * 0.000003).toFixed(4));
    conv.usage = usage;
    conv.updatedAt = Date.now();
    sendToUi({ t: "item.update", item: assistant });
    sendToUi({ t: "state.patch", patch: { status: "idle", usage } });
    save();
    renderSidebar();
  }

  function cancelStream(notify) {
    const run = stream;
    if (!run) return;
    stream = null;
    run.aborted = true;
    if (run.timer) window.clearTimeout(run.timer);

    const { conv, assistant } = run;
    const blocks = finalizeBlocks(run);
    assistant.blocks = blocks.length ? blocks : [{ type: "text", text: "_Stopped._" }];
    assistant.streaming = false;
    assistant.stopReason = "aborted";
    conv.updatedAt = Date.now();
    sendToUi({ t: "item.update", item: assistant });
    sendToUi({ t: "state.patch", patch: { status: "idle", usage: conv.usage || emptyUsage() } });
    if (notify) showToast("info", "Stopped.");
    save();
    renderSidebar();
  }

  /* ------------------------------- Attachments ------------------------------ */

  let filePicker;

  function readTextFile(file) {
    if (file.size > MAX_ATTACHMENT) return Promise.resolve(undefined);
    return file
      .text()
      .then((text) => (text.includes("\u0000") ? undefined : text))
      .catch(() => undefined);
  }

  function pickFiles() {
    if (!filePicker) {
      filePicker = document.createElement("input");
      filePicker.type = "file";
      filePicker.multiple = true;
      filePicker.style.display = "none";
      filePicker.addEventListener("change", async () => {
        const files = Array.from(filePicker.files || []);
        filePicker.value = "";
        let added = 0;
        for (const file of files) {
          const text = await readTextFile(file);
          sendToUi({ t: "context.add", context: { kind: "file", path: file.name, text } });
          added += 1;
        }
        if (added) showToast("success", `Attached ${added} file${added === 1 ? "" : "s"}.`);
      });
      document.body.appendChild(filePicker);
    }
    filePicker.click();
  }

  function displayPath(raw) {
    let value = String(raw || "").trim();
    if (/^file:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        value = decodeURIComponent(url.pathname);
        if (/^\/[a-z]:/i.test(value)) value = value.slice(1);
      } catch {
        // Keep the raw value.
      }
    }
    return value.replace(/\\/g, "/");
  }

  function attachFiles(paths, files, fallbackText) {
    let added = 0;
    for (const file of files) {
      if (!file) continue;
      const path = file.path || file.name || "attachment";
      const context = { kind: "file", path };
      if (!file.binary && typeof file.text === "string") context.text = file.text;
      sendToUi({ t: "context.add", context });
      added += 1;
    }
    for (const raw of paths) {
      if (!raw) continue;
      sendToUi({ t: "context.add", context: { kind: "file", path: displayPath(raw) } });
      added += 1;
    }
    if (!added) {
      if (fallbackText) sendToUi({ t: "insertText", text: fallbackText });
      else showToast("warning", "No files found to attach.");
      return;
    }
    showToast("success", `Attached ${added} file${added === 1 ? "" : "s"}.`);
  }

  function attachActive(target) {
    if (target === "selection") {
      sendToUi({
        t: "context.add",
        context: {
          kind: "selection",
          path: DEMO_ACTIVE.path,
          languageId: DEMO_ACTIVE.languageId,
          startLine: DEMO_ACTIVE.startLine,
          endLine: DEMO_ACTIVE.endLine,
          text: DEMO_ACTIVE.text,
        },
      });
      showToast("success", `Attached a selection from ${basename(DEMO_ACTIVE.path)} (demo).`);
      return;
    }
    sendToUi({
      t: "context.add",
      context: { kind: "file", path: DEMO_ACTIVE.path, languageId: DEMO_ACTIVE.languageId, text: DEMO_ACTIVE.text },
    });
    showToast("success", `Attached ${basename(DEMO_ACTIVE.path)} (demo).`);
  }

  /* --------------------------------- Host API ------------------------------- */

  let stream = null;

  function searchFiles(query) {
    const needle = String(query || "").toLowerCase();
    const matches = DEMO_FILES.filter((file) => !needle || file.toLowerCase().includes(needle)).slice(0, 30);
    sendToUi({
      t: "mention.results",
      query,
      items: matches.map((path) => ({ path })),
    });
  }

  function setModel(provider, id) {
    const model = MODELS.find((candidate) => candidate.provider === provider && candidate.id === id);
    if (!model) return;
    store.model = { provider, id };
    sendToUi({ t: "state.patch", patch: { model: store.model } });
    showToast("success", `Model: ${model.name || model.id}`);
    save();
  }

  function setThinking(level) {
    if (!THINKING_LEVELS.includes(level)) return;
    store.thinkingLevel = level;
    sendToUi({ t: "state.patch", patch: { thinkingLevel: level } });
    save();
  }

  function runCommand(name) {
    switch (name) {
      case "newChat":
        newConversation();
        return;
      case "history":
        openSidebar();
        return;
      case "openSettings":
        showToast("info", "Settings live in VS Code; the browser demo uses this page's defaults.");
        return;
      case "pickModel":
        showToast("info", "Use the model picker in the composer.");
        return;
      case "restart":
        showToast("success", "Demo host restarted.");
        return;
      case "focusEditor":
        showToast("info", "The browser demo has no editor to focus.");
        return;
      default:
        return;
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(String(text || ""));
      showToast("success", "Copied.");
    } catch {
      showToast("warning", "Clipboard access was blocked by the browser.");
    }
  }

  const host = {
    receive(message) {
      if (!message || typeof message.t !== "string") return;
      switch (message.t) {
        case "ready":
          sendSnapshot();
          break;
        case "send":
          handleSend(message);
          break;
        case "stop":
          cancelStream(true);
          break;
        case "newSession":
          newConversation();
          break;
        case "resumeSession":
          openSidebar();
          break;
        case "pickModel":
          showToast("info", "Use the model picker in the composer.");
          break;
        case "setModel":
          setModel(message.provider, message.id);
          break;
        case "setThinking":
          setThinking(message.level);
          break;
        case "command":
          runCommand(message.name);
          break;
        case "searchFiles":
          searchFiles(message.query);
          break;
        case "pickFiles":
          pickFiles();
          break;
        case "attachActive":
          attachActive(message.target);
          break;
        case "attachFiles":
          attachFiles(message.paths || [], message.files || [], message.fallbackText);
          break;
        case "openFile":
          showToast("info", `Open ${basename(message.path)} — the browser demo can't open editor files.`);
          break;
        case "openSettings":
          showToast("info", "Settings live in VS Code; the browser demo uses this page's defaults.");
          break;
        case "copy":
          copyText(message.text);
          break;
        case "openLink":
          if (/^https?:\/\//i.test(message.url)) window.open(message.url, "_blank", "noopener");
          break;
        case "compact":
          compactConversation();
          break;
        case "newSessionWithPrompt":
          newConversation();
          handleSend({ text: message.text, contexts: [] });
          break;
        case "respond":
          // The demo host never asks the UI for select/confirm/input requests.
          break;
        default:
          break;
      }
    },
  };

  window.__pigHost = host;

  /* ---------------------------------- Init ---------------------------------- */

  let collapsed = false;
  try {
    collapsed = localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    collapsed = false;
  }
  setCollapsed(collapsed);
  wireSidebar();
  renderSidebar();
})();
