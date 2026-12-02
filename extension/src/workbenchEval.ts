import { createRequire } from "module";
import { titleMatchesWorkspace } from "./cdpPage";

// 与 cdpInject.WINDOW_STAMP_READ_EXPRESSION 相同，避免把整份 CDP 注入拉进选窗。
const WINDOW_STAMP_READ_EXPRESSION = 'document.documentElement.getAttribute("data-armada-window-id")';

type Page = {
  getURL(): string;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
};

type ElectronLike = {
  webContents?: {
    getAllWebContents(): Page[];
  };
};

export type WorkbenchTarget = {
  /** vscode.env.sessionId。只对 data-armada-window-id 印章，不对 vscodeWindowId。 */
  windowId?: string;
  /** 工作区文件夹名，用官方窗口标题切段匹配。 */
  workspaceFolder?: string;
};

export function isWorkbenchUrl(url: string): boolean {
  return url.includes("workbench.html") || url.includes("/workbench/workbench");
}

function normalizeTarget(target?: string | WorkbenchTarget): WorkbenchTarget {
  if (typeof target === "string") return { windowId: target };
  return target ?? {};
}

function loadElectron(): ElectronLike | null {
  try {
    const req = createRequire(__filename);
    const loaded = req("electron") as ElectronLike | string;
    if (!loaded || typeof loaded === "string") return null;
    return loaded;
  } catch {
    return null;
  }
}

async function readStamp(page: Page): Promise<string> {
  try {
    const value = await page.executeJavaScript(WINDOW_STAMP_READ_EXPRESSION, true);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

async function readTitle(
  page: WorkbenchPage,
  fromWebContents?: (page: WorkbenchPage) => FocusableWindow | null | undefined,
): Promise<string> {
  const win = fromWebContents?.(page);
  try {
    const titled = win?.getTitle?.();
    if (titled) return titled;
  } catch { /* 再读 document.title */ }
  try {
    const value = await page.executeJavaScript("document.title", true);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/**
 * 多窗口时不能拿 vscodeWindowId 去对 sessionId：前者是数字窗号，后者是 UUID，永远对不上，
 * 选窗失败后按键会打进刚刚在前台的另一扇 Cursor 窗。
 * 先看本窗写过的 data-armada-window-id，再按工作区标题切段精确匹配。
 */
export async function pickWorkbenchPage(
  pages: WorkbenchPage[],
  target?: string | WorkbenchTarget,
  fromWebContents?: (page: WorkbenchPage) => FocusableWindow | null | undefined,
): Promise<WorkbenchPage | null> {
  if (pages.length === 0) return null;
  const opts = normalizeTarget(target);
  const windowId = opts.windowId?.trim() ?? "";
  const folder = opts.workspaceFolder?.trim() ?? "";

  if (windowId) {
    const stamped: WorkbenchPage[] = [];
    for (const page of pages) {
      if ((await readStamp(page)) === windowId) stamped.push(page);
    }
    if (stamped.length === 1) return stamped[0] ?? null;
    if (stamped.length > 1) return null;
  }

  if (folder) {
    const hits: WorkbenchPage[] = [];
    for (const page of pages) {
      if (titleMatchesWorkspace(await readTitle(page, fromWebContents), folder)) hits.push(page);
    }
    if (hits.length === 1) return hits[0] ?? null;
    if (hits.length > 1) return null;
  }

  if (pages.length === 1 && !folder && !windowId) return pages[0] ?? null;
  if (pages.length === 1 && !folder) return pages[0] ?? null;
  return null;
}

export function workbenchEvalAvailable(): boolean {
  const electron = loadElectron();
  const pages = electron?.webContents?.getAllWebContents?.() ?? [];
  return pages.some((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  });
}

/**
 * 在本窗口的工作台页面里执行表达式。扩展宿主没有 DOM，借 Electron 的页面句柄。
 * 没有页面句柄时失败，调用方不得改走调试口。
 */
export async function evaluateInWorkbench(source: string, target?: string | WorkbenchTarget): Promise<string> {
  const electron = loadElectron();
  const pages = (electron?.webContents?.getAllWebContents?.() ?? []).filter((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  }) as WorkbenchPage[];
  const page = await pickWorkbenchPage(pages, target);
  if (!page) throw new Error("ASK_PAGE_UNREACHABLE");
  const value = await page.executeJavaScript(source, true);
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

export type FocusableWindow = {
  show: () => void;
  focus: () => void;
  restore?: () => void;
  isMinimized?: () => boolean;
  getTitle?: () => string;
};

export type WorkbenchPage = Page & {
  focus?: () => void;
};

/**
 * 把目标工作区那一扇工作台提到前台。多窗口时不能只 activate「Cursor」应用，否则 Cmd-V / 回车会打进另一扇窗。
 */
export async function raiseWorkbenchPage(
  pages: WorkbenchPage[],
  target: string | WorkbenchTarget | undefined,
  fromWebContents?: (page: WorkbenchPage) => FocusableWindow | null | undefined,
): Promise<boolean> {
  const workbench = pages.filter((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  });
  const page = await pickWorkbenchPage(workbench, target, fromWebContents);
  if (!page) return false;
  const win = fromWebContents?.(page);
  if (win) {
    try {
      if (win.isMinimized?.()) win.restore?.();
      win.show();
      win.focus();
      return true;
    } catch {
      return false;
    }
  }
  if (typeof page.focus === "function") {
    try {
      page.focus();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

type ElectronFocus = ElectronLike & {
  BrowserWindow?: { fromWebContents?: (page: Page) => FocusableWindow | null };
};

/** 聚焦本扩展所在的 Cursor 窗口。失败时返回 false，调用方再走后备路径。 */
export async function focusWorkbenchWindow(windowId?: string, workspaceFolder?: string): Promise<boolean> {
  const electron = loadElectron() as ElectronFocus | null;
  const pages = (electron?.webContents?.getAllWebContents?.() ?? []) as WorkbenchPage[];
  return raiseWorkbenchPage(pages, { windowId, workspaceFolder }, (page) => {
    try {
      return electron?.BrowserWindow?.fromWebContents?.(page) ?? null;
    } catch {
      return null;
    }
  });
}
