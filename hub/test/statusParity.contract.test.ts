/**
 * 执行态契约白名单（行为，不锁实现细节）。
 * 通过 = 产品目标成立；失败 = 回归，不得用旁路补丁糊弄。
 */
import { describe, expect, test } from "bun:test";
import {
  STOP_RESEND_MAX, composerIdleStopStatus, composerTreeBusy, composerTurnInFlight, emptyCursor,
  isUserAbortedComposer, parseComposer, planComposerTick,
  shouldHoldStopBeforeTurnLived, unlatchForStopResend,
  type ComposerBubble, type ComposerView,
} from "../src/composerDb";
import { shouldAdoptComposer } from "../src/composerAdopt";
import { decideStop, retiredAfterRearm } from "../src/generationOwnership";
import { ALERT_STATUSES, ALERT_TITLE, isAlertStatus, operatorNotifyKey } from "../src/alertNotify";
import { LIVE_STATUSES } from "../src/runStatus";
import * as webNotify from "../web/src/completionNotify";
import * as relayNotify from "../../relay/src/notifyEdge";

function bubble(partial: Partial<ComposerBubble> & { id: string }): ComposerBubble {
  return {
    type: 2, text: "", thinking: "", toolName: "", toolStatus: "", subagentComposerId: "", requestId: "",
    ...partial,
  };
}

function snap(partial: Partial<ComposerView> & { cid: string }): ComposerView {
  return { status: "generating", generationId: "gen-1", subagentIds: [], bubbles: [], ...partial };
}

describe("status parity contracts", () => {
  test("C1: busy when generating / Ask / plan / (ura+live gen); sticky ura alone idle", () => {
    expect(composerTurnInFlight({ status: "generating" })).toBe(true);
    expect(composerTurnInFlight({ status: "none", hasBlockingPendingActions: true })).toBe(true);
    expect(composerTurnInFlight({ status: "none", hasPendingPlan: true })).toBe(true);
    expect(composerTurnInFlight({ status: "aborted", hasBlockingPendingActions: true })).toBe(false);
    expect(composerTurnInFlight({ status: "completed", generationId: "uuid-left" })).toBe(false);
    // NAL 直接续聊：aborted + ura + live uuid → busy（手机可收到后续 completed）。
    expect(composerTurnInFlight({
      status: "aborted", unfinishedRunAt: 1_797_218_105_648, generationId: "live",
    })).toBe(true);
    // 旧 Task 子粘滞 ura、无 live uuid → 不得钉父卡。
    expect(composerTurnInFlight({ status: "aborted", unfinishedRunAt: 1_796_966_143_526 })).toBe(false);
    expect(composerTurnInFlight({ status: "aborted", unfinishedRunAt: null, generationId: "uuid" })).toBe(false);
    // 纯通知轮即使磁盘仍是 aborted+ura+uuid，也不得钉 busy（r-dc6e907a）。
    expect(composerTurnInFlight({
      status: "aborted",
      unfinishedRunAt: 1_798_007_816_000,
      generationId: "53b81870-261d-47a9-8b5d-4f9a72fad469",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "开始落地吧", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({
          id: "u2", type: 1, requestId: "53b81870-261d-47a9-8b5d-4f9a72fad469",
          text: "<timestamp>t</timestamp>\n<system_notification>task finished</system_notification>",
        }),
      ],
    })).toBe(false);
    // 后台任务完成气泡附带 Briefly inform 时，同样不得钉 busy（r-f7b200f9）。
    expect(composerTurnInFlight({
      status: "aborted",
      unfinishedRunAt: 1_798_080_138_390,
      generationId: "2e768521-6d36-469c-9ecd-7ffddf7c51d2",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "拉取一下最新的Findesk", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({
          id: "u2", type: 1, requestId: "",
          simulated: true, simulatedReason: 3,
          text: "<timestamp>t</timestamp>\n<system_notification>task notified</system_notification>\n<user_query>Briefly inform the user about the task result.</user_query>",
        }),
      ],
    })).toBe(false);
    // 同一通知气泡：lastRun RUNNING 才 busy，COMPLETED 才 idle（r-1b059366）。
    const live = "f3b69656-4a63-437d-8858-0848579d52a5";
    const notice = [
      bubble({ id: "u1", type: 1, text: "继续", requestId: "g-old" }),
      bubble({
        id: "u2", type: 1, requestId: "",
        simulated: true, simulatedReason: 3,
        text: "<timestamp>t</timestamp>\n<system_notification>task notified</system_notification>\n<user_query>Briefly inform the user about the task result.</user_query>",
      }),
    ];
    expect(composerTurnInFlight({
      status: "aborted",
      unfinishedRunAt: 1_798_112_571_219,
      generationId: live,
      lastRun: { runId: live, status: 1 },
      bubbles: notice,
    })).toBe(true);
    expect(composerTurnInFlight({
      status: "aborted",
      unfinishedRunAt: 1_798_112_571_219,
      generationId: live,
      lastRun: { runId: live, status: 2 },
      bubbles: notice,
    })).toBe(false);
  });

  test("C2: matching live stop applies; late retired/mismatch ignored only while live exists", () => {
    const cid = "cid";
    const g = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const other = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    expect(decideStop({
      stopCid: cid, runConversationId: cid, stopGenerationId: g, liveGenerationId: g,
      hasHubFollowup: true, retired: [],
    })).toEqual({ action: "apply" });
    expect(decideStop({
      stopCid: cid, runConversationId: cid, stopGenerationId: g, liveGenerationId: other,
      hasHubFollowup: true, retired: [],
    }).action).toBe("ignore");
    expect(decideStop({
      stopCid: cid, runConversationId: cid, stopGenerationId: g, liveGenerationId: other,
      hasHubFollowup: true, retired: [g],
    }).action).toBe("ignore");
    // 无 live：retired stop 仍 apply（假 loading 根因）。
    expect(decideStop({
      stopCid: cid, runConversationId: cid, stopGenerationId: g, liveGenerationId: null,
      hasHubFollowup: true, retired: [g],
    })).toEqual({ action: "apply", audit: "STOP_UNARMED" });
  });

  test("C3: follow-up on stale completed shell does not stop before this turn lived", () => {
    const prior = emptyCursor();
    prior.users = ["u1"];
    prior.assistants = ["a1"];
    prior.assistantText = { a1: "done" };
    prior.generationId = "gen-1";
    prior.armedGen = "gen-1";
    prior.sawGeneration = true;
    prior.livedGens = ["gen-1"];
    prior.stopped = true;
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({ id: "u2", type: 1, text: "先复述", requestId: "gen-2" }),
      ],
    }), [], prior);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(cursor.stopped).toBe(false);
  });

  test("C3b: new user while uuid still equals prior gen does not stop before lived", () => {
    const prior = emptyCursor();
    prior.users = ["u1"];
    prior.assistants = ["a1"];
    prior.assistantText = { a1: "done" };
    prior.generationId = "gen-1";
    prior.armedGen = "gen-1";
    prior.sawGeneration = true;
    prior.livedGens = ["gen-1"];
    prior.stopped = true;
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({ id: "u2", type: 1, text: "续一句", requestId: "gen-2" }),
      ],
    }), [], prior);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(cursor.stopped).toBe(false);
  });

  test("C4: stop resend unlatch is bounded", () => {
    let c = emptyCursor();
    c.stopped = true;
    for (let i = 0; i < STOP_RESEND_MAX; i++) {
      const u = unlatchForStopResend(c, "live");
      expect(u.allowed).toBe(true);
      c = { ...u.cursor, stopped: true };
    }
    expect(unlatchForStopResend(c, "live").allowed).toBe(false);
  });

  test("C6: open Task subagent blocks parent stop (middleware false-complete)", () => {
    const parent = snap({
      cid: "parent",
      status: "aborted",
      generationId: null,
      subagentIds: ["child-1"],
      bubbles: [
        bubble({ id: "u", type: 1, text: "do ui", requestId: "g1" }),
        bubble({ id: "a", type: 2, text: "delegating", turnDurationMs: 10, subagentComposerId: "child-1" }),
      ],
    });
    const child: ComposerView = {
      cid: "child-1",
      status: "generating",
      generationId: "cg1",
      subagentIds: [],
      bubbles: [
        bubble({ id: "c1", type: 2, text: "still rewriting css…" }),
      ],
    };
    const prior = emptyCursor();
    prior.users = ["u"];
    prior.assistants = ["a"];
    prior.assistantText = { a: "delegating" };
    prior.sawGeneration = true;
    prior.livedGens = ["g1"];
    prior.armedGen = "g1";
    prior.generationId = "g1";
    prior.children = { "child-1": { texts: [], closed: false } };
    const { events, cursor } = planComposerTick(parent, [child], prior);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(cursor.stopped).toBe(false);
    expect(events.some((e) => e.source === "subagent-transcript")).toBe(true);
  });

  test("C6b: idle Task child (even if closed sticky false) does not block parent stop", () => {
    const parent = snap({
      cid: "parent",
      status: "aborted",
      generationId: null,
      subagentIds: ["child-1"],
      bubbles: [
        bubble({ id: "u", type: 1, text: "do ui", requestId: "g1" }),
        bubble({ id: "a", type: 2, text: "delegating", turnDurationMs: 10, subagentComposerId: "child-1" }),
      ],
    });
    const child: ComposerView = {
      cid: "child-1",
      status: "aborted",
      generationId: "cg1",
      subagentIds: [],
      bubbles: [
        bubble({ id: "c1", type: 2, text: "done text still growing in db…" }),
      ],
    };
    const prior = emptyCursor();
    prior.users = ["u"];
    prior.assistants = ["a"];
    prior.assistantText = { a: "delegating" };
    prior.sawGeneration = true;
    prior.livedGens = ["g1"];
    prior.armedGen = "g1";
    prior.generationId = "g1";
    // closed 粘滞 false 也不得挡停——只认子 inFlight。
    prior.children = { "child-1": { texts: ["earlier"], closed: false } };
    const { events, cursor } = planComposerTick(parent, [child], prior);
    expect(events.find((e) => e.hook === "stop")?.payload.status).toBe("completed");
    expect(cursor.stopped).toBe(true);
  });

  test("C5: alert constants are single-sourced across hub/web and relay", () => {
    expect([...webNotify.ALERT_STATUSES]).toEqual([...ALERT_STATUSES]);
    expect([...relayNotify.ALERT_STATUSES]).toEqual([...ALERT_STATUSES]);
    expect(webNotify.ALERT_TITLE.completed).toBe(ALERT_TITLE.completed);
    expect(relayNotify.ALERT_TITLE.aborted).toBe(ALERT_TITLE.aborted);
    expect(isAlertStatus("completed")).toBe(true);
    expect(operatorNotifyKey({ alertPrompt: "a", prompt: "b" })).toBe("a\nb");
    expect(LIVE_STATUSES).toContain("running");
  });

  test("C7: Cursor-native continue — busy while ura+gen, idle stop completed for notify", () => {
    const prior = emptyCursor();
    prior.users = ["u1"];
    prior.assistants = ["a1"];
    prior.assistantText = { a1: "done" };
    prior.generationId = "g-old";
    prior.armedGen = "g-old";
    prior.sawGeneration = true;
    prior.livedGens = ["g-old"];
    prior.stopped = true;

    const midSnap = snap({
      cid: "cid-nal",
      status: "aborted",
      generationId: "g-new",
      unfinishedRunAt: 1_797_218_105_648,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "old", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({ id: "u2", type: 1, text: "continue in Cursor", requestId: "g-new" }),
        bubble({ id: "a2", type: 2, text: "working…" }),
      ],
    });
    expect(composerTreeBusy(midSnap, [])).toBe(true);
    const mid = planComposerTick(midSnap, [], { ...prior, stopped: false }, "g-new");
    expect(mid.events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(mid.cursor.stopped).toBe(false);

    const doneSnap = snap({
      cid: "cid-nal",
      status: "aborted",
      generationId: null,
      unfinishedRunAt: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "old", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({ id: "u2", type: 1, text: "continue in Cursor", requestId: "g-new" }),
        bubble({ id: "a2", type: 2, text: "finished answer", turnDurationMs: 20 }),
      ],
    });
    expect(composerTreeBusy(doneSnap, [])).toBe(false);
    const done = planComposerTick(doneSnap, [], mid.cursor, "g-new");
    expect(done.events.find((e) => e.hook === "stop")?.payload.status).toBe("completed");
    expect(done.cursor.stopped).toBe(true);
  });

  test("C8: reopen arm prefers Cursor uuid (lift out of retired); new operator key re-notifies", () => {
    const prefer = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    const prev = "dddddddd-dddd-dddd-dddd-dddddddddddd";
    expect(retiredAfterRearm([prefer, "other"], prefer, prev)).toEqual(["other", prev]);
    expect(operatorNotifyKey({ alertPrompt: "round1", prompt: "p" }))
      .not.toBe(operatorNotifyKey({ alertPrompt: "round2", prompt: "p" }));
  });

  test("C9: Cursor-native adopt gate — busy unbound main only (see composerAdopt.test)", () => {
    expect(shouldAdoptComposer({
      isSubagent: false, alreadyBound: false, workspaceOpen: true,
      pendingDispatchInWorkspace: false, busy: true, firstUserText: "hi",
    })).toBe(true);
    expect(shouldAdoptComposer({
      isSubagent: true, alreadyBound: false, workspaceOpen: true,
      pendingDispatchInWorkspace: false, busy: true, firstUserText: "hi",
    })).toBe(false);
  });

  test("C10: hold stop only before turn lived; empty openReq uses hub live not stale armedGen", () => {
    const base = {
      freshWork: false, settledOk: false, turnError: false, status: "completed",
    };
    // 先复述：新 requestId 尚未 lived → 挡停
    expect(shouldHoldStopBeforeTurnLived({
      ...base, openReq: "gen-2", livedGens: ["gen-1"], liveGenerationId: "hub-live",
    })).toBe(true);
    // 本轮 requestId 已 lived → 放行
    expect(shouldHoldStopBeforeTurnLived({
      ...base, openReq: "gen-2", livedGens: ["gen-1", "gen-2"], liveGenerationId: "gen-2",
    })).toBe(false);
    // 中途 steer 空 requestId + hub live 已 lived → 放行（不得永久转圈）
    expect(shouldHoldStopBeforeTurnLived({
      ...base, openReq: "", livedGens: ["ed35-live"], liveGenerationId: "ed35-live",
    })).toBe(false);
    // 终态壳上新空句、无 hub live lived → 仍挡（防一发送就结束）
    expect(shouldHoldStopBeforeTurnLived({
      ...base, openReq: "", livedGens: ["gen-1"], liveGenerationId: null,
    })).toBe(true);
    // Windows 续聊：openReq 仍是上一轮已 lived，hub live 尚未 lived → 挡（防提前收口）
    expect(shouldHoldStopBeforeTurnLived({
      ...base, openReq: "gen-1", livedGens: ["gen-1"], liveGenerationId: "hub-live",
    })).toBe(true);
  });

  test("C10b: mid-steer empty requestId then Cursor completed must stop on hub live", () => {
    const live = "ed35fc6f-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const prior = emptyCursor();
    prior.users = ["u1", "u2"];
    prior.assistants = ["a1", "t1"];
    prior.assistantText = { a1: "working", t1: "tool done" };
    prior.thoughts = ["th1"];
    prior.tools = ["tool1"];
    prior.generationId = live;
    prior.armedGen = live;
    prior.sawGeneration = true;
    prior.livedGens = [live];
    prior.stopped = false;
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-nal",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "动手", requestId: live }),
        bubble({ id: "th1", thinking: "…" }),
        bubble({ id: "tool1", toolName: "Shell", toolStatus: "completed", toolInput: { command: "x" } }),
        bubble({ id: "a1", type: 2, text: "working", turnDurationMs: 10 }),
        bubble({ id: "u2", type: 1, text: "我插一句…", requestId: "" }),
        bubble({ id: "t1", type: 2, text: "tool done", turnDurationMs: 20 }),
      ],
    }), [], prior, live);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: live,
    });
    expect(cursor.stopped).toBe(true);
  });

  test("C11: disk aborted shell with empty abortReason is not a user abort", () => {
    expect(isUserAbortedComposer({ status: "aborted", abortReason: "" })).toBe(false);
    expect(isUserAbortedComposer({ status: "aborted" })).toBe(false);
    expect(composerIdleStopStatus({
      status: "aborted",
      abortReason: "",
      lastRun: { runId: "gen-1", status: 2 },
    })).toBe("completed");
    const view = parseComposer("cid-1", {
      status: "aborted",
      abortReason: "",
      chatGenerationUUID: "",
    }, []);
    expect(view?.abortReason).toBe("");
    expect(isUserAbortedComposer(view!)).toBe(false);
  });

  test("C11b: user abort needs abortReason user or remote_control, even when a reply exists", () => {
    expect(isUserAbortedComposer({ status: "aborted", abortReason: "user" })).toBe(true);
    expect(isUserAbortedComposer({ status: "aborted", abortReason: "remote_control" })).toBe(true);
    expect(composerIdleStopStatus({ status: "aborted", abortReason: "user" })).toBe("aborted");
    expect(composerIdleStopStatus({ status: "aborted", abortReason: "error" })).toBe("error");
    expect(composerIdleStopStatus({
      status: "aborted",
      abortReason: "",
      lastRun: { runId: "gen-1", status: 3 },
    })).toBe("error");
  });

  test("C11c: lastRun COMPLETED notification turn with no new body stops completed, not aborted", () => {
    const live = "f3b69656-4a63-437d-8858-0848579d52a5";
    const inform = "<timestamp>t</timestamp>\n<system_notification>task notified</system_notification>\n<user_query>Briefly inform the user about the task result.</user_query>";
    const hung = snap({
      cid: "cid-1",
      status: "aborted",
      abortReason: "",
      generationId: live,
      unfinishedRunAt: 1_798_112_571_219,
      lastRun: { runId: live, status: 2, finishedAtMs: 1_798_112_580_000 },
      bubbles: [
        bubble({ id: "u1", type: 1, text: "启动工程", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "工程已启动。", turnDurationMs: 10 }),
        bubble({
          id: "u2", type: 1, text: inform, requestId: "",
          simulated: true, simulatedReason: 3,
        }),
      ],
    });
    expect(composerTurnInFlight(hung)).toBe(false);
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "g-old",
      bubbles: hung.bubbles.slice(0, 2),
    }), [], emptyCursor()).cursor;
    const stopped = planComposerTick(hung, [], armed);
    expect(stopped.events.find((e) => e.hook === "stop")?.payload.status).toBe("completed");
  });

  test("C11d: abortReason user stops aborted even after a reply", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      bubbles: [bubble({ id: "u", type: 1, text: "hi" })],
    }), [], emptyCursor()).cursor;
    const stopped = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      abortReason: "user",
      generationId: null,
      bubbles: [
        bubble({ id: "u", type: 1, text: "hi" }),
        bubble({ id: "a", type: 2, text: "partial reply" }),
      ],
    }), [], armed);
    expect(stopped.events.find((e) => e.hook === "stop")?.payload.status).toBe("aborted");
  });
});
