import { describe, expect, test } from "bun:test";
import { submitAskByKeys } from "../src/commandAsk";

function harness() {
  const commands: { command: string; args: unknown[] }[] = [];
  const keys: string[] = [];
  const pasted: string[] = [];
  return {
    commands, keys, pasted,
    deps: {
      executeCommand: async (command: string, ...args: unknown[]) => { commands.push({ command, args }); },
      writeText: async (text: string) => { pasted.push(text); },
      paste: async () => { keys.push("V"); },
      key: async (token: string) => { keys.push(token); },
      sleep: async () => {},
    },
  };
}

describe("submitAskByKeys", () => {
  test("skip opens the composer without focusing the input, then Escape", async () => {
    const h = harness();
    const r = await submitAskByKeys(h.deps, { conversationId: "c1", action: "skip" });
    expect(r).toEqual({ ok: true });
    expect(h.commands).toEqual([{ command: "composer.openComposer", args: ["c1", { skipFocus: true }] }]);
    expect(h.keys).toEqual(["ESC"]);
  });

  test("a letter choice is pressed, then Enter submits", async () => {
    const h = harness();
    const r = await submitAskByKeys(h.deps, {
      conversationId: "c1", action: "continue",
      picks: [{ index: 0, letter: "b" }],
    });
    expect(r.ok).toBe(true);
    expect(h.keys).toEqual(["B", "ENTER"]);
  });

  test("other pastes the note before Enter", async () => {
    const h = harness();
    const r = await submitAskByKeys(h.deps, {
      conversationId: "c1", action: "freeform", freeformLetter: "C", text: "自己写的",
    });
    expect(r.ok).toBe(true);
    expect(h.pasted).toEqual(["自己写的"]);
    expect(h.keys).toEqual(["C", "V", "ENTER"]);
  });

  test("two questions move with Tab, and the note is pasted last", async () => {
    const h = harness();
    const r = await submitAskByKeys(h.deps, {
      conversationId: "c1", action: "continue",
      picks: [
        { index: 1, letter: "A", text: "补充" },
        { index: 0, letter: "B" },
      ],
    });
    expect(r.ok).toBe(true);
    expect(h.keys).toEqual(["B", "TAB", "A", "V", "ENTER"]);
  });

  test("a letter outside A to Z is rejected before any key", async () => {
    const h = harness();
    const r = await submitAskByKeys(h.deps, {
      conversationId: "c1", action: "continue", picks: [{ index: 0, letter: "1" }],
    });
    expect(r).toEqual({ ok: false, reason: "ASK_INVALID_OPTION" });
    expect(h.keys).toEqual([]);
    expect(h.commands).toEqual([]);
  });
});
