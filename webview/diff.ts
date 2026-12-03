export type DiffKind = "eq" | "add" | "del";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

const MAX_LINES = 700;

/** A small LCS line diff, used for edit-tool previews. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");

  if (a.length > MAX_LINES || b.length > MAX_LINES || a.length * b.length > 260_000) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }

  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      result.push({ kind: "eq", text: a[i] });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      result.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      result.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  while (i < n) {
    result.push({ kind: "del", text: a[i] });
    i += 1;
  }
  while (j < m) {
    result.push({ kind: "add", text: b[j] });
    j += 1;
  }
  return result;
}

/** Collapse long runs of unchanged lines into a single gap marker. */
export function compactDiff(lines: DiffLine[], context = 3): Array<DiffLine | { kind: "gap"; text: string }> {
  const keep = new Uint8Array(lines.length);
  lines.forEach((line, index) => {
    if (line.kind !== "eq") {
      for (let cursor = Math.max(0, index - context); cursor <= Math.min(lines.length - 1, index + context); cursor += 1) {
        keep[cursor] = 1;
      }
    }
  });
  const output: Array<DiffLine | { kind: "gap"; text: string }> = [];
  let hidden = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (keep[index]) {
      if (hidden > 0) {
        output.push({ kind: "gap", text: `${hidden} unchanged lines` });
        hidden = 0;
      }
      output.push(lines[index]);
    } else {
      hidden += 1;
    }
  }
  if (hidden > 0) output.push({ kind: "gap", text: `${hidden} unchanged lines` });
  return output;
}

export function changeStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "add") added += 1;
    else if (line.kind === "del") removed += 1;
  }
  return { added, removed };
}
