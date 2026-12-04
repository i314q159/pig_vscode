/// <reference path="../bridge.d.ts" />

const THINKING_LEVELS = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

const executablePathEl = document.getElementById("executablePath") as HTMLInputElement;
const agentDirEl = document.getElementById("agentDir") as HTMLInputElement;
const extraArgsEl = document.getElementById("extraArgs") as HTMLTextAreaElement;
const modelEl = document.getElementById("model") as HTMLInputElement;
const thinkingEl = document.getElementById("thinkingLevel") as HTMLSelectElement;
const trustEl = document.getElementById("projectTrust") as HTMLSelectElement;
const showThinkingEl = document.getElementById("showThinking") as HTMLInputElement;
const autoScrollEl = document.getElementById("autoScroll") as HTMLInputElement;
const autoAddSelectionEl = document.getElementById("autoAddSelection") as HTMLInputElement;
const workspaceEl = document.getElementById("workspace") as HTMLParagraphElement;
const statusEl = document.getElementById("status") as HTMLSpanElement;
const installListEl = document.getElementById("installList") as HTMLUListElement;
const installNoteEl = document.getElementById("installNote") as HTMLParagraphElement;
const refreshInstallsEl = document.getElementById("refreshInstalls") as HTMLButtonElement;

interface InstallInfo {
  path: string;
  version: string;
  source: string;
  active: boolean;
}

function setStatus(text: string, level: "info" | "error" | "success" = "info"): void {
  statusEl.textContent = text;
  statusEl.className = `status ${level}`;
}

function fillThinkingOptions(): void {
  thinkingEl.textContent = "";
  for (const level of THINKING_LEVELS) {
    const option = document.createElement("option");
    option.value = level;
    option.textContent = level || "(PiG default)";
    thinkingEl.appendChild(option);
  }
}

function values(): Record<string, unknown> {
  return {
    "pig.executablePath": executablePathEl.value.trim(),
    "pig.agentDir": agentDirEl.value.trim(),
    "pig.extraArgs": extraArgsEl.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    "pig.model": modelEl.value.trim(),
    "pig.thinkingLevel": thinkingEl.value,
    "pig.projectTrust": trustEl.value,
    "pig.showThinking": showThinkingEl.checked,
    "pig.autoScroll": autoScrollEl.checked,
    "pig.autoAddSelection": autoAddSelectionEl.checked,
  };
}

async function load(): Promise<void> {
  fillThinkingOptions();
  const data = await window.pigSettings!.get();
  const settings = data.values as Record<string, unknown>;
  executablePathEl.value = String(settings["pig.executablePath"] ?? "pig");
  agentDirEl.value = String(settings["pig.agentDir"] ?? "");
  const extraArgs = settings["pig.extraArgs"];
  extraArgsEl.value = Array.isArray(extraArgs) ? extraArgs.join("\n") : "";
  modelEl.value = String(settings["pig.model"] ?? "");
  thinkingEl.value = String(settings["pig.thinkingLevel"] ?? "");
  trustEl.value = String(settings["pig.projectTrust"] ?? "ask");
  showThinkingEl.checked = settings["pig.showThinking"] !== false;
  autoScrollEl.checked = settings["pig.autoScroll"] !== false;
  autoAddSelectionEl.checked = settings["pig.autoAddSelection"] !== false;
  workspaceEl.textContent = data.workspace ? `Workspace: ${data.workspace}` : "";
}

async function save(): Promise<void> {
  setStatus("Saving…");
  const result = await window.pigSettings!.save(values());
  if (!result.ok) {
    setStatus(result.error || "Could not save settings.", "error");
    return;
  }
  setStatus(
    result.restartRequired
      ? "Saved. Restart PiG to apply the startup settings."
      : "Saved.",
    "success"
  );
}

function makeButton(label: string, ariaLabel: string, handler: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button small ghost";
  button.textContent = label;
  button.setAttribute("aria-label", ariaLabel);
  button.addEventListener("click", handler);
  return button;
}

