import { describe, expect, test } from "bun:test";
import { COMPOSER_FOCUS, COMPOSER_OPEN } from "../src/commandSubmit";
import {
  boundComposerIsSelected,
  COMPOSER_GET_ORDERED_SELECTED_IDS,
  FOLLOWUP_COMPOSER_UNCONFIRMED,
  openAndConfirmBoundComposer,
  parseSelectedComposerIds,
  summarizeCommandResult,
} from "../src/followupComposerConfirm";

describe("Cursor 3.32.25 selected-composer contract", () => {
  test("only a string[] from getOrderedSelectedComposerIds can be parsed", () => {
    expect(parseSelectedComposerIds(["cid-1", "cid-2"])).toEqual(["cid-1", "cid-2"]);
    expect(parseSelectedComposerIds([])).toEqual([]);
    expect(parseSelectedComposerIds(undefined)).toBeNull();
    expect(parseSelectedComposerIds(null)).toBeNull();
    expect(parseSelectedComposerIds("cid-1")).toBeNull();
    expect(parseSelectedComposerIds({ id: "cid-1" })).toBeNull();
    expect(parseSelectedComposerIds(["cid-1", 2])).toBeNull();
  });

  test("the bound id must appear in the official selected-id array", () => {
    expect(boundComposerIsSelected(["cid-1"], "cid-1")).toBe(true);
    expect(boundComposerIsSelected(["other", "cid-1"], "cid-1")).toBe(true);
    expect(boundComposerIsSelected(["other"], "cid-1")).toBe(false);
    expect(boundComposerIsSelected([], "cid-1")).toBe(false);
    expect(boundComposerIsSelected(["cid-1"], "")).toBe(false);
  });

  test("openComposer returning undefined is not treated as confirmation by itself", () => {
    expect(summarizeCommandResult(undefined)).toBe("undefined");
    expect(parseSelectedComposerIds(undefined)).toBeNull();
    expect(boundComposerIsSelected(parseSelectedComposerIds(undefined) ?? [], "cid-1")).toBe(false);
  });
});

describe("openAndConfirmBoundComposer", () => {
  test("confirms when the official command lists the bound conversation", async () => {
    const commands: unknown[][] = [];
    const logs: string[] = [];
    const result = await openAndConfirmBoundComposer({
      executeCommand: async (command, ...args) => {
        commands.push([command, ...args]);
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return ["cid-1"];
      },
      log: (line) => logs.push(line),
    }, "cid-1");
    expect(result).toEqual({ ok: true, selectedIds: ["cid-1"], openResult: undefined });
    expect(commands).toEqual([
      [COMPOSER_OPEN, "cid-1"],
      [COMPOSER_FOCUS, "cid-1"],
      [COMPOSER_GET_ORDERED_SELECTED_IDS],
    ]);
    expect(logs.some((line) => line.includes("openComposer result=undefined"))).toBe(true);
    expect(logs.some((line) => line.includes("composer confirmed conversation=cid-1"))).toBe(true);
  });

  test("fails closed when the selected-id list omits the bound conversation", async () => {
    const result = await openAndConfirmBoundComposer({
      executeCommand: async (command) => {
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return ["other"];
      },
    }, "cid-1");
    expect(result).toEqual({ ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED });
  });

  test("fails closed when the official command returns a non-array", async () => {
    const result = await openAndConfirmBoundComposer({
      executeCommand: async (command) => {
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) return { id: "cid-1" };
      },
    }, "cid-1");
    expect(result).toEqual({ ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED });
  });

  test("fails closed when openComposer throws, and does not query selected ids", async () => {
    const commands: string[] = [];
    const result = await openAndConfirmBoundComposer({
      executeCommand: async (command) => {
        commands.push(command);
        if (command === COMPOSER_OPEN) throw new Error("command failed");
      },
    }, "cid-1");
    expect(result).toEqual({ ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED });
    expect(commands).toEqual([COMPOSER_OPEN]);
  });

  test("fails closed when getOrderedSelectedComposerIds throws", async () => {
    const result = await openAndConfirmBoundComposer({
      executeCommand: async (command) => {
        if (command === COMPOSER_GET_ORDERED_SELECTED_IDS) throw new Error("command not found");
      },
    }, "cid-1");
    expect(result).toEqual({ ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED });
  });
});
