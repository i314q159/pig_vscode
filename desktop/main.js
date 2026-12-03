/* Electron entry point for the standalone PiG desktop app. */
"use strict";

const path = require("path");
const { app, BrowserWindow, shell } = require("electron");

// In development this file lives in desktop/, one level below the repo root.
// When packaged, app.getAppPath() is the staged app root (main.js + app/ + media/).
const rootDir = app.isPackaged ? app.getAppPath() : path.join(__dirname, "..");

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    backgroundColor: "#1f1f1f",
    icon: path.join(rootDir, "media", "pig-icon.png"),
    autoHideMenuBar: true,
    title: "PiG",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once("ready-to-show", () => win.show());
  win.loadFile(path.join(rootDir, "app", "index.html"));

  // Stay on the bundled page; send anything external to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("file://")) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
