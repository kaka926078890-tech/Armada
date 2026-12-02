import { execFileSync } from "child_process";
import { mentionTypeText, type AskKey } from "./winComposerKeys";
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

export type MacKeySender = {
  focusWindow(): Promise<void>;
  /** 全选并删除目标窗输入框里的草稿。调用前必须已经锁住目标窗。 */
  clearDraft(): Promise<void>;
  paste(): Promise<void>;
  enter(): Promise<void>;
  key(token: AskKey): Promise<void>;
  /** Type a mention query such as `@report.md`. The script is a keystroke, not Enter. */
  typeText(text: string): Promise<void>;
  close(): Promise<void>;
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

/** 列出目标进程每一扇窗的标题，一行一个，避免逗号切段。 */
export function macListCursorWindowNamesScript(processName: string = "Cursor"): string {
  const proc = appleScriptString(processName.trim() || "Cursor");
  return [
    `tell application "System Events" to tell process "${proc}"`,
    '  set out to ""',
    "  repeat with w in windows",
    "    set out to out & name of w & character id 10",
    "  end repeat",
    "  return out",
    "end tell",
  ].join("\n");
}

export function parseCursorWindowNames(raw: string): string[] {
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** 按官方标题切段精确选窗。0 或 2 扇都不行，避免 contains 误伤。 */
export function pickCursorWindowName(names: string[], folder: string): string | null {
  const hits = names.filter((name) => titleMatchesWorkspace(name, folder));
  return hits.length === 1 ? hits[0] ?? null : null;
}

/**
 * 按完整窗口标题把那一扇窗提到前台。
 * 选不中就报错，调用方不得把它当成已经聚焦。
 * 先 AXRaise，再把这扇窗设成 focused。只 set frontmost 会把用户刚才点着的那扇窗留在键盘焦点上。
 * 进程名必须是 System Events 里的名字（可能是本地化的 “Grok Build”），不能写死 “Cursor”。
 */
export function macRaiseWindowScript(windowName: string, processName: string = "Cursor"): string {
  const exact = appleScriptString(windowName);
  const proc = appleScriptString(processName.trim() || "Cursor");
  if (!exact) return ACTIVATE;
  return [
    `tell application "System Events" to tell process "${proc}"`,
    "  set ok to false",
    "  repeat with w in windows",
    `    if name of w is "${exact}" then`,
    '      perform action "AXRaise" of w',
    "      try",
    '        set value of attribute "AXMain" of w to true',
    "      end try",
    "      set frontmost to true",
    "      try",
    "        set focused of w to true",
    "      end try",
    "      set ok to true",
    "      exit repeat",
    "    end if",
    "  end repeat",
    '  if not ok then error "WINDOW_TARGET_NOT_FOUND"',
    "end tell",
  ].join("\n");
}

/** 读前台应用名和目标进程的键盘焦点窗口标题，两行。 */
export function macFocusedWindowScript(processName: string = "Cursor"): string {
  const proc = appleScriptString(processName.trim() || "Cursor");
  return [
    'tell application "System Events"',
    "  set fp to name of first application process whose frontmost is true",
    `  tell process "${proc}" to set fw to name of (value of attribute "AXFocusedWindow")`,
    "  return fp & character id 10 & fw",
    "end tell",
  ].join("\n");
}

export function parseFocusedWindow(raw: string): { front: string; window: string } | null {
  const [front = "", window = ""] = raw.split(/\r?\n/).map((line) => line.trim());
  return front && window ? { front, window } : null;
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
 * 指定了工作区时，选不中那一扇窗就失败，不要 activate 整个应用或在标题 contains 失败后继续发键。
 * System Events 进程名以 bundle id 为准；写死 process "Cursor" 会在显示名为 “Grok Build” 时立刻 FOCUS_LOST。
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
  /** 前台是 Cursor，且键盘焦点窗口的标题属于目标工作区。AXRaise 成功不代表焦点到了这一扇窗。 */
  async function targetFocused(folder: string): Promise<boolean> {
    const processName = await processNameOnce();
    if (!processName) return false;
    let focus: { front: string; window: string } | null = null;
    try {
      focus = parseFocusedWindow(exec(["-e", macFocusedWindowScript(processName)]));
    } catch {
      focus = null;
    }
    lastFocus = focus ? `${focus.front} / ${focus.window}` : "(none)";
    return !!focus && focus.front === processName && titleMatchesWorkspace(focus.window, folder);
  }

  async function waitFocused(folder: string): Promise<boolean> {
    for (let waited = 0; ; waited += FOCUS_POLL_MS) {
      if (await targetFocused(folder)) return true;
      if (waited >= FOCUS_WAIT_MS) return false;
      await sleep(FOCUS_POLL_MS);
    }
  }

  async function raiseByFolder(folder: string): Promise<boolean> {
    const processName = await processNameOnce();
    if (!processName) return false;
    let names: string[] = [];
    try {
      names = parseCursorWindowNames(exec(["-e", macListCursorWindowNamesScript(processName)]));
    } catch (e) {
      log(`followup raise list windows failed process=${processName} err=${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
    const name = pickCursorWindowName(names, folder);
    if (!name) {
      log(`followup raise no unique title process=${processName} folder=${folder} windows=${names.join(" | ") || "(none)"}`);
      return false;
    }
    try {
      exec(["-e", macRaiseWindowScript(name, processName)]);
      return true;
    } catch (e) {
      log(`followup raise AXRaise failed process=${processName} window=${name} err=${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  /**
   * Cursor 不在前台时，AXRaise 之后激活应用，macOS 会把焦点还给上一扇焦点窗（2026-12-02 10:51 按键打进 Aris）。
   * `open -b` 打开工作区才能切到那一扇窗。每一步之后都要读到焦点窗属于目标工作区才发键。
   */
  async function focusTarget(folder: string): Promise<boolean> {
    if (await targetFocused(folder)) return true;
    if (raise) {
      let raised = false;
      try { raised = await raise(); } catch { raised = false; }
      if (raised && await waitFocused(folder)) return true;
    }
    // 用户焦点可以停在另一扇 Cursor 窗。先按标题把目标窗设成键盘焦点，再考虑 open -b。
    // open -b 在应用已经在前台时经常把键窗还回去，不能先用它空等。
    if (await raiseByFolder(folder) && await waitFocused(folder)) {
      log(`followup raise appleScript focused folder=${folder} window=${lastFocus}`);
      return true;
    }
    if (await tryOpenWorkspace() && await waitFocused(folder)) {
      log(`followup raise open workspace focused folder=${folder} window=${lastFocus}`);
      return true;
    }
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
    typeText: (text) => {
      const name = text.startsWith("@") ? text.slice(1) : text;
      let query: string;
      try {
        query = appleScriptString(mentionTypeText(name));
      } catch (err) {
        return Promise.reject(err);
      }
      return send(`tell application "System Events" to keystroke "${query}"`);
    },
    close: async () => {},
  };
}
