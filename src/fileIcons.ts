import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

/**
 * Resolves file icons from the file icon theme the user currently has active
 * (for example Material Icon Theme), falling back to VS Code's built-in Seti
 * theme. Webviews cannot read the workbench icon theme, so the extension host
 * parses the icon theme JSON and hands the webview a font glyph or an image
 * URI per file.
 */

export interface FileIconFontInfo {
  fontId: string;
  /** CSS font-family to use for glyph icons. */
  family: string;
  /** Webview URI of the font file. */
  uri: string;
  format?: string;
}

export interface FileIconInfo {
  kind: "font" | "image";
  /** Font glyph icons. */
  family?: string;
  character?: string;
  color?: string;
  /** Image icons (SVG/PNG). */
  uri?: string;
}

interface IconDefinition {
  iconPath?: string | { light?: string; dark?: string };
  fontCharacter?: string;
  fontColor?: string;
  fontId?: string;
}

interface IconThemeFont {
  id: string;
  src?: Array<{ path?: string; format?: string }>;
}

interface IconThemeVariant {
  iconDefinitions?: Record<string, IconDefinition>;
  file?: string;
  fileExtensions?: Record<string, string>;
  fileNames?: Record<string, string>;
  languageIds?: Record<string, string>;
}

interface IconThemeJson extends IconThemeVariant {
  fonts?: IconThemeFont[];
  light?: IconThemeVariant;
  highContrast?: IconThemeVariant;
}

interface LoadedTheme {
  json: IconThemeJson;
  baseDir: string;
  fonts: FileIconFontInfo[];
}

interface ThemeView {
  kind: vscode.ColorThemeKind;
  definitions: Record<string, IconDefinition>;
  file?: string;
  fileExtensions: Record<string, string>;
  fileNames: Record<string, string>;
  languageIds: Record<string, string>;
}

interface LanguageMap {
  extensions: Map<string, string>;
  filenames: Map<string, string>;
}

const FALLBACK_THEME_ID = "vs-seti";

function activeIconThemeId(): string {
  const configured = vscode.workspace.getConfiguration("workbench").get<string | null>("iconTheme");
  return typeof configured === "string" && configured ? configured : FALLBACK_THEME_ID;
}

function findThemeContribution(
  themeId: string
): { extension: vscode.Extension<any>; path: string } | undefined {
  for (const extension of vscode.extensions.all) {
    const themes = extension.packageJSON?.contributes?.iconThemes;
    if (!Array.isArray(themes)) continue;
    const contribution = themes.find(
      (theme: any) => theme && theme.id === themeId && typeof theme.path === "string"
    );
    if (contribution) {
      return { extension, path: contribution.path };
    }
  }
  return undefined;
}

/**
 * Extension folders a webview must be allowed to read icons and fonts from.
 * The extensions directory (user or built-in) is used so switching icon themes
 * at runtime keeps working without recreating the webview.
 */
export function fileIconThemeRoots(): vscode.Uri[] {
  const roots = new Map<string, vscode.Uri>();
  for (const themeId of new Set([activeIconThemeId(), FALLBACK_THEME_ID])) {
    const found = findThemeContribution(themeId);
    if (!found) continue;
    const directory = path.dirname(found.extension.extensionPath);
    roots.set(directory, vscode.Uri.file(directory));
  }
  return [...roots.values()];
}

function isLightTheme(kind: vscode.ColorThemeKind): boolean {
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
}

function glyphOf(value: string): string {
  const match = /^\\([0-9a-fA-F]{1,6})$/.exec(value);
  if (match) return String.fromCodePoint(parseInt(match[1], 16));
  return value;
}

function pickIconPath(iconPath: IconDefinition["iconPath"], light: boolean): string | undefined {
  if (typeof iconPath === "string") return iconPath;
  if (iconPath && typeof iconPath === "object") {
    return light ? iconPath.light || iconPath.dark : iconPath.dark || iconPath.light;
  }
  return undefined;
}

export class FileIconTheme {
  private theme?: LoadedTheme;
  private view?: ThemeView;
  private languageMap?: LanguageMap;
  private loadPromise?: Promise<void>;

  constructor(private readonly asWebviewUri: (uri: vscode.Uri) => vscode.Uri) {}

  ensureLoaded(): Promise<void> {
    if (!this.loadPromise) this.loadPromise = this.load();
    return this.loadPromise;
  }

  fontInfos(): FileIconFontInfo[] {
    return this.theme?.fonts || [];
  }

