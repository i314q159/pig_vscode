/** Types for the `contextBridge` APIs exposed by src/desktop/preload.ts. */

export interface DesktopBridge {
  postMessage(message: unknown): void;
  onHostMessage(callback: (message: unknown) => void): () => void;
  getPathForFile(file: File): string;
  sessionMeta(): Promise<{ aliases: Record<string, string>; archived: string[] }>;
  renameSession(filePath: string, name: string): Promise<{ ok: boolean; error?: string }>;
  archiveSession(filePath: string, archived: boolean): Promise<{ ok: boolean; error?: string }>;
  deleteSession(filePath: string): Promise<{ ok: boolean; error?: string }>;
  pickWorkspace(): Promise<{ ok: boolean; cwd?: string; error?: string }>;
  restart(): Promise<{ ok: boolean }>;
}

export interface PigInstallInfo {
  path: string;
  version: string;
  source: string;
  active: boolean;
}

export interface PigInstallsResult {
  installs: PigInstallInfo[];
  configured: string;
}

export interface PigInstallActionResult {
  ok: boolean;
  restartRequired?: boolean;
  path?: string;
  error?: string;
}

export interface SettingsBridge {
  get(): Promise<{ values: Record<string, unknown>; workspace: string }>;
  save(values: Record<string, unknown>): Promise<{
    ok: boolean;
    restartRequired?: boolean;
    error?: string;
  }>;
  browse(kind: "executable" | "directory"): Promise<{ path?: string }>;
  listInstalls(): Promise<PigInstallsResult>;
  useInstall(path: string): Promise<PigInstallActionResult>;
  revealInstall(path: string): Promise<PigInstallActionResult>;
  restart(): Promise<{ ok: boolean }>;
  close(): void;
}

export interface PickerBridge {
  get(): Promise<{
    title?: string;
    placeHolder?: string;
    items: Array<{ label: string; description?: string; detail?: string }>;
  }>;
  choose(index: number): void;
  cancel(): void;
}

export interface DiffBridge {
  get(): Promise<{
    title: string;
    before: string;
    after: string;
    path: string;
  } | null>;
}

declare global {
  interface Window {
    pigDesktop?: DesktopBridge;
    pigSettings?: SettingsBridge;
    pigPicker?: PickerBridge;
    pigDiff?: DiffBridge;
  }
}

export {};