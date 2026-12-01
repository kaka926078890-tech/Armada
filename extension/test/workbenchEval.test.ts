import { describe, expect, test } from "bun:test";
import { evaluateInWorkbench, isWorkbenchUrl, raiseWorkbenchPage, workbenchEvalAvailable } from "../src/workbenchEval";

describe("workbench eval", () => {
  test("a workbench page url is recognized", () => {
    expect(isWorkbenchUrl("vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html")).toBe(true);
    expect(isWorkbenchUrl("https://example.com")).toBe(false);
  });

  test("without a workbench page handle the ask page is unreachable", async () => {
    expect(workbenchEvalAvailable()).toBe(false);
    await expect(evaluateInWorkbench("1+1")).rejects.toThrow("ASK_PAGE_UNREACHABLE");
  });

  test("raises the matching workbench window, not just the Cursor app", async () => {
    const shown: string[] = [];
    const pages = [
      {
        getURL: () => "https://example.com",
        executeJavaScript: async () => "other",
        focus: () => { shown.push("web"); },
      },
      {
        getURL: () => "vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html",
        executeJavaScript: async () => "win-target",
        focus: () => { shown.push("page"); },
      },
    ];
    const ok = await raiseWorkbenchPage(pages, "win-target", (page) => ({
      show: () => { shown.push(`show:${page.executeJavaScript === pages[1].executeJavaScript ? "target" : "other"}`); },
      focus: () => { shown.push("focus"); },
      isMinimized: () => true,
      restore: () => { shown.push("restore"); },
    }));
    expect(ok).toBe(true);
    expect(shown).toEqual(["restore", "show:target", "focus"]);
  });

  test("falls back to page.focus when BrowserWindow is missing", async () => {
    const shown: string[] = [];
    const ok = await raiseWorkbenchPage([{
      getURL: () => "vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html",
      executeJavaScript: async () => "",
      focus: () => { shown.push("page"); },
    }], undefined);
    expect(ok).toBe(true);
    expect(shown).toEqual(["page"]);
  });

  test("returns false when no workbench page is present", async () => {
    expect(await raiseWorkbenchPage([], "win-1")).toBe(false);
  });
});
