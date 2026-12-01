import { createRequire } from "module";

type Page = {
  getURL(): string;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
};

type ElectronLike = {
  webContents?: {
    getAllWebContents(): Page[];
  };
};

export function isWorkbenchUrl(url: string): boolean {
  return url.includes("workbench.html") || url.includes("/workbench/workbench");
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

async function pickPage(pages: Page[], windowId?: string): Promise<Page | null> {
  if (pages.length === 0) return null;
  if (pages.length === 1 || !windowId) return pages[0] ?? null;
  for (const page of pages) {
    try {
      const id = await page.executeJavaScript("String(globalThis.vscodeWindowId ?? '')", true);
      if (String(id) === windowId) return page;
    } catch { /* 下一扇 */ }
  }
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
export async function evaluateInWorkbench(source: string, windowId?: string): Promise<string> {
  const electron = loadElectron();
  const pages = (electron?.webContents?.getAllWebContents?.() ?? []).filter((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  });
  const page = await pickPage(pages, windowId);
  if (!page) throw new Error("ASK_PAGE_UNREACHABLE");
  const value = await page.executeJavaScript(source, true);
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}
