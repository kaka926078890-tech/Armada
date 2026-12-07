import { createRequire } from "module";
import { titleMatchesWorkspace } from "./cdpPage";

// 与 cdpInject.WINDOW_STAMP_READ_EXPRESSION 相同，避免把整份 CDP 注入拉进选窗。
const WINDOW_STAMP_READ_EXPRESSION = 'document.documentElement.getAttribute("data-armada-window-id")';
function windowStampWriteExpression(windowId: string): string {
  return `document.documentElement.setAttribute("data-armada-window-id", ${JSON.stringify(windowId)})`;
}

type Page = {
  getURL(): string;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  /** Electron webContents.getTitle。短命 claim panel 用唯一标题认本窗，不读 DOM。 */
  getTitle?: () => string;
};

type ElectronViewHandle = {
  webContents?: Page;
  children?: ElectronViewHandle[];
  getChildren?: () => ElectronViewHandle[];
};

type ElectronWindowHandle = {
  id?: number | string;
  getTitle?: () => string;
  webContents?: Page;
  getBrowserViews?: () => Array<{ webContents?: Page }>;
  getChildWindows?: () => ElectronWindowHandle[];
  contentView?: ElectronViewHandle;
};

type ElectronLike = {
  webContents?: {
    getAllWebContents(): Page[];
  };
  BrowserWindow?: {
    fromWebContents?: (page: Page) => (FocusableWindow & { webContents?: Page }) | null;
    getAllWindows?: () => ElectronWindowHandle[];
  };
};

/**
 * 锁屏下 `webContents.getAllWebContents()` 可能是空的；本窗 BrowserWindow 及其
 * BrowserView / contentView 仍可能列得出来。认窗不要只走这一张总表。
 * Cursor 3.32.25 / vscode 1.147.0 没有公开的绑定对话 autoSubmit 命令，
 * `composer.desktopBridge.sendMessage` 还要特性开关和调用令牌，所以续聊仍要
 * 拿到本窗工作台页才能写入。
 */
export function collectPagesFromWindow(
  win: ElectronWindowHandle | null | undefined,
  into: Page[] = [],
  seen: Set<Page> = new Set(),
): Page[] {
  const add = (page?: Page) => {
    if (!page || seen.has(page)) return;
    seen.add(page);
    into.push(page);
  };
  if (!win) return into;
  try { add(win.webContents); } catch { /* skip */ }
  try {
    for (const view of win.getBrowserViews?.() ?? []) add(view.webContents);
  } catch { /* skip */ }
  const walk = (view?: ElectronViewHandle) => {
    if (!view) return;
    try { add(view.webContents); } catch { /* skip */ }
    let children: ElectronViewHandle[] = [];
    try { children = view.children ?? view.getChildren?.() ?? []; } catch { children = []; }
    for (const child of children) walk(child);
  };
  try { walk(win.contentView); } catch { /* skip */ }
  try {
    for (const child of win.getChildWindows?.() ?? []) collectPagesFromWindow(child, into, seen);
  } catch { /* skip */ }
  return into;
}

export function listElectronPages(electron: ElectronLike | null | undefined): Page[] {
  const seen = new Set<Page>();
  const pages: Page[] = [];
  const addAll = (list: Page[]) => {
    for (const page of list) {
      if (!page || seen.has(page)) continue;
      seen.add(page);
      pages.push(page);
    }
  };
  try { addAll(electron?.webContents?.getAllWebContents?.() ?? []); } catch { /* skip */ }
  try {
    for (const win of electron?.BrowserWindow?.getAllWindows?.() ?? []) {
      collectPagesFromWindow(win, pages, seen);
    }
  } catch { /* skip */ }
  return pages;
}

export function electronWindowCount(electron: ElectronLike | null | undefined): number {
  try { return electron?.BrowserWindow?.getAllWindows?.()?.length ?? 0; } catch { return 0; }
}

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

let workbenchLog: (line: string) => void = () => {};
export function setWorkbenchEvalLog(fn: (line: string) => void): void {
  workbenchLog = fn;
}

const VSCODE_WINDOW_ID_EXPRESSION = 'String(window.vscodeWindowId || "")';

async function readVscodeWindowId(page: Page): Promise<string> {
  try {
    const value = await page.executeJavaScript(VSCODE_WINDOW_ID_EXPRESSION, true);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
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
 * 同一扇 BrowserWindow 上盖了相同印章的多页不算歧义；只有一扇工作台页时即使没章、标题为空也用它。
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
    if (stamped.length > 1) {
      const same = uniqueWindowGroup(stamped, fromWebContents);
      if (same) return preferredPage(same, fromWebContents);
      return null;
    }
  }

  if (folder) {
    const hits: WorkbenchPage[] = [];
    for (const page of pages) {
      if (titleMatchesWorkspace(await readTitle(page, fromWebContents), folder)) hits.push(page);
    }
    if (hits.length === 1) return hits[0] ?? null;
    if (hits.length > 1) return null;
  }

  if (pages.length === 1) return pages[0] ?? null;
  return null;
}

function uniqueWindowGroup(
  pages: WorkbenchPage[],
  fromWebContents?: (page: WorkbenchPage) => FocusableWindow | null | undefined,
): WorkbenchPage[] | null {
  if (!fromWebContents) return pages;
  const groups: { win: FocusableWindow; pages: WorkbenchPage[] }[] = [];
  const orphans: WorkbenchPage[] = [];
  for (const page of pages) {
    const win = fromWebContents(page) ?? null;
    if (!win) {
      orphans.push(page);
      continue;
    }
    const existing = groups.find((group) => sameFocusableWindow(group.win, win));
    if (existing) existing.pages.push(page);
    else groups.push({ win, pages: [page] });
  }
  if (orphans.length > 0 && groups.length > 0) return null;
  if (groups.length > 1) return null;
  if (groups.length === 1) return groups[0]?.pages ?? null;
  return orphans.length > 0 ? orphans : null;
}

function preferredPage(
  pages: WorkbenchPage[],
  fromWebContents?: (page: WorkbenchPage) => FocusableWindow | null | undefined,
): WorkbenchPage | null {
  if (pages.length === 0) return null;
  for (const page of pages) {
    const win = fromWebContents?.(page);
    if (win?.mainWebContents === page) return page;
  }
  return pages[0] ?? null;
}

export function workbenchEvalAvailable(): boolean {
  return allWorkbenchPages().length > 0;
}

type ElectronFocus = ElectronLike;

function fromElectronWindow(page: WorkbenchPage): FocusableWindow | null {
  const electron = loadElectron() as ElectronFocus | null;
  try {
    const win = electron?.BrowserWindow?.fromWebContents?.(page) ?? null;
    if (!win) return null;
    const nativeId = (win as { id?: unknown }).id;
    return {
      show: () => { win.show(); },
      focus: () => { win.focus(); },
      restore: () => { win.restore?.(); },
      isMinimized: () => win.isMinimized?.() ?? false,
      getTitle: () => win.getTitle?.() ?? "",
      mainWebContents: win.webContents,
      windowKey: typeof nativeId === "number" || typeof nativeId === "string" ? nativeId : undefined,
    };
  } catch {
    return null;
  }
}

function allWorkbenchPages(): WorkbenchPage[] {
  return allPages().filter((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  });
}

function allPages(): WorkbenchPage[] {
  return listElectronPages(loadElectron()) as WorkbenchPage[];
}

/** 扩展宿主此刻看得到的 Electron 页面数。生产 Cursor 里这份表经常是 0。 */
export function electronPageCount(): number {
  return allPages().length;
}

/**
 * 在本窗口的工作台页面里执行表达式。扩展宿主没有 DOM，借 Electron 的页面句柄。
 * 没有页面句柄时失败，调用方不得改走调试口。
 */
