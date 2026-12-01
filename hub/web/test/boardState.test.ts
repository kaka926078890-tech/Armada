import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  groupRuns, cardView, cardHeadline, cardPromptLines, runMatchesPromptQuery, clipCardTitle, CARD_TITLE_MAX_CHARS, listWorkspaceSlots, encodeWorkspaceKey, decodeWorkspaceKey,
  filterRunsByWorkspace, sortConversations, sortCompletedCards, groupSlotsByMachine, isUnreadCompleted, isUnreadMessage,
  workspaceHasUnread, workspaceUnreadCount, formatUnreadCount, canArchiveRun, canRetryRun, isHubArchived, applyHideTickets,
  workspaceFolderName, workspaceHasLiveRun, resolveSelectedWorkspace, isUnreadNeedInput, cardChromeClass, cardChromeOf, columnHasAlert,
  applyMarkAllRead, isBoardUnread, shouldStampSelectedRun, unreadAlertDotClass, unreadBadgeClass,
  extensionLagNotice, REQUIRED_EXTENSION_VERSION, reloadPendingForMachine, resumeStallCopy, terminalReasonCopy, RESUME_STALL_REASON, type RunRow,
  BOARD_SSE_DEBOUNCE_MS, boardSseShouldRefresh,
} from "../src/boardState";

const base: RunRow = {
  id: "r-1", machine_id: "m-1", window_id: "w-1", workspace_root: "/ws/a",
  prompt: "fix the bug in the parser", status: "running", conversation_id: "c1",
  transcript_path: null, parent_run_id: null, created_at: 1000, started_at: 2000,
  ended_at: null, end_reason: null,
};

describe("groupRuns", () => {
  test("maps statuses to 5 columns", () => {
    const runs = [
      { ...base, id: "1", status: "dispatched" },
      { ...base, id: "2", status: "binding" },
      { ...base, id: "3", status: "running" },
      { ...base, id: "4", status: "completed" },
      { ...base, id: "5", status: "cancelled" },
      { ...base, id: "6", status: "aborted" },
      { ...base, id: "7", status: "error" },
      { ...base, id: "8", status: "unknown" },
    ];
    const g = groupRuns(runs);
    expect(g.waiting.map((r) => r.id)).toEqual(["1", "2"]);
    expect(g.running.map((r) => r.id)).toEqual(["3"]);
    expect(g.completed.map((r) => r.id)).toEqual(["4"]);
    expect(g.cancelled.map((r) => r.id)).toEqual(["5", "6"]);
    expect(g.error.map((r) => r.id)).toEqual(["7", "8"]);
  });
});

describe("cardView", () => {
  test("title keeps the full prompt; clipCardTitle slices the kanban label", () => {
    const prompt = "x".repeat(100);
    const v = cardView({ ...base, prompt }, 5000);
    expect(v.title).toBe(prompt);
    expect(clipCardTitle(v.title)).toBe(`${"x".repeat(CARD_TITLE_MAX_CHARS)}…`);
    expect(clipCardTitle("短标题")).toBe("短标题");
    expect(clipCardTitle("a\n\nb   c")).toBe("a b c");
  });
  test("elapsed from started_at for running", () => {
    const v = cardView({ ...base, last_event_at: 62_000 }, 62_000);
    expect(v.elapsed).toBe("60s");
    expect(v.quiet).toBe(false);
  });
  test("a running card with no recent event says 已无活动", () => {
    const v = cardView({ ...base, last_event_at: 2_000 }, 122_000);
    expect(v.elapsed).toBe("已无活动 2m");
    expect(v.quiet).toBe(true);
    expect(cardView({ ...base, last_event_at: 2_000, pending_ask: {
      request_id: "ask", questions: [],
    } }, 122_000).quiet).toBe(false);
    expect(cardView({ ...base, status: "completed", ended_at: 10_000, last_event_at: 2_000 }, 122_000).elapsed).toBe("8s");
    expect(terminalReasonCopy("NO_ACTIVITY")).toContain("没有新的思考");
    expect(terminalReasonCopy("COMPOSER_ERROR")).toContain("提交时中断");
  });
  test("waiting badge text", () => {
    const v = cardView({ ...base, status: "dispatched" }, 5000);
    expect(v.badge).toBe("待开始");
  });
  test("binding badge is 绑定中, not 待开始", () => {
    const v = cardView({ ...base, status: "binding" }, 5000);
    expect(v.badge).toBe("绑定中");
  });
  test("queued sits in waiting with 排队中 badge", () => {
    const g = groupRuns([{ ...base, id: "q", status: "queued" }]);
    expect(g.waiting.map((r) => r.id)).toEqual(["q"]);
    expect(cardView({ ...base, status: "queued" }, 5000).badge).toBe("排队中");
  });
  test("empty prompt with attachments titles [N 个附件]", () => {
    expect(cardView({ ...base, prompt: "", attachments: JSON.stringify(["a", "b"]) }, 5000).title).toBe("[2 个附件]");
  });
  test("operator title wins over prompt when there is no later sentence", () => {
    expect(cardView({ ...base, prompt: "第一句很长", title: "短标题" }, 5000).title).toBe("短标题");
  });
  test("card headline is the latest prompt, not the first sentence or the title", () => {
    const run = {
      ...base,
      title: "看板标题",
      prompt: "我想在标准版做一个插件",
      alert_prompt: "forcebuild启动Standard，我看看效果",
    };
    expect(cardHeadline(run)).toBe("forcebuild启动Standard，我看看效果");
    expect(cardView(run, 5000).title).toBe("forcebuild启动Standard，我看看效果");
    expect(cardPromptLines(run)).toEqual({ latest: "", original: "我想在标准版做一个插件" });
  });
  test("queued follow-up wins over the stored alert prompt", () => {
    const run = {
      ...base,
      prompt: "第一句",
      alert_prompt: "上一句",
      outbound: [{ id: "o1", prompt: "上一句", expected_mode: "queue", state: "consumed", created_at: 1 }, { id: "o2", prompt: "刚派发的这句", expected_mode: "queue", state: "queued", created_at: 2 }],
    };
    expect(cardHeadline(run)).toBe("刚派发的这句");
    expect(cardPromptLines(run).original).toBe("第一句");
  });
  test("same text as the first prompt is not repeated under the card", () => {
    expect(cardPromptLines({ ...base, prompt: "第一句", alert_prompt: "第一句\n" })).toEqual({ latest: "", original: "" });
  });
  test("search matches title, original prompt, and latest prompt", () => {
    const run = { ...base, title: "短标题", prompt: "最初这句", alert_prompt: "forcebuild看看" };
    expect(runMatchesPromptQuery(run, "")).toBe(true);
    expect(runMatchesPromptQuery(run, "短标")).toBe(true);
    expect(runMatchesPromptQuery(run, "最初")).toBe(true);
    expect(runMatchesPromptQuery(run, "FORCE")).toBe(true);
    expect(runMatchesPromptQuery(run, "没有")).toBe(false);
  });
  test("running + pending_ask badge is 待处理", () => {
    expect(cardView({
      ...base,
      pending_ask: { request_id: "ask-1", questions: [{ id: "q0", prompt: "q", options: [] }] },
    }, 5000).badge).toBe("待处理");
  });
});

describe("workspace slots and conversation filter", () => {
  test("lists open workspaces as a flat menu, skips bad json", () => {
    const slots = listWorkspaceSlots([
      { id: "m-1", name: "a", os: "darwin", status: "online", open_workspaces: '["/ws/a","/ws/b"]' },
      { id: "m-2", name: "b", os: "darwin", status: "offline", open_workspaces: "not-json" },
    ]);
    expect(slots.map((s) => s.root)).toEqual(["/ws/a", "/ws/b"]);
    expect(slots[0].online).toBe(true);
    expect(slots[0].cdpReady).toBe(false);
  });

  test("ChatGPT targets sit beside Cursor folders under the same machine", () => {
    const slots = listWorkspaceSlots([
      {
        id: "m-1", name: "a", os: "darwin", status: "online", open_workspaces: '["/ws/a"]', cdp_ready: true,
        chatgpt_workspaces: [
          { root: "chatgpt:", label: "普通区", ready: true },
          { root: "chatgpt:desk", label: "desk", ready: true },
        ],
      },
    ]);
    expect(slots.map((s) => s.label ?? s.root)).toEqual(["/ws/a", "普通区", "desk"]);
    expect(slots[1].cdpReady).toBe(true);
    expect(slots[2].root).toBe("chatgpt:desk");
  });

  test("cdp_ready true marks slots injectable", () => {
    const slots = listWorkspaceSlots([
      { id: "m-1", name: "a", os: "darwin", status: "online", open_workspaces: '["/ws/a"]', cdp_ready: true },
    ]);
    expect(slots[0].cdpReady).toBe(true);
  });

  test("command submit marks only that workspace when the debug port is down", () => {
    const slots = listWorkspaceSlots([
      {
        id: "m-1", name: "a", os: "win32", status: "online", open_workspaces: '["/ws/a","/ws/b"]',
        cdp_ready: false, command_submit_workspaces: ["/ws/a"],
      },
    ]);
    expect(slots.map((s) => [s.root, s.cdpReady, s.commandSubmit])).toEqual([
      ["/ws/a", false, true],
      ["/ws/b", false, false],
    ]);
  });

  test("groupSlotsByMachine nests workspaces under each computer", () => {
    const grouped = groupSlotsByMachine(listWorkspaceSlots([
      { id: "m-a", name: "电脑A", os: "darwin", status: "online", open_workspaces: '["/ws/a","/ws/b"]' },
      { id: "m-b", name: "电脑B", os: "darwin", status: "online", open_workspaces: '["/ws/a","/ws/b"]' },
    ]));
    expect(grouped.map((g) => g.machineName)).toEqual(["电脑A", "电脑B"]);
    expect(grouped[0].workspaces.map((w) => workspaceFolderName(w.root))).toEqual(["a", "b"]);
    expect(grouped[1].workspaces.map((w) => workspaceFolderName(w.root))).toEqual(["a", "b"]);
  });

  test("encode/decode workspace key round-trips paths with pipes", () => {
    const k = encodeWorkspaceKey("m-1", "/tmp/a|b");
    expect(decodeWorkspaceKey(k)).toEqual({ machineId: "m-1", root: "/tmp/a|b" });
    expect(decodeWorkspaceKey(null)).toBeNull();
  });

  test("filterRunsByWorkspace is machine+root, not basename", () => {
    const runs: RunRow[] = [
      { ...base, id: "1", machine_id: "m-1", workspace_root: "/ws/a" },
      { ...base, id: "2", machine_id: "m-1", workspace_root: "/other/a" },
      { ...base, id: "3", machine_id: "m-2", workspace_root: "/ws/a" },
    ];
    expect(filterRunsByWorkspace(runs, "m-1", "/ws/a").map((r) => r.id)).toEqual(["1"]);
  });

  test("sortConversations puts live runs first then newest", () => {
    const sorted = sortConversations([
      { ...base, id: "old-done", status: "completed", created_at: 9 },
      { ...base, id: "new-done", status: "completed", created_at: 30 },
      { ...base, id: "live", status: "running", created_at: 1 },
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["live", "new-done", "old-done"]);
  });

  test("completed column puts unread first, newest unviewed event above older ones", () => {
    const seen = { ...base, id: "seen", status: "completed", created_at: 90, ended_at: 900 };
    const oldUnread = { ...base, id: "old-unread", status: "completed", created_at: 10, ended_at: 100 };
    const newerCreated = { ...base, id: "tie-newer", status: "completed", created_at: 30, ended_at: 200 };
    const olderCreated = { ...base, id: "tie-older", status: "completed", created_at: 20, ended_at: 200 };
    const again = { ...base, id: "again", status: "completed", created_at: 5, ended_at: 250 };
    const sorted = sortCompletedCards(
      [seen, oldUnread, olderCreated, newerCreated, again],
      { seen: 900, again: 150 },
    );
    expect(sorted.map((r) => r.id)).toEqual(["again", "tie-newer", "tie-older", "old-unread", "seen"]);
  });

  test("completed column keeps read cards in their incoming order", () => {
    const older = { ...base, id: "older", status: "completed", created_at: 1, ended_at: 50 };
    const newer = { ...base, id: "newer", status: "completed", created_at: 2, ended_at: 80 };
    const sorted = sortCompletedCards([older, newer], { older: 50, newer: 80 });
    expect(sorted.map((r) => r.id)).toEqual(["older", "newer"]);
  });
});

describe("unread dots", () => {
  test("completed never opened is unread completed and workspace badge", () => {
    const run = { ...base, status: "completed", ended_at: 5000 };
    expect(isUnreadCompleted(run, undefined)).toBe(true);
    expect(workspaceHasUnread([run], {})).toBe(true);
    expect(isUnreadCompleted(run, 6000)).toBe(false);
  });

  test("running never opened is a workspace message dot, not completed unread", () => {
    expect(isUnreadMessage(base, undefined)).toBe(true);
    expect(isUnreadCompleted(base, undefined)).toBe(false);
  });

  test("workspace badge counts completed/error/unknown/aborted, not cancelled or running", () => {
    expect(workspaceHasUnread([base], {})).toBe(false);
    expect(workspaceHasUnread([{ ...base, status: "error", ended_at: 5000 }], {})).toBe(true);
    expect(workspaceHasUnread([{ ...base, status: "unknown", ended_at: 5000 }], {})).toBe(true);
    expect(workspaceHasUnread([{ ...base, status: "aborted", ended_at: 5000 }], {})).toBe(true);
    expect(workspaceHasUnread([{ ...base, status: "cancelled", ended_at: 5000 }], {})).toBe(false);
    expect(workspaceHasUnread([{ ...base, status: "completed", ended_at: 5000 }], {})).toBe(true);
  });

  test("workspace unread count is alert-unread and caps at 99+", () => {
    const a = { ...base, id: "a", status: "completed", ended_at: 5000 };
    const b = { ...base, id: "b", status: "completed", ended_at: 6000 };
    const live = { ...base, id: "c", status: "running" };
    expect(workspaceUnreadCount([a, b, live], {})).toBe(2);
    expect(workspaceUnreadCount([a, b], { a: 9000 })).toBe(1);
    expect(formatUnreadCount(0)).toBe("");
    expect(formatUnreadCount(3)).toBe("3");
    expect(formatUnreadCount(99)).toBe("99");
    expect(formatUnreadCount(100)).toBe("99+");
  });

  test("cancelled does not badge", () => {
    const run = { ...base, status: "cancelled", ended_at: 9 };
    expect(isUnreadMessage(run, undefined)).toBe(false);
    expect(workspaceHasUnread([run], {})).toBe(false);
  });

  test("a follow-up on the open card does not stamp read again", () => {
    expect(shouldStampSelectedRun(null, "r-1")).toBe(true);
    expect(shouldStampSelectedRun("r-1", "r-2")).toBe(true);
    expect(shouldStampSelectedRun("r-1", "r-1")).toBe(false);
    expect(shouldStampSelectedRun("r-1", null)).toBe(false);
    const completed = { ...base, status: "completed" as const, ended_at: 5000 };
    expect(isBoardUnread(completed, 1000)).toBe(true);
    expect(cardChromeOf(completed, 1000)).toBe("done");
  });

  test("need-input is a red bar; unread completed is a green bar; unread error is a red bar", () => {
    expect(cardChromeOf({ ...base, pending_ask: { request_id: "a1", questions: [] } })).toBe("need");
    expect(cardChromeOf({ ...base, status: "completed", ended_at: 9 })).toBe("done");
    expect(cardChromeOf({ ...base, status: "completed", ended_at: 9 }, 9000)).toBe("none");
    expect(cardChromeOf({ ...base, status: "error", ended_at: 9 })).toBe("fail");
    expect(cardChromeOf({ ...base, status: "unknown", ended_at: 9 })).toBe("fail");
    expect(cardChromeOf({ ...base, status: "aborted", ended_at: 9 })).toBe("fail");
    expect(cardChromeOf({ ...base, status: "error", ended_at: 9 }, 9000)).toBe("none");
    expect(cardChromeOf(base)).toBe("none");
    expect(cardChromeClass("need", false)).toContain("border-l-red-400");
    expect(cardChromeClass("fail", false)).toContain("border-l-red-400");
    expect(cardChromeClass("need", true)).toContain("border-l-red-400");
    expect(cardChromeClass("done", false)).toContain("border-l-emerald-400");
    expect(cardChromeClass("none", true)).toContain("border-primary/80");
    expect(cardChromeClass("none", false)).toContain("border-border");
    expect(cardChromeClass("none", false)).toContain("bg-card");
    expect(cardChromeClass("none", false)).not.toContain("border-transparent");
  });

  test("column alert dots follow need-input and unread errors, not completed", () => {
    const need = { ...base, pending_ask: { request_id: "a1", questions: [] } };
    const fail = { ...base, id: "e1", status: "error", ended_at: 9 };
    const done = { ...base, id: "c1", status: "completed", ended_at: 9 };
    expect(columnHasAlert([need, fail, done], "running", {})).toBe(true);
    expect(columnHasAlert([need, fail, done], "error", {})).toBe(true);
    expect(columnHasAlert([need, fail, done], "completed", {})).toBe(false);
    expect(columnHasAlert([fail], "error", { e1: 9000 })).toBe(false);
    expect(columnHasAlert([need], "running", { "r-1": 9000 })).toBe(true);
    const aborted = { ...base, id: "a1", status: "aborted", ended_at: 9 };
    expect(columnHasAlert([aborted], "cancelled", {})).toBe(true);
    expect(columnHasAlert([aborted], "cancelled", { a1: 9000 })).toBe(false);
  });

  test("mark all read stamps unread terminal and ask rows, and leaves the map when nothing is unread", () => {
    const done = { ...base, id: "done", status: "completed", ended_at: 5000 };
    const ask = {
      ...base,
      id: "ask",
      pending_ask: { request_id: "a1", questions: [], detected_at: 8000 },
    };
    const live = { ...base, id: "live", status: "running" };
    const seen = { ...base, id: "seen", status: "error", ended_at: 4000 };
    const prior = { seen: 9000 };
    const marked = applyMarkAllRead(prior, [done, ask, live, seen], 100);
    expect(marked.stampedIds.sort()).toEqual(["ask", "done"]);
    expect(marked.readAt.done).toBe(5000);
    expect(marked.readAt.ask).toBe(8000);
    expect(marked.readAt.seen).toBe(9000);
    expect(marked.readAt.live).toBeUndefined();
    expect(isBoardUnread(done, marked.readAt.done)).toBe(false);
    expect(isBoardUnread(ask, marked.readAt.ask)).toBe(false);
    expect(isBoardUnread(live, marked.readAt.live)).toBe(false);
    const again = applyMarkAllRead(marked.readAt, [done, ask, live, seen], 100);
    expect(again.stampedIds).toEqual([]);
    expect(again.readAt).toBe(marked.readAt);
    const ahead = applyMarkAllRead({}, [done], 9000);
    expect(ahead.readAt.done).toBe(9000);
  });

  test("quiet mode grays red unread marks and leaves the green completed dot class alone", () => {
    expect(unreadAlertDotClass(false)).toBe("bg-red-400");
    expect(unreadAlertDotClass(true)).toBe("bg-zinc-400");
    expect(unreadBadgeClass(false)).toContain("bg-red-500");
    expect(unreadBadgeClass(true)).toContain("bg-zinc-400");
    expect(unreadBadgeClass(true)).not.toContain("bg-red-500");
  });

  test("pending_ask unread adds to workspace count with terminal unread", () => {
    const need = {
      ...base,
      pending_ask: { request_id: "ask-1", questions: [{ id: "q0", prompt: "q", options: [] }], detected_at: 5000 },
    };
    const done = { ...base, id: "r-2", status: "completed", ended_at: 9 };
    expect(isUnreadNeedInput(need, undefined)).toBe(true);
    expect(workspaceUnreadCount([need, done], {})).toBe(2);
    expect(isUnreadNeedInput(need, 9000)).toBe(false);
  });

  test("display_name wins over hostname in the tree", () => {
    const slots = listWorkspaceSlots([
      { id: "m-1", name: "A.local", display_name: "办公室 Mac", os: "darwin", status: "online", open_workspaces: '["/ws/a"]' },
    ]);
    expect(slots[0].machineName).toBe("办公室 Mac");
  });

  test("a hide ticket stays off the board until a later list agrees", () => {
    const other = { ...base, id: "r-2", status: "completed" };
    const waiting = applyHideTickets([base, other], new Map([[base.id, "wait"]]));
    expect(waiting.rows.map((r) => r.id)).toEqual(["r-2"]);
    expect(waiting.tickets.get(base.id)).toBe("wait");
    const stale = applyHideTickets([base, other], new Map([[base.id, "seen"]]));
    expect(stale.rows.map((r) => r.id)).toEqual(["r-2"]);
    expect(stale.tickets.get(base.id)).toBe("seen");
    const agreed = applyHideTickets([other], stale.tickets);
    expect(agreed.rows.map((r) => r.id)).toEqual(["r-2"]);
    expect(agreed.tickets.size).toBe(0);
  });

  test("canArchiveRun forbids live statuses", () => {
    expect(canArchiveRun({ status: "running" })).toBe(false);
    expect(canArchiveRun({ status: "queued" })).toBe(false);
    expect(canArchiveRun({ status: "completed" })).toBe(true);
    expect(isHubArchived({ archived_at: 9 })).toBe(true);
    expect(isHubArchived({ archived_at: null })).toBe(false);
  });

  test("canRetryRun only for error / unknown / aborted", () => {
    expect(canRetryRun({ status: "error" })).toBe(true);
    expect(canRetryRun({ status: "unknown" })).toBe(true);
    expect(canRetryRun({ status: "aborted" })).toBe(true);
    expect(canRetryRun({ status: "cancelled" })).toBe(false);
    expect(canRetryRun({ status: "completed" })).toBe(false);
    expect(canRetryRun({ status: "running" })).toBe(false);
  });
});

describe("workspaceFolderName", () => {
  test("posix and windows paths both show the last folder", () => {
    expect(workspaceFolderName("/Users/apple/Desktop/desk")).toBe("desk");
    expect(workspaceFolderName("C:\\Users\\apple\\Desktop\\desk")).toBe("desk");
    expect(workspaceFolderName("C:\\Users\\apple\\Desktop\\desk\\")).toBe("desk");
    expect(workspaceFolderName("/ws/a")).toBe("a");
  });
  test("falls back to the original string when there is no folder segment", () => {
    expect(workspaceFolderName("/")).toBe("/");
    expect(workspaceFolderName("desk")).toBe("desk");
  });
});

describe("workspaceHasLiveRun", () => {
  test("true for in-flight statuses, false after terminal", () => {
    expect(workspaceHasLiveRun([{ ...base, status: "running" }])).toBe(true);
    expect(workspaceHasLiveRun([{ ...base, status: "queued" }])).toBe(true);
    expect(workspaceHasLiveRun([{ ...base, status: "dispatched" }])).toBe(true);
    expect(workspaceHasLiveRun([{ ...base, status: "completed" }])).toBe(false);
    expect(workspaceHasLiveRun([{ ...base, status: "error" }, { ...base, id: "r-2", status: "running" }])).toBe(true);
    expect(workspaceHasLiveRun([])).toBe(false);
  });
});

describe("resolveSelectedWorkspace", () => {
  const onlineA = {
    machineId: "m-1", machineName: "A", os: "darwin", root: "/ws/a", online: true, cdpReady: true,
  };
  const onlineB = {
    machineId: "m-2", machineName: "B", os: "darwin", root: "/ws/b", online: true, cdpReady: true,
  };
  const keyA = encodeWorkspaceKey("m-1", "/ws/a");
  const keyB = encodeWorkspaceKey("m-2", "/ws/b");

  test("keeps selected when the slot is still listed", () => {
    expect(resolveSelectedWorkspace([onlineA, onlineB], keyA, null)).toBe(keyA);
  });

  test("snaps to first online slot when selected vanished and no run is open", () => {
    expect(resolveSelectedWorkspace([onlineB], keyA, null)).toBe(keyB);
  });

  test("keeps vanished workspace when the open card belongs to it", () => {
    expect(resolveSelectedWorkspace(
      [onlineB],
      keyA,
      { machine_id: "m-1", workspace_root: "/ws/a" },
    )).toBe(keyA);
  });

  test("does not ghost when the open card is a different workspace", () => {
    expect(resolveSelectedWorkspace(
      [onlineB],
      keyA,
      { machine_id: "m-2", workspace_root: "/ws/b" },
    )).toBe(keyB);
  });

  test("returns null when nothing is listed and there is no ghost", () => {
    expect(resolveSelectedWorkspace([], keyA, null)).toBeNull();
  });
});

describe("extensionLagNotice", () => {
  test("0.4.18 behind 0.4.21 names both versions", () => {
    expect(extensionLagNotice("0.4.18", "0.4.21")).toBe("扩展 0.4.18，需 0.4.21（Ask / Build）");
  });

  test("equal or newer is silent", () => {
    expect(extensionLagNotice("0.4.21", "0.4.21")).toBeNull();
    expect(extensionLagNotice("0.4.22", "0.4.21")).toBeNull();
    expect(extensionLagNotice("0.5.0", "0.4.21")).toBeNull();
  });

  test("missing or junk version is silent", () => {
    expect(extensionLagNotice(null, "0.4.21")).toBeNull();
    expect(extensionLagNotice("", "0.4.21")).toBeNull();
    expect(extensionLagNotice("dev", "0.4.21")).toBeNull();
  });

  test("required version tracks the shipped vsix", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../../../extension/package.json"), "utf8")) as { version: string };
    expect(REQUIRED_EXTENSION_VERSION).toBe(pkg.version);
  });
});

describe("reloadPendingForMachine", () => {
  test("scoped pending only lights that machine", () => {
    const pending = { action: "now" as const, machineId: "m-win" };
    expect(reloadPendingForMachine(pending, "m-win", true)).toBe("now");
    expect(reloadPendingForMachine(pending, "m-mac", true)).toBeNull();
  });

  test("fleet pending follows needed, not every online machine", () => {
    const pending = { action: "when-idle" as const };
    expect(reloadPendingForMachine(pending, "m-win", true)).toBe("when-idle");
    expect(reloadPendingForMachine(pending, "m-mac", false)).toBeNull();
    expect(reloadPendingForMachine(null, "m-win", true)).toBeNull();
  });
});

describe("board SSE refresh filter", () => {
  test("refreshes machine/run status edges, not jsonl run.event", () => {
    expect(BOARD_SSE_DEBOUNCE_MS).toBe(250);
    expect(boardSseShouldRefresh(JSON.stringify({ type: "machine.updated" }))).toBe(true);
    expect(boardSseShouldRefresh(JSON.stringify({ type: "run.status" }))).toBe(true);
    expect(boardSseShouldRefresh(JSON.stringify({ type: "run.archived" }))).toBe(true);
    expect(boardSseShouldRefresh(JSON.stringify({ type: "run.ask" }))).toBe(true);
    expect(boardSseShouldRefresh(JSON.stringify({ type: "run.outbound" }))).toBe(true);
    expect(boardSseShouldRefresh(JSON.stringify({ type: "run.event" }))).toBe(false);
    expect(boardSseShouldRefresh("not-json")).toBe(false);
  });

  test("resume stall copy matches only Cursor's no-progress stop", () => {
    expect(resumeStallCopy(RESUME_STALL_REASON)).toContain("本机 Resume");
    expect(resumeStallCopy(RESUME_STALL_REASON)).toContain("发一条续聊");
    expect(resumeStallCopy("error")).toBeNull();
    expect(resumeStallCopy(null)).toBeNull();
  });

  test("App.tsx filters and debounces the board EventSource", () => {
    const app = readFileSync(join(import.meta.dir, "../src/App.tsx"), "utf8");
    expect(app).toContain("boardSseShouldRefresh");
    expect(app).toContain("BOARD_SSE_DEBOUNCE_MS");
    expect(app).not.toMatch(/es\.onmessage = \(\) => refresh\(\)/);
  });
});
