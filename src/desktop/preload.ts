/*
 * Narrow, context-isolated bridge shared by the chat window, settings window,
 * picker window and diff window. Each surface only uses its own namespace, and
 * the main process re-checks the sender on every IPC call.
 */
import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("pigDesktop", {
  postMessage(message: unknown): void {
    ipcRenderer.send("pig:webview-message", message);
  },
  onHostMessage(callback: (message: unknown) => void): () => void {
    const listener = (_event: unknown, message: unknown): void => callback(message);
    ipcRenderer.on("pig:host-message", listener as never);
    return () => ipcRenderer.removeListener("pig:host-message", listener as never);
  },
  getPathForFile(file: File): string {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  sessionMeta(): Promise<{ aliases: Record<string, string>; archived: string[] }> {
    return ipcRenderer.invoke("pig:session:meta:get");
  },
  renameSession(filePath: string, name: string): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke("pig:session:rename", { path: filePath, name });
  },
  archiveSession(filePath: string, archived: boolean): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke("pig:session:archive", { path: filePath, archived });
  },
  deleteSession(filePath: string): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke("pig:session:delete", { path: filePath });
  },
  pickWorkspace(): Promise<{ ok: boolean; cwd?: string; error?: string }> {
    return ipcRenderer.invoke("pig:workspace:pick");
  },
  restart(): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pig:app:restart");
  },
});

contextBridge.exposeInMainWorld("pigSettings", {
  get(): Promise<{ values: Record<string, unknown>; workspace: string }> {
    return ipcRenderer.invoke("pig:settings:get");
  },
  save(values: Record<string, unknown>): Promise<{
    ok: boolean;
    restartRequired?: boolean;
    error?: string;
  }> {
    return ipcRenderer.invoke("pig:settings:save", { values });
  },
  browse(kind: "executable" | "directory"): Promise<{ path?: string }> {
    return ipcRenderer.invoke("pig:settings:browse", { kind });
  },
  listInstalls(): Promise<{
    installs: Array<{ path: string; version: string; source: string; active: boolean }>;
    configured: string;
  }> {
    return ipcRenderer.invoke("pig:installs:list");
  },
  useInstall(path: string): Promise<{
    ok: boolean;
    restartRequired?: boolean;
    path?: string;
    error?: string;
  }> {
    return ipcRenderer.invoke("pig:installs:use", { path });
  },
  revealInstall(path: string): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke("pig:installs:reveal", { path });
  },
  restart(): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pig:settings:restart");
  },
  close(): void {
    ipcRenderer.send("pig:settings:close");
  },
});

contextBridge.exposeInMainWorld("pigPicker", {
  get(): Promise<{
    title?: string;
    placeHolder?: string;
    items: Array<{ label: string; description?: string; detail?: string }>;
  }> {
    return ipcRenderer.invoke("pig:picker:get");
  },
  choose(index: number): void {
    ipcRenderer.send("pig:picker:choose", { index });
  },
  cancel(): void {
    ipcRenderer.send("pig:picker:cancel");
  },
});

contextBridge.exposeInMainWorld("pigDiff", {
  get(): Promise<{
    title: string;
    before: string;
    after: string;
    path: string;
  } | null> {
    return ipcRenderer.invoke("pig:diff:get");
  },
});