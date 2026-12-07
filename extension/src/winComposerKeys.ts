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
};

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
  /** Type a mention query such as `@report.md`. The helper rejects newlines, so this cannot press Enter. */
  typeText(text: string): Promise<void>;
  close(): Promise<void>;
};

/** `@` plus a file name. Same letters the inbox writer keeps, including CJK. No newline. */
export function mentionTypeText(fileName: string): string {
  if (!/^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff._ -]{0,219}$/.test(fileName)) {
    throw new Error("FILE_MENTION_FAILED");
  }
  return `@${fileName}`;
}

export function createWinKeySender(over: Partial<WinKeyDeps> = {}): WinKeySender {
  const opTimeout = over.timeoutMs ?? WIN_KEY_TIMEOUT_MS;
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

  return {
    focusWindow: () => send("F"),
    warm: () => send(null),
    clearDraft: async () => {
      await send("F");
      await send("SA");
      await send("F");
      await send("DEL");
    },
    paste: () => send("V"),
    enter: () => send("E"),
    putImage: (path) => send(`IMG\t${path}`, WIN_CLIP_TIMEOUT_MS, "CLIPBOARD_TIMEOUT"),
    key: (token) => send(token === "ENTER" ? "E" : /^[A-Z]$/.test(token) ? `L${token}` : token),
    typeText: (text) => {
      const name = text.startsWith("@") ? text.slice(1) : text;
      let query: string;
      try {
        query = mentionTypeText(name);
      } catch (err) {
        return Promise.reject(err);
      }
      return send(`TEXT\t${query}`);
    },
    close: async () => {
      if (owned) await owned.close();
      else retireWinResident();
    },
  };
}
