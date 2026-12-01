import { describe, expect, test } from "bun:test";
import { pressKeySource, submitAskOnPage, typeOtherSource } from "../src/askPage";

function harness(results: string[] = []) {
  const commands: { command: string; args: unknown[] }[] = [];
  const sources: string[] = [];
  let i = 0;
  return {
    commands, sources,
    deps: {
      executeCommand: async (command: string, ...args: unknown[]) => { commands.push({ command, args }); },
      evaluate: async (source: string) => {
        sources.push(source);
        return results[i++] ?? JSON.stringify({ prevented: true, ok: true });
      },
      sleep: async () => {},
    },
  };
}

describe("submitAskOnPage", () => {
  test("skip opens the composer without focusing the input, then Escape", async () => {
    const h = harness();
    const r = await submitAskOnPage(h.deps, { conversationId: "c1", action: "skip" });
    expect(r).toEqual({ ok: true });
    expect(h.commands).toEqual([{ command: "composer.openComposer", args: ["c1", { skipFocus: true }] }]);
    expect(h.sources).toEqual([pressKeySource("Escape")]);
  });

  test("a letter choice is pressed, then Enter submits", async () => {
    const h = harness();
    const r = await submitAskOnPage(h.deps, {
      conversationId: "c1", action: "continue",
      picks: [{ index: 0, letter: "b" }],
    });
    expect(r.ok).toBe(true);
    expect(h.sources).toEqual([pressKeySource("b"), pressKeySource("Enter")]);
  });

  test("other writes the note into the freeform box before Enter", async () => {
    const h = harness();
    const r = await submitAskOnPage(h.deps, {
      conversationId: "c1", action: "freeform", freeformLetter: "C", text: "自己写的",
    });
    expect(r.ok).toBe(true);
    expect(h.sources).toEqual([
      pressKeySource("c"),
      typeOtherSource("自己写的"),
      pressKeySource("Enter"),
    ]);
  });

  test("two questions move with Tab, and the note is written last", async () => {
    const h = harness();
    const r = await submitAskOnPage(h.deps, {
      conversationId: "c1", action: "continue",
      picks: [
        { index: 1, letter: "A", text: "补充" },
        { index: 0, letter: "B" },
      ],
    });
    expect(r.ok).toBe(true);
    expect(h.sources).toEqual([
      pressKeySource("b"),
      pressKeySource("Tab"),
      pressKeySource("a"),
      typeOtherSource("补充"),
      pressKeySource("Enter"),
    ]);
  });

  test("a key the card does not handle is a failed submit", async () => {
    const h = harness([JSON.stringify({ prevented: false })]);
    const r = await submitAskOnPage(h.deps, {
      conversationId: "c1", action: "continue", picks: [{ index: 0, letter: "A" }],
    });
    expect(r).toEqual({ ok: false, reason: "ASK_SUBMIT_FAILED" });
  });

  test("a missing other box is reported", async () => {
    const h = harness([
      JSON.stringify({ prevented: true }),
      JSON.stringify({ ok: false, reason: "ASK_WIDGET_NOT_FOUND" }),
    ]);
    const r = await submitAskOnPage(h.deps, {
      conversationId: "c1", action: "freeform", freeformLetter: "C", text: "x",
    });
    expect(r).toEqual({ ok: false, reason: "ASK_WIDGET_NOT_FOUND" });
  });
});
