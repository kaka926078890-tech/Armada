import { execFileSync } from "child_process";
import type { AskKey } from "./winComposerKeys";

const FRONT = `tell application "System Events" to get name of first application process whose frontmost is true`;
const ACTIVATE = `tell application "Cursor" to activate`;

export type MacKeyDeps = {
  exec: (args: string[]) => string;
};

export type MacKeySender = {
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

/**
 * Mac 上的系统按键。先确认 Cursor 在前台，再发真实按键。
 * 续聊是 Command-V 和回车。问询是字母、Tab、Esc、回车。不打开 9222。
 */
export function createMacKeySender(over: Partial<MacKeyDeps> = {}): MacKeySender {
  const exec = over.exec ?? defaultExec;

  async function front(): Promise<string> {
    return exec(["-e", FRONT]).trim();
  }

  async function ensure(): Promise<void> {
    if ((await front()) === "Cursor") return;
    exec(["-e", ACTIVATE]);
    if ((await front()) !== "Cursor") throw new Error("FOCUS_LOST");
  }

  async function send(script: string): Promise<void> {
    await ensure();
    try {
      exec(["-e", script]);
    } catch (e) {
      if (e instanceof Error && e.message === "FOCUS_LOST") throw e;
      throw new Error("KEY_SEND_FAILED");
    }
  }

  return {
    paste: () => send(macKeyScript("V")),
    enter: () => send(macKeyScript("ENTER")),
    key: (token) => send(macKeyScript(token)),
    close: async () => {},
  };
}
