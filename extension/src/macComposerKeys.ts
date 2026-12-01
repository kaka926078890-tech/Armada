import { execFileSync } from "child_process";
import type { AskKey } from "./winComposerKeys";

const FRONT = `tell application "System Events" to get name of first application process whose frontmost is true`;
const ACTIVATE = `tell application "Cursor" to activate`;
const FRONT_RETRIES = 5;
const FRONT_RETRY_MS = 50;

export type MacKeyDeps = {
  exec: (args: string[]) => string;
  sleep?: (ms: number) => Promise<void>;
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
 * Mac 上的系统按键。先把 Cursor 拉到前台，再发真实按键。
 * 续聊是 Command-V 和回车。问询是字母、Tab、Esc、回车。不打开 9222。
 * 前台列表为空（AppleScript -1719）时，只要刚刚 activate 过就继续发键。
 */
export function createMacKeySender(over: Partial<MacKeyDeps> = {}): MacKeySender {
  const exec = over.exec ?? defaultExec;
  const sleep = over.sleep ?? defaultSleep;

  async function ensure(): Promise<void> {
    if (readFrontmostName(exec) === "Cursor") return;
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
    // activate 之后前台列表仍为空：Cursor 已被要求到前台，继续发键。
    if (last === null) return;
    throw new Error("FOCUS_LOST");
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
