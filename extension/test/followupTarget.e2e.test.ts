import { describe, expect, test } from "bun:test";
import { followupTurnStarted } from "../src/followupStart";
import { createMacKeySender, CURSOR_BUNDLE_ID, macFrontFocusedWindowScript, macKeyScript, macListCursorWindowsScript, pickCursorWindowName } from "../src/macComposerKeys";
import { pickWorkbenchPage } from "../src/workbenchEval";

/**
 * 2026-12-02 07:48 Asia/Shanghai，finclip 续聊 r-08a344dc：
 * 扩展 0.4.82 已在 window1。按键路径回报成功，但 transcript 仍停在 23:13 的「你好」，
 * 没有 beforeSubmitPrompt，20 秒后 FOLLOWUP_NOT_STARTED。
 * 同时开着刚 Reload 的 chatkit-middleware window2。
 */
const FINCLIP_TITLE = "README.md - finclip - Cursor";
const CHATKIT_TITLE = "index.ts - chatkit-middleware - Cursor";
const WORKBENCH = "vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html";

describe("07:48 finclip FOLLOWUP_NOT_STARTED regression", () => {
  test("same-text 你好 is not started unless the transcript grows or a fresh hook arrives", () => {
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 393,
      originSize: 393,
      want: "你好",
    })).toBe(false);
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 500,
      originSize: 393,
      want: "你好",
    })).toBe(true);
  });

  test("vscodeWindowId must not be treated as sessionId when two windows are open", async () => {
    const pages = [
      {
        getURL: () => WORKBENCH,
        executeJavaScript: async (source: string) => {
          if (source.includes("data-armada-window-id")) return "";
          if (source.includes("document.title")) return CHATKIT_TITLE;
          if (source.includes("vscodeWindowId")) return "f16a687b-14ca-443c-9c73-bd80effaa7be1796168004877";
          return "";
        },
      },
      {
        getURL: () => WORKBENCH,
        executeJavaScript: async (source: string) => {
          if (source.includes("data-armada-window-id")) return "";
          if (source.includes("document.title")) return FINCLIP_TITLE;
          if (source.includes("vscodeWindowId")) return "2";
          return "";
        },
      },
    ];
    const byId = await pickWorkbenchPage(pages, { windowId: "f16a687b-14ca-443c-9c73-bd80effaa7be1796168004877" });
    expect(byId).toBeNull();
    const picked = await pickWorkbenchPage(pages, {
      windowId: "f16a687b-14ca-443c-9c73-bd80effaa7be1796168004877",
      workspaceFolder: "finclip",
    });
    expect(picked).toBe(pages[1]);
  });

  test("keys are not sent to the other window when finclip cannot be raised", async () => {
    expect(pickCursorWindowName([CHATKIT_TITLE], "finclip")).toBeNull();
    const calls: string[][] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "finclip",
      raise: async () => false,
      exec: (args) => {
        calls.push(args);
        const script = args[1] ?? "";
        if (script.includes("AXFocusedWindow")) return `Cursor\n${CHATKIT_TITLE}`;
        if (script.includes("unix id of p")) return `1\t${CHATKIT_TITLE}\n`;
        if (script.includes("CURSOR_PROCESS_NOT_FOUND")) return "Cursor";
        throw new Error("should not raise or type");
      },
    });
    await expect(sender.paste()).rejects.toThrow("FOCUS_LOST");
    expect(calls.some((c) => c[1] === macKeyScript("V") || c[1] === macKeyScript("ENTER"))).toBe(false);
  });
});

describe("08:22 finclip FOCUS_LOST regression", () => {
  test("opening the workspace file focuses finclip before any key", async () => {
    const titles = [
      "index.ts - chatkit-middleware - Cursor",
      "README.md - finclip.code-workspace - Cursor",
    ];
    const calls: string[][] = [];
    let focused = titles[0]!;
    let opened = 0;
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "finclip",
      raise: async () => false,
      openWorkspace: async () => {
        opened += 1;
        focused = titles[1]!;
        return true;
      },
      exec: (args) => {
        calls.push(args);
        const script = args[1] ?? "";
        if (script.includes("AXFocusedWindow")) return `Grok Build\n${focused}\n${CURSOR_BUNDLE_ID}`;
        if (script.includes("unix id of p") || script.includes("AXRaise")) throw new Error("title search");
        if (script === macKeyScript("V")) return "";
        throw new Error(`unexpected script: ${script}`);
      },
    });
    await sender.paste();
    expect(opened).toBe(1);
    const scripts = calls.map((c) => c[1]);
    expect(scripts[0]).toBe(macFrontFocusedWindowScript());
    expect(scripts).not.toContain(macListCursorWindowsScript());
    expect(scripts.some((s) => s.includes("AXRaise"))).toBe(false);
    expect(scripts.at(-1)).toBe(macKeyScript("V"));
  });
});
