# PiG web demo

A browser-only version of the PiG chat view. It reuses the exact webview UI
(`webview/main.ts` → `build/vscode/chat.js`, `webview/style.css` → `build/vscode/chat.css`)
and adds the pieces VS Code normally provides: theme variables, a collapsible
conversation sidebar, and a host that answers the webview's `postMessage`
calls.

```powershell
npm run app
# → http://localhost:4173/app/
```

`npm run app` builds the webview bundle and starts a zero-dependency static
server rooted at the repository. Use `npm run app:serve` if the bundle is
already built.

## What works

- **Conversation sidebar** — grouped by Today / Yesterday / Previous 7 days,
  collapsible with the chevron or `Ctrl+B`. The toggle in the topbar brings it
  back. Conversations are stored in `localStorage`.
- **Streaming replies** — sending a message streams a canned thinking block and
  answer, updates the token/context footer, and can be stopped mid-flight.
- **Composer controls** — model picker, thinking picker, `@` file mentions,
  `/` commands, context chips, and file paste / drag-and-drop.
- **Context attachment** — the `+` menu attaches the demo file or a demo
  selection. Pasted and dropped files are read in the browser and embedded as
  `<file>` blocks.
- **Slash commands** — `/new`, `/resume`, `/help`, `/model`, `/compact`, plus
  the demo `review` / `explain` / `tests` commands.

## What is mocked

`app/host.js` replaces the extension host. It:

- implements `acquireVsCodeApi` (`getState` / `setState` / `postMessage`),
- keeps conversations in `localStorage`,
- streams scripted answers instead of calling a model,
- simulates file attach and `@` file search with a small demo file list,
- shows toasts for actions that need VS Code (opening files, settings).

No network requests are made and nothing leaves the browser.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Shell: sidebar + the chat markup from `src/chatViewProvider.ts` |
| `app.css` | VS Code theme variables and sidebar/layout styles |
| `host.js` | Mock extension host, conversation store, streaming replies |
| `serve.js` | Static server for the repo root |

The chat surface itself lives in the extension sources. When `webview/main.ts`
or `webview/style.css` changes, rerun `npm run compile` (or `npm run app`) to
refresh `build/vscode/chat.js` / `build/vscode/chat.css`. Keep the chat markup in
`index.html` in sync with the template in `src/chatViewProvider.ts`.
