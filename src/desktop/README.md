# PiG desktop

The standalone PiG chat page. It reuses the exact webview UI
(`src/webview/main.ts` → `build/vscode/chat.js`, `src/webview/style.css` → `build/vscode/chat.css`)
and adds what VS Code normally provides: theme variables, a collapsible
conversation sidebar, and a host that answers the webview's `postMessage` calls.

There are two hosts:

- **Electron app** — `main.ts` owns the real `pig --mode rpc` process through
  `src/host/chatController.ts`, with the VS Code API implemented by `vscode-shim.ts`.
  `shell/host.js` is the renderer bridge that relays IPC and renders real sessions.
- **Browser demo** — `shell/demo-host.js` keeps conversations in `localStorage` and
  streams scripted replies. No network requests are made.

## Run

```powershell
npm run desktop        # build and launch the Electron app
npm run desktop:build  # build the app and, with Inno Setup 6, the installer
npm run app            # browser demo → http://localhost:4173/desktop/
npm run app:serve      # browser demo using an existing build
```

`npm run app` builds the webview bundle and starts a zero-dependency static
server rooted at the repository.

## Desktop app

- **Real sessions** — the sidebar lists the session files under
  `~/.pig/agent/sessions/` for the current folder; switching a chat sends
  `resumeSession` to PiG. Electron loads the page from `build/desktop/shell/`,
  which `scripts/esbuild.js --desktop` fills from `src/desktop/shell/`.
- **Folder switching** — click the footer folder or use `File → Open Folder…`;
  PiG restarts in the chosen directory.
- **Settings** — `File → Settings…` edits the same `pig.*` keys as VS Code and
  stores them under the app's `userData` directory.
- **Edits and diffs** — captured edits open in a diff window; revert and
  checkpoint restore work as in the extension.
- **Context attachment** — the `+` menu, file paste and drag-and-drop read files
  through the main process.
- **Native surfaces** — model/thinking pickers, settings, diff and session
  pickers are real windows built from `pickerPage.ts`, `settingsPage.ts` and
  `diffPage.ts`.
- **Theme** — follows the Windows app mode (Settings → Personalization →
  Colors): `nativeTheme.themeSource` is `"system"`, and the shell plus helper
  windows switch palettes through `prefers-color-scheme`.

## Browser demo

`shell/demo-host.js` replaces the extension host when `window.pigDesktop` is absent. It
implements `acquireVsCodeApi`, keeps conversations in `localStorage`, streams
scripted answers, and simulates file attach and `@` search with a small demo
file list.

## Files

| File | Purpose |
| --- | --- |
| `shell/index.html` | Shell: sidebar + the chat markup from `src/extension/chatViewProvider.ts` |
| `shell/app.css` | VS Code theme variables and sidebar/layout styles |
| `shell/host.js` | Electron renderer bridge: `acquireVsCodeApi`, IPC relay, real sidebar |
| `shell/demo-host.js` | Browser-only demo host, conversation store and streaming replies |
| `main.ts` | Electron entry point and host (spawns PiG via `ChatController`) |
| `preload.ts` | Context-isolated `contextBridge` API for every window |
| `vscode-shim.ts` | The VS Code API subset `ChatController` needs |
| `settings-schema.ts` | Desktop `pig.*` settings, defaults and validation |
| `pages/pickerPage.ts`, `pages/settingsPage.ts`, `pages/diffPage.ts` | Native helper windows |
| `pages/*.html`, `pages/*.css` | Helper-window markup and styles |
| `../../scripts/serve-demo.js` | Static server for the repo root (browser demo) |
| `../../scripts/build-desktop.js`, `../../scripts/installer.iss` | Packaging and Inno Setup installer |

The chat surface itself lives in the extension sources. When
`src/webview/main.ts` or `src/webview/style.css` changes, rerun
`npm run compile` (or `npm run app`) to refresh `build/vscode/chat.js` /
`build/vscode/chat.css`. Keep the chat markup in `shell/index.html` in sync with
the template in `src/extension/chatViewProvider.ts`.