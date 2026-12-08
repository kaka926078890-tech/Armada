import { describe, expect, test } from "bun:test";
import { COMPOSER_ADD_FILES, COMPOSER_CREATE_NEW, COMPOSER_FOCUS, COMPOSER_OPEN } from "../src/commandSubmit";
import { modelSlugArgs, submitFollowupInProcess, SWITCH_TO_MODEL, SWITCH_TO_MODEL_SLUG } from "../src/commandFollowup";

describe("submitFollowupInProcess", () => {
  test("opens the bound conversation and submits without keys or a new chat", async () => {
    const commands: unknown[][] = [];
    const submits: unknown[] = [];
    const keys: string[] = [];
    const result = await submitFollowupInProcess({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      submitOpenedComposer: async (input) => { submits.push(input); return { ok: true }; },
    }, { conversationId: "cid-1", prompt: "你好？" });
    expect(result).toEqual({ ok: true });
    expect(commands).toEqual([
      [COMPOSER_OPEN, "cid-1", { skipFocus: true }],
    ]);
    expect(submits).toEqual([{ conversationId: "cid-1", prompt: "你好？" }]);
    expect(keys).toEqual([]);
    expect(commands.map((row) => row[0])).not.toContain(COMPOSER_CREATE_NEW);
  });

  test("adds files on the bound conversation and still does not create a new chat", async () => {
    const commands: unknown[][] = [];
    const submits: unknown[] = [];
    const file = { kind: "file" as const, absPath: "/ws/.armada/inbox/a.txt", relPath: ".armada/inbox/a.txt" };
    const result = await submitFollowupInProcess({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      submitOpenedComposer: async (input) => { submits.push(input); return { ok: true }; },
    }, { conversationId: "cid-9", prompt: "看文件", attachments: [file] });
    expect(result.ok).toBe(true);
    expect(commands).toEqual([
      [COMPOSER_OPEN, "cid-9", { skipFocus: true }],
      [COMPOSER_ADD_FILES, { fsPath: file.absPath }, { useExactResource: true }],
    ]);
    expect(submits).toEqual([{ conversationId: "cid-9", prompt: "看文件", attachments: [file] }]);
    expect(commands.map((row) => row[0])).not.toContain(COMPOSER_CREATE_NEW);
    expect(commands.map((row) => row[0])).not.toContain(COMPOSER_FOCUS);
  });

  test("2026-12-08 Mac: first file followup keeps going when addfilestocomposer throws M is not iterable", async () => {
    const commands: unknown[][] = [];
    const submits: unknown[] = [];
    const file = {
      kind: "file" as const,
      absPath: "/ws/.armada/inbox/r-1c8dc052/随缘小店.txt",
      relPath: ".armada/inbox/r-1c8dc052/随缘小店.txt",
    };
    const result = await submitFollowupInProcess({
      executeCommand: async (command, ...args) => {
        commands.push([command, ...args]);
        if (command === COMPOSER_ADD_FILES) throw new TypeError("M is not iterable");
      },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      submitOpenedComposer: async (input) => { submits.push(input); return { ok: true }; },
    }, { conversationId: "cid-9", prompt: "看文件", attachments: [file] });
    expect(result).toEqual({ ok: true });
    expect(submits).toEqual([{
      conversationId: "cid-9",
      prompt: "看文件\n@.armada/inbox/r-1c8dc052/随缘小店.txt",
      attachments: [file],
    }]);
  });

  test("pins the model on the open composer before submitting", async () => {
    const commands: unknown[][] = [];
    const result = await submitFollowupInProcess({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      submitOpenedComposer: async () => ({ ok: true }),
    }, {
      conversationId: "cid-1",
      prompt: "换模型",
      model: "grok-4.6",
      modelParams: [{ id: "fast", value: "false" }],
      previousModel: "grok-4.7",
    });
    expect(result).toEqual({ ok: true });
    expect(commands.map((row) => row[0])).toEqual([
      COMPOSER_OPEN, SWITCH_TO_MODEL_SLUG, SWITCH_TO_MODEL,
    ]);
    expect(commands[1]?.[1]).toEqual(modelSlugArgs("grok-4.6", [{ id: "fast", value: "false" }]));
    expect(commands[2]?.slice(1)).toEqual(["grok-4.7", "composer"]);
  });

  test("does not submit keys or a new chat when the in-process submit fails", async () => {
    const commands: unknown[][] = [];
    const result = await submitFollowupInProcess({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      submitOpenedComposer: async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }),
    }, { conversationId: "cid-1", prompt: "你好？" });
    expect(result).toEqual({ ok: false, reason: "WORKBENCH_UNAVAILABLE" });
    expect(commands.map((row) => row[0])).toEqual([COMPOSER_OPEN]);
    expect(commands.map((row) => row[0])).not.toContain(COMPOSER_CREATE_NEW);
  });

  test("rejects an empty prompt with no attachments before opening a composer", async () => {
    const commands: unknown[][] = [];
    const result = await submitFollowupInProcess({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      submitOpenedComposer: async () => ({ ok: true }),
    }, { conversationId: "cid-1", prompt: "  " });
    expect(result).toEqual({ ok: false, reason: "EMPTY_PROMPT" });
    expect(commands).toEqual([]);
  });

  test("aborts before opening the composer when cancelled", async () => {
    const commands: unknown[][] = [];
    const result = await submitFollowupInProcess({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      sleep: async () => {},
      uriFile: (path) => ({ fsPath: path }),
      submitOpenedComposer: async () => ({ ok: true }),
    }, { conversationId: "cid-1", prompt: "你好？", shouldAbort: () => true });
    expect(result).toEqual({ ok: false, reason: "CANCELLED" });
    expect(commands).toEqual([]);
  });
});
