/**
 * Cursor/VS Code 窗口标题按官方模板切段：定位产品名 token，只在它左侧全等匹配工作区文件夹。
 * 禁止 title.includes(文件夹)，以免 `armada` 命中 `armada-test-ws`。
 * 模板：`${dirty}${activeEditorShort} - ${rootName} - [${profileName} -] ${appName} [- ${remoteName}] [- ${activeEditorState}]`
 * Mac ` — ` 与 Windows ` - ` 同一套函数；产品名右侧装饰（Untracked / Modified / 1 problem）丢弃。
 */

import { workspacePathIn } from "./workspacePath";

export type CdpTarget = {
  type?: string;
  title?: unknown;
  webSocketDebuggerUrl?: unknown;
};

export type PickCdpPage =
  | { ok: true; wsUrl: string }
  | { ok: false; reason: "WINDOW_TARGET_NOT_FOUND" | "WINDOW_TARGET_AMBIGUOUS" | "NO_WS_URL" };

function splitTitleSegments(title: string): string[] {
  const t = title.replace(/^[●•]\s*/, "").trim();
  if (!t) return [];
  return t.split(/ — | - /);
}

/** 从右找产品名（先长后短）。`Cursor Agents` 无分隔符是一个 token，不等于 Cursor。 */
function findProductRange(parts: string[]): { start: number; end: number } | null {
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i] === "Visual Studio Code") return { start: i, end: i };
    if (parts[i] === "Insiders" && i >= 1 && parts[i - 1] === "Code") return { start: i - 1, end: i };
    if (parts[i] === "OSS" && i >= 1 && parts[i - 1] === "Code") return { start: i - 1, end: i };
    if (parts[i] === "Cursor") return { start: i, end: i };
    // 显示名在标题末尾时是产品名。放在第一段（例如 Grok Build Settings）时不当产品名，否则最后一段工作区会对不上。
    if (i > 0 && parts[i] === "Grok Build") return { start: i, end: i };
  }
  return null;
}

export function workspaceFolderName(workspaceRoot: string): string {
  return workspaceRoot.split(/[\\/]/).filter(Boolean).pop() ?? workspaceRoot;
}

/**
 * 续聊用来对窗口标题的名字。
 * 多根工作区的窗口标题是 .code-workspace 文件名，不是里面某一个根目录。
 * 本窗口已经打开该根目录时用工作区名；否则仍用根目录最后一段，对不上就失败。
 */
/** Cursor 多根工作区的 `workspace.name` 有时带 ` (Workspace)`，窗口标题段不含这层外壳。 */
export function workspaceMatchName(name: string): string {
  return name.trim().replace(/ \(Workspace\)$/, "").trim();
}

function workspaceFileStem(file: string | undefined): string {
  const base = workspaceFolderName(file ?? "");
  return workspaceMatchName(base.replace(/\.code-workspace$/i, ""));
}

export function followupWindowTitle(opts: {
  workspaceRoot?: string;
  openFolders: readonly string[];
  workspaceName?: string;
  /** 本窗的 .code-workspace。workspace.name 为空时用它的文件名，避免退回某一个根目录。 */
  workspaceFile?: string;
}): string {
  const root = opts.workspaceRoot?.trim() ?? "";
  const folder = root ? workspaceFolderName(root) : "";
  const name = workspaceMatchName(opts.workspaceName ?? "") || workspaceFileStem(opts.workspaceFile);
  if (root && name && workspacePathIn(root, [...opts.openFolders])) return name;
  return folder || name;
}

/** 文件夹名，以及同名的 `.code-workspace` / `… (Workspace)` 标题段。 */
export function workspaceTitleAliases(folder: string): string[] {
  const trimmed = folder.trim();
  if (!trimmed) return [];
  const aliases = [trimmed];
  const suffix = ".code-workspace";
  if (trimmed.endsWith(suffix) && trimmed.length > suffix.length) {
    aliases.push(trimmed.slice(0, -suffix.length));
  } else {
    aliases.push(`${trimmed}${suffix}`);
  }
  return aliases;
}

function segmentIsFolder(segment: string, folder: string): boolean {
  const aliases = new Set(workspaceTitleAliases(folder));
  if (aliases.has(segment)) return true;
  const wrapped = /^(.*) \(Workspace\)$/.exec(segment);
  return !!wrapped && aliases.has(wrapped[1] ?? "");
}

export function titleMatchesWorkspace(title: string, folder: string): boolean {
  if (!folder) return false;
  const trimmed = title.trim();
  const aliases = new Set(workspaceTitleAliases(folder));
  const workspaceTitle = /^(.*) \(Workspace\)$/.exec(trimmed);
  if (workspaceTitle && aliases.has(workspaceTitle[1] ?? "")) return true;
  const parts = splitTitleSegments(trimmed);
  if (!parts.length) return false;
  const product = findProductRange(parts);
  if (!product) return segmentIsFolder(parts[parts.length - 1] ?? "", folder);
  const before = parts.slice(0, product.start);
  if (!before.length) return false;
  if (segmentIsFolder(before[before.length - 1] ?? "", folder)) return true;
  if (before.length >= 3 && segmentIsFolder(before[before.length - 2] ?? "", folder)) return true;
  return false;
}

export function pickCdpPage(targets: CdpTarget[], workspaceRoot: string, windowTitle?: string): PickCdpPage {
  const folder = workspaceMatchName(windowTitle ?? "") || workspaceFolderName(workspaceRoot);
  const pages = targets.filter(
    (t) => t.type === "page" && typeof t.title === "string" && titleMatchesWorkspace(t.title, folder),
  );
  if (pages.length === 0) return { ok: false, reason: "WINDOW_TARGET_NOT_FOUND" };
  if (pages.length > 1) return { ok: false, reason: "WINDOW_TARGET_AMBIGUOUS" };
  const wsUrl = pages[0]?.webSocketDebuggerUrl;
  if (typeof wsUrl !== "string" || !wsUrl) return { ok: false, reason: "NO_WS_URL" };
  return { ok: true, wsUrl };
}
