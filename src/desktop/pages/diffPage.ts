/// <reference path="../bridge.d.ts" />
import { changeStats, compactDiff, diffLines } from "../../webview/diff";

const titleEl = document.getElementById("title") as HTMLSpanElement;
const statsEl = document.getElementById("stats") as HTMLSpanElement;
const bodyEl = document.getElementById("body") as HTMLElement;

function renderText(text: string): HTMLElement {
  const pre = document.createElement("pre");
  pre.className = "diff-text";
  pre.textContent = text;
  return pre;
}

window.pigDiff?.get().then((data) => {
  if (!data) {
    bodyEl.appendChild(renderText("The diff is no longer available."));
    return;
  }
  titleEl.textContent = data.title || data.path || "PiG edit";
  document.title = titleEl.textContent;

  const lines = diffLines(data.before, data.after);
  const stats = changeStats(lines);
  statsEl.textContent = `+${stats.added}  −${stats.removed}`;

  const table = document.createElement("table");
  table.className = "diff-table";
  const tbody = document.createElement("tbody");
  let oldLine = 0;
  let newLine = 0;

  for (const line of compactDiff(lines)) {
    const row = document.createElement("tr");
    row.className = `line ${line.kind}`;

    if (line.kind !== "gap") {
      if (line.kind !== "add") oldLine += 1;
      if (line.kind !== "del") newLine += 1;
    }

    const oldCell = document.createElement("td");
    oldCell.className = "line-number";
    oldCell.textContent = line.kind === "gap" || line.kind === "add" ? "" : String(oldLine);

    const newCell = document.createElement("td");
    newCell.className = "line-number";
    newCell.textContent = line.kind === "gap" || line.kind === "del" ? "" : String(newLine);

    const signCell = document.createElement("td");
    signCell.className = "line-sign";
    signCell.textContent = line.kind === "add" ? "+" : line.kind === "del" ? "−" : "";

    const textCell = document.createElement("td");
    textCell.className = "line-text";
    textCell.textContent = line.text;

    if (line.kind === "gap") {
      row.className = "line gap";
      textCell.textContent = line.text;
      oldCell.colSpan = 2;
      row.append(oldCell, signCell, textCell);
    } else {
      row.append(oldCell, newCell, signCell, textCell);
    }
    tbody.appendChild(row);
  }

  table.appendChild(tbody);
  bodyEl.appendChild(table);
});