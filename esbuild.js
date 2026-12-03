/* Build script for the PiG Agent extension. */
const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

const outDir = path.join(__dirname, "dist");
const mediaDir = path.join(__dirname, "media");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(mediaDir, { recursive: true });

const extensionConfig = {
  entryPoints: [path.join(__dirname, "src", "extension.ts")],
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
  entryPoints: [path.join(__dirname, "webview", "main.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: path.join(mediaDir, "chat.js"),
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

const cssConfig = {
  entryPoints: [path.join(__dirname, "webview", "style.css")],
  bundle: true,
  outfile: path.join(mediaDir, "chat.css"),
  minify: production,
  logLevel: "info",
};

async function main() {
  if (watch) {
    const contexts = await Promise.all([
      esbuild.context(extensionConfig),
      esbuild.context(webviewConfig),
      esbuild.context(cssConfig),
    ]);
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log("[watch] watching extension and webview sources...");
    return;
  }
  await Promise.all([
    esbuild.build(extensionConfig),
    esbuild.build(webviewConfig),
    esbuild.build(cssConfig),
  ]);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
