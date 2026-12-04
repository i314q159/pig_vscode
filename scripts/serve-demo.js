#!/usr/bin/env node
/*
 * Zero-dependency static server for the standalone PiG chat demo.
 * Serves the repository root so /desktop/ can load build/vscode/chat.js and the icon.
 *
 * Usage:
 *   node scripts/serve-demo.js   # http://localhost:4173/desktop/
 *   PORT=8080 node scripts/serve-demo.js
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const port = Number(process.env.PORT) || 4173;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function send(res, status, body, headers) {
  res.writeHead(status, Object.assign({ "Cache-Control": "no-store" }, headers));
  res.end(body);
}

function sendFile(req, res, filePath) {
  const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
  const headers = { "Content-Type": type, "Cache-Control": "no-store" };
  if (req.method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath)
    .on("error", () => res.destroy())
    .pipe(res);
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    send(res, 405, "Method not allowed", { "Content-Type": "text/plain; charset=utf-8" });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    send(res, 400, "Bad request", { "Content-Type": "text/plain; charset=utf-8" });
    return;
  }

  if (pathname === "/") {
    res.writeHead(302, { Location: "/desktop/", "Cache-Control": "no-store" });
    res.end();
    return;
  }
  if (pathname === "/desktop") {
    res.writeHead(301, { Location: "/desktop/", "Cache-Control": "no-store" });
    res.end();
    return;
  }
  // The browser demo shell lives in src/desktop/shell; keep the friendly
  // /desktop/ URL. Relative asset paths still clamp to /build/ and /media/.
  if (pathname.startsWith("/desktop/")) {
    pathname = `/src/desktop/shell/${pathname.slice("/desktop/".length)}`;
  }
  if (pathname.endsWith("/")) pathname += "index.html";

  const filePath = path.resolve(root, `.${pathname}`);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    send(res, 403, "Forbidden", { "Content-Type": "text/plain; charset=utf-8" });
    return;
  }

  fs.stat(filePath, (error, stat) => {
    if (error || !stat) {
      send(res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
      return;
    }
    if (stat.isDirectory()) {
      sendFile(req, res, path.join(filePath, "index.html"));
      return;
    }
    sendFile(req, res, filePath);
  });
});

server.listen(port, () => {
  console.log(`PiG web demo → http://localhost:${port}/desktop/`);
  console.log("Press Ctrl+C to stop.");
});
