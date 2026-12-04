import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface SessionSummary {
  path: string;
  id?: string;
  name?: string;
  firstUserMessage?: string;
  cwd?: string;
  mtime: number;
  size: number;
}

export function resolveAgentDir(configured: string): string {
  const expand = (value: string): string => {
    if (value === "~") return os.homedir();
    if (value.startsWith("~/") || value.startsWith("~\\")) {
      return path.join(os.homedir(), value.slice(2));
    }
    return value;
  };
  if (configured.trim()) return expand(configured.trim());
  if (process.env.PIG_CODING_AGENT_DIR) return expand(process.env.PIG_CODING_AGENT_DIR);
  return path.join(os.homedir(), ".pig", "agent");
}

export function sessionFolderName(cwd: string): string {
  return `--${cwd.replace(/[:\\/]/g, "-")}--`;
}

function normalizeCwd(value: string | undefined): string {
  if (!value) return "";
  const resolved = path.resolve(value).replace(/[\\/]+$/, "");
  // Windows and macOS are case-insensitive by default; Linux is not.
  return process.platform === "linux" ? resolved : resolved.toLowerCase();
}

async function readFileSlice(file: string, start: number, length: number): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function parseJsonLines(text: string): Promise<any[]> {
  const records: any[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
    }
  }
  return records;
}

function messageText(message: any): string {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((block: any) => block && block.type === "text")
      .map((block: any) => block.text || "")
      .join("\n");
  }
  return "";
}

async function summarizeSession(file: string): Promise<SessionSummary | undefined> {
  const stat = await fs.stat(file);
  const headLength = Math.min(stat.size, 48 * 1024);
  const head = await readFileSlice(file, 0, headLength);
  const headRecords = await parseJsonLines(head);
  const header = headRecords.find((record) => record && record.type === "session");
  if (!header) return undefined;

  let name: string | undefined;
  let firstUserMessage: string | undefined;
  for (const record of headRecords) {
    if (record.type === "session_info" && typeof record.name === "string") {
      name = record.name;
    }
    if (!firstUserMessage && record.type === "message" && record.message?.role === "user") {
      const text = messageText(record.message).trim();
      if (text) firstUserMessage = text.slice(0, 120).replace(/\s+/g, " ");
    }
  }

  if (stat.size > headLength) {
    const tailStart = Math.max(0, stat.size - 64 * 1024);
    const tail = await readFileSlice(file, tailStart, stat.size - tailStart);
    const tailRecords = await parseJsonLines(tail);
    for (const record of tailRecords) {
      if (record.type === "session_info" && typeof record.name === "string") {
        name = record.name;
      }
    }
  }

  return {
    path: file,
    id: typeof header.id === "string" ? header.id : undefined,
    cwd: typeof header.cwd === "string" ? header.cwd : undefined,
    name,
    firstUserMessage,
    mtime: stat.mtimeMs,
    size: stat.size,
  };
}

export async function listSessions(
  agentDir: string,
  cwd: string,
  limit = 100
): Promise<SessionSummary[]> {
  const root = path.join(agentDir, "sessions");
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const wanted = normalizeCwd(cwd);
  const preferred = sessionFolderName(path.resolve(cwd)).toLowerCase();
  const preferredEntry = entries.find(
    (entry) => entry.isDirectory() && entry.name.toLowerCase() === preferred
  );
  const preferredFolder = preferredEntry ? path.join(root, preferredEntry.name) : undefined;
  const otherFolders = entries
    .filter((entry) => entry.isDirectory() && entry !== preferredEntry)
    .map((entry) => path.join(root, entry.name));

  const results: SessionSummary[] = [];
  const scanFolder = async (folder: string): Promise<void> => {
    let files: string[];
    try {
      const list = await fs.readdir(folder, { withFileTypes: true });
      files = list
        .filter((item) => item.isFile() && item.name.endsWith(".jsonl"))
        .map((item) => path.join(folder, item.name));
    } catch {
      return;
    }
    const summaries = await Promise.all(
      files.slice(0, 300).map((file) => summarizeSession(file).catch(() => undefined))
    );
    for (const summary of summaries) {
      if (!summary) continue;
      if (wanted && summary.cwd && normalizeCwd(summary.cwd) !== wanted) continue;
      results.push(summary);
    }
  };

  // The encoded project folder normally holds every session for this cwd.
  // Scan it first; only fall back to every project folder when it is missing
  // or empty (old PiG versions used a different folder-naming scheme).
  if (preferredFolder) await scanFolder(preferredFolder);
  if (!results.length) {
    for (const folder of otherFolders) {
      await scanFolder(folder);
      if (results.length >= limit) break;
    }
  }

  results.sort((a, b) => b.mtime - a.mtime);
  return results.slice(0, limit);
}

export function relativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "just now";
  if (diff < hour) {
    const minutes = Math.floor(diff / minute);
    return `${minutes} min ago`;
  }
  if (diff < day) {
    const hours = Math.floor(diff / hour);
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  }
  if (diff < 7 * day) {
    const days = Math.floor(diff / day);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}