  iconFor(filePath: string): FileIconInfo | undefined {
    const theme = this.theme;
    if (!theme) return undefined;
    const view = this.currentView(theme);
    const name = path.basename(filePath).toLowerCase();

    let id: string | undefined = view.fileNames[name];
    if (!id) {
      const parts = name.split(".");
      // Prefer the longest extension match (e.g. "d.ts" over "ts").
      for (let index = 1; index < parts.length; index += 1) {
        const extension = parts.slice(index).join(".");
        const candidate = view.fileExtensions[extension];
        if (candidate) {
          id = candidate;
          break;
        }
      }
    }
    if (!id) {
      // Font themes such as Seti also map by language id (typescript, python, ...).
      const languageId = this.languageIdFor(name);
      if (languageId) id = view.languageIds[languageId];
    }
    if (!id) id = view.file;
    if (!id) return undefined;
    const definition = view.definitions[id];
    if (!definition) return undefined;

    if (definition.fontCharacter) {
      const font = this.fontFor(theme, definition.fontId);
      if (!font) return undefined;
      return {
        kind: "font",
        family: font.family,
        character: glyphOf(definition.fontCharacter),
        color: definition.fontColor,
      };
    }

    const relative = pickIconPath(definition.iconPath, isLightTheme(vscode.window.activeColorTheme.kind));
    if (!relative) return undefined;
    try {
      const absolute = path.resolve(theme.baseDir, relative);
      return { kind: "image", uri: this.asWebviewUri(vscode.Uri.file(absolute)).toString() };
    } catch {
      return undefined;
    }
  }

  private currentView(theme: LoadedTheme): ThemeView {
    const kind = vscode.window.activeColorTheme.kind;
    if (this.view && this.view.kind === kind) return this.view;
    const light = isLightTheme(kind);
    const variant =
      kind === vscode.ColorThemeKind.HighContrast
        ? theme.json.highContrast
        : light
          ? theme.json.light
          : undefined;
    this.view = {
      kind,
      definitions: { ...(theme.json.iconDefinitions || {}), ...(variant?.iconDefinitions || {}) },
      file: variant?.file || theme.json.file,
      fileExtensions: { ...(theme.json.fileExtensions || {}), ...(variant?.fileExtensions || {}) },
      fileNames: { ...(theme.json.fileNames || {}), ...(variant?.fileNames || {}) },
      languageIds: { ...(theme.json.languageIds || {}), ...(variant?.languageIds || {}) },
    };
    return this.view;
  }

  /** Resolves a file's language id from the language contributions of installed extensions. */
  private languageIdFor(name: string): string | undefined {
    const map = this.languageMap || (this.languageMap = this.buildLanguageMap());
    const byName = map.filenames.get(name);
    if (byName) return byName;
    const parts = name.split(".");
    for (let index = 1; index < parts.length; index += 1) {
      const extension = `.${parts.slice(index).join(".")}`;
      const languageId = map.extensions.get(extension);
      if (languageId) return languageId;
    }
    return undefined;
  }

  private buildLanguageMap(): LanguageMap {
    const map: LanguageMap = { extensions: new Map(), filenames: new Map() };
    for (const extension of vscode.extensions.all) {
      const languages = extension.packageJSON?.contributes?.languages;
      if (!Array.isArray(languages)) continue;
      for (const language of languages) {
        if (!language || typeof language.id !== "string") continue;
        for (const item of language.extensions || []) {
          const key = String(item).toLowerCase();
          if (key && !map.extensions.has(key)) map.extensions.set(key, language.id);
        }
        for (const item of language.filenames || []) {
          const key = String(item).toLowerCase();
          if (key && !map.filenames.has(key)) map.filenames.set(key, language.id);
        }
      }
    }
    return map;
  }

  private fontFor(theme: LoadedTheme, fontId?: string): FileIconFontInfo | undefined {
    if (!theme.fonts.length) return undefined;
    if (!fontId) return theme.fonts[0];
    return theme.fonts.find((font) => font.fontId === fontId) || theme.fonts[0];
  }

  private async load(): Promise<void> {
    for (const themeId of new Set([activeIconThemeId(), FALLBACK_THEME_ID])) {
      const found = findThemeContribution(themeId);
      if (!found) continue;
      try {
        const themeFile = path.join(found.extension.extensionPath, found.path);
        const json = JSON.parse(await fs.promises.readFile(themeFile, "utf8")) as IconThemeJson;
        const baseDir = path.dirname(themeFile);
        this.theme = { json, baseDir, fonts: this.buildFonts(json, baseDir) };
        this.view = undefined;
        return;
      } catch {
        /* Try the next candidate (built-in Seti fallback). */
      }
    }
  }

  private buildFonts(json: IconThemeJson, baseDir: string): FileIconFontInfo[] {
    const fonts: FileIconFontInfo[] = [];
    for (const font of json.fonts || []) {
      const source = (font.src || []).find((entry) => entry && entry.path);
      if (!font.id || !source?.path) continue;
      try {
        const absolute = path.resolve(baseDir, source.path);
        fonts.push({
          fontId: font.id,
          family: `pig-fileicon-${font.id}`,
          uri: this.asWebviewUri(vscode.Uri.file(absolute)).toString(),
          format: source.format,
        });
      } catch {
        /* Skip fonts that cannot be exposed to the webview. */
      }
    }
    return fonts;
  }
}
