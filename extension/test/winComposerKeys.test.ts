import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { createWinKeySender, mentionTypeText, type WinKeyChild } from "../src/winComposerKeys";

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
    expect(program).toContain("GetAncestor");
    expect(program).toContain("SwitchToThisWindow");
    expect(program).toContain("keybd_event");
    expect(program).toContain("IsForeground");
    expect(program).not.toContain("Thread.Sleep(80)");
    const wait = program.indexOf("Thread.Sleep(100)");
    const altUp = program.lastIndexOf("MenuKey(true)");
    const detach = program.indexOf("AttachThreadInput(me, fgThread, false)");
    expect(wait).toBeGreaterThan(0);
    expect(altUp).toBeGreaterThan(wait);
    expect(detach).toBeGreaterThan(altUp);
    expect(program).toContain("ParentPid");
    expect(program).toContain("SetClipboardImage");
    expect(program).toContain("\"SA\"");
    expect(program).toContain("\"DEL\"");
    expect(program).toContain("TypeMention");
    expect(program).toContain("TEXT\\t");
    expect(program).toContain("KeyEventUnicode");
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

  test("a mention query is one TEXT line and does not press enter", async () => {
    const ops: string[] = [];
    const sender = createWinKeySender({
      spawn: () => scriptChild((op) => {
        ops.push(op);
        return "OK";
      }),
    });
    await sender.typeText("@finsafe-directory-access-list.md");
    expect(ops).toEqual(["TEXT\t@finsafe-directory-access-list.md"]);
    const chinese = "0f3eacff-r-8db9f06f-8902-4cf9-87d9-70d0b8b85fb0-鹏程万里.txt";
    expect(mentionTypeText(chinese)).toBe(`@${chinese}`);
    await expect(sender.typeText("@a\nb")).rejects.toThrow("FILE_MENTION_FAILED");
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
