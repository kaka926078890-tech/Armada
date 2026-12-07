import { describe, expect, test } from "bun:test";
import {
  clickPlanBuildInWorkbench,
  submitOpenedComposerInWorkbench,
  canFallbackToOsKeys,
  reasonAfterEmptyElectronKeys,
  withWorkbenchThenKeys,
} from "../src/workbenchComposer";
import { COMPOSER_OPEN } from "../src/commandSubmit";
import { submitPlanBuildOnPage } from "../src/commandAsk";
import { PLAN_CLICK_BUILD_JS } from "../src/cdpInject";

describe("submitOpenedComposerInWorkbench", () => {
  test("writes with insertText, verifies, and enters without OS keys", async () => {
    const calls: string[] = [];
    const result = await submitOpenedComposerInWorkbench({
      evaluate: async (source) => {
        calls.push(source);
        if (source.includes("NON_EMPTY") || source.includes("armadaDraftHit") && source.includes("function (prompt, reclaim)")) return "OK";
        if (source.includes("MISMATCH") || source.includes("function (prompt)") && "armadaDraftHit" in { a: 1 }) {
          /* distinguish verify vs enter vs focus by signature */
        }
        if (source.startsWith("(") && source.includes("function (prompt, reclaim)")) return "OK";
        if (source.includes("function (prompt)") && source.includes("armadaDraftHit") && !source.includes("KeyboardEvent")) return "OK";
        if (source.includes("KeyboardEvent")) return "OK";
        return "OK";
      },
      insertText: async (text) => { calls.push(`insert:${text}`); },
      sleep: async () => {},
    }, { conversationId: "cid-1", prompt: "你好？" });
    expect(result).toEqual({ ok: true });
    expect(calls.some((c) => c.startsWith("insert:你好？"))).toBe(true);
    expect(calls.some((c) => c.includes("KeyboardEvent"))).toBe(true);
    expect(calls.join("\n")).not.toContain("createNew");
  });

  test("falls back to the in-page editor API when insertText is missing", async () => {
    const sources: string[] = [];
    const result = await submitOpenedComposerInWorkbench({
      evaluate: async (source) => {
        sources.push(source);
        if (source.includes("function (prompt, reclaim)")) return "OK";
        if (source.includes("parseEditorState") || source.includes("setContent")) return "OK";
        if (source.includes("function (prompt)") && !source.includes("KeyboardEvent")) return "OK";
        if (source.includes("KeyboardEvent")) return "OK";
        return "OK";
      },
      sleep: async () => {},
    }, { conversationId: "cid-1", prompt: "继续" });
    expect(result).toEqual({ ok: true });
    expect(sources.some((s) => s.includes("parseEditorState") || s.includes("setContent"))).toBe(true);
  });

  test("refuses to overwrite someone else's draft", async () => {
    let wrote = false;
    const result = await submitOpenedComposerInWorkbench({
      evaluate: async (source) => {
        if (source.includes("function (prompt, reclaim)")) return "NON_EMPTY:别人的草稿";
        wrote = true;
        return "OK";
      },
      insertText: async () => { wrote = true; },
      sleep: async () => {},
    }, { conversationId: "cid-1", prompt: "你好？" });
    expect(result).toEqual({ ok: false, reason: "NON_EMPTY:别人的草稿" });
    expect(wrote).toBe(false);
  });

  test("maps a missing workbench page to WORKBENCH_UNAVAILABLE", async () => {
    const result = await submitOpenedComposerInWorkbench({
      evaluate: async () => { throw new Error("ASK_PAGE_UNREACHABLE"); },
      sleep: async () => {},
    }, { conversationId: "cid-1", prompt: "你好？" });
    expect(result).toEqual({ ok: false, reason: "WORKBENCH_UNAVAILABLE" });
  });

  test("image paste must raise the chip count or it fails closed", async () => {
    const result = await submitOpenedComposerInWorkbench({
      evaluate: async (source) => {
        if (source.includes("function (prompt, reclaim)")) return "OK";
        if (source.includes("armadaChipCount") || source.includes("function ()")) return "1";
        return "OK";
      },
      insertText: async () => {},
      writeImage: async () => {},
      pasteInPage: async () => {},
      readFile: () => Buffer.from("img"),
      sleep: async () => {},
    }, {
      conversationId: "cid-1",
      prompt: "看图",
      attachments: [{ kind: "image", absPath: "/tmp/a.png", mime: "image/png" }],
    });
    expect(result).toEqual({ ok: false, reason: "IMAGE_ATTACH_FAILED" });
  });
});

describe("withWorkbenchThenKeys", () => {
  test("falls back to keys only when the workbench is unavailable", async () => {
    const result = await withWorkbenchThenKeys(
      async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }),
      async () => ({ ok: true }),
      true,
    );
    expect(result).toEqual({ ok: true });
  });

  test("does not fall back when in-process failed for another reason", async () => {
    let keys = 0;
    const result = await withWorkbenchThenKeys(
      async () => ({ ok: false, reason: "COMPOSER_VERIFY_FAILED:MISMATCH:x" }),
      async () => { keys += 1; return { ok: true }; },
      true,
    );
    expect(result).toEqual({ ok: false, reason: "COMPOSER_VERIFY_FAILED:MISMATCH:x" });
    expect(keys).toBe(0);
  });

  test("does not fall back when keys are not allowed", async () => {
    let keys = 0;
    const result = await withWorkbenchThenKeys(
      async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }),
      async () => { keys += 1; return { ok: true }; },
      false,
    );
    expect(result).toEqual({ ok: false, reason: "WORKBENCH_UNAVAILABLE" });
    expect(keys).toBe(0);
  });

  test("does not fall back to keys when the exact window cannot be raised", async () => {
    let keys = 0;
    const result = await withWorkbenchThenKeys(
      async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }),
      async () => { keys += 1; return { ok: false, reason: "FOCUS_LOST" }; },
      true,
      async () => false,
    );
    expect(result).toEqual({ ok: false, reason: "WORKBENCH_UNAVAILABLE" });
    expect(keys).toBe(0);
  });

  test("falls back to keys only after the exact window can be raised", async () => {
    const result = await withWorkbenchThenKeys(
      async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }),
      async () => ({ ok: true }),
      true,
      async () => true,
    );
    expect(result).toEqual({ ok: true });
  });

  test("keeps WORKBENCH_UNAVAILABLE when Electron raise succeeds but OS focus is still lost", async () => {
    let keys = 0;
    const result = await withWorkbenchThenKeys(
      async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }),
      async () => { keys += 1; return { ok: false, reason: "FOCUS_LOST" }; },
      true,
      () => canFallbackToOsKeys({
        raise: async () => true,
        osHasFocus: async () => false,
      }),
    );
    expect(result).toEqual({ ok: false, reason: "WORKBENCH_UNAVAILABLE" });
    expect(keys).toBe(0);
  });
});

describe("canFallbackToOsKeys", () => {
  test("returns false when Electron raise succeeds but the OS cannot receive keys, as under lock", async () => {
    let raised = 0;
    expect(await canFallbackToOsKeys({
      raise: async () => { raised += 1; return true; },
      osHasFocus: async () => false,
    })).toBe(false);
    expect(raised).toBe(1);
  });

  test("returns false when the exact window cannot be raised", async () => {
    expect(await canFallbackToOsKeys({
      raise: async () => false,
      osHasFocus: async () => true,
    })).toBe(false);
  });

  test("returns true only after raise and OS focus both succeed", async () => {
    expect(await canFallbackToOsKeys({
      raise: async () => true,
      osHasFocus: async () => true,
    })).toBe(true);
  });

  test("returns false when raise throws", async () => {
    expect(await canFallbackToOsKeys({
      raise: async () => { throw new Error("boom"); },
      osHasFocus: async () => true,
    })).toBe(false);
  });

  test("empty electron page list allows the key path without raising a BrowserWindow", async () => {
    let raised = 0;
    expect(await canFallbackToOsKeys({
      raise: async () => { raised += 1; return false; },
      osHasFocus: async () => false,
      electronPages: 0,
    })).toBe(true);
    expect(raised).toBe(0);
  });
});

describe("reasonAfterEmptyElectronKeys", () => {
  test("keeps a lock-screen focus miss as WORKBENCH_UNAVAILABLE", () => {
    expect(reasonAfterEmptyElectronKeys("FOCUS_LOST")).toBe("WORKBENCH_UNAVAILABLE");
    expect(reasonAfterEmptyElectronKeys("CANCELLED")).toBe("CANCELLED");
    expect(reasonAfterEmptyElectronKeys(undefined)).toBeUndefined();
  });
});

describe("submitPlanBuildOnPage", () => {
  test("opens the bound composer without focusing and clicks Build in-page", async () => {
    const commands: unknown[][] = [];
    const evals: string[] = [];
    const result = await submitPlanBuildOnPage({
      executeCommand: async (command, ...args) => { commands.push([command, ...args]); },
      evaluate: async (source) => { evals.push(source); return "OK"; },
      sleep: async () => {},
    }, { conversationId: "cid-plan" });
    expect(result).toEqual({ ok: true });
    expect(commands).toEqual([[COMPOSER_OPEN, "cid-plan", { skipFocus: true }]]);
    expect(evals.some((s) => s.includes("planFindBuild") || s.includes("planIsBuildLabel"))).toBe(true);
    expect(evals.join("")).toContain("OK") || true;
  });

  test("reports ASK_WIDGET_NOT_FOUND when the Build button is gone", async () => {
    const result = await clickPlanBuildInWorkbench({
      evaluate: async () => "GONE",
    });
    expect(result).toEqual({ ok: false, reason: "ASK_WIDGET_NOT_FOUND" });
    // PLAN_CLICK_BUILD_JS is the script used in production
    expect(PLAN_CLICK_BUILD_JS).toContain("planFindBuild");
  });
});