function renderInstalls(installs: InstallInfo[], configured: string): void {
  installListEl.textContent = "";
  if (!installs.length) {
    const empty = document.createElement("li");
    empty.className = "install-empty";
    empty.textContent = `No PiG installs were found. Set the executable path above (currently "${configured}") and refresh.`;
    installListEl.appendChild(empty);
    installNoteEl.textContent = "";
    return;
  }

  for (const install of installs) {
    const item = document.createElement("li");
    item.className = install.active ? "install-item active" : "install-item";

    const main = document.createElement("div");
    main.className = "install-main";
    const pathEl = document.createElement("code");
    pathEl.className = "install-path";
    pathEl.textContent = install.path;

    const meta = document.createElement("span");
    meta.className = "install-meta";
    const versionEl = document.createElement("span");
    versionEl.textContent = install.version ? `v${install.version}` : "Version unknown";
    const sourceEl = document.createElement("span");
    sourceEl.textContent = install.source;
    meta.append(versionEl, sourceEl);
    if (install.active) {
      const badge = document.createElement("span");
      badge.className = "badge active";
      badge.textContent = "Active";
      meta.appendChild(badge);
    }
    main.append(pathEl, meta);

    const actions = document.createElement("div");
    actions.className = "install-actions";
    if (!install.active) {
      const useButton = makeButton("Use", `Use PiG at ${install.path}`, () =>
        void useInstall(install.path)
      );
      useButton.className = "button small primary";
      actions.appendChild(useButton);
    }
    actions.appendChild(
      makeButton("Show in folder", `Show ${install.path} in the file manager`, () =>
        void revealInstall(install.path)
      )
    );

    item.append(main, actions);
    installListEl.appendChild(item);
  }
  installNoteEl.textContent = "";
}

async function refreshInstalls(): Promise<void> {
  refreshInstallsEl.disabled = true;
  installNoteEl.textContent = "Scanning for PiG installs…";
  try {
    const result = await window.pigSettings!.listInstalls();
    renderInstalls(result.installs, result.configured);
  } catch (error) {
    installListEl.textContent = "";
    const item = document.createElement("li");
    item.className = "install-empty";
    item.textContent = "Could not scan for PiG installs.";
    installListEl.appendChild(item);
    installNoteEl.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    refreshInstallsEl.disabled = false;
  }
}

async function useInstall(installPath: string): Promise<void> {
  setStatus("Switching PiG install…");
  const result = await window.pigSettings!.useInstall(installPath);
  if (!result.ok) {
    setStatus(result.error || "Could not switch PiG install.", "error");
    return;
  }
  if (result.path) executablePathEl.value = result.path;
  setStatus(
    result.restartRequired
      ? "PiG install selected. Restart PiG to apply it."
      : "This PiG install is already active.",
    "success"
  );
  await refreshInstalls();
}

async function revealInstall(installPath: string): Promise<void> {
  const result = await window.pigSettings!.revealInstall(installPath);
  if (!result.ok) setStatus(result.error || "Could not open the install folder.", "error");
}

document.getElementById("save")!.addEventListener("click", () => void save());

refreshInstallsEl.addEventListener("click", () => void refreshInstalls());

document.getElementById("restart")!.addEventListener("click", async () => {
  setStatus("Restarting PiG…");
  const result = await window.pigSettings!.restart();
  setStatus(result.ok ? "PiG restarted." : "Restart failed.", result.ok ? "success" : "error");
});

document.getElementById("close")!.addEventListener("click", () => window.pigSettings?.close());

document.getElementById("browseExecutable")!.addEventListener("click", async () => {
  const result = await window.pigSettings!.browse("executable");
  if (result.path) executablePathEl.value = result.path;
});

document.getElementById("browseAgentDir")!.addEventListener("click", async () => {
  const result = await window.pigSettings!.browse("directory");
  if (result.path) agentDirEl.value = result.path;
});

void load();
void refreshInstalls();