import { describe, expect, test } from "bun:test";
import { collectPagesFromWindow, evaluateInWorkbench, findPageByTitle, findPageWithMarker, isWorkbenchUrl, listElectronPages, pickWorkbenchPage, raiseWorkbenchPage, stampWorkbenchByOwnerWindow, stampWorkbenchByToken, workbenchClaimTitle, workbenchEvalAvailable } from "../src/workbenchEval";

const WORKBENCH = "vscode-file://vscode-app/out/vs/code/electron-sandbox/workbench/workbench.html";

function page(opts: {
  title?: string;
  stamp?: string;
  token?: string;
  marker?: string;
  vscodeWindowId?: string;
  electronTitle?: string;
  url?: string;
  onFocus?: () => void;
  writes?: string[];
}) {
  return {
    getURL: () => opts.url ?? WORKBENCH,
    getTitle: () => opts.electronTitle ?? "",
    executeJavaScript: async (source: string) => {
      if (source.includes("armada-claim-marker") || (source.includes("indexOf") && source.includes("HIT") && opts.marker && source.includes(JSON.stringify(opts.marker)))) {
        const marker = opts.marker ?? "";
        return marker && source.includes(JSON.stringify(marker)) ? "HIT" : "MISS";
      }
      if (source.includes("indexOf") && source.includes("HIT")) {
        const token = opts.token ?? "";
        return token && source.includes(JSON.stringify(token)) ? "HIT" : "MISS";
      }
      if (source.includes("setAttribute") && source.includes("data-armada-window-id")) {
        const m = source.match(/setAttribute\("data-armada-window-id", "([^"]+)"\)/);
        if (m && opts.writes) opts.writes.push(m[1]!);
        return "OK";
      }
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

  test("picks the stamped window even when every title is empty, as when the screen is locked", async () => {
    const pages = [
      page({ stamp: "sess-finclip", title: "" }),
      page({ stamp: "sess-chatkit", title: "" }),
    ];
    const picked = await pickWorkbenchPage(pages, { windowId: "sess-chatkit", workspaceFolder: "chatkit-middleware" });
    expect(picked).toBe(pages[1]);
  });

  test("does not guess when two workbench pages have empty titles and no stamp", async () => {
    const pages = [
      page({ title: "" }),
      page({ title: "" }),
    ];
    expect(await pickWorkbenchPage(pages, { windowId: "sess-chatkit", workspaceFolder: "chatkit-middleware" })).toBeNull();
  });


  test("stampWorkbenchByToken writes the unique token page and no other page", async () => {
    const writesA: string[] = [];
    const writesB: string[] = [];
    const pages = [
      page({ title: "", token: "armada-win:other", writes: writesA }),
      page({ title: "", token: "armada-win:sess-chatkit", writes: writesB }),
    ];
    expect(await stampWorkbenchByToken(pages, "sess-chatkit", "armada-win:sess-chatkit")).toBe(true);
    expect(writesA).toEqual([]);
    expect(writesB).toEqual(["sess-chatkit"]);
  });

  test("stampWorkbenchByToken does not guess when the token hits two pages or none", async () => {
    const writes: string[] = [];
    const two = [
      page({ title: "", token: "armada-win:sess-chatkit", writes }),
      page({ title: "", token: "armada-win:sess-chatkit", writes }),
    ];
    expect(await stampWorkbenchByToken(two, "sess-chatkit", "armada-win:sess-chatkit")).toBe(false);
    expect(writes).toEqual([]);
    const none = [page({ title: "", writes }), page({ title: "", writes })];
    expect(await stampWorkbenchByToken(none, "sess-chatkit", "armada-win:sess-chatkit")).toBe(false);
    expect(writes).toEqual([]);
  });


  test("a single workbench page is used even when the title is empty and the folder is set, as with one window under lock", async () => {
    const pages = [page({ title: "" })];
    expect(await pickWorkbenchPage(pages, { windowId: "sess-chatkit", workspaceFolder: "chatkit-middleware" })).toBe(pages[0]);
  });

  test("two pages stamped with the requested window id are treated as the same window, not an ambiguous miss", async () => {
    const main = page({ stamp: "sess-chatkit", title: "" });
    const extra = page({ stamp: "sess-chatkit", title: "" });
    const other = page({ stamp: "sess-finclip", title: "" });
    const winA = { show() {}, focus() {}, getTitle: () => "", mainWebContents: main };
    const winB = { show() {}, focus() {}, getTitle: () => "", mainWebContents: other };
    const from = (candidate: typeof main) => candidate === other ? winB : winA;
    const picked = await pickWorkbenchPage([other, extra, main], { windowId: "sess-chatkit", workspaceFolder: "chatkit-middleware" }, from);
    expect(picked).toBe(main);
  });

  test("does not pick when the same stamp appears on two different BrowserWindows", async () => {
    const a = page({ stamp: "sess-chatkit", title: "" });
    const b = page({ stamp: "sess-chatkit", title: "" });
    const winA = { show() {}, focus() {}, getTitle: () => "" };
    const winB = { show() {}, focus() {}, getTitle: () => "" };
    const from = (candidate: typeof a) => candidate === a ? winA : winB;
    expect(await pickWorkbenchPage([a, b], { windowId: "sess-chatkit" }, from)).toBeNull();
  });

  test("under lock, uses the Electron window title when document.title is empty", async () => {
    const finclip = page({ title: "" });
    const chatkit = page({ title: "" });
    const from = (candidate: typeof finclip) => ({
      show() {},
      focus() {},
      getTitle: () => candidate === chatkit
        ? "index.ts - chatkit-middleware - Grok Build"
        : "README.md - finclip - Grok Build",
    });
    const picked = await pickWorkbenchPage([finclip, chatkit], { windowId: "sess-chatkit", workspaceFolder: "chatkit-middleware" }, from);
    expect(picked).toBe(chatkit);
  });

  test("a title that is only the product name is not a workspace match", async () => {
    const pages = [
      page({ title: "Grok Build" }),
      page({ title: "Grok Build" }),
    ];
    expect(await pickWorkbenchPage(pages, { workspaceFolder: "chatkit-middleware" })).toBeNull();
  });

  test("stampWorkbenchByOwnerWindow stamps only the workbench pages of the owner window", async () => {
    const writesOwner: string[] = [];
    const writesOther: string[] = [];
    const writesWebview: string[] = [];
    const ownerWorkbench = page({ title: "", writes: writesOwner });
    const ownerExtra = page({ title: "", writes: writesOwner });
    const otherWorkbench = page({ title: "", writes: writesOther });
    const webview = page({ url: "vscode-webview://claim", marker: "armada-claim-marker-abc", writes: writesWebview });
    const winOwner = { show() {}, focus() {}, getTitle: () => "", mainWebContents: ownerWorkbench };
    const winOther = { show() {}, focus() {}, getTitle: () => "", mainWebContents: otherWorkbench };
    const from = (candidate: typeof ownerWorkbench) => {
      if (candidate === otherWorkbench) return winOther;
      return winOwner;
    };
    const found = await findPageWithMarker([ownerWorkbench, otherWorkbench, webview], "armada-claim-marker-abc");
    expect(found).toBe(webview);
    expect(await stampWorkbenchByOwnerWindow(
      [ownerWorkbench, ownerExtra, otherWorkbench],
      "sess-chatkit",
      webview,
      from,
    )).toBe(true);
    expect(writesOwner).toEqual(["sess-chatkit", "sess-chatkit"]);
    expect(writesOther).toEqual([]);
    expect(writesWebview).toEqual([]);
  });

  test("stampWorkbenchByOwnerWindow fails closed when the marker hits two pages or none", async () => {
    const writes: string[] = [];
    const a = page({ marker: "armada-claim-marker-abc", url: "vscode-webview://a", writes });
    const b = page({ marker: "armada-claim-marker-abc", url: "vscode-webview://b", writes });
    expect(await findPageWithMarker([a, b], "armada-claim-marker-abc")).toBeNull();
    expect(await findPageWithMarker([page({ title: "" })], "armada-claim-marker-abc")).toBeNull();
    expect(await stampWorkbenchByOwnerWindow([page({ title: "", writes })], "sess-chatkit", a, () => null)).toBe(false);
    expect(writes).toEqual([]);
  });

  test("stampWorkbenchByOwnerWindow still stamps when fromWebContents returns a new wrapper each call", async () => {
    const writesOwner: string[] = [];
    const writesOther: string[] = [];
    const ownerWorkbench = page({ title: "", writes: writesOwner });
    const ownerExtra = page({ title: "", writes: writesOwner });
    const otherWorkbench = page({ title: "", writes: writesOther });
    const webview = page({ url: "vscode-webview://claim", marker: "armada-claim-marker-abc" });
    const from = (candidate: typeof ownerWorkbench) => {
      if (candidate === otherWorkbench) {
        return { show() {}, focus() {}, getTitle: () => "", mainWebContents: otherWorkbench, windowKey: 2 };
      }
      return { show() {}, focus() {}, getTitle: () => "", mainWebContents: ownerWorkbench, windowKey: 1 };
    };
    expect(await stampWorkbenchByOwnerWindow(
      [ownerWorkbench, ownerExtra, otherWorkbench],
      "sess-chatkit",
      webview,
      from,
    )).toBe(true);
    expect(writesOwner).toEqual(["sess-chatkit", "sess-chatkit"]);
    expect(writesOther).toEqual([]);
  });

  test("two stamped pages still group when fromWebContents returns a new wrapper each call", async () => {
    const main = page({ stamp: "sess-chatkit", title: "" });
    const extra = page({ stamp: "sess-chatkit", title: "" });
    const other = page({ stamp: "sess-finclip", title: "" });
    const from = (candidate: typeof main) => {
      if (candidate === other) {
        return { show() {}, focus() {}, getTitle: () => "", mainWebContents: other, windowKey: 2 };
      }
      return { show() {}, focus() {}, getTitle: () => "", mainWebContents: main, windowKey: 1 };
    };
    const picked = await pickWorkbenchPage([other, extra, main], { windowId: "sess-chatkit", workspaceFolder: "chatkit-middleware" }, from);
    expect(picked).toBe(main);
  });

  test("does not pick when the same stamp is on two windows even if wrappers are fresh objects", async () => {
    const a = page({ stamp: "sess-chatkit", title: "" });
    const b = page({ stamp: "sess-chatkit", title: "" });
    const from = (candidate: typeof a) => {
      if (candidate === a) return { show() {}, focus() {}, getTitle: () => "", windowKey: 1, mainWebContents: a };
      return { show() {}, focus() {}, getTitle: () => "", windowKey: 2, mainWebContents: b };
    };
    expect(await pickWorkbenchPage([a, b], { windowId: "sess-chatkit" }, from)).toBeNull();
  });

  test("findPageByTitle uses Electron getTitle and does not need the page DOM", async () => {
    const title = workbenchClaimTitle("sess-chatkit", "abc");
    const owner = page({ url: "vscode-webview://claim", electronTitle: title });
    const other = page({ url: "vscode-webview://other", electronTitle: "Armada" });
    const workbench = page({ title: "" });
    expect(findPageByTitle([workbench, other, owner], title)).toBe(owner);
    expect(findPageByTitle([workbench, other], title)).toBeNull();
    expect(findPageByTitle([owner, page({ url: "vscode-webview://dup", electronTitle: title })], title)).toBeNull();
  });

  test("stampWorkbenchByOwnerWindow still works when the claim handle is found only by title, not DOM marker", async () => {
    const writesOwner: string[] = [];
    const writesOther: string[] = [];
    const logs: string[] = [];
    const title = "armada-claim-lock-title";
    const ownerWorkbench = page({ title: "", writes: writesOwner });
    const ownerExtra = page({ title: "", writes: writesOwner });
    const otherWorkbench = page({ title: "", writes: writesOther });
    const webview = page({ url: "vscode-webview://claim", electronTitle: title, marker: "" });
    const from = (candidate: typeof ownerWorkbench) => {
      if (candidate === otherWorkbench) {
        return { show() {}, focus() {}, getTitle: () => "", mainWebContents: otherWorkbench, windowKey: 2 };
      }
      return { show() {}, focus() {}, getTitle: () => "", mainWebContents: ownerWorkbench, windowKey: 1 };
    };
    expect(await findPageWithMarker([ownerWorkbench, otherWorkbench, webview], "armada-claim-marker-lock")).toBeNull();
    expect(findPageByTitle([ownerWorkbench, otherWorkbench, webview], title)).toBe(webview);
    expect(await stampWorkbenchByOwnerWindow(
      [ownerWorkbench, ownerExtra, otherWorkbench],
      "sess-chatkit",
      webview,
      from,
      (line) => logs.push(line),
    )).toBe(true);
    expect(writesOwner).toEqual(["sess-chatkit", "sess-chatkit"]);
    expect(writesOther).toEqual([]);
    expect(logs.some((line) => line.includes("stamped=2"))).toBe(true);
  });

  test("stampWorkbenchByOwnerWindow matches workbench pages by vscodeWindowId when fromWebContents misses them", async () => {
    const writesOwner: string[] = [];
    const writesOther: string[] = [];
    const logs: string[] = [];
    const ownerWorkbench = page({ title: "", writes: writesOwner, vscodeWindowId: "12" });
    const otherWorkbench = page({ title: "", writes: writesOther, vscodeWindowId: "13" });
    const webview = page({ url: "vscode-webview://claim", electronTitle: "armada-claim-12" });
    const from = (candidate: typeof ownerWorkbench) => {
      if (candidate === webview) {
        return { show() {}, focus() {}, getTitle: () => "armada-claim-12", mainWebContents: {}, windowKey: 12 };
      }
      return null;
    };
    expect(await stampWorkbenchByOwnerWindow(
      [ownerWorkbench, otherWorkbench],
      "sess-chatkit",
      webview,
      from,
      (line) => logs.push(line),
    )).toBe(true);
    expect(writesOwner).toEqual(["sess-chatkit"]);
    expect(writesOther).toEqual([]);
    expect(logs.some((line) => line.includes("via vscodeWindowId=12"))).toBe(true);
  });

  test("does not treat vscodeWindowId as the session stamp when claiming by owner window", async () => {
    const writes: string[] = [];
    const workbench = page({ title: "", writes, vscodeWindowId: "sess-chatkit" });
    const webview = page({ url: "vscode-webview://claim" });
    const from = (candidate: typeof workbench) => {
      if (candidate === webview) return { show() {}, focus() {}, getTitle: () => "", windowKey: 12 };
      return null;
    };
    expect(await stampWorkbenchByOwnerWindow([workbench], "sess-chatkit", webview, from)).toBe(false);
    expect(writes).toEqual([]);
  });

  test("lists workbench pages from BrowserWindow.getAllWindows when getAllWebContents is empty", () => {
    const workbench = page({ title: "chatkit-middleware - Cursor" });
    const claim = page({ url: "vscode-webview://claim", electronTitle: "armada-claim-lock" });
    const other = page({ title: "finclip - Cursor" });
    const listed = listElectronPages({
      webContents: { getAllWebContents: () => [] },
      BrowserWindow: {
        getAllWindows: () => [
          {
            webContents: workbench,
            getBrowserViews: () => [{ webContents: claim }],
          },
          { webContents: other },
        ],
      },
    });
    expect(listed).toEqual([workbench, claim, other]);
    expect(findPageByTitle(listed, "armada-claim-lock")).toBe(claim);
  });

  test("collects nested contentView children and child windows, and does not list the same page twice", () => {
    const main = page({ title: "main" });
    const nested = page({ url: "vscode-webview://nested", electronTitle: "armada-claim-nested" });
    const childWin = page({ title: "child-window" });
    const listed = collectPagesFromWindow({
      webContents: main,
      contentView: {
        children: [{ webContents: nested }, { getChildren: () => [{ webContents: main }] }],
      },
      getChildWindows: () => [{ webContents: childWin }],
    });
    expect(listed).toEqual([main, nested, childWin]);
  });

  test("listElectronPages is empty when both getAllWebContents and getAllWindows are empty", () => {
    expect(listElectronPages({
      webContents: { getAllWebContents: () => [] },
      BrowserWindow: { getAllWindows: () => [] },
    })).toEqual([]);
    expect(listElectronPages({})).toEqual([]);
    expect(listElectronPages(null)).toEqual([]);
  });

  test("stamps this window when the claim panel is only visible as a BrowserView, not in getAllWebContents", async () => {
    const writesOwner: string[] = [];
    const writesOther: string[] = [];
    const logs: string[] = [];
    const title = workbenchClaimTitle("sess-chatkit", "lock");
    const ownerWorkbench = page({ title: "", writes: writesOwner });
    const otherWorkbench = page({ title: "", writes: writesOther });
    const claim = page({ url: "vscode-webview://claim", electronTitle: title });
    const listed = listElectronPages({
      webContents: { getAllWebContents: () => [] },
      BrowserWindow: {
        getAllWindows: () => [
          { webContents: ownerWorkbench, getBrowserViews: () => [{ webContents: claim }] },
          { webContents: otherWorkbench },
        ],
      },
    });
    const owner = findPageByTitle(listed, title);
    expect(owner).toBe(claim);
    const from = (candidate: typeof ownerWorkbench) => {
      if (candidate === otherWorkbench) {
        return { show() {}, focus() {}, getTitle: () => "", mainWebContents: otherWorkbench, windowKey: 2 };
      }
      return { show() {}, focus() {}, getTitle: () => "", mainWebContents: ownerWorkbench, windowKey: 1 };
    };
    expect(await stampWorkbenchByOwnerWindow(
      listed.filter((candidate) => candidate !== claim),
      "sess-chatkit",
      owner!,
      from,
      (line) => logs.push(line),
    )).toBe(true);
    expect(writesOwner).toEqual(["sess-chatkit"]);
    expect(writesOther).toEqual([]);
  });


});