export async function evaluateInWorkbench(source: string, target?: string | WorkbenchTarget): Promise<string> {
  const pages = allWorkbenchPages();
  const page = await pickWorkbenchPage(pages, target, fromElectronWindow);
  if (!page) {
    const opts = normalizeTarget(target);
    workbenchLog(`workbench pick missed pages=${pages.length} windowId=${opts.windowId ?? ""} folder=${opts.workspaceFolder ?? ""}`);
    throw new Error("ASK_PAGE_UNREACHABLE");
  }
  const value = await page.executeJavaScript(source, true);
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

export type FocusableWindow = {
  show: () => void;
  focus: () => void;
  restore?: () => void;
  isMinimized?: () => boolean;
  getTitle?: () => string;
  /** 这一扇 BrowserWindow 的主 webContents，用来在同窗多页里选主工作台。 */
  mainWebContents?: unknown;
  /**
   * 稳定的窗口身份。生产里 fromElectronWindow 每次返回新包装对象，
   * 比较窗口时必须用这个或 mainWebContents，不能用包装对象的引用相等。
   */
  windowKey?: string | number;
};

/** 同一扇 BrowserWindow 的两次包装是否指向同一窗。 */
export function sameFocusableWindow(a: FocusableWindow | null | undefined, b: FocusableWindow | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.windowKey != null && b.windowKey != null && a.windowKey === b.windowKey) return true;
  if (a.mainWebContents != null && b.mainWebContents != null && a.mainWebContents === b.mainWebContents) return true;
  return false;
}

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

/** 聚焦本扩展所在的 Cursor 窗口。失败时返回 false，调用方再走后备路径。 */
export async function focusWorkbenchWindow(windowId?: string, workspaceFolder?: string): Promise<boolean> {
  return raiseWorkbenchPage(allPages(), { windowId, workspaceFolder }, fromElectronWindow);
}

type DebuggablePage = WorkbenchPage & {
  debugger?: {
    isAttached: () => boolean;
    attach: (protocolVersion?: string) => void;
    detach: () => void;
    sendCommand: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  };
};

async function pickTargetPage(target?: string | WorkbenchTarget): Promise<DebuggablePage | null> {
  const pages = allWorkbenchPages();
  return (await pickWorkbenchPage(pages, target, fromElectronWindow)) as DebuggablePage | null;
}

/**
 * 在已经选中的工作台页上用 Electron 自带的 debugger 写入文本。
 * 这不是远程调试口 9222，也不会去开那个口。
 */
export async function insertTextInWorkbench(text: string, target?: string | WorkbenchTarget): Promise<void> {
  const page = await pickTargetPage(target);
  if (!page) throw new Error("ASK_PAGE_UNREACHABLE");
  const dbg = page.debugger;
  if (!dbg) throw new Error("WORKBENCH_DEBUGGER_UNAVAILABLE");
  const wasAttached = dbg.isAttached();
  if (!wasAttached) dbg.attach("1.3");
  try {
    await dbg.sendCommand("Input.insertText", { text });
  } finally {
    if (!wasAttached) {
      try { dbg.detach(); } catch { /* already gone */ }
    }
  }
}

/** 在选中的工作台页里派系统修饰键的粘贴（Cmd/Ctrl+V），同样不经过 9222。 */
export async function pasteInWorkbench(target?: string | WorkbenchTarget): Promise<void> {
  const page = await pickTargetPage(target);
  if (!page) throw new Error("ASK_PAGE_UNREACHABLE");
  const dbg = page.debugger;
  if (!dbg) throw new Error("WORKBENCH_DEBUGGER_UNAVAILABLE");
  const wasAttached = dbg.isAttached();
  if (!wasAttached) dbg.attach("1.3");
  const meta = process.platform === "darwin" ? 4 : 2; // CDP Input.Modifier: Meta=4, Control=2
  try {
    const ev = { modifiers: meta, key: "v", code: "KeyV", windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, unmodifiedText: "v", text: "v" };
    await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", ...ev });
    await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...ev });
  } finally {
    if (!wasAttached) {
      try { dbg.detach(); } catch { /* already gone */ }
    }
  }
}

