import { describe, expect, test } from "bun:test";
import { COMPOSER_FOCUS, COMPOSER_OPEN } from "../src/commandSubmit";
import { followupKeyFailureReason, mentionMenuHits, modelSlugArgs, submitFollowupByKeys, SWITCH_TO_MODEL, SWITCH_TO_MODEL_SLUG } from "../src/commandFollowup";

describe("mentionMenuHits", () => {
  test("counts one exact file name and treats duplicates as several hits", () => {
    expect(mentionMenuHits("a.md\ninbox", "a.md")).toBe(1);
    expect(mentionMenuHits("AGENTS.md armada", "AGENTS.md")).toBe(1);
    expect(mentionMenuHits("AGENTS.md\narmada\nAGENTS.md\nfinclaw", "AGENTS.md")).toBe(2);
    expect(mentionMenuHits("", "a.md")).toBe(0);
  });
});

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

  test("a single mention hit types the file name, tabs, and does not call addfilestocomposer", async () => {
    const commands: string[] = [];
    const keys: string[] = [];
    const typed: string[] = [];
    const result = await submitFollowupByKeys({
      executeCommand: async (command) => { commands.push(command); },
      writeText: async () => {},
      writeImage: async () => {},
      readFile: () => Buffer.from("x"),
      clearDraft: async () => { keys.push("CLR"); },
      paste: async () => { keys.push("V"); },
      enter: async () => { keys.push("E"); },
      typeText: async (text) => { typed.push(text); },
      tab: async () => { keys.push("TAB"); },
      escape: async () => { keys.push("ESC"); },
      readMentionMenu: async () => (keys.includes("TAB") ? "" : "a.md\ninbox"),
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, {
      conversationId: "cid-9",
      prompt: "看文件",
      attachments: [{ kind: "file", absPath: "C:/ws/a.md", relPath: ".armada/inbox/a.md" }],
    });
    expect(result).toEqual({ ok: true });
    expect(typed).toEqual(["@a.md"]);
    expect(keys).toEqual(["CLR", "V", "TAB", "E"]);
    expect(commands).toEqual([COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_FOCUS, COMPOSER_FOCUS]);
    expect(commands).not.toContain("composer.addfilestocomposer");
    expect(commands).not.toContain("composer.createNew");
  });

  test("an ambiguous or missing mention menu does not tab or press enter", async () => {
    const keys: string[] = [];
    const commands: string[] = [];
    const result = await submitFollowupByKeys({
      executeCommand: async (command) => { commands.push(command); },
      writeText: async () => {},
      writeImage: async () => {},
      readFile: () => Buffer.from("x"),
      clearDraft: async () => { keys.push("CLR"); },
      paste: async () => { keys.push("V"); },
      enter: async () => { keys.push("E"); },
      typeText: async () => {},
      tab: async () => { keys.push("TAB"); },
      escape: async () => { keys.push("ESC"); },
      readMentionMenu: async () => "AGENTS.md\narmada\nAGENTS.md\nfinclaw",
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, {
      conversationId: "cid-9",
      prompt: "看文件",
      attachments: [{ kind: "file", absPath: "C:/ws/AGENTS.md", relPath: "AGENTS.md" }],
    });
    expect(result).toEqual({ ok: false, reason: "FILE_MENTION_FAILED" });
    expect(keys).toEqual(["CLR", "V", "ESC"]);
    expect(commands).not.toContain("composer.addfilestocomposer");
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
