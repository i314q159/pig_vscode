/**
 * Desktop settings mirror the `pig.*` keys contributed by the VS Code
 * extension (package.json → contributes.configuration). The Electron main
 * process stores them in `userData/settings.json` and the shim exposes them
 * through `workspace.getConfiguration("pig")`.
 */
export interface PigSettings {
  "pig.executablePath": string;
  "pig.extraArgs": string[];
  "pig.agentDir": string;
  "pig.model": string;
  "pig.thinkingLevel": string;
  "pig.projectTrust": "ask" | "always" | "never";
  "pig.showThinking": boolean;
  "pig.autoScroll": boolean;
  "pig.autoAddSelection": boolean;
}

export const DEFAULT_SETTINGS: PigSettings = {
  "pig.executablePath": "pig",
  "pig.extraArgs": [],
  "pig.agentDir": "",
  "pig.model": "",
  "pig.thinkingLevel": "",
  "pig.projectTrust": "ask",
  "pig.showThinking": true,
  "pig.autoScroll": true,
  "pig.autoAddSelection": true,
};

/** Changing any of these requires restarting the pig process to take effect. */
export const STARTUP_SETTING_KEYS: Array<keyof PigSettings> = [
  "pig.executablePath",
  "pig.extraArgs",
  "pig.agentDir",
  "pig.model",
  "pig.thinkingLevel",
  "pig.projectTrust",
];

export const THINKING_LEVELS = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function normalizeSettings(raw: unknown): PigSettings {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const result: PigSettings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof PigSettings>) {
    const candidate = value[key];
    if (candidate === undefined) continue;
    if (Array.isArray(DEFAULT_SETTINGS[key])) {
      if (Array.isArray(candidate)) {
        (result[key] as string[]) = candidate.filter((item): item is string => typeof item === "string");
      }
      continue;
    }
    if (typeof candidate === typeof DEFAULT_SETTINGS[key]) {
      (result[key] as unknown) = candidate;
    }
  }
  if (!THINKING_LEVELS.includes(result["pig.thinkingLevel"])) {
    result["pig.thinkingLevel"] = "";
  }
  if (!["ask", "always", "never"].includes(result["pig.projectTrust"])) {
    result["pig.projectTrust"] = "ask";
  }
  return result;
}