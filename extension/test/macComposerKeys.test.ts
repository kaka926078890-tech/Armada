import { describe, expect, test } from "bun:test";
import { createMacKeySender, macKeyScript } from "../src/macComposerKeys";

function harness(front: string[]) {
  const calls: string[][] = [];
  let i = 0;
  const sender = createMacKeySender({
    exec: (args) => {
      calls.push(args);
      const script = args[1] ?? "";
      if (script.includes("frontmost")) return front[i++] ?? "Cursor";
      if (script.includes("activate") && front[i] === undefined) throw new Error("osa failed");
      return "";
    },
  });
  return { calls, sender };
}

describe("mac composer keys", () => {
  test("paste is command-v when Cursor is already frontmost", async () => {
    const { calls, sender } = harness(["Cursor"]);
    await sender.paste();
    expect(calls.map((c) => c[1])).toEqual([
      expect.stringContaining("frontmost"),
      macKeyScript("V"),
    ]);
  });

  test("enter is the return key code", async () => {
    const { calls, sender } = harness(["Cursor"]);
    await sender.enter();
    expect(calls.at(-1)?.[1]).toBe(macKeyScript("ENTER"));
  });

  test("a letter, escape, and shift-tab use the ask card keys", async () => {
    const { calls, sender } = harness(["Cursor", "Cursor", "Cursor"]);
    await sender.key("B");
    await sender.key("ESC");
    await sender.key("STAB");
    expect(calls.filter((c) => !c[1]?.includes("frontmost")).map((c) => c[1])).toEqual([
      macKeyScript("B"),
      macKeyScript("ESC"),
      macKeyScript("STAB"),
    ]);
  });

  test("activates Cursor when another app is frontmost", async () => {
    const { calls, sender } = harness(["Safari", "Cursor"]);
    await sender.paste();
    expect(calls.map((c) => c[1])).toEqual([
      expect.stringContaining("frontmost"),
      expect.stringContaining("activate"),
      expect.stringContaining("frontmost"),
      macKeyScript("V"),
    ]);
  });

  test("stays failed when Cursor does not come forward", async () => {
    const { sender } = harness(["Safari", "Safari"]);
    await expect(sender.enter()).rejects.toThrow("FOCUS_LOST");
  });

  test("an osascript failure is a key send failure", async () => {
    const sender = createMacKeySender({
      exec: (args) => {
        if ((args[1] ?? "").includes("frontmost")) return "Cursor";
        throw new Error("not permitted");
      },
    });
    await expect(sender.paste()).rejects.toThrow("KEY_SEND_FAILED");
  });
});
