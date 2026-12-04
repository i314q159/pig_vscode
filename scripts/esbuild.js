/* Build script for the PiG Agent extension and desktop app. */
const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const rootDir = path.join(__dirname, "..");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");
const withDesktop = process.argv.includes("--desktop");

// Every build artifact lives under one folder, grouped by product:
// build/vscode/ for the extension, build/desktop/ for the Electron app.
const outDir = path.join(rootDir, "build", "vscode");
const desktopOutDir = path.join(rootDir, "build", "desktop");
fs.mkdirSync(outDir, { recursive: true });
if (withDesktop) fs.mkdirSync(desktopOutDir, { recursive: true });

const extensionConfig = {
  entryPoints: [path.join(rootDir, "src", "extension", "extension.ts")],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node18",
  outfile: path.join(outDir, "extension.js"),
  external: ["vscode"],
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

const webviewConfig = {
  entryPoints: [path.join(rootDir, "src", "webview", "main.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: path.join(outDir, "chat.js"),
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

const cssConfig = {
  entryPoints: [path.join(rootDir, "src", "webview", "style.css")],
  bundle: true,
  outfile: path.join(outDir, "chat.css"),
  minify: production,
  logLevel: "info",
};

// Run after each desktop rebuild so `--watch` keeps the static assets fresh.
const desktopAssetsPlugin = {
  name: "desktop-assets",
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length === 0) copyDesktopAssets();
    });
  },
};

// The desktop main process reuses src/host/chatController.ts. esbuild aliases
// its bare `vscode` import to the Electron implementation; the extension build
// above keeps `vscode` external.
const desktopMainConfig = {
  entryPoints: [path.join(rootDir, "src", "desktop", "main.ts")],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  outfile: path.join(desktopOutDir, "main.js"),
  external: ["electron"],
  alias: { vscode: path.join(rootDir, "src", "desktop", "vscode-shim.ts") },
  sourcemap: !production,
  minify: production,
  logLevel: "info",
  plugins: [desktopAssetsPlugin],
};

const desktopPreloadConfig = {
  entryPoints: [path.join(rootDir, "src", "desktop", "preload.ts")],
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  outfile: path.join(desktopOutDir, "preload.js"),
  external: ["electron"],
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

function desktopPage(entry, outfile) {
  return {
    entryPoints: [path.join(rootDir, "src", "desktop", "pages", entry)],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    outfile: path.join(desktopOutDir, outfile),
    sourcemap: !production,
    minify: production,
    logLevel: "info",
  };
}

const desktopConfigs = withDesktop
  ? [
      desktopMainConfig,
      desktopPreloadConfig,
      desktopPage("pickerPage.ts", "picker.js"),
      desktopPage("settingsPage.ts", "settings.js"),
      desktopPage("diffPage.ts", "diff.js"),
    ]
  : [];

const configs = [extensionConfig, webviewConfig, cssConfig, ...desktopConfigs];

// The helper windows load their HTML/CSS from build/desktop next to the bundled
// page scripts; esbuild only emits the scripts, so copy the static assets.
const desktopAssets = [
  "picker.html",
  "picker.css",
  "settings.html",
  "settings.css",
  "diff.html",
  "diff.css",
];

// The main window loads build/desktop/shell/index.html in both dev and the
// packaged app, keeping the three-level relative paths to build/ and media/.
const shellAssets = ["index.html", "app.css", "host.js", "demo-host.js"];

const desktopPagesDir = path.join(rootDir, "src", "desktop", "pages");
const desktopShellDir = path.join(rootDir, "src", "desktop", "shell");

function copyDesktopAssets() {
  for (const file of desktopAssets) {
    fs.copyFileSync(path.join(desktopPagesDir, file), path.join(desktopOutDir, file));
  }
  const shellOutDir = path.join(desktopOutDir, "shell");
  fs.mkdirSync(shellOutDir, { recursive: true });
  for (const file of shellAssets) {
    fs.copyFileSync(path.join(desktopShellDir, file), path.join(shellOutDir, file));
  }
}

// HTML/CSS in src/desktop/pages and src/desktop/shell are not imported by any
// bundle, so esbuild cannot watch them. Mirror them into build/desktop whenever
// they change so `--watch --desktop` keeps the whole app in sync.
function watchDesktopAssets() {
  let pending = null;
  const refresh = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      try {
        copyDesktopAssets();
      } catch (error) {
        console.error(`[desktop-assets] ${error.message}`);
      }
    }, 50);
  };
  for (const dir of [desktopPagesDir, desktopShellDir]) {
    fs.watch(dir, { persistent: true }, refresh);
  }
  console.log("[watch] watching desktop static assets...");
}

async function main() {
  if (watch) {
    const contexts = await Promise.all(configs.map((config) => esbuild.context(config)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    if (withDesktop) watchDesktopAssets();
    console.log(
      `[watch] watching extension, webview and desktop sources${withDesktop ? "" : " (desktop disabled)"}...`
    );
    return;
  }
  await Promise.all(configs.map((config) => esbuild.build(config)));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});