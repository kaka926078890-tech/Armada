import { pickCursorWindow, type CursorListedWindow } from "./macComposerKeys";
import {
  createWinResident, retireWinResident, sharedWinResident, WIN_CLIP_TIMEOUT_MS, WIN_KEY_TIMEOUT_MS,
  type WinResident, type WinResidentChild, type WinResidentDeps,
} from "./winResident";

// SendInput puts the key on the system queue and returns. SendKeys.SendWait
// installs a keyboard hook that stays stuck for the rest of the login if the
// target window never releases it. The helper is armada-win.exe, started once.

export type WinKeyChild = WinResidentChild;

export type WinKeyDeps = WinResidentDeps & {
  timeoutMs?: number;
  /** 工作区标题键。多扇窗共用一个进程时，不能再只抬 MainWindowHandle。 */
  windowTitle?: string;
};

/** `OK` 后面是成对的 `hwnd<TAB>标题`。标题里的制表符已由 helper 换成空格。 */
export function parseWinWindowList(line: string): CursorListedWindow[] {
  if (!line.startsWith("OK")) return [];
  const parts = line.split("\t");
  const out: CursorListedWindow[] = [];
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const pid = parts[i]?.trim() ?? "";
    const title = parts[i + 1]?.trim() ?? "";
    if (!/^\d+$/.test(pid) || !title) continue;
    out.push({ pid, title });
  }
  return out;
}

export type AskKey = "ENTER" | "ESC" | "TAB" | "STAB" | "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M" | "N" | "O" | "P" | "Q" | "R" | "S" | "T" | "U" | "V" | "W" | "X" | "Y" | "Z";

export type WinKeySender = {
  /** Raise the Cursor window. Keystrokes themselves do not steal focus back to the editor. */
  focusWindow(): Promise<void>;
  /** Wait until the resident helper has printed READY. This is the long budget. */
  warm(): Promise<void>;
  /** Select all and delete the draft. Each key is refused when this window is not foreground. */
  clearDraft(): Promise<void>;
  paste(): Promise<void>;
  enter(): Promise<void>;
  /** Put a PNG or JPEG on the clipboard through the same resident process. */
  putImage(path: string): Promise<void>;
  key(token: AskKey): Promise<void>;
  close(): Promise<void>;
  /** Windows 没有 open -b。openedWorkspace 恒为 false，只记录最近一次选中的窗标题。 */
  getRaiseInfo(): { openedWorkspace: boolean; focusedWindow: string };
};

export function createWinKeySender(over: Partial<WinKeyDeps> = {}): WinKeySender {
  const opTimeout = over.timeoutMs ?? WIN_KEY_TIMEOUT_MS;
  const windowTitle = over.windowTitle?.trim() || "";
  const owned = over.spawn
    ? createWinResident({
        pid: over.pid,
        exe: over.exe,
        spawn: over.spawn,
        readyTimeoutMs: over.readyTimeoutMs ?? over.timeoutMs,
      })
    : null;
  const resident = (): WinResident => owned ?? sharedWinResident();
  const send = (line: string | null, timeout = opTimeout, timeoutError = "KEY_SEND_FAILED") =>
    resident().request(line, timeout, timeoutError);
  let focusedWindow = "";

  async function focusWindow(): Promise<void> {
    if (!windowTitle) {
      await send("F");
      return;
    }
    const listed = await resident().request("LIST", opTimeout, "FOCUS_LOST");
    const picked = pickCursorWindow(parseWinWindowList(listed), windowTitle);
    if (!picked) throw new Error("FOCUS_LOST");
    focusedWindow = picked.title;
    await send(`F\t${picked.pid}`);
  }

  return {
    focusWindow,
    warm: () => send(null),
    clearDraft: async () => {
      await focusWindow();
      await send("SA");
      await focusWindow();
      await send("DEL");
    },
    paste: () => send("V"),
    enter: () => send("E"),
    putImage: (path) => send(`IMG\t${path}`, WIN_CLIP_TIMEOUT_MS, "CLIPBOARD_TIMEOUT"),
    key: (token) => send(token === "ENTER" ? "E" : /^[A-Z]$/.test(token) ? `L${token}` : token),
    close: async () => {
      if (owned) await owned.close();
      else retireWinResident();
    },
    getRaiseInfo: () => ({ openedWorkspace: false, focusedWindow }),
  };
}