/**
 * 用本窗独有的可见标记（例如状态栏 token）认出工作台页，再写上 data-armada-window-id。
 * 锁屏后标题常为空，多窗必须靠这枚章才能选中正确的页；认不出唯一匹配就失败，绝不猜。
 */
export async function stampWorkbenchByToken(
  pages: WorkbenchPage[],
  windowId: string,
  token: string,
): Promise<boolean> {
  const id = windowId.trim();
  const mark = token.trim();
  if (!id || !mark) return false;
  const workbench = pages.filter((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  });
  const expr = `(function () { return document.body && String(document.body.innerText || "").indexOf(${JSON.stringify(mark)}) >= 0 ? "HIT" : "MISS"; })()`;
  const hits: WorkbenchPage[] = [];
  for (const page of workbench) {
    try {
      const value = await page.executeJavaScript(expr, true);
      if (value === "HIT") hits.push(page);
    } catch {
      /* skip pages that cannot evaluate */
    }
  }
  if (hits.length !== 1) return false;
  await hits[0]!.executeJavaScript(windowStampWriteExpression(id), true);
  return true;
}

/** 在本扩展创建的短命 webview 里找唯一标记，用来认出「这一扇」BrowserWindow。 */
/** 用 Electron 标题认本窗 claim handle。不执行页面 JS，关屏下 HTML 未绘制也能用。 */
export function findPageByTitle(pages: WorkbenchPage[], title: string): WorkbenchPage | null {
  const want = title.trim();
  if (!want) return null;
  const hits: WorkbenchPage[] = [];
  for (const page of pages) {
    try {
      const value = page.getTitle?.() ?? "";
      if (value === want) hits.push(page);
    } catch {
      /* skip */
    }
  }
  return hits.length === 1 ? hits[0] ?? null : null;
}

export async function findPageWithMarker(pages: WorkbenchPage[], marker: string): Promise<WorkbenchPage | null> {
  const mark = marker.trim();
  if (!mark) return null;
  const expr = `(function () {
    var attr = document.documentElement && document.documentElement.getAttribute("data-armada-claim");
    if (!attr && document.body) attr = document.body.getAttribute("data-armada-claim");
    if (attr === ${JSON.stringify(mark)}) return "HIT";
    return document.body && String(document.body.innerText || "").indexOf(${JSON.stringify(mark)}) >= 0 ? "HIT" : "MISS";
  })()`;
  const hits: WorkbenchPage[] = [];
  for (const page of pages) {
    try {
      const value = await page.executeJavaScript(expr, true);
      if (value === "HIT") hits.push(page);
    } catch {
      /* skip pages that cannot evaluate */
    }
  }
  return hits.length === 1 ? hits[0] ?? null : null;
}

/**
 * 按本窗 BrowserWindow，给同一扇窗里所有工作台页盖上本窗 sessionId。
 * 先比较稳定窗口身份；比不上时再按工作台页的 window.vscodeWindowId 对 Electron 窗号（不是 sessionId）。
 */
