const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const rootDir = path.join(__dirname, "..");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

const outDir = path.join(rootDir, "build", "vscode");
fs.mkdirSync(outDir, { recursive: true });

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

const configs = [extensionConfig, webviewConfig, cssConfig];

async function main() {
  if (watch) {
    const contexts = await Promise.all(configs.map((config) => esbuild.context(config)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log("[watch] watching extension and webview sources...");
    return;
  }
  await Promise.all(configs.map((config) => esbuild.build(config)));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
