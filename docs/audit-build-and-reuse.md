# Build & code-reuse audit

Date: 2026-12-04 · Scope: VSIX packaging, GitHub Actions, Electron/Inno packaging, reuse between the VS Code and desktop products.

## 1. Executive summary

- The Marketplace VSIX is clean: `npx @vscode/vsce ls --no-dependencies` reports only 8 source files
  (`LICENSE`, `package.json`, `README.md`, `media/*`, `build/vscode/{extension.js,chat.js,chat.css}`).
  `vsce package` adds only `extension.vsixmanifest` and `[Content_Types].xml`.
  Nothing from `src/`, `scripts/`, `build/desktop/`, `node_modules/`, docs or source maps ships.
- `release.yml` is configured to produce both artifacts: `build/vscode/pig-agent-<version>.vsix` and
  `build/desktop/PiG-Setup-<version>.exe`, and attaches both to the GitHub Release.
- Three concrete release bugs were found/fixed:
  1. `installer.iss` unconditionally referenced `compiler:Languages\ChineseSimplified.isl`. That is a
     third-party translation that is not guaranteed to be present in a stock Inno Setup 6 install, so a
     clean `choco install innosetup` CI image could fail at ISCC.
  2. The installer's default `SourceDir`/`OutputDir` relative paths used `..\..\` (repo parent) instead of
     `..\` (repo root).
  3. `build-desktop.js` did not verify that ISCC actually produced the expected installer file.
- Reuse is strong where it matters: ~51% of authored source lines are the shared `src/host/` core plus the
  shared webview UI (`build/vscode/chat.js` + `chat.css`) consumed by both products. The real duplication is
  (a) the chat DOM copied almost verbatim into `shell/index.html` and (b) the sidebar/session host logic
  copied between `host.js` and `demo-host.js`.

## 2. VS Code Marketplace package (.vsix)

### 2.1 Entry point and expected contents

`package.json` has `"main": "./build/vscode/extension.js"`. The VSIX contains that path as
`extension/build/vscode/extension.js` (verified in the existing `pig-agent-0.1.1.vsix`), so the manifest is
consistent with the bundle layout.

Expected and verified payload:

| Path | Purpose |
| --- | --- |
| `extension/package.json` | manifest |
| `extension/README.md`, `extension/LICENSE.txt` | docs/legal |
| `extension/build/vscode/extension.js` | extension host bundle |
| `extension/build/vscode/chat.js` | webview UI bundle |
| `extension/build/vscode/chat.css` | webview CSS bundle |
| `extension/media/pig-icon.png`, `pig.svg` | icon/assets |
| `extension.vsixmanifest`, `[Content_Types].xml` | VSIX metadata added by vsce |

### 2.2 Exclusions

`.vscodeignore` now excludes, in addition to the previous rules:

```text
.claude/**
docs/**
build/icon.ico
build/tmp-*/**
build/tmp-*.log
todo.md
```

`build/desktop/**`, `src/**`, `scripts/**`, `node_modules/**`, `*.map`, `tsconfig*.json`, `.github/**` and
`package-lock.json` were already excluded. `vsce` additionally ignores `**/*.vsix` by default, so an old
VSIX output directory cannot recursively embed a previous package.

> Note: do **not** add a `files` field to `package.json` while `.vscodeignore` exists. VSCE v4 hard-fails
> with "Both a .vscodeignore file and a files property ... were found."

### 2.3 `--out build/vscode` nuance

`vsce` treats `--out` as a directory only when that path already exists; otherwise it is used as the literal
output file name. Because `vscode:prepublish` creates `build/vscode` first this normally works, but the
`package` script now creates the directory explicitly first, so the artifact is always
`build/vscode/pig-agent-<version>.vsix`:

```json
"package": "node -e \"require('fs').mkdirSync('build/vscode',{recursive:true})\" && npx --yes @vscode/vsce package --out build/vscode"
```

## 3. GitHub Actions

### 3.1 Workflow responsibilities

| Workflow | Trigger | Output |
| --- | --- | --- |
| `build.yml` | push to `main`, PR, dispatch | typecheck + extension/webview/desktop bundles; now also packages and verifies the VSIX |
| `publish.yml` | `v*` tag, dispatch | Marketplace publish (`vsce publish --oidc --no-dependencies`), extension only |
| `release.yml` | `v*` tag, dispatch | VSIX + Electron app + Inno installer, uploaded and attached to the GitHub Release |

All jobs run at the repository root and use `npm ci`; Node 22 is configured. No wrong working directory was
found — `scripts/esbuild.js` and `scripts/build-desktop.js` resolve the root from `__dirname/..`.

### 3.2 Fixes applied

- `build.yml`: added a "Package VSIX and verify contents" step that runs `npm run package` and fails if the
  `extension.js` / `chat.js` / `chat.css` / `package.json` entries are missing, or if `src/`, `scripts/`,
  `docs/`, `node_modules/`, `build/desktop/` or `*.map` entries appear.
- `release.yml`: added a PowerShell "Verify VSIX contents" step doing the same check on the actual zip
  before the artifacts are uploaded.
- `publish.yml`: added `npx tsc --noEmit` as a typecheck gate before publishing (extension sources only;
  `npm run typecheck` also covers desktop and would couple Marketplace publishing to desktop-only errors).
- No duplicated `npm ci`, permission, or artifact-name problems were found. `release.yml` keeps
  `permissions: contents: write` for `softprops/action-gh-release`; `publish.yml` keeps
  `id-token: write` for OIDC.

### 3.3 Release artifacts

| Artifact | Produced by | Name |
| --- | --- | --- |
| VS Code extension | `vsce package` (runs `vscode:prepublish` → esbuild `--production`) | `build/vscode/pig-agent-<version>.vsix` |
| Electron app (unpacked) | `npm run desktop:build` → `@electron/packager` | `build/desktop/app/PiG-win32-x64/` |
| Windows installer | ISCC (`scripts/installer.iss`) | `build/desktop/PiG-Setup-<version>.exe` |

There is currently **no portable zip**. The release attaches the installer only. If a portable artifact is
wanted later, zip `build/desktop/app/PiG-win32-x64/` in `release.yml` and add the glob to both the upload
and release `files:` lists.

## 4. Desktop packaging correctness

`scripts/build-desktop.js` stages a minimal app mirroring the repo layout:

```text
build/desktop/stage/
  package.json                     main: build/desktop/main.js
  build/desktop/{main,preload}.js  bundles
  build/desktop/{picker,settings,diff}.{html,css,js}
  build/desktop/shell/{index.html,app.css,host.js,demo-host.js}
  build/vscode/{chat.js,chat.css}
  media/{pig-icon.png,pig.svg}
```

Paths were checked against `src/desktop/main.ts` (`app.getAppPath() + build/desktop/...`), helper windows
(`pageDir/*.html`) and `shell/index.html` (`../../../build/vscode/chat.js`, `../../../media/...`). All
resolve inside the staged/asar layout, and the Electron main process bundles `src/host/chatController.ts`
(no runtime `node_modules` needed; `prune: true` is therefore a no-op).

Naming is consistent: app name/product name `PiG`, executable `PiG.exe`, installer `PiG-Setup-<version>.exe`,
publisher `PiG`. `app.setAppUserModelId("com.pig.desktop")` is a separate Windows notification identifier,
not the Inno `AppId` GUID.

Fixes applied to this area:

- `installer.iss`: corrected default relative paths from `..\..\build\...` to `..\build\...`.
- `installer.iss` + `build-desktop.js`: `ChineseSimplified.isl` is now optional. `build-desktop.js` sets
  `/DHasChineseIsl=1` only if the file exists under `ISCC.exe`'s `Languages/` directory; otherwise the
  installer compiles in English.
- `build-desktop.js`: after running ISCC, the expected `PiG-Setup-<version>.exe` is asserted to exist.

## 5. Code-reuse audit (no refactor performed)

### 5.1 Shared core (good)

| Shared module | Lines | Used by |
| --- | ---: | --- |
| `src/host/chatController.ts` | 2,337 | extension + Electron main process |
| `src/host/protocol.ts` | 267 | extension + desktop |
| `src/host/sessions.ts` | 183 | extension + desktop |
| `src/host/pigRpc.ts` | 222 | via chatController |
| `src/host/fileIcons.ts` | 299 | extension + desktop |
| **`src/host/` total** | **3,308** | |
| `src/webview/main.ts` + `markdown.ts` + `diff.ts` → `chat.js` | 2,073 | VS Code webview **and** Electron renderer |
| `src/webview/style.css` → `chat.css` | 1,699 | VS Code webview **and** Electron renderer |

Authored source total is ~13,884 lines across `src/host` (3,308), `src/extension` (224),
`src/webview` (3,772) and `src/desktop` (6,580). Roughly **7,080 lines (~51%)** are shared between the two
products (host core + webview UI). This is the design's main strength.

### 5.2 Duplication metrics

| Comparison | Metric | Result |
| --- | --- | ---: |
| `src/extension/chatViewProvider.ts` HTML vs `src/desktop/shell/index.html` | useful lines in provider body also in shell `#app` | **87 / 97 (89.7%)** |
| same | shared element ids | **36 / 38 (94.7%)** |
| same | shared unique tags | 71 / 82 |
| `src/desktop/shell/host.js` vs `demo-host.js` | useful lines of `host.js` also in `demo-host.js` | **316 / 523 (60.4%)** |
| same | shared function names | 28 (`renderSidebar`, `relativeTime`, `groupLabel`, `wireSidebar`, `wireSidebarResizer`, dialog/delete/archive flow, …) |
| same | identical 6-line blocks | 131 |
| `src/webview/main.ts` vs `host.js` | useful lines duplicated | 85 / 1,502 (5.7%) |
| `src/webview/main.ts` vs `demo-host.js` | useful lines duplicated | 85 / 1,502 (5.7%) |
| `style.css` vs `shell/app.css` | rule-level: shared selectors / identical rule bodies | 12 shared selectors, **0 identical bodies** (of 231 vs 102 rules) |
| `style.css` vs `pages/picker.css` | rule-level | 6 shared selectors, 1 identical body |
| `style.css` vs `pages/settings.css` / `diff.css` | rule-level | 5 / 3 shared selectors, 0 identical bodies |

Interpretation:

- **HTML is the biggest true duplication.** `shell/index.html` is a near-copy of the provider's chat markup
  plus a ~60-line sidebar wrapper. Ids such as `input`, `send`, `modelMenu`, `status`, `usage`, `toast` must
  be kept in sync by hand today.
- **`host.js` vs `demo-host.js` is the second duplication hotspot.** The demo re-implements the sidebar,
  grouping, bulk selection, rename/archive/delete dialogs and resizer instead of sharing them.
- **CSS is not really duplicated.** `shell/index.html` loads `chat.css` directly and `app.css` is additive
  shell/theme styling. The 36% raw line overlap comes from ubiquitous declarations such as `display: flex`,
  not copied rules.
- **`main.ts` is not a duplication hotspot** with the hosts (5.7% line overlap, only `basename`/`showToast`/
  `truncate` names shared). The shared UI is already imported as a bundle.

### 5.3 Highest-value refactors (suggested, not done)

1. **Single source for the chat markup.** Extract the `<div id="app">…</div>` body from
   `chatViewProvider.ts` into one shared template (e.g. `src/webview/chat.html` inlined at build time, or a
   small DOM-building module) and have `shell/index.html` compose the sidebar around that same source.
   Removes ~90 duplicated lines immediately and prevents id/selector drift (the likely root of the `/` and
   `@` Enter-handling bug noted in `todo.md`).
2. **Shared sidebar/session host module.** Move the storage-agnostic sidebar + dialogs + resizer from
   `host.js` into `src/desktop/shell/sidebar.js`, with a thin adapter interface; `demo-host.js` provides the
   `localStorage` adapter and `host.js` the IPC adapter. Removes ~300–450 duplicated lines and 28 duplicate
   functions.
3. **Shared theme tokens (low priority).** Move `:root` color/theme variables shared by `app.css` and
   `pages/*.css` into one `shell/theme.css`. Only ~12 selectors overlap today, so this is cleanup, not a big win.
4. **Keep `src/host/chatController.ts` as the single core.** It is already correctly shared and should not be
   forked for desktop.

## 6. Build commands

```bash
# dependencies
npm ci

# bundles only (extension + webview; add --desktop for desktop bundles)
node scripts/esbuild.js
node scripts/esbuild.js --desktop

# VS Code extension package → build/vscode/pig-agent-<version>.vsix
npm run package
# equivalent without the mkdir helper:
npx --yes @vscode/vsce package --no-dependencies --out build/vscode

# Electron app only → build/desktop/app/PiG-win32-x64/
npm run desktop:build -- --no-installer

# Electron app + Inno installer → build/desktop/PiG-Setup-<version>.exe
# (requires Inno Setup 6; set ISCC if it is not under Program Files)
npm run desktop:build -- --require-installer

# typecheck both tsconfigs
npm run typecheck
```

## 7. Files changed in this audit

- `.vscodeignore` — added docs/todo/temp/build-icon exclusions.
- `package.json` — `package` script creates `build/vscode` before invoking vsce.
- `.github/workflows/build.yml` — package + verify VSIX contents.
- `.github/workflows/release.yml` — verify VSIX contents before upload/release.
- `.github/workflows/publish.yml` — extension typecheck gate.
- `scripts/installer.iss` — corrected default paths; optional Chinese translation.
- `scripts/build-desktop.js` — conditional `HasChineseIsl` define; assert installer output.
- `docs/audit-build-and-reuse.md` — this document.