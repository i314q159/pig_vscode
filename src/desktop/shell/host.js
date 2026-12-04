/*
 * Desktop host bridge for the PiG chat page.
 *
 * In Electron the real host runs in the main process. This file only:
 *   1. implements the synchronous acquireVsCodeApi() seam the webview expects,
 *   2. relays host messages into the page,
 *   3. renders the app sidebar from real PiG sessions.
 *
 * The browser demo lives in ./demo-host.js and takes over when there is no
 * window.pigDesktop bridge.
 */
(function () {
  "use strict";

  const api = window.pigDesktop;
  if (!api) return;

  const WEBVIEW_STATE_KEY = "pig-desktop-webview-state";
  const COLLAPSE_KEY = "pig-desktop-sidebar-collapsed";
  const SIDEBAR_WIDTH_KEY = "pig-desktop-sidebar-width";
  const SIDEBAR_MIN_WIDTH = 180;
  const SIDEBAR_MAX_WIDTH = 520;
  const SIDEBAR_DEFAULT_WIDTH = 252;
  const DAY = 24 * 3600 * 1000;

  /* ------------------------------- Webview API ------------------------------ */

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
        api.postMessage(message);
      },
    };
  };

  function dispatchHostMessage(message) {
    window.dispatchEvent(new MessageEvent("message", { data: message }));
  }

  api.onHostMessage((message) => {
    dispatchHostMessage(message);
    handleHostMessage(message);
  });

  function send(message) {
    api.postMessage(message);
  }

  function showToast(level, message) {
    dispatchHostMessage({ t: "toast", level, message });
  }

  /* --------------------------------- State ---------------------------------- */

  /** @type {Array<{path:string,name?:string,preview?:string,mtime:number,relative?:string,current?:boolean}>} */
  let sessions = [];
  /** @type {Record<string,string>} */
  let aliases = {};
  /** @type {Set<string>} */
  let archived = new Set();
  let currentPath = "";
  let cwd = "";
  let sessionName = "";
  let sidebarView = "chats";
  let selecting = false;
  /** @type {Set<string>} */
  const selected = new Set();
  let menuPath = null;
  let sessionRefreshTimer;

  const hiddenByArchive = (session) => archived.has(normalizePath(session.path));
  const isCurrent = (session) => normalizePath(session.path) === normalizePath(currentPath);

  function normalizePath(value) {
    return String(value || "")
      .replace(/\\/g, "/")
      .toLowerCase();
  }

  function basename(value) {
    const text = String(value || "");
    const index = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
    return index >= 0 ? text.slice(index + 1) : text;
  }

  function sessionTitle(session) {
    const alias = aliases[session.path];
    const candidate =
      session.name || alias || session.preview || basename(session.path).replace(/\.jsonl$/i, "");
    const text = String(candidate || "Untitled session").trim();
    return text.length > 80 ? `${text.slice(0, 79)}…` : text;
  }

  function requestSessions(delay = 0) {
    if (sessionRefreshTimer) clearTimeout(sessionRefreshTimer);
    sessionRefreshTimer = window.setTimeout(() => {
      sessionRefreshTimer = undefined;
      send({ t: "listSessions" });
    }, delay);
  }

  /* -------------------------------- Sidebar --------------------------------- */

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
  const foot = document.querySelector(".sessions-foot");

  function setCollapsed(collapsed) {
    shell?.classList.toggle("collapsed", collapsed);
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      // Ignore storage failures.
    }
  }

  function isCollapsed() {
    return !!shell?.classList.contains("collapsed");
  }

  function startOfDay(timestamp) {
    const date = new Date(timestamp);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  function groupLabel(timestamp) {
    const today = startOfDay(Date.now());
    const day = startOfDay(timestamp);
    if (day === today) return "Today";
    if (day === today - DAY) return "Yesterday";
    if (today - day < 7 * DAY) return "Previous 7 days";
    return "Older";
  }

  function relativeTime(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
    const diff = Math.max(0, Date.now() - timestamp);
    const today = startOfDay(Date.now());
    if (diff < 60 * 1000) return "just now";
    if (diff < 3600 * 1000) return `${Math.max(1, Math.round(diff / 60000))} min ago`;
    if (startOfDay(timestamp) === today) {
      return new Date(timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    if (startOfDay(timestamp) === today - DAY) return "Yesterday";
    if (diff < 7 * DAY) return `${Math.round(diff / DAY)} days ago`;
    return new Date(timestamp).toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function visibleSessions() {
    return sessions
      .filter((session) => {
        const isArchived = hiddenByArchive(session);
        return sidebarView === "archived" ? isArchived : !isArchived;
      })
      .sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  }

  function archivedTotal() {
    return sessions.filter((session) => hiddenByArchive(session)).length;
  }

  function renderSidebar() {
    if (!sessionList) return;
    sessionList.textContent = "";
    sessionList.classList.toggle("selecting", selecting);

    const list = visibleSessions();
    if (!list.length) {
      const empty = document.createElement("p");
      empty.className = "session-empty";
      empty.textContent =
        sidebarView === "archived"
          ? "No archived sessions. Archive chats you want to keep out of the list."
          : "No sessions for this folder yet. Start one below.";
      sessionList.appendChild(empty);
    }

    let currentGroup = "";
    for (const session of list) {
      const label = groupLabel(session.mtime || Date.now());
      if (label !== currentGroup) {
        currentGroup = label;
        const heading = document.createElement("div");
        heading.className = "session-group";
        heading.textContent = label;
        sessionList.appendChild(heading);
      }

      const row = document.createElement("div");
      row.className = `session-row${isCurrent(session) ? " active" : ""}`;
      row.dataset.path = session.path;

      const checkWrap = document.createElement("span");
      checkWrap.className = "session-check-wrap";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "session-check";
      check.checked = selected.has(session.path);
      check.setAttribute("aria-label", `Select ${sessionTitle(session)}`);
      check.addEventListener("click", (event) => event.stopPropagation());
      check.addEventListener("change", () => {
        if (check.checked) selected.add(session.path);
        else selected.delete(session.path);
        syncBulkBar();
        row.classList.toggle("is-selected", check.checked);
      });
      checkWrap.appendChild(check);

      const button = document.createElement("button");
      button.type = "button";
      button.className = "session-item";
      button.title = sessionTitle(session);
      const title = document.createElement("span");
      title.className = "session-item-title";
      title.textContent = sessionTitle(session);
      const meta = document.createElement("span");
      meta.className = "session-item-meta";
      meta.textContent = isCurrent(session)
        ? "Current session"
        : relativeTime(session.mtime) || "No messages yet";
      button.append(title, meta);
      button.addEventListener("click", () => {
        if (selecting) {
          check.checked = !check.checked;
          check.dispatchEvent(new Event("change"));
          return;
        }
        activateSession(session.path);
      });

      const more = document.createElement("button");
      more.type = "button";
      more.className = "session-more";
      more.title = "More actions";
      more.setAttribute("aria-label", `Actions for ${sessionTitle(session)}`);
      more.innerHTML =
        '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z"/></svg>';
      more.addEventListener("click", (event) => {
        event.stopPropagation();
        openSessionMenu(session, more);
      });

      // Right-clicking anywhere on the row opens the same actions menu.
      row.addEventListener("contextmenu", (event) => {
        if (selecting) return;
        event.preventDefault();
        openSessionMenu(session, more, { x: event.clientX, y: event.clientY });
      });

      row.append(checkWrap, button, more);
      sessionList.appendChild(row);
    }

    viewChatsBtn?.classList.toggle("is-active", sidebarView === "chats");
    viewArchivedBtn?.classList.toggle("is-active", sidebarView === "archived");
    viewChatsBtn?.setAttribute("aria-selected", String(sidebarView === "chats"));
    viewArchivedBtn?.setAttribute("aria-selected", String(sidebarView === "archived"));
    const archivedTotalCount = archivedTotal();
    if (archivedCount) {
      archivedCount.textContent = String(archivedTotalCount);
      archivedCount.classList.toggle("hidden", archivedTotalCount === 0);
    }
    selectBtn?.classList.toggle("is-active", selecting);
    bulkEl?.classList.toggle("hidden", !selecting);
    if (footText) {
      footText.textContent = cwd || "Choose a folder…";
      footText.title = cwd || "";
    }
    syncBulkBar();
  }

  function syncBulkBar() {
    if (!bulkCount || !bulkAll) return;
    const total = visibleSessions().length;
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
    selecting = Boolean(on) && visibleSessions().length > 0;
    selected.clear();
    closeSessionMenu();
    renderSidebar();
  }

  /* ------------------------------ Row actions ------------------------------- */

  function closeSessionMenu() {
    menuPath = null;
    sessionMenu?.classList.add("hidden");
    if (sessionMenu) sessionMenu.textContent = "";
  }

  function openSessionMenu(session, anchor, position) {
    if (!sessionMenu) return;
    menuPath = session.path;
    sessionMenu.textContent = "";
    const entries = [
      { label: "Rename…", run: () => promptRename(session) },
      {
        label: hiddenByArchive(session) ? "Restore" : "Archive",
        run: () => setArchived([session.path], !hiddenByArchive(session)),
      },
      { label: "Delete", danger: true, run: () => confirmDelete([session.path]) },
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

  function activateSession(path) {
    if (!path) return;
    if (normalizePath(path) === normalizePath(currentPath)) {
      if (narrowWindow()) setCollapsed(true);
      dispatchHostMessage({ t: "focusComposer" });
      return;
    }
    send({ t: "resumeSession", path });
    if (narrowWindow()) setCollapsed(true);
  }

  function newChat() {
    send({ t: "newSession" });
    if (sidebarView !== "chats") sidebarView = "chats";
    selecting = false;
    selected.clear();
    renderSidebar();
    if (narrowWindow()) setCollapsed(true);
    dispatchHostMessage({ t: "focusComposer" });
  }

  function promptRename(session) {
    showDialog({
      title: "Rename session",
      message: "Give this chat a name you'll recognize later.",
      input: sessionTitle(session),
      confirmLabel: "Rename",
      async onConfirm(value) {
        const name = String(value || "").trim();
        if (!name) return;
        const result = await api.renameSession(session.path, name);
        if (!result?.ok) {
          showToast("error", result?.error || "Could not rename the session.");
          return;
        }
        requestSessions(50);
        showToast("success", "Renamed.");
      },
    });
  }

  async function setArchived(paths, archivedValue) {
    const list = paths.filter(Boolean);
    if (!list.length) return;
    for (const path of list) {
      const result = await api.archiveSession(path, archivedValue);
      if (!result?.ok) {
        showToast("error", result?.error || "Could not update the archive.");
        return;
      }
      if (archivedValue) archived.add(path);
      else archived.delete(path);
      selected.delete(path);
    }
    selecting = false;
    renderSidebar();
    showToast(
      "success",
      archivedValue
        ? `Archived ${list.length} session${list.length === 1 ? "" : "s"}.`
        : `Restored ${list.length} session${list.length === 1 ? "" : "s"}.`
    );
  }

  function confirmDelete(paths) {
    const list = paths.filter(Boolean);
    if (!list.length) return;
    showDialog({
      title: list.length === 1 ? "Delete session?" : `Delete ${list.length} sessions?`,
      message: "The session file is moved to the system trash.",
      confirmLabel: "Delete",
      danger: true,
      async onConfirm() {
        for (const path of list) {
          const result = await api.deleteSession(path);
          if (!result?.ok) {
            showToast("error", result?.error || "Could not delete the session.");
            return;
          }
          selected.delete(path);
        }
        selecting = false;
        requestSessions(50);
        showToast("success", `Deleted ${list.length} session${list.length === 1 ? "" : "s"}.`);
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

  /* ------------------------------ Wire sidebar ------------------------------ */

  function narrowWindow() {
    return window.matchMedia("(max-width: 760px)").matches;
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

  function openSidebar() {
    setCollapsed(false);
    renderSidebar();
  }

  async function chooseWorkspace() {
    const result = await api.pickWorkspace();
    if (result?.ok) {
      showToast("success", `Switched to ${result.cwd || "the new folder"}.`);
      requestSessions(100);
    } else if (result?.error) {
      showToast("error", result.error);
    }
  }

  function wireSidebar() {
    document.getElementById("newConversation")?.addEventListener("click", newChat);
    document.getElementById("sessionsCollapse")?.addEventListener("click", () => setCollapsed(true));
    document.getElementById("sessionsOpen")?.addEventListener("click", () => setCollapsed(false));
    document.getElementById("history")?.addEventListener("click", openSidebar);
    selectBtn?.addEventListener("click", () => setSelecting(!selecting));
    viewChatsBtn?.addEventListener("click", () => setView("chats"));
    viewArchivedBtn?.addEventListener("click", () => setView("archived"));
    document.getElementById("bulkCancel")?.addEventListener("click", () => setSelecting(false));
    document.getElementById("bulkArchive")?.addEventListener("click", () => {
      const paths = Array.from(selected);
      if (!paths.length) return;
      void setArchived(paths, sidebarView !== "archived");
    });
    document.getElementById("bulkDelete")?.addEventListener("click", () => {
      const paths = Array.from(selected);
      if (paths.length) confirmDelete(paths);
    });
    bulkAll?.addEventListener("change", () => {
      selected.clear();
      if (bulkAll.checked) for (const session of visibleSessions()) selected.add(session.path);
      renderSidebar();
    });
    foot?.addEventListener("click", () => void chooseWorkspace());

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
    window.addEventListener("focus", () => requestSessions(250));
    wireSidebarResizer();
  }

  /* ------------------------------- Host state ------------------------------- */

  function updateDocumentTitle() {
    const name = sessionName || basename(cwd);
    document.title = name ? `${name} — PiG` : "PiG";
  }

  function applySnapshotState(state) {
    if (!state || typeof state !== "object") return;
    if (typeof state.sessionFile === "string" || state.sessionFile === undefined) {
      currentPath = state.sessionFile || "";
    }
    if (typeof state.cwd === "string") cwd = state.cwd;
    if (typeof state.sessionName === "string" || state.sessionName === undefined) {
      sessionName = state.sessionName || "";
    }
    updateDocumentTitle();
    renderSidebar();
  }

  function handleHostMessage(message) {
    if (!message || typeof message.t !== "string") return;
    switch (message.t) {
      case "snapshot":
        applySnapshotState(message.state);
        requestSessions(0);
        break;
      case "state.patch": {
        const patch = message.patch || {};
        if ("sessionFile" in patch) currentPath = patch.sessionFile || "";
        if (typeof patch.cwd === "string") cwd = patch.cwd;
        if ("sessionName" in patch) sessionName = patch.sessionName || "";
        updateDocumentTitle();
        renderSidebar();
        if (patch.status === "idle") requestSessions(400);
        break;
      }
      case "sessions":
        sessions = Array.isArray(message.sessions) ? message.sessions : [];
        if (typeof message.current === "string" && message.current) currentPath = message.current;
        else {
          const current = sessions.find((session) => session.current);
          if (current) currentPath = current.path;
        }
        for (const session of sessions) {
          // PiG's own name wins over a desktop-only alias.
          if (session.name && aliases[session.path]) delete aliases[session.path];
        }
        renderSidebar();
        break;
      case "items.clear":
        renderSidebar();
        break;
      default:
        break;
    }
  }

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
  requestSessions(300);

  void api.sessionMeta().then((meta) => {
    aliases = meta?.aliases && typeof meta.aliases === "object" ? meta.aliases : {};
    archived = new Set(Array.isArray(meta?.archived) ? meta.archived : []);
    renderSidebar();
  });
})();