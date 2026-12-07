import * as vscode from "vscode";
import { ChatController } from "../host/chatController";
import { fileIconThemeRoots } from "../host/fileIcons";

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "pig.chatView";

  constructor(
    private readonly controller: ChatController,
    private readonly extensionUri: vscode.Uri
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    const webview = webviewView.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, "build", "vscode"),
        vscode.Uri.joinPath(this.extensionUri, "media"),
        ...fileIconThemeRoots(),
      ],
    };
    webview.html = this.getHtml(webview);
    this.controller.attach(webview);
    this.controller.setViewVisible(webviewView.visible);
    webviewView.onDidChangeVisibility(() => this.controller.setViewVisible(webviewView.visible));
    webviewView.onDidDispose(() => this.controller.detach());
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "build", "vscode", "chat.js")
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "build", "vscode", "chat.css")
    );
    const logoSrc = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, "media", "pig-icon.png")
    );
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>PiG</title>
</head>
<body>
  <div id="app" data-logo="${logoSrc}">
    <header class="topbar">
      <img class="brand-logo" src="${logoSrc}" alt="" aria-hidden="true" />
      <div class="brand">
        <span class="brand-name">PiG</span>
        <span class="session-name" id="sessionName"></span>
      </div>
      <div class="topbar-actions">
        <button class="icon-button" id="newChat" title="New chat" aria-label="New chat">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 2.5a.75.75 0 0 1 .75.75v4h4a.75.75 0 0 1 0 1.5h-4v4a.75.75 0 0 1-1.5 0v-4h-4a.75.75 0 0 1 0-1.5h4v-4A.75.75 0 0 1 8 2.5Z"/></svg>
        </button>
        <button class="icon-button" id="history" title="Session history" aria-label="Session history">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm0 1.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Zm0 1.5a.75.75 0 0 1 .75.75v2.44l1.72 1.15a.75.75 0 1 1-.83 1.25L7.5 8.55A.75.75 0 0 1 7.25 8V5.75A.75.75 0 0 1 8 5Z"/></svg>
        </button>
        <div class="topbar-menu-wrap">
          <button class="icon-button" id="settings" title="Settings" aria-label="Settings" aria-haspopup="menu" aria-expanded="false">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M2.75 4.5h4.4a.75.75 0 0 1 0 1.5h-4.4a.75.75 0 0 1 0-1.5Zm7.1 0h3.4a.75.75 0 0 1 0 1.5h-3.4a.75.75 0 0 1 0-1.5ZM5.5 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM4.5 5.5a1 1 0 1 1 2 0 1 1 0 0 1-2 0ZM2.75 10h2.4a.75.75 0 0 1 0 1.5h-2.4a.75.75 0 0 1 0-1.5Zm5.1 0h5.4a.75.75 0 0 1 0 1.5h-5.4a.75.75 0 0 1 0-1.5ZM11 8.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm-1 2.5a1 1 0 1 1 2 0 1 1 0 0 1-2 0Z"/></svg>
          </button>
          <div id="settingsMenu" class="add-menu topbar-menu hidden" role="menu" aria-label="PiG settings"></div>
        </div>
      </div>
    </header>

    <div id="sessionPanel" class="session-panel hidden" role="dialog" aria-label="Recent sessions">
      <div class="session-panel-head">
        <span>Recent sessions</span>
        <button type="button" class="icon-button" id="sessionPanelClose" title="Close" aria-label="Close">×</button>
      </div>
      <div id="sessionList" class="session-list"></div>
    </div>

    <main id="messages" class="messages" role="log" aria-live="polite">
      <div id="empty" class="empty">
        <img class="empty-logo" src="${logoSrc}" alt="PiG" />
        <h1>What can I help you with?</h1>
        <p class="empty-sub">PiG can read code, edit files, run commands, and walk you through its thinking.</p>
        <div class="suggestions">
          <button class="suggestion" data-prompt="Give me a quick overview of this project: what it is, its tech stack, and directory structure.">Understand this project</button>
          <button class="suggestion" data-prompt="Review the git changes in the current workspace and point out potential issues.">Review uncommitted changes</button>
          <button class="suggestion" data-prompt="Add unit tests for the currently open file.">Write unit tests</button>
          <button class="suggestion" data-prompt="Search the project for TODO and FIXME items and organize them by priority.">Organize TODOs</button>
        </div>
        <p class="empty-hint">Type @ to reference files · Type / for commands</p>
      </div>
      <div id="list" class="list"></div>
    </main>

    <button id="jump" class="jump hidden" title="Jump to latest message">
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 3.5a.75.75 0 0 1 .53.22l4 4a.75.75 0 0 1-1.06 1.06L8.75 6.06V12a.75.75 0 0 1-1.5 0V6.06L4.53 8.78a.75.75 0 0 1-1.06-1.06l4-4A.75.75 0 0 1 8 3.5Z"/></svg>
    </button>

    <footer class="composer" id="composer">
      <div id="menu" class="menu hidden" role="listbox"></div>
      <div class="input-shell">
        <div id="images" class="images hidden"></div>
        <div id="contexts" class="contexts hidden"></div>
        <div class="input-wrap">
          <div class="input-placeholder" id="inputPlaceholder" aria-hidden="true">
            <span class="input-placeholder-title">Ask PiG…</span>
          </div>
          <textarea id="input" rows="1" aria-label="Message input"></textarea>
        </div>
        <div class="composer-toolbar">
          <div class="add-context" id="addContext">
            <button type="button" class="add-button" id="addButton" title="Add context" aria-haspopup="menu" aria-expanded="false" aria-label="Add context">
              <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>
            </button>
            <div class="add-menu hidden" id="addMenu" role="menu" aria-label="Add context"></div>
          </div>
          <div class="shell-controls">
            <div class="picker model-pick" id="modelPicker">
              <button type="button" class="picker-trigger" id="modelTrigger" aria-haspopup="listbox" aria-expanded="false" aria-label="Model">
                <span id="modelLabel">Model</span>
              </button>
              <div class="picker-menu hidden" id="modelMenu" role="listbox" aria-label="Model"></div>
            </div>
            <span class="control-divider" aria-hidden="true"></span>
            <div class="picker thinking-pick" id="thinkingPicker">
              <button type="button" class="picker-trigger" id="thinkingTrigger" aria-haspopup="listbox" aria-expanded="false" aria-label="Thinking effort">
                <span id="thinkingLabel">Thinking</span>
              </button>
              <div class="picker-menu hidden" id="thinkingMenu" role="listbox" aria-label="Thinking effort"></div>
            </div>
          </div>
          <div class="toolbar-spacer"></div>
          <button class="send-button" id="send" title="Send (Enter)" aria-label="Send">
            <svg id="sendIcon" viewBox="0 0 16 16" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3.6M3.9 7.6 8 3.5l4.1 4.1"/></svg>
            <svg id="stopIcon" class="hidden" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor"/></svg>
          </button>
        </div>
      </div>
      <div class="composer-bar">
        <div class="status-line">
          <span id="status" class="status"></span>
          <button type="button" id="queue" class="queue hidden" title="Clear queued messages"></button>
        </div>
        <span id="usage" class="usage"></span>
      </div>
      <div class="hint" id="hint">Enter to send · Shift+Enter for newline · @ files · / commands · paste images</div>
    </footer>

    <div id="toast" class="toast hidden" role="status"></div>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let i = 0; i < 32; i += 1) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
