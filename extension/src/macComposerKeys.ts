import { execFileSync } from "child_process";
import type { AskKey } from "./winComposerKeys";

const FRONT = `tell application "System Events" to get name of first application process whose frontmost is true`;
const ACTIVATE = `tell application "Cursor" to activate`;
const FRONT_RETRIES = 5;
const FRONT_RETRY_MS = 50;

export type MacKeyDeps = {
  exec: (args: string[]) => string;
  sleep?: (ms: number) => Promise<void>;
  /** 把本窗口提到前台。成功则不要再 activate 整个 Cursor 应用。 */
  raise?: () => Promise<boolean>;
  /** 用窗口标题里的工作区名匹配那一扇 Cursor 窗。 */
  windowTitle?: string;
};

export type MacKeySender = {
  focusWindow(): Promise<void>;
  paste(): Promise<void>;
  enter(): Promise<void>;
  key(token: AskKey): Promise<void>;
  close(): Promise<void>;
};

export function macKeyScript(token: AskKey | "V"): string {
  if (token === "V") return `tell application "System Events" to keystroke "v" using command down`;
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

/** 按标题把某一扇 Cursor 窗口提到前台。不能只 activate 应用。 */
export function macRaiseWindowScript(titleNeedle: string): string {
  const safe = safeWindowTitle(titleNeedle);
  if (!safe) return ACTIVATE;
  return [
    'tell application "System Events" to tell process "Cursor"',
    "  set frontmost to true",
    "  repeat with w in windows",
    `    if name of w contains "${safe}" then`,
    "      perform action \"AXRaise\" of w",
    "      try",
    "        set value of attribute \"AXMain\" of w to true",
    "      end try",
    "      exit repeat",
    "    end if",
    "  end repeat",
    "end tell",
  ].join("\n");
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
 * 前台列表为空（AppleScript -1719）时，只要刚刚 raise/activate 过就继续发键。
 */
export function createMacKeySender(over: Partial<MacKeyDeps> = {}): MacKeySender {
  const exec = over.exec ?? defaultExec;
  const sleep = over.sleep ?? defaultSleep;
  const raise = over.raise;
  const windowTitle = over.windowTitle?.trim() || "";

  async function raiseSpecific(): Promise<boolean> {
    if (raise) {
      try {
        if (await raise()) return true;
      } catch {
        /* 再试标题 */
      }
    }
    if (!windowTitle) return false;
    try {
      exec(["-e", macRaiseWindowScript(windowTitle)]);
      return true;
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
    let last: string | null = null;
    for (let i = 0; i < FRONT_RETRIES; i++) {
      await sleep(FRONT_RETRY_MS);
      last = readFrontmostName(exec);
      if (last === "Cursor") return;
    }
    if (last === null) return;
    throw new Error("FOCUS_LOST");
  }

  async function ensure(): Promise<void> {
    if (raise || windowTitle) {
      if (await raiseSpecific()) return;
    } else if (readFrontmostName(exec) === "Cursor") {
      return;
    }
    await activateApp();
  }

  async function send(script: string): Promise<void> {
    try {
      await ensure();
      exec(["-e", script]);
    } catch (e) {
      if (e instanceof Error && e.message === "FOCUS_LOST") throw e;
      throw new Error("KEY_SEND_FAILED");
    }
  }

  return {
    focusWindow: () => ensure(),
    paste: () => send(macKeyScript("V")),
    enter: () => send(macKeyScript("ENTER")),
    key: (token) => send(macKeyScript(token)),
    close: async () => {},
  };
}
