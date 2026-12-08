import { describe, expect, test } from "bun:test";
import { COMPOSER_ADD_FILES, COMPOSER_FOCUS, COMPOSER_OPEN } from "../src/commandSubmit";
import { modelSlugArgs, submitFollowupByKeys, SWITCH_TO_MODEL, SWITCH_TO_MODEL_SLUG } from "../src/commandFollowup";
import { COMPOSER_GET_ORDERED_SELECTED_IDS, FOLLOWUP_COMPOSER_UNCONFIRMED } from "../src/followupComposerConfirm";

function recordingExecute(commands: string[], selected: unknown = ["cid-1"]) {
  return async (command: string, ..._args: unknown[]) => {
    commands.push(command);
    if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return selected;
  };
}

describe("submitFollowupByKeys", () => {
  test("raises the window before opening the composer, then pastes and enters", async () => {
    const commands: string[] = [];
    const keys: string[] = [];
    const texts: string[] = [];
    const order: string[] = [];
    const result = await submitFollowupByKeys({
      focusWindow: async () => { order.push("focus"); },
      executeCommand: async (command) => {
        commands.push(command);
        order.push(command);
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return ["cid-1"];
      },
      writeText: async (text) => { texts.push(text); },
      writeImage: async () => { throw new Error("no image"); },
      readFile: () => Buffer.from(""),
      clearDraft: async () => { keys.push("CLR"); order.push("clear"); },
      paste: async () => { keys.push("V"); order.push("paste"); },
      enter: async () => { keys.push("E"); order.push("enter"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, { conversationId: "cid-1", prompt: "继续" });
    expect(result).toEqual({ ok: true });
    expect(commands).toEqual([COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_GET_ORDERED_SELECTED_IDS, COMPOSER_FOCUS]);
    expect(texts).toEqual(["继续"]);
    expect(keys).toEqual(["CLR", "V", "E"]);
    expect(order[0]).toBe("focus");
    expect(order.indexOf("focus")).toBeLessThan(order.indexOf(COMPOSER_OPEN));
    expect(order.indexOf(COMPOSER_GET_ORDERED_SELECTED_IDS)).toBeLessThan(order.indexOf("clear"));
    expect(order).not.toContain("composer.createNew");
  });

  test("adds a file on the same conversation and does not open a new chat", async () => {
    const commands: string[] = [];
    const result = await submitFollowupByKeys({
      executeCommand: recordingExecute(commands, ["cid-9"]),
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
    expect(commands).toEqual([
      COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_GET_ORDERED_SELECTED_IDS, COMPOSER_FOCUS, COMPOSER_ADD_FILES, COMPOSER_FOCUS,
    ]);
    expect(commands).not.toContain("composer.createNew");
  });

  test("2026-12-08 Mac: first file followup pastes @mention when Cursor fileSelections spread throws", async () => {
    // Cursor addfilestocomposer does [...M,...T] with no M=[] default (folderSelections has it).
    // Live desk followup of 随缘小店.txt: key send failed: M is not iterable → FOLLOWUP_FAILED.
    const commands: string[] = [];
    const texts: string[] = [];
    const keys: string[] = [];
    const logs: string[] = [];
    const result = await submitFollowupByKeys({
      executeCommand: async (command) => {
        commands.push(command);
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return ["c6c1105e-bec9-4508-ae0e-4e50aed9ac94"];
        if (command === COMPOSER_ADD_FILES) throw new TypeError("M is not iterable");
      },
      writeText: async (text) => { texts.push(text); },
      writeImage: async () => {},
      readFile: () => Buffer.from("x"),
      clearDraft: async () => { keys.push("CLR"); },
      paste: async () => { keys.push("V"); },
      enter: async () => { keys.push("E"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      log: (m) => logs.push(m),
    }, {
      conversationId: "c6c1105e-bec9-4508-ae0e-4e50aed9ac94",
      prompt: "测试任务：简单总结一下文件内容，不超过五十个字",
      attachments: [{
        kind: "file",
        absPath: "/Users/apple/Desktop/desk/.armada/inbox/r-1c8dc052/随缘小店.txt",
        relPath: ".armada/inbox/r-1c8dc052/随缘小店.txt",
      }],
    });
    expect(result).toEqual({ ok: true });
    expect(commands).toContain(COMPOSER_ADD_FILES);
    expect(texts).toEqual([
      "测试任务：简单总结一下文件内容，不超过五十个字",
      "@.armada/inbox/r-1c8dc052/随缘小店.txt",
    ]);
    expect(keys).toEqual(["CLR", "V", "V", "E"]);
    expect(logs.some((m) => /fileSelections|not iterable|mention/i.test(m))).toBe(true);
  });

  test("does not open the composer or send keys when the target window cannot be locked", async () => {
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
    expect(order).toEqual(["focus"]);
  });

  test("does not send keys when the bound composer is not confirmed selected", async () => {
    const order: string[] = [];
    const result = await submitFollowupByKeys({
      focusWindow: async () => { order.push("focus"); },
      executeCommand: async (command) => {
        order.push(command);
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return [];
      },
      writeText: async () => { order.push("text"); },
      writeImage: async () => { throw new Error("no image"); },
      readFile: () => Buffer.from(""),
      clearDraft: async () => { order.push("clear"); },
      paste: async () => { order.push("paste"); },
      enter: async () => { order.push("enter"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, { conversationId: "cid-1", prompt: "继续" });
    expect(result).toEqual({ ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED });
    expect(order).toEqual(["focus", COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_GET_ORDERED_SELECTED_IDS]);
  });

  test("does not treat a bare openComposer success as confirmation", async () => {
    const result = await submitFollowupByKeys({
      executeCommand: async (command) => {
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return undefined;
      },
      writeText: async () => {},
      writeImage: async () => {},
      readFile: () => Buffer.from(""),
      clearDraft: async () => { throw new Error("must not clear"); },
      paste: async () => { throw new Error("must not paste"); },
      enter: async () => { throw new Error("must not enter"); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
    }, { conversationId: "cid-1", prompt: "继续" });
    expect(result).toEqual({ ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED });
  });

  test("pins the open composer to the requested model and restores the previous default", async () => {
    const commands: unknown[][] = [];
    const result = await submitFollowupByKeys({
      executeCommand: async (command, ...args) => {
        commands.push([command, ...args]);
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return ["cid-1"];
      },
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
      COMPOSER_OPEN, COMPOSER_FOCUS, COMPOSER_GET_ORDERED_SELECTED_IDS, SWITCH_TO_MODEL_SLUG, SWITCH_TO_MODEL, COMPOSER_FOCUS,
    ]);
    expect(commands[3]?.[1]).toEqual(modelSlugArgs("grok-4.6", [{ id: "fast", value: "false" }]));
    expect(commands[4]?.slice(1)).toEqual(["grok-4.7", "composer"]);
  });
});
