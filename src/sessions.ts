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

/** The directory name PiG uses for a project: --C--Users-name-Documents-...-- */
export function sessionFolderName(cwd: string): string {
  return `--${cwd.replace(/[:\\/]/g, "-")}--`;
}

function normalizeCwd(value: string | undefined): string {
  if (!value) return "";
  return path.resolve(value).replace(/[\\/]+$/, "").toLowerCase();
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
      // A slice can cut a line in half; ignore unparsable fragments.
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

/**
 * List persisted PiG sessions for a project directory, newest first.
 * Falls back to scanning every project folder when the encoded folder is absent.
 */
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
  const candidates: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.toLowerCase() === preferred) {
      candidates.unshift(path.join(root, entry.name));
    } else {
      candidates.push(path.join(root, entry.name));
    }
  }

  const results: SessionSummary[] = [];
  for (const folder of candidates) {
    let files: string[];
    try {
      const list = await fs.readdir(folder, { withFileTypes: true });
      files = list.filter((item) => item.isFile() && item.name.endsWith(".jsonl")).map((item) =>
        path.join(folder, item.name)
      );
    } catch {
      continue;
    }
    const summaries = await Promise.all(
      files.slice(0, 300).map((file) => summarizeSession(file).catch(() => undefined))
    );
    for (const summary of summaries) {
      if (!summary) continue;
      if (wanted && summary.cwd && normalizeCwd(summary.cwd) !== wanted) continue;
      results.push(summary);
    }
    if (results.length >= limit) break;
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
  if (diff < hour) return `${Math.floor(diff / minute)} min ago`;
  if (diff < day) return `${Math.floor(diff / hour)} hours ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} days ago`;
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}
