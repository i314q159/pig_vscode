/*
 * Build the standalone PiG desktop app (Electron) and, when Inno Setup is
 * available, the all-users Windows installer.
 *
 * Usage:
 *   node scripts/build-desktop.js                  # app + installer if ISCC is found
 *   node scripts/build-desktop.js --no-installer   # app only
 *   node scripts/build-desktop.js --require-installer
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const rootDir = path.join(__dirname, "..");
// All desktop artifacts live under build/desktop/, beside build/vscode/.
const outRoot = path.join(rootDir, "build", "desktop");
const stageDir = path.join(outRoot, "stage");
const appOutDir = path.join(outRoot, "app");

const skipInstaller = process.argv.includes("--no-installer");
const requireInstaller = process.argv.includes("--require-installer");

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

function run(command, args) {
  const result = spawnSync(command, args, { cwd: rootDir, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} exited with code ${result.status}`);
  }
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function writeFile(to, content) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, content);
}

function buildWebBundle() {
  console.log("==> Building extension, webview and desktop bundles");
  run(process.execPath, [path.join(__dirname, "esbuild.js"), "--desktop", "--production"]);
}

function prepareStage() {
  console.log("==> Staging desktop app");
  fs.rmSync(stageDir, { recursive: true, force: true });

  // Mirror the repo layout so dev (build/desktop/main.js in the repo) and the
  // packaged asar resolve build/desktop/, build/vscode/ and media/ the same way.
  // Source maps are dev-only and never belong in the packaged app.
  const desktopBundles = [
    "main.js",
    "preload.js",
    "picker.html",
    "picker.css",
    "picker.js",
    "settings.html",
    "settings.css",
    "settings.js",
    "diff.html",
    "diff.css",
    "diff.js",
  ];
  for (const file of desktopBundles) {
    const from = path.join(rootDir, "build", "desktop", file);
    if (fs.existsSync(from)) {
      copyFile(from, path.join(stageDir, "build", "desktop", file));
    }
  }

  // The main window loads build/desktop/shell/, with build/vscode/ and media/
  // three levels up from it in the staged app.
  for (const file of ["index.html", "app.css", "host.js", "demo-host.js"]) {
    copyFile(
      path.join(rootDir, "build", "desktop", "shell", file),
      path.join(stageDir, "build", "desktop", "shell", file)
    );
  }
  for (const file of ["chat.js", "chat.css"]) {
    copyFile(path.join(rootDir, "build", "vscode", file), path.join(stageDir, "build", "vscode", file));
  }
  for (const file of ["pig-icon.png", "pig.svg"]) {
    copyFile(path.join(rootDir, "media", file), path.join(stageDir, "media", file));
  }

  writeFile(
    path.join(stageDir, "package.json"),
    JSON.stringify(
      {
        name: "pig-desktop",
        productName: "PiG",
        version: pkg.version,
        description: "PiG coding agent desktop app",
        author: "PiG",
        license: pkg.license || "MIT",
        main: "build/desktop/main.js",
      },
      null,
      2
    ) + "\n"
  );
}

// Wrap the 256x256 PNG in a single-image .ico container. Windows (and Inno
// Setup) accept PNG-compressed icon entries, so no image conversion is needed.
function makeIcon() {
  const png = fs.readFileSync(path.join(rootDir, "media", "pig-icon.png"));
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width !== height || width > 256) {
    throw new Error(`media/pig-icon.png must be a square PNG up to 256x256 (got ${width}x${height}).`);
  }

  const dimension = width === 256 ? 0 : width;
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(dimension, 6);
  header.writeUInt8(dimension, 7);
  header.writeUInt8(0, 8); // palette size
  header.writeUInt8(0, 9); // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);

  fs.mkdirSync(outRoot, { recursive: true });
  const icoPath = path.join(outRoot, "icon.ico");
  fs.writeFileSync(icoPath, Buffer.concat([header, png]));
  return icoPath;
}

async function packageApp(icoPath) {
  console.log("==> Packaging Electron app");
  const { packager } = require("@electron/packager");
  fs.rmSync(appOutDir, { recursive: true, force: true });

  const appDirs = await packager({
    dir: stageDir,
    out: appOutDir,
    platform: "win32",
    arch: "x64",
    name: "PiG",
    appVersion: pkg.version,
    icon: icoPath,
    asar: true,
    overwrite: true,
    prune: true,
    win32metadata: {
      CompanyName: "PiG",
      FileDescription: "PiG coding agent",
      ProductName: "PiG",
      InternalName: "PiG",
      OriginalFilename: "PiG.exe",
    },
  });
  return appDirs[0];
}

function findIscc() {
  if (process.env.ISCC && fs.existsSync(process.env.ISCC)) return process.env.ISCC;

  const roots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    "C:\\Program Files",
    "C:\\Program Files (x86)",
    // Inno Setup installs per-user here when it is not run elevated.
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs") : undefined,
  ];
  for (const root of roots) {
    if (!root) continue;
    const candidate = path.join(root, "Inno Setup 6", "ISCC.exe");
    if (fs.existsSync(candidate)) return candidate;
  }

  const where = spawnSync("where", ["iscc.exe"], { encoding: "utf8" });
  if (where.status === 0) {
    const first = where.stdout.split(/\r?\n/).find((line) => line.trim());
    if (first) return first.trim();
  }
  return null;
}

function buildInstaller(icoPath, appDir) {
  if (skipInstaller) {
    console.log("==> Skipping installer (--no-installer)");
    return null;
  }

  const iscc = findIscc();
  if (!iscc) {
    const message = "Inno Setup (ISCC.exe) was not found; skipping the installer.";
    if (requireInstaller) throw new Error(message);
    console.warn(`==> ${message} Install Inno Setup 6 or set the ISCC environment variable.`);
    return null;
  }

  fs.mkdirSync(outRoot, { recursive: true });
  console.log("==> Building Inno Setup installer");

  const args = [
    `/DAppVersion=${pkg.version}`,
    `/DSourceDir=${appDir}`,
    `/DOutputDir=${outRoot}`,
    `/DSetupIcon=${icoPath}`,
  ];

  // ChineseSimplified.isl is an optional third-party translation, not part of
  // Inno Setup 6. Only add it when it is actually installed so ISCC does not
  // fail on a stock CI install.
  const chineseIsl = path.join(path.dirname(iscc), "Languages", "ChineseSimplified.isl");
  if (fs.existsSync(chineseIsl)) args.push("/DHasChineseIsl=1");

  args.push(path.join(__dirname, "installer.iss"));
  run(iscc, args);

  const installer = path.join(outRoot, `PiG-Setup-${pkg.version}.exe`);
  if (!fs.existsSync(installer)) {
    throw new Error(`Inno Setup did not produce the expected installer: ${installer}`);
  }
  return installer;
}

async function main() {
  buildWebBundle();
  prepareStage();
  const icoPath = makeIcon();
  const appDir = await packageApp(icoPath);
  console.log(`==> Electron app: ${appDir}`);

  const installer = buildInstaller(icoPath, appDir);
  if (installer) console.log(`==> Installer: ${installer}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
