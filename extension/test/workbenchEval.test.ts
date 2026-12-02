import { describe, expect, test } from "bun:test";
import { evaluateInWorkbench, isWorkbenchUrl, pickWorkbenchPage, raiseWorkbenchPage, workbenchEvalAvailable } from "../src/workbenchEval";

const WORKBENCH = "vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html";

function page(opts: {
  title?: string;
  stamp?: string;
  vscodeWindowId?: string;
  url?: string;
  onFocus?: () => void;
}) {
  return {
    getURL: () => opts.url ?? WORKBENCH,
    executeJavaScript: async (source: string) => {
      if (source.includes("data-armada-window-id")) return opts.stamp ?? "";
      if (source.includes("document.title")) return opts.title ?? "";
      if (source.includes("vscodeWindowId")) return opts.vscodeWindowId ?? "";
      return "";
    },
    focus: () => { opts.onFocus?.(); },
  };
}

describe("workbench eval", () => {
  test("a workbench page url is recognized", () => {
    expect(isWorkbenchUrl(WORKBENCH)).toBe(true);
    expect(isWorkbenchUrl("https://example.com")).toBe(false);
  });

  test("without a workbench page handle the ask page is unreachable", async () => {
    expect(workbenchEvalAvailable()).toBe(false);
    await expect(evaluateInWorkbench("1+1")).rejects.toThrow("ASK_PAGE_UNREACHABLE");
  });

  test("raises the matching workbench window by stamp, not vscodeWindowId", async () => {
    const shown: string[] = [];
    const pages = [
      page({ url: "https://example.com", vscodeWindowId: "2", stamp: "other", title: "other - Cursor" }),
      page({
        vscodeWindowId: "1",
        stamp: "sess-finclip",
        title: "README.md - finclip - Cursor",
        onFocus: () => { shown.push("page"); },
      }),
    ];
    const ok = await raiseWorkbenchPage(pages, { windowId: "sess-finclip", workspaceFolder: "finclip" }, (candidate) => ({
      show: () => { shown.push(`show:${candidate === pages[1] ? "target" : "other"}`); },
      focus: () => { shown.push("focus"); },
      isMinimized: () => true,
      restore: () => { shown.push("restore"); },
      getTitle: () => "README.md - finclip - Cursor",
    }));
    expect(ok).toBe(true);
    expect(shown).toEqual(["restore", "show:target", "focus"]);
  });

  test("does not treat vscodeWindowId as sessionId when two Cursor windows are open", async () => {
    const pages = [
      page({ vscodeWindowId: "sess-finclip", title: "index.ts - chatkit-middleware - Cursor" }),
      page({ vscodeWindowId: "2", title: "README.md - finclip - Cursor" }),
    ];
    // 07:48 failure: sessionId is a UUID, vscodeWindowId is a number. Matching them picks nobody, then keys hit the other window.
    const pickedById = await pickWorkbenchPage(pages, { windowId: "sess-finclip" });
    expect(pickedById).toBeNull();
    const picked = await pickWorkbenchPage(pages, { windowId: "sess-finclip", workspaceFolder: "finclip" }, (candidate) => ({
      show() {},
      focus() {},
      getTitle: () => candidate === pages[1] ? "README.md - finclip - Cursor" : "index.ts - chatkit-middleware - Cursor",
    }));
    expect(picked).toBe(pages[1]);
  });

  test("title match does not use contains, so finclip is not confused with finclip-genui", async () => {
    const pages = [
      page({ title: "src - finclip-genui - Cursor" }),
      page({ title: "README.md - finclip - Cursor" }),
    ];
    const picked = await pickWorkbenchPage(pages, { workspaceFolder: "finclip" }, (candidate) => ({
      show() {},
      focus() {},
      getTitle: () => candidate === pages[1] ? "README.md - finclip - Cursor" : "src - finclip-genui - Cursor",
    }));
    expect(picked).toBe(pages[1]);
  });

  test("falls back to page.focus when BrowserWindow is missing", async () => {
    const shown: string[] = [];
    const ok = await raiseWorkbenchPage([page({
      title: "finclip (Workspace)",
      onFocus: () => { shown.push("page"); },
    })], { workspaceFolder: "finclip" });
    expect(ok).toBe(true);
    expect(shown).toEqual(["page"]);
  });

  test("returns false when no workbench page is present", async () => {
    expect(await raiseWorkbenchPage([], { windowId: "win-1" })).toBe(false);
  });

  test("returns false when two windows are open and neither title nor stamp matches", async () => {
    const pages = [
      page({ vscodeWindowId: "1", title: "index.ts - chatkit-middleware - Cursor" }),
      page({ vscodeWindowId: "2", title: "main.ts - finsafe - Cursor" }),
    ];
    expect(await raiseWorkbenchPage(pages, { windowId: "sess-finclip", workspaceFolder: "finclip" }, (candidate) => ({
      show() {},
      focus() {},
      getTitle: () => candidate === pages[0] ? "index.ts - chatkit-middleware - Cursor" : "main.ts - finsafe - Cursor",
    }))).toBe(false);
  });
});
