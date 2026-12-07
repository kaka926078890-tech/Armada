import { execFileSync } from "child_process";
import type { AskKey } from "./winComposerKeys";
import { titleMatchesWorkspace } from "./cdpPage";

const FRONT = `tell application "System Events" to get name of first application process whose frontmost is true`;
const ACTIVATE = `tell application "Cursor" to activate`;
const FRONT_RETRIES = 5;
const FRONT_RETRY_MS = 50;
const FOCUS_POLL_MS = 100;
const FOCUS_WAIT_MS = 3_000;

/** 官方 Cursor 的 bundle id。本地化显示名可能不是 “Cursor”（本机 en/zh_CN 的 InfoPlist.strings 是 “Grok Build”）。 */
export const CURSOR_BUNDLE_ID = "com.todesktop.230313mzl4w4u92";

export type MacKeyDeps = {
  exec: (args: string[]) => string;
  sleep?: (ms: number) => Promise<void>;
  /** 把本窗口提到前台。成功则不要再 activate 整个 Cursor 应用。 */
  raise?: () => Promise<boolean>;
  /** 工作区文件夹名，用官方窗口标题切段匹配那一扇 Cursor 窗。 */
  windowTitle?: string;
  /** System Events 失败时，用 `open -b` 打开本窗工作区以提到前台。 */
  openWorkspace?: () => Promise<boolean>;
  log?: (message: string) => void;
};

export type RaiseInfo = {
  /** 这次 sender 是否已经成功调用过 openWorkspace（Mac 上即 open -b）。 */
  openedWorkspace: boolean;
  /** 最近一次读到的前台焦点，格式 front / window。 */
  focusedWindow: string;
};

export type MacKeySender = {
  focusWindow(): Promise<void>;
  /** 全选并删除目标窗输入框里的草稿。调用前必须已经锁住目标窗。 */
  clearDraft(): Promise<void>;
  paste(): Promise<void>;
  enter(): Promise<void>;
  key(token: AskKey): Promise<void>;
  close(): Promise<void>;
  getRaiseInfo(): RaiseInfo;
};

export function macKeyScript(token: AskKey | "V" | "SELECT_ALL" | "DELETE"): string {
  if (token === "V") return `tell application "System Events" to keystroke "v" using command down`;
  if (token === "SELECT_ALL") return `tell application "System Events" to keystroke "a" using command down`;
  if (token === "DELETE") return `tell application "System Events" to key code 51`;
  if (token === "ENTER") return `tell application "System Events" to key code 36`;
  if (token === "ESC") return `tell application "System Events" to key code 53`;
  if (token === "TAB") return `tell application "System Events" to key code 48`;
  if (token === "STAB") return `tell application "System Events" to key code 48 using shift down`;
  return `tell application "System Events" to keystroke "${token.toLowerCase()}"`;
}

/** 只保留窗口标题匹配用的安全字符，避免注入 AppleScript。 */
export function safeWindowTitle(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9 _./\\-\u4e00-\u9fff]/g, "").trim();
}

