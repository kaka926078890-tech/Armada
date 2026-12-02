import { describe, expect, test } from "bun:test";
import { COMPOSER_ADD_FILES, COMPOSER_FOCUS, COMPOSER_OPEN } from "../src/commandSubmit";
import { followupKeyFailureReason, modelSlugArgs, submitFollowupByKeys, SWITCH_TO_MODEL, SWITCH_TO_MODEL_SLUG } from "../src/commandFollowup";

describe("followupKeyFailureReason", () => {
  test("keeps focus, key, and cancel reasons and suffixes every other message", () => {
    expect(followupKeyFailureReason(new Error("FOCUS_LOST"))).toBe("FOCUS_LOST");
    expect(followupKeyFailureReason(new Error("KEY_SEND_FAILED"))).toBe("KEY_SEND_FAILED");
    expect(followupKeyFailureReason(new Error("CANCELLED"))).toBe("CANCELLED");
    expect(followupKeyFailureReason(new TypeError("D is not iterable"))).toBe("FOLLOWUP_FAILED:D is not iterable");
  });
});

describe("submitFollowupByKeys", () => {
  test("focuses the same conversation, pastes text, then presses enter", async () => {
    const commands: string[] = [];
    const keys: string[] = [];
    const texts: string[] = [];
    const result = await submitFollowupByKeys({
      executeCommand: async (command) => { commands.push(command); },
      writeText: async (text) => { texts.push(text); },
      writeImage: async () => { throw new Error("no image"); },
      readFile: () => Buffer.from(""),
      clearDraft: async () => { keys.push("CLR"); },
      paste: async () => { keys.push("V"); },
      enter: async () => { keys.push("E"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, { conversationId: "cid-1", prompt: "继续" });
    expect(result).toEqual({ ok: true });
    expect(commands).toEqual([COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_FOCUS]);
    expect(texts).toEqual(["继续"]);
    expect(keys).toEqual(["CLR", "V", "E"]);
  });

  test("missing fileSelections keeps the Cursor error and does not press enter", async () => {
    const keys: string[] = [];
    const commands: unknown[][] = [];
    const composer: { fileSelections?: unknown } = {};
    const result = await submitFollowupByKeys({
      executeCommand: async (command, ...args) => {
        commands.push([command, ...args]);
        if (command !== COMPOSER_ADD_FILES) return;
        const uri = args[0];
        const opts = args[1] as { useExactResource?: boolean } | undefined;
        if (!(opts?.useExactResource === true && uri && typeof uri === "object" && "fsPath" in uri)) {
          throw new TypeError("unexpected add files args");
        }
        // Cursor 1.147: fileSelections updater is `D => [...D, ...T]` with no default.
        // V8 reports that as "D is not iterable" when the array was never created.
        if (!Array.isArray(composer.fileSelections)) throw new TypeError("D is not iterable");
        composer.fileSelections = [...composer.fileSelections, { uri }];
      },
      writeText: async () => {},
      writeImage: async () => {},
      readFile: () => Buffer.from("x"),
      clearDraft: async () => { keys.push("CLR"); },
      paste: async () => { keys.push("V"); },
      enter: async () => { keys.push("E"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, {
      conversationId: "cid-9",
      prompt: "看文件",
      attachments: [{ kind: "file", absPath: "C:/ws/a.md", relPath: ".armada/inbox/a.md" }],
    });
    expect(result).toEqual({ ok: false, reason: "FOLLOWUP_FAILED:D is not iterable" });
    expect(keys).toEqual(["CLR", "V"]);
    expect(commands.map((row) => row[0])).toEqual([
      COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_FOCUS, COMPOSER_ADD_FILES,
    ]);
    expect(commands[3]?.slice(1)).toEqual([{ fsPath: "C:/ws/a.md" }, { useExactResource: true }]);
    expect(commands.map((row) => row[0])).not.toContain("composer.createNew");
  });

  test("adds a file on the same conversation and does not open a new chat", async () => {
    const commands: string[] = [];
    const result = await submitFollowupByKeys({
      executeCommand: async (command) => { commands.push(command); },
      writeText: async () => {},
      writeImage: async () => {},
      readFile: () => Buffer.from("x"),
      clearDraft: async () => {},
      paste: async () => {},
      enter: async () => {},
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, {
      conversationId: "cid-9",
      prompt: "看文件",
      attachments: [{ kind: "file", absPath: "C:/ws/a.txt", relPath: ".armada/inbox/a.txt" }],
    });
    expect(result.ok).toBe(true);
    expect(commands).toEqual([COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_FOCUS, COMPOSER_ADD_FILES, COMPOSER_FOCUS]);
    expect(commands).not.toContain("composer.createNew");
  });


  test("raises the window after focusing the composer and before paste and enter", async () => {
    const order: string[] = [];
    const result = await submitFollowupByKeys({
      focusWindow: async () => { order.push("focus"); },
      executeCommand: async (command) => { order.push(command); },
      writeText: async () => { order.push("text"); },
      writeImage: async () => { throw new Error("no image"); },
      readFile: () => Buffer.from(""),
      clearDraft: async () => { order.push("clear"); },
      paste: async () => { order.push("paste"); },
      enter: async () => { order.push("enter"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, { conversationId: "cid-1", prompt: "继续" });
    expect(result).toEqual({ ok: true });
    expect(order).toEqual([
      COMPOSER_OPEN, COMPOSER_FOCUS, "focus", "clear", COMPOSER_FOCUS, "text", "focus", "paste", "focus", "enter",
    ]);
    expect(order).not.toContain("composer.createNew");
  });

  test("does not clear or paste when the target window cannot be locked", async () => {
    const order: string[] = [];
    await expect(submitFollowupByKeys({
      focusWindow: async () => { order.push("focus"); throw new Error("FOCUS_LOST"); },
      executeCommand: async (command) => { order.push(command); },
      writeText: async () => { order.push("text"); },
      writeImage: async () => { throw new Error("no image"); },
      readFile: () => Buffer.from(""),
      clearDraft: async () => { order.push("clear"); },
      paste: async () => { order.push("paste"); },
      enter: async () => { order.push("enter"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, { conversationId: "cid-1", prompt: "继续" })).rejects.toThrow("FOCUS_LOST");
    expect(order).toEqual([COMPOSER_OPEN, COMPOSER_FOCUS, "focus"]);
  });

  test("pins the open composer to the requested model and restores the previous default", async () => {
    const commands: unknown[][] = [];
    const result = await submitFollowupByKeys({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      writeText: async () => {},
      writeImage: async () => {},
      readFile: () => Buffer.from(""),
      clearDraft: async () => {},
      paste: async () => {},
      enter: async () => {},
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, {
      conversationId: "cid-1",
      prompt: "换模型",
      model: "grok-4.6",
      modelParams: [{ id: "fast", value: "false" }],
      previousModel: "grok-4.7",
    });
    expect(result).toEqual({ ok: true });
    expect(commands.map((row) => row[0])).toEqual([
      COMPOSER_OPEN, COMPOSER_FOCUS, SWITCH_TO_MODEL_SLUG, SWITCH_TO_MODEL, COMPOSER_FOCUS,
    ]);
    expect(commands[2]?.[1]).toEqual(modelSlugArgs("grok-4.6", [{ id: "fast", value: "false" }]));
    expect(commands[3]?.slice(1)).toEqual(["grok-4.7", "composer"]);
  });
});
