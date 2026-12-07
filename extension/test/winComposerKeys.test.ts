import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { createWinKeySender, parseWinWindowList, type WinKeyChild } from "../src/winComposerKeys";

function scriptChild(reply: (op: string) => string): WinKeyChild {
  let onData: ((chunk: Buffer) => void) | null = null;
  return {
    stdin: {
      write(s: string) {
        const op = s.replace(/\r?\n$/, "");
        if (op === "QUIT") return;
        const line = reply(op);
        queueMicrotask(() => onData?.(Buffer.from(`${line}\n`)));
      },
      end() {},
    },
    stdout: {
      on(_ev: string, cb: (chunk: Buffer) => void) {
        onData = cb;
        queueMicrotask(() => onData?.(Buffer.from("READY\n")));
      },
    },
    kill() {},
  };
}

describe("windows composer keys", () => {
  test("the helper posts input and does not install a journal hook", () => {
    const program = readFileSync(join(import.meta.dir, "../../hooks/armada-win.cs"), "utf8");
    expect(program).toContain("SendInput");
    expect(program).toContain("AttachThreadInput");
    expect(program).toContain("IsForeground");
    expect(program).toContain("ParentPid");
    expect(program).toContain("SetClipboardImage");
    expect(program).toContain("\"SA\"");
    expect(program).toContain("\"DEL\"");
    expect(program).not.toContain("Get-CimInstance");
    expect(program).not.toContain("SendKeys");
    expect(program).not.toContain("powershell");
  });

  test("window focus is its own step, then paste does not focus again", async () => {
    const ops: string[] = [];
    const sender = createWinKeySender({
      spawn: () => scriptChild((op) => {
        ops.push(op);
        return "OK";
      }),
    });
    await sender.focusWindow();
    await sender.clearDraft();
    await sender.paste();
    expect(ops).toEqual(["F", "F", "SA", "F", "DEL", "V"]);
  });

  test("paste waits for ready, then accepts OK", async () => {
    const ops: string[] = [];
    const sender = createWinKeySender({
      spawn: () => scriptChild((op) => {
        ops.push(op);
        return "OK";
      }),
    });
    await sender.paste();
    expect(ops).toEqual(["V"]);
  });

  test("a titled window is chosen from the list, not the process main window", async () => {
    const ops: string[] = [];
    const sender = createWinKeySender({
      windowTitle: "chatkit-middleware",
      spawn: () => scriptChild((op) => {
        ops.push(op);
        if (op === "LIST") {
          return "OK\t7\tGrok Build Settings — finclip (Workspace)\t42\tCHANGELOG.md — chatkit-middleware (Workspace)";
        }
        return "OK";
      }),
    });
    await sender.focusWindow();
    expect(ops).toEqual(["LIST", "F\t42"]);
    expect(parseWinWindowList("OK\t7\tfinclip (Workspace)")).toEqual([{ pid: "7", title: "finclip (Workspace)" }]);
  });

  test("two titles for the same workspace do not guess a window", async () => {
    const sender = createWinKeySender({
      windowTitle: "chatkit-middleware",
      spawn: () => scriptChild(() => "OK\t7\ta — chatkit-middleware (Workspace)\t8\tb — chatkit-middleware (Workspace)"),
    });
    await expect(sender.focusWindow()).rejects.toThrow("FOCUS_LOST");
  });

  test("a focus miss stays FOCUS_LOST", async () => {
    const sender = createWinKeySender({
      spawn: () => scriptChild(() => "FOCUS"),
    });
    await expect(sender.enter()).rejects.toThrow("FOCUS_LOST");
  });

  test("no reply within the deadline is KEY_SEND_FAILED", async () => {
    let killed = false;
    const sender = createWinKeySender({
      timeoutMs: 30,
      spawn: () => ({
        stdin: { write() {}, end() {} },
        stdout: { on() {} },
        kill() { killed = true; },
      }),
    });
    await expect(sender.paste()).rejects.toThrow("KEY_SEND_FAILED");
    expect(killed).toBe(true);
  });
});