/** 把窗口标题写成 AppleScript 字符串，不改字符，只转义。 */
export function appleScriptString(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** 按 bundle id 解析 System Events 进程名，找不到再试名字 “Cursor”。 */
export function macResolveCursorProcessNameScript(bundleId: string = CURSOR_BUNDLE_ID): string {
  const id = appleScriptString(bundleId);
  return [
    'tell application "System Events"',
    `  set procs to every process whose bundle identifier is "${id}"`,
    "  if (count of procs) > 0 then return name of item 1 of procs",
    '  set hits to every process whose name is "Cursor"',
    "  if (count of hits) > 0 then return name of item 1 of hits",
    '  error "CURSOR_PROCESS_NOT_FOUND"',
    "end tell",
  ].join("\n");
}

export function parseCursorProcessName(raw: string): string | null {
  const name = raw.trim().split(/\r?\n/)[0]?.trim() ?? "";
  return name || null;
}

/**
 * 列出这个 bundle id 下每一个进程的窗口。
 * 不能 `tell process "Cursor"`：同名进程里排在前面的那个可能没有窗，20:45 因此得到 windows=(none)。
 * 一行是 `pid<TAB>标题`。该进程没有可读标题时标题为空，方便和「没问到进程」区分。
 */
export function macListCursorWindowsScript(bundleId: string = CURSOR_BUNDLE_ID): string {
  const id = appleScriptString(bundleId);
  return [
    'tell application "System Events"',
    `  set procs to every process whose bundle identifier is "${id}"`,
    '  set out to ""',
    "  repeat with p in procs",
    "    set pidText to (unix id of p) as text",
    "    set wins to windows of p",
    "    if (count of wins) is 0 then",
    "      set out to out & pidText & tab & character id 10",
    "    else",
    "      repeat with w in wins",
    '        set titleText to ""',
    "        try",
    "          set titleText to name of w as text",
    "        end try",
    "        set out to out & pidText & tab & titleText & character id 10",
    "      end repeat",
    "    end if",
    "  end repeat",
    "  return out",
    "end tell",
  ].join("\n");
}

export type CursorListedWindow = { pid: string; title: string };

/** osascript 可能把换行写成 LF 或 CR。空标题保留，表示这个 pid 被看见了但没有窗名。 */
export function parseCursorWindowList(raw: string): CursorListedWindow[] {
  const out: CursorListedWindow[] = [];
  for (const line of raw.split(/\r\n|\n|\r/)) {
    if (!line.trim()) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const pid = line.slice(0, tab).trim();
    const title = line.slice(tab + 1).trim();
    if (!/^\d+$/.test(pid)) continue;
    out.push({ pid, title });
  }
  return out;
}

export function cursorWindowInventory(hits: CursorListedWindow[]): string {
  if (hits.length === 0) return "(none)";
  const byPid = new Map<string, string[]>();
  for (const hit of hits) {
    const titles = byPid.get(hit.pid) ?? [];
    if (hit.title) titles.push(hit.title);
    byPid.set(hit.pid, titles);
  }
  return [...byPid.entries()].map(([pid, titles]) => `${pid}:${titles.join(" | ") || "0"}`).join(", ");
}

export function parseCursorWindowNames(raw: string): string[] {
  return raw.split(/\r\n|\n|\r/).map((line) => line.trim()).filter(Boolean);
}

/** 按官方标题切段精确选窗。0 或 2 扇都不行，避免 contains 误伤。 */
export function pickCursorWindowName(names: string[], folder: string): string | null {
  const hits = names.filter((name) => titleMatchesWorkspace(name, folder));
  return hits.length === 1 ? hits[0] ?? null : null;
}

/** 只接受恰好一扇标题命中的窗，并记下它所在进程。同名两扇或跨进程各一扇都失败。 */
export function pickCursorWindow(hits: CursorListedWindow[], folder: string): CursorListedWindow | null {
  const matches = hits.filter((hit) => hit.title && titleMatchesWorkspace(hit.title, folder));
  return matches.length === 1 ? matches[0] ?? null : null;
}

/**
 * 按 unix id 把那一扇窗提到前台。
 * 不写进程名：同名的无窗进程会让 `tell process "Cursor"` 看错对象。
 * 选不中就报错，调用方不得把它当成已经聚焦。
 */
export function macRaiseWindowByPidScript(windowName: string, pid: string): string {
  const exact = appleScriptString(windowName);
  if (!exact || !/^\d+$/.test(pid)) return "";
  return [
    'tell application "System Events"',
    `  tell (first process whose unix id is ${pid})`,
    "    set ok to false",
    "    repeat with w in windows",
    `      if name of w is "${exact}" then`,
    "        try",
    "          set miniaturized of w to false",
    "        end try",
    '        perform action "AXRaise" of w',
    "        try",
    '          set value of attribute "AXMain" of w to true',
    "        end try",
    "        set frontmost to true",
    "        try",
    "          set focused of w to true",
    "        end try",
    "        set ok to true",
    "        exit repeat",
    "      end if",
    "    end repeat",
    '    if not ok then error "WINDOW_TARGET_NOT_FOUND"',
    "  end tell",
    "end tell",
  ].join("\n");
}

/** 读前台应用自己的键盘焦点窗，不按进程名再找一次。无窗进程会让按名字读焦点得到 (none)。 */
export function macFrontFocusedWindowScript(): string {
  return [
    'tell application "System Events"',
    "  set fp to first application process whose frontmost is true",
    "  set fpName to name of fp",
    '  set fw to ""',
    '  set bid to ""',
    "  try",
    '    set fw to name of (value of attribute "AXFocusedWindow" of fp) as text',
    "  end try",
    "  if fw is \"\" then",
    "    try",
    "      set fw to name of front window of fp as text",
    "    end try",
    "  end if",
    "  try",
    "    set bid to bundle identifier of fp as text",
    "  end try",
    "  return fpName & character id 10 & fw & character id 10 & bid",
    "end tell",
  ].join("\n");
}

export function parseFocusedWindow(raw: string): { front: string; window: string; bundleId: string } | null {
  const [front = "", window = "", bundleId = ""] = raw.split(/\r\n|\n|\r/).map((line) => line.trim());
  return front && window ? { front, window, bundleId } : null;
}

/** 根据一次前台窗探测结果判断键盘焦点是否已经在目标工作区那一扇 Cursor 窗上。不发按键。 */
export function macWindowFocusMatchesFolder(
  raw: string,
  folder: string,
  opts?: { processName?: string | null },
): boolean {
  const name = folder.trim();
  if (!name) return false;
  const focus = parseFocusedWindow(raw);
  if (!focus || !titleMatchesWorkspace(focus.window, name)) return false;
  if (focus.bundleId) return focus.bundleId === CURSOR_BUNDLE_ID;
  const processName = opts?.processName;
  return !!processName && focus.front === processName;
}

/**
 * 只读探测：系统此刻能不能把按键打进目标工作区那一扇窗。
 * 锁屏、AX 列表为空、前台不是 Cursor、或焦点在另一扇窗时返回 false，不抛 FOCUS_LOST。
 */
export function macTargetWindowHasFocus(
  folder: string,
  exec: (args: string[]) => string = defaultExec,
): boolean {
  const name = folder.trim();
  if (!name) return false;
  try {
    const raw = exec(["-e", macFrontFocusedWindowScript()]);
    if (!parseFocusedWindow(raw)) return false;
    let processName: string | null | undefined;
    const focus = parseFocusedWindow(raw);
    if (focus && !focus.bundleId) {
      try {
        processName = parseCursorProcessName(exec(["-e", macResolveCursorProcessNameScript()]));
      } catch {
        processName = null;
      }
    }
    return macWindowFocusMatchesFolder(raw, name, { processName });
  } catch {
    return false;
  }
}

/** `open -b <Cursor bundle> <workspace>` 会复用已打开的那一扇窗并提到前台。 */
export function macOpenCursorWorkspaceArgs(workspacePath: string): string[] {
  return ["-b", CURSOR_BUNDLE_ID, workspacePath];
}

function defaultExec(args: string[]): string {
  return execFileSync("osascript", args, { encoding: "utf8", timeout: 8_000 });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 读当前前台应用。列表为空或 osascript -1719 时返回 null，不把原始错误抛出去。
 */
export function readFrontmostName(exec: (args: string[]) => string): string | null {
  try {
    const name = exec(["-e", FRONT]).trim();
    return name || null;
  } catch {
    return null;
  }
}

/**
 * Mac 上的系统按键。先把目标 Cursor 窗口拉到前台，再发真实按键。
 * 续聊是 Command-V 和回车。问询是字母、Tab、Esc、回车。不打开 9222。
 * 多窗口时不能只看前台进程是不是 Cursor，否则按键会打进另一扇窗。
 * 指定了工作区时，用工作区文件复用那一扇窗。焦点核对不上就失败，不要 activate 整个应用，也不要按标题去搜窗。
 * 未指定工作区时，前台列表为空（AppleScript -1719）且刚刚 activate 过，才继续发键。
 */
export function createMacKeySender(over: Partial<MacKeyDeps> = {}): MacKeySender {
  const exec = over.exec ?? defaultExec;
  const sleep = over.sleep ?? defaultSleep;
  const raise = over.raise;
  const windowTitle = over.windowTitle?.trim() || "";
  const openWorkspace = over.openWorkspace;
  const log = over.log ?? (() => {});

  async function resolveProcessName(): Promise<string | null> {
    try {
      return parseCursorProcessName(exec(["-e", macResolveCursorProcessNameScript()]));
    } catch (e) {
      log(`followup raise resolve process failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  let cachedProcess: string | null = null;
  async function processNameOnce(): Promise<string | null> {
    if (!cachedProcess) cachedProcess = await resolveProcessName();
    return cachedProcess;
  }

  async function tryOpenWorkspace(): Promise<boolean> {
    if (!openWorkspace) return false;
    try {
      return await openWorkspace();
    } catch (e) {
      log(`followup raise open workspace failed: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  let lastFocus = "";

  function listWindows(): CursorListedWindow[] {
    try {
      return parseCursorWindowList(exec(["-e", macListCursorWindowsScript()]));
    } catch (e) {
      log(`followup raise list windows failed: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  }

  function logWindows(phase: string, folder: string, hits: CursorListedWindow[], extra = ""): void {
    log(`followup raise windows ${phase} folder=${folder} focused=${lastFocus} inventory=${cursorWindowInventory(hits)}${extra}`);
  }

  /** open -b 复用失败后，按 bundle id 列出的窗里精确选中一扇并 AXRaise。0 或 2 扇都不抬。 */
  async function raiseListedWindow(folder: string): Promise<boolean> {
    const hits = listWindows();
    logWindows("before-axraise", folder, hits);
    const picked = pickCursorWindow(hits, folder);
    if (!picked) {
      logWindows("no-unique", folder, hits);
      return false;
    }
    const script = macRaiseWindowByPidScript(picked.title, picked.pid);
    if (!script) {
      logWindows("bad-raise-script", folder, hits, ` window=${picked.title} pid=${picked.pid}`);
      return false;
    }
    try {
      exec(["-e", script]);
    } catch (e) {
      log(`followup raise AXRaise failed: ${e instanceof Error ? e.message : String(e)} window=${picked.title} pid=${picked.pid} inventory=${cursorWindowInventory(hits)}`);
      return false;
    }
    const ok = await waitFocused(folder);
    logWindows(ok ? "axraise-focused" : "axraise-miss", folder, listWindows(), ` window=${picked.title} pid=${picked.pid}`);
    return ok;
  }

  /** 前台进程名是 Cursor，且键盘焦点窗口的标题属于目标工作区。AXRaise 成功不代表焦点到了这一扇窗。 */
  async function targetFocused(folder: string): Promise<boolean> {
    let raw = "";
    try {
      raw = exec(["-e", macFrontFocusedWindowScript()]);
    } catch {
      lastFocus = "(none)";
      return false;
    }
    const focus = parseFocusedWindow(raw);
    lastFocus = focus ? `${focus.front} / ${focus.window}` : "(none)";
    if (!focus) return false;
    let processName: string | null | undefined;
    // 有 bundle id 就认这个，不再拿「第一个同名进程」的名字来否决已经对上的窗。
    if (!focus.bundleId) processName = await processNameOnce();
    return macWindowFocusMatchesFolder(raw, folder, { processName });
  }

  async function waitFocused(folder: string): Promise<boolean> {
    for (let waited = 0; ; waited += FOCUS_POLL_MS) {
      if (await targetFocused(folder)) return true;
      if (waited >= FOCUS_WAIT_MS) return false;
      await sleep(FOCUS_POLL_MS);
    }
  }

  /**
   * 生产包没有调试口，扩展宿主也没有窗口句柄。
   * 先用本窗的工作区文件让 Cursor 复用那一扇窗并核对焦点。
   * 生产包按键路径只要提供了 openWorkspace，第一次举窗不得因为标题已经对上就跳过 open -b，
   * 仍要复用工作区再核对精确标题焦点。同一次 sender 后续按键只需再核对焦点。
   * open -b 没把目标窗提到前台时，再按标题/pid 精确 AXRaise；选不中或焦点仍对不上就失败。
   * 禁止只 activate 整个 Cursor。未尝试打开工作区时不按标题去搜。
   */
  let reusedWorkspace = false;
  let openedWorkspace = false;

  async function focusTarget(folder: string): Promise<boolean> {
    if (openWorkspace && !reusedWorkspace) {
      const opened = await tryOpenWorkspace();
      if (opened) {
        reusedWorkspace = true;
        openedWorkspace = true;
      }
      if (opened && await waitFocused(folder)) {
        log(`followup raise open workspace focused folder=${folder} window=${lastFocus}`);
        return true;
      }
      if (raise) {
        let raised = false;
        try { raised = await raise(); } catch { raised = false; }
        if (raised && await waitFocused(folder)) return true;
      }
      if (opened && await raiseListedWindow(folder)) return true;
      if (!opened && await targetFocused(folder)) return true;
      log(`followup raise focus not on target folder=${folder} focused=${lastFocus}`);
      return false;
    }
    if (await targetFocused(folder)) return true;
    if (raise) {
      let raised = false;
      try { raised = await raise(); } catch { raised = false; }
      if (raised && await waitFocused(folder)) return true;
    }
    const opened = await tryOpenWorkspace();
    if (opened) openedWorkspace = true;
    if (opened && await waitFocused(folder)) {
      log(`followup raise open workspace focused folder=${folder} window=${lastFocus}`);
      return true;
    }
    if (opened && await raiseListedWindow(folder)) return true;
    log(`followup raise focus not on target folder=${folder} focused=${lastFocus}`);
    return false;
  }

  async function raiseSpecific(): Promise<boolean> {
    if (windowTitle) return focusTarget(windowTitle);
    if (!raise) return false;
    try {
      return await raise();
    } catch {
      return false;
    }
  }

  async function activateApp(): Promise<void> {
    try {
      exec(["-e", ACTIVATE]);
    } catch {
      throw new Error("FOCUS_LOST");
    }
    let expected: string | null = null;
    let last: string | null = null;
    for (let i = 0; i < FRONT_RETRIES; i++) {
      await sleep(FRONT_RETRY_MS);
      last = readFrontmostName(exec);
      if (last === "Cursor") return;
      if (last) {
        if (expected === null) expected = await resolveProcessName();
        if (expected && last === expected) return;
      }
    }
    if (last === null) return;
    throw new Error("FOCUS_LOST");
  }

  async function ensure(): Promise<void> {
    // 已经指定目标窗时，选不中就失败。activate 整个 Cursor 会把刚 Reload 的另一扇窗留在前台。
    if (raise || windowTitle) {
      if (await raiseSpecific()) return;
      throw new Error("FOCUS_LOST");
    }
    const front = readFrontmostName(exec);
    if (front === "Cursor") return;
    if (front) {
      const resolved = await resolveProcessName();
      if (resolved && front === resolved) return;
    }
    await activateApp();
  }

  async function send(script: string): Promise<void> {
    try {
      await ensure();
      exec(["-e", script]);
    } catch (e) {
      if (e instanceof Error && e.message === "FOCUS_LOST") throw e;
      // 1002 = 该 Cursor 版本没有「设备控制和数据访问」（辅助功能）授权。
      log(`followup key send osascript failed: ${e instanceof Error ? e.message : String(e)}`);
      throw new Error("KEY_SEND_FAILED");
    }
  }

  return {
    focusWindow: () => ensure(),
    clearDraft: async () => {
      await send(macKeyScript("SELECT_ALL"));
      await send(macKeyScript("DELETE"));
    },
    paste: () => send(macKeyScript("V")),
    enter: () => send(macKeyScript("ENTER")),
    key: (token) => send(macKeyScript(token)),
    close: async () => {},
    getRaiseInfo: () => ({ openedWorkspace, focusedWindow: lastFocus }),
  };
}
