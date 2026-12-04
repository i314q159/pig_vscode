/// <reference path="../bridge.d.ts" />

interface PickerItem {
  label: string;
  description?: string;
  detail?: string;
}

const filterEl = document.getElementById("filter") as HTMLInputElement;
const listEl = document.getElementById("list") as HTMLDivElement;
const emptyEl = document.getElementById("empty") as HTMLParagraphElement;

let items: PickerItem[] = [];
let visible: PickerItem[] = [];
let selected = 0;

function normalize(value: string | undefined): string {
  return (value || "").toLowerCase();
}

function applyFilter(): void {
  const needle = normalize(filterEl.value.trim());
  visible = items.filter((item) => {
    if (!needle) return true;
    return (
      normalize(item.label).includes(needle) ||
      normalize(item.description).includes(needle) ||
      normalize(item.detail).includes(needle)
    );
  });
  selected = 0;
  render();
}

function render(): void {
  listEl.textContent = "";
  emptyEl.classList.toggle("hidden", visible.length > 0);
  visible.forEach((item, index) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `row${index === selected ? " selected" : ""}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", index === selected ? "true" : "false");

    const main = document.createElement("span");
    main.className = "row-main";
    const label = document.createElement("span");
    label.className = "row-label";
    label.textContent = item.label || "(unnamed)";
    main.appendChild(label);
    if (item.description) {
      const description = document.createElement("span");
      description.className = "row-description";
      description.textContent = item.description;
      main.appendChild(description);
    }
    row.appendChild(main);

    if (item.detail) {
      const detail = document.createElement("span");
      detail.className = "row-detail";
      detail.textContent = item.detail;
      row.appendChild(detail);
    }

    row.addEventListener("mouseenter", () => {
      if (selected === index) return;
      selected = index;
      render();
    });
    row.addEventListener("click", () => choose(index));
    listEl.appendChild(row);
  });

  const active = listEl.children[selected] as HTMLElement | undefined;
  active?.scrollIntoView({ block: "nearest" });
}

function choose(index: number): void {
  const item = visible[index];
  if (!item) return;
  const original = items.indexOf(item);
  if (original < 0) return;
  window.pigPicker?.choose(original);
}

function move(delta: number): void {
  if (!visible.length) return;
  selected = (selected + delta + visible.length) % visible.length;
  render();
}

filterEl.addEventListener("input", applyFilter);
filterEl.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    choose(selected);
  } else if (event.key === "Escape") {
    event.preventDefault();
    window.pigPicker?.cancel();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.pigPicker?.cancel();
});

window.pigPicker?.get().then((data) => {
  items = Array.isArray(data.items) ? data.items : [];
  const title = data.placeHolder || data.title || "Select";
  document.title = title;
  filterEl.placeholder = title;
  applyFilter();
  filterEl.focus();
});