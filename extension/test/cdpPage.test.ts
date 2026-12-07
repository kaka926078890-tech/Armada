import { describe, expect, test } from "bun:test";
import { followupWindowTitle, pickCdpPage, titleMatchesWorkspace } from "../src/cdpPage";

describe("titleMatchesWorkspace", () => {
  test("matches Cursor em-dash title and exact folder title", () => {
    expect(titleMatchesWorkspace("hello.txt — armada-test-ws", "armada-test-ws")).toBe(true);
    expect(titleMatchesWorkspace("armada-test-ws", "armada-test-ws")).toBe(true);
    expect(titleMatchesWorkspace("● hello.txt — armada-test-ws", "armada-test-ws")).toBe(true);
  });

  test("does not match a longer sibling folder via includes", () => {
    expect(titleMatchesWorkspace("b.ts — armada-test-ws", "armada")).toBe(false);
    expect(titleMatchesWorkspace("a.ts — armada", "armada-test-ws")).toBe(false);
  });

  test("matches Windows file - folder - Cursor title (2026-09-18 Win Destop CDP)", () => {
    expect(titleMatchesWorkspace("logo.png - work - Cursor", "work")).toBe(true);
    expect(titleMatchesWorkspace("● logo.png - work - Cursor", "work")).toBe(true);
    expect(titleMatchesWorkspace("work - Cursor", "work")).toBe(true);
  });

  test("Windows sibling folder still does not match via includes", () => {
    expect(titleMatchesWorkspace("b.ts - armada-test-ws - Cursor", "armada")).toBe(false);
    expect(titleMatchesWorkspace("a.ts - armada - Cursor", "armada-test-ws")).toBe(false);
    expect(titleMatchesWorkspace("logo.png - work - Cursor", "Cursor")).toBe(false);
  });

  const workWin = "work";

  test("Windows dirty titles drop product-name-right noise (Untracked/Modified/problems)", () => {
    expect(titleMatchesWorkspace(
      "2026-09-20-codex-cli-finsafe-integration-issues.md - work - Cursor - Untracked",
      workWin,
    )).toBe(true);
    expect(titleMatchesWorkspace("SKILL.md - work - Cursor - Modified", workWin)).toBe(true);
    expect(titleMatchesWorkspace("file.ts - work - Cursor - 1 problem", workWin)).toBe(true);
    expect(titleMatchesWorkspace("file.ts - work - Cursor - Conflict: Both Added", workWin)).toBe(true);
  });

  test("Mac em-dash, Profile, and Code product names still match folder token", () => {
    expect(titleMatchesWorkspace("file.ts — work — Cursor", workWin)).toBe(true);
    expect(titleMatchesWorkspace("file.ts - work - Dev - Cursor", workWin)).toBe(true);
    expect(titleMatchesWorkspace("file.ts - work - Visual Studio Code", workWin)).toBe(true);
    expect(titleMatchesWorkspace("file.ts - work - Code - Insiders", workWin)).toBe(true);
    expect(titleMatchesWorkspace("file.ts - work - Code - OSS", workWin)).toBe(true);
  });

  test("does not treat first segment, sibling folder, or Cursor Agents as workspace", () => {
    expect(titleMatchesWorkspace("b.ts - armada-test-ws - Cursor", "armada")).toBe(false);
    expect(titleMatchesWorkspace("Cursor Agents", workWin)).toBe(false);
    expect(titleMatchesWorkspace("work - other - Cursor", workWin)).toBe(false);
  });

  test("CLI .code-workspace window titled folder (Workspace) matches that folder", () => {
    expect(titleMatchesWorkspace("desk (Workspace)", "desk")).toBe(true);
    expect(titleMatchesWorkspace("work (Workspace)", workWin)).toBe(true);
    expect(titleMatchesWorkspace("armada-open-desk (Workspace)", "desk")).toBe(false);
  });

  test("Windows .code-workspace title keeps the Cursor suffix", () => {
    expect(titleMatchesWorkspace("work (Workspace) - Cursor", workWin)).toBe(true);
    expect(titleMatchesWorkspace("file.ts - work (Workspace) - Cursor", workWin)).toBe(true);
    expect(titleMatchesWorkspace("armada-open-desk (Workspace) - Cursor", "desk")).toBe(false);
    expect(titleMatchesWorkspace("Untitled (Workspace) - Cursor", workWin)).toBe(false);
  });

  test("Untitled (Workspace) is not a folder match", () => {
    expect(titleMatchesWorkspace("Untitled (Workspace)", "desk")).toBe(false);
    expect(titleMatchesWorkspace("● Untitled (Workspace)", "desk")).toBe(false);
  });

  test("finclip.code-workspace title segments match folder finclip, not finclip-genui", () => {
    expect(titleMatchesWorkspace("README.md - finclip.code-workspace - Cursor", "finclip")).toBe(true);
    expect(titleMatchesWorkspace("README.md — finclip.code-workspace — Cursor", "finclip")).toBe(true);
    expect(titleMatchesWorkspace("finclip.code-workspace (Workspace) — Cursor", "finclip")).toBe(true);
    expect(titleMatchesWorkspace("src - finclip-genui.code-workspace - Cursor", "finclip")).toBe(false);
    expect(titleMatchesWorkspace("src - finclip-genui - Cursor", "finclip")).toBe(false);
  });
});

describe("pickCdpPage", () => {
  const page = (title: string, ws: string) => ({
    type: "page",
    title,
    webSocketDebuggerUrl: ws,
  });

  test("picks the exact workspace when a sibling title would match includes()", () => {
    const hit = pickCdpPage(
      [
        page("b.ts — armada-test-ws", "ws://wrong"),
        page("a.ts — armada", "ws://right"),
      ],
      "/Users/x/armada",
    );
    expect(hit).toEqual({ ok: true, wsUrl: "ws://right" });
  });

  test("fail-closed when two pages belong to the same folder", () => {
    const hit = pickCdpPage(
      [
        page("a.ts — armada", "ws://one"),
        page("b.ts — armada", "ws://two"),
      ],
      "/Users/x/armada",
    );
    expect(hit).toEqual({ ok: false, reason: "WINDOW_TARGET_AMBIGUOUS" });
  });

  test("WINDOW_TARGET_NOT_FOUND when nothing matches", () => {
    expect(pickCdpPage([page("other-ws", "ws://x")], "/Users/x/armada")).toEqual({
      ok: false,
      reason: "WINDOW_TARGET_NOT_FOUND",
    });
  });

  test("picks Windows title with trailing Cursor app suffix", () => {
    const hit = pickCdpPage(
      [page("logo.png - work - Cursor", "ws://win")],
      "C:\\Users\\PC\\Desktop\\work",
    );
    expect(hit).toEqual({ ok: true, wsUrl: "ws://win" });
  });

  test("Windows sibling folder still loses to the exact folder page", () => {
    const hit = pickCdpPage(
      [
        page("b.ts - armada-test-ws - Cursor", "ws://wrong"),
        page("a.ts - armada - Cursor", "ws://right"),
      ],
      "C:\\Users\\x\\armada",
    );
    expect(hit).toEqual({ ok: true, wsUrl: "ws://right" });
  });

  test("picks Windows Untracked title for Desktop/work", () => {
    const hit = pickCdpPage(
      [page("2026-09-20-codex-cli-finsafe-integration-issues.md - work - Cursor - Untracked", "ws://win")],
      "C:\\Users\\PC\\Desktop\\work",
    );
    expect(hit).toEqual({ ok: true, wsUrl: "ws://win" });
  });

  test("two Untracked work pages → WINDOW_TARGET_AMBIGUOUS", () => {
    const hit = pickCdpPage(
      [
        page("a.ts - work - Cursor - Untracked", "ws://one"),
        page("b.ts - work - Cursor - Untracked", "ws://two"),
      ],
      "C:\\Users\\PC\\Desktop\\work",
    );
    expect(hit).toEqual({ ok: false, reason: "WINDOW_TARGET_AMBIGUOUS" });
  });

  test("uses the workspace title when the root is only one folder inside it", () => {
    const hit = pickCdpPage(
      [page("Grok Build Settings — chatkit-middleware (Workspace)", "ws://multi")],
      "/Users/wubingjie/Documents/Code/coo-wanwu",
      "chatkit-middleware",
    );
    expect(hit).toEqual({ ok: true, wsUrl: "ws://multi" });
    expect(pickCdpPage(
      [page("Grok Build Settings — chatkit-middleware (Workspace)", "ws://multi")],
      "/Users/wubingjie/Documents/Code/coo-wanwu",
    )).toEqual({ ok: false, reason: "WINDOW_TARGET_NOT_FOUND" });
  });
});

describe("followupWindowTitle", () => {
  const multiRoot = [
    "/Users/wubingjie/Documents/Code/chatkit-middleware",
    "/Users/wubingjie/Documents/Code/findesk-unicom",
  ];
  const title = "Git Graph — chatkit-middleware (Workspace)";

  test("uses the workspace file name when this window owns the folder", () => {
    const key = followupWindowTitle({
      workspaceRoot: "/Users/wubingjie/Documents/Code/findesk-unicom",
      openFolders: multiRoot,
      workspaceName: "chatkit-middleware",
    });
    expect(key).toBe("chatkit-middleware");
    expect(titleMatchesWorkspace(title, key)).toBe(true);
  });

  test("keeps the folder name when this window does not own the root", () => {
    const key = followupWindowTitle({
      workspaceRoot: "/Users/wubingjie/Documents/Code/findesk-unicom",
      openFolders: ["/Users/wubingjie/Documents/Code/finclip"],
      workspaceName: "finclip",
    });
    expect(key).toBe("findesk-unicom");
    expect(titleMatchesWorkspace(title, key)).toBe(false);
  });

  test("a single-folder window still matches its folder name", () => {
    expect(followupWindowTitle({
      workspaceRoot: "/Users/wubingjie/Documents/Code/findesk-unicom",
      openFolders: ["/Users/wubingjie/Documents/Code/findesk-unicom"],
      workspaceName: "findesk-unicom",
    })).toBe("findesk-unicom");
  });

  test("without a root, uses the workspace name", () => {
    expect(followupWindowTitle({
      openFolders: multiRoot,
      workspaceName: "chatkit-middleware",
    })).toBe("chatkit-middleware");
  });

  test("uses the workspace file stem when workspace.name is empty", () => {
    expect(followupWindowTitle({
      workspaceRoot: "/Users/wubingjie/Documents/Code/coo-wanwu",
      openFolders: ["/Users/wubingjie/Documents/Code/coo-wanwu"],
      workspaceFile: "/Users/wubingjie/Documents/Code/chatkit-middleware.code-workspace",
    })).toBe("chatkit-middleware");
    expect(followupWindowTitle({
      workspaceRoot: "/Users/wubingjie/Documents/Code/finclip",
      openFolders: ["/Users/wubingjie/Documents/Code/coo-wanwu"],
      workspaceFile: "/Users/wubingjie/Documents/Code/chatkit-middleware.code-workspace",
    })).toBe("finclip");
  });

  test("strips the (Workspace) suffix Cursor adds to workspace.name", () => {
    const key = followupWindowTitle({
      workspaceRoot: "/Users/wubingjie/Documents/Code/coo-wanwu",
      openFolders: ["/Users/wubingjie/Documents/Code/coo-wanwu", "/Users/wubingjie/Documents/Code/finclip"],
      workspaceName: "chatkit-middleware (Workspace)",
    });
    expect(key).toBe("chatkit-middleware");
    expect(titleMatchesWorkspace("Grok Build Settings — chatkit-middleware (Workspace)", key)).toBe(true);
    expect(titleMatchesWorkspace("index.ts - chatkit-middleware - Cursor", key)).toBe(true);
    expect(titleMatchesWorkspace("Grok Build Settings — finclip (Workspace)", key)).toBe(false);
    expect(titleMatchesWorkspace("file.ts — chatkit-middleware (Workspace) — Grok Build", key)).toBe(true);
    expect(titleMatchesWorkspace("file.ts — finclip (Workspace) — Grok Build", key)).toBe(false);
  });
});