export async function stampWorkbenchByOwnerWindow(
  pages: WorkbenchPage[],
  windowId: string,
  owner: WorkbenchPage,
  fromWebContents: (page: WorkbenchPage) => FocusableWindow | null | undefined,
  log: (line: string) => void = workbenchLog,
): Promise<boolean> {
  const id = windowId.trim();
  if (!id) return false;
  const ownerWin = fromWebContents(owner) ?? null;
  if (!ownerWin) {
    log("workbench claim fromWebContents=empty");
    return false;
  }
  const workbench = pages.filter((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  });
  let same = workbench.filter((page) => sameFocusableWindow(fromWebContents(page), ownerWin));
  if (same.length === 0 && ownerWin.windowKey != null) {
    const key = String(ownerWin.windowKey);
    const byId: WorkbenchPage[] = [];
    for (const page of workbench) {
      if ((await readVscodeWindowId(page)) === key) byId.push(page);
    }
    same = byId;
    if (same.length > 0) log(`workbench claim owner via vscodeWindowId=${key} pages=${same.length}`);
  }
  if (same.length === 0) {
    log(`workbench claim no workbench in owner window workbench=${workbench.length}`);
    return false;
  }
  for (const page of same) {
    await page.executeJavaScript(windowStampWriteExpression(id), true);
  }
  log(`workbench claim stamped=${same.length} windowKey=${ownerWin.windowKey ?? ""}`);
  return true;
}

/** 启动或提交前给本窗工作台盖章。已经能按章（或仅一页）认出就跳过。多窗不再靠状态栏 innerText。 */
export async function ensureWorkbenchStamp(windowId: string, _token?: string): Promise<boolean> {
  const pages = allWorkbenchPages();
  if (pages.length === 0) return false;
  const already = await pickWorkbenchPage(pages, { windowId }, fromElectronWindow);
  if (already) return true;
  if (pages.length === 1) {
    try {
      await pages[0]!.executeJavaScript(windowStampWriteExpression(windowId), true);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function workbenchClaimTitle(windowId: string, nonce: string): string {
  const safe = `${windowId}-${nonce}`.replace(/[^A-Za-z0-9-]/g, "").slice(0, 48);
  return `armada-claim-${safe || "x"}`;
}

/**
 * 用只属于本扩展宿主窗的短命 panel 当 Electron 句柄（靠唯一标题，不靠 HTML 是否画出来），
 * 找到本窗 BrowserWindow 后再给工作台盖章。激活时和每次进程内提交前都可以再跑。
 */
export async function claimWorkbenchForThisWindow(
  windowId: string,
  deps: {
    revealClaim: (token: { title: string; marker: string }) => Promise<{ dispose: () => void }>;
    sleep: (ms: number) => Promise<void>;
    log?: (line: string) => void;
  },
): Promise<boolean> {
  const id = windowId.trim();
  const log = deps.log ?? workbenchLog;
  if (!id) return false;
  const listed = allPages();
  const workbench = listed.filter((page) => {
    try { return isWorkbenchUrl(page.getURL()); } catch { return false; }
  });
  log(`workbench claim start windowId=${id} workbench=${workbench.length} all=${listed.length} windows=${electronWindowCount(loadElectron())}`);
  if (listed.length === 0) {
    log("workbench claim skipped; electron page list empty");
    return false;
  }
  if (await ensureWorkbenchStamp(id)) {
    log("workbench claim already stamped");
    return true;
  }
  const nonce = Date.now().toString(36);
  const title = workbenchClaimTitle(id, nonce);
  const marker = `armada-claim-marker:${id}:${nonce}`;
  const handle = await deps.revealClaim({ title, marker });
  try {
    for (const delay of [50, 200, 800]) {
      await deps.sleep(delay);
      if (await ensureWorkbenchStamp(id)) {
        log(`workbench claim ready after ${delay}ms`);
        return true;
      }
      const listed = allPages();
      const byTitle = findPageByTitle(listed, title);
      const byMarker = byTitle ? null : await findPageWithMarker(listed, marker);
      const owner = byTitle ?? byMarker;
      if (!owner) {
        log(`workbench claim owner=missing after ${delay}ms all=${listed.length} windows=${electronWindowCount(loadElectron())} title=${title}`);
        continue;
      }
      log(`workbench claim owner=${byTitle ? "title" : "marker"} after ${delay}ms`);
      if (await stampWorkbenchByOwnerWindow(allWorkbenchPages(), id, owner, fromElectronWindow, log)) return true;
    }
    log("workbench claim failed");
    return false;
  } finally {
    try { handle.dispose(); } catch { /* already gone */ }
  }
}
