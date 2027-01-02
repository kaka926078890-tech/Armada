import { describe, expect, test, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "fs";
import { hostname, tmpdir } from "os";
import { join } from "path";
import { TRANSCRIPT_BIND_WINDOW_MS } from "../../extension/src/transcriptBind";
import {
  STOP_RESEND_MAX, cheapComposerTreeBusy, composerBindAnchor, composerErrorText, composerFeedWatches, composerTickView, composerTurnInFlight, cursorFromEmitted, dispatchUserText, emptyComposerReadCache, emptyCursor, matchComposer, matchComposerByCreatedAt, parseComposer, planComposerTick, readComposerHead, readComposerTurnInFlight, readComposerView, readHeaderCandidates, seedCursor, unlatchForStopResend,
  type ComposerBubble, type ComposerView,
} from "../src/composerDb";
import { createServer, type HubServer } from "../src/index";

function bubble(partial: Partial<ComposerBubble> & { id: string }): ComposerBubble {
  return {
    type: 2, text: "", thinking: "", toolName: "", toolStatus: "", subagentComposerId: "", requestId: "",
    ...partial,
  };
}

const CURSOR_GEN = "6bc4f02c-7ae3-4e80-a2b3-b8f613605ee7";

function stoppedAfterFirstTurn() {
  return cursorFromEmitted([
    { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "first", bubble_id: "u1", generation_id: "gen-1", conversation_id: "cid-1" } },
    { source: "db", hook: "afterAgentResponse", payload: { text: "done once", bubble_id: "a1", generation_id: "gen-1", conversation_id: "cid-1" } },
    { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-1", conversation_id: "cid-1" } },
  ]);
}

function snap(partial: Partial<ComposerView> & { cid: string }): ComposerView {
  return { status: "generating", generationId: "gen-1", subagentIds: [], bubbles: [], ...partial };
}

/** Cursor `conversationState` is `~` + base64(protobuf). Field 52 is lastRun. */
function encodeConversationStateLastRun(runId: string, status: number, startedAtMs: number, finishedAtMs?: number): string {
  const runIdBytes = Buffer.from(runId, "utf8");
  const inner: number[] = [0x0a, runIdBytes.length, ...runIdBytes, 0x10, status];
  const started = encodeVarint(startedAtMs);
  inner.push(0x18, ...started);
  if (typeof finishedAtMs === "number") inner.push(0x20, ...encodeVarint(finishedAtMs));
  const outer = [0xa2, 0x03, inner.length, ...inner];
  return `~${Buffer.from(outer).toString("base64")}`;
}

function encodeVarint(n: number): number[] {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
}

describe("composer table plan", () => {
  test("a cold replay does not arm tools that belong to a closed turn", () => {
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-open",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-old" }),
        bubble({ id: "old-tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo old" } }),
        bubble({ id: "u2", type: 1, text: "second", requestId: "gen-open" }),
        bubble({ id: "open-tool", toolName: "Shell", toolStatus: "loading", toolInput: { command: "echo now" } }),
      ],
    }), [], emptyCursor());
    const tools = events.filter((e) => e.hook === "preToolUse");
    expect(tools.map((e) => e.payload.bubble_id)).toEqual(["old-tool", "open-tool"]);
    expect(tools[0]?.payload.generation_id).toBeUndefined();
    expect(tools[1]?.payload).toMatchObject({ generation_id: "gen-open" });
    expect(events.filter((e) => e.hook === "beforeSubmitPrompt").map((e) => e.payload.generation_id))
      .toEqual(["gen-old", "gen-open"]);
  });

  test("a user bubble BSP carries Cursor selectedImages and richText mentions", () => {
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: [
        bubble({
          id: "u1",
          type: 1,
          text: "@hualong/ai-web/sdk-chatkit 帮我看看",
          requestId: "gen-1",
          imagePaths: ["/tmp/cursor-shot.png"],
          mentions: [{ text: "hualong/ai-web/sdk-chatkit", name: "sdk-chatkit", kind: "folder" }],
        }),
      ],
    }), [], emptyCursor());
    const bsp = events.find((e) => e.hook === "beforeSubmitPrompt");
    expect(bsp?.payload.image_paths).toEqual(["/tmp/cursor-shot.png"]);
    expect(bsp?.payload.mentions).toEqual([
      { text: "hualong/ai-web/sdk-chatkit", name: "sdk-chatkit", kind: "folder" },
    ]);
  });

  test("a simulated background-task bubble is still a BSP and carries Cursor's reason", () => {
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "看看", requestId: "gen-0" }),
        bubble({
          id: "sim",
          type: 1,
          text: "<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
          requestId: "gen-1",
          simulated: true,
          simulatedReason: 3,
        }),
      ],
    }), [], emptyCursor());
    const marked = events.find((e) => e.hook === "beforeSubmitPrompt" && e.payload.bubble_id === "sim");
    expect(marked?.payload.simulated).toBe(true);
    expect(marked?.payload.simulated_reason).toBe(3);
    const plain = events.find((e) => e.hook === "beforeSubmitPrompt" && e.payload.bubble_id === "u1");
    expect(plain?.payload.simulated).toBeUndefined();
  });

  test("a background-task bubble forwards Cursor's notification title and suppress flag", () => {
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "看看", requestId: "gen-0" }),
        bubble({
          id: "sim",
          type: 1,
          text: "<user_query>Briefly inform the user about the task result.</user_query>",
          requestId: "gen-1",
          simulated: true,
          simulatedReason: 3,
          simulatedTitle: "Check empty excerpts and reextract samples",
        }),
      ],
    }), [], emptyCursor());
    const marked = events.find((e) => e.hook === "beforeSubmitPrompt" && e.payload.bubble_id === "sim");
    expect(marked?.payload.simulated_title).toBe("Check empty excerpts and reextract samples");
    expect(marked?.payload.simulated_suppress_ui).toBeUndefined();
  });

  test("readComposerView keeps isSimulatedMsg on the bubble", () => {
    const db = new Database(":memory:");
    const cid = "sim-cid";
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "completed",
      chatGenerationUUID: "",
      fullConversationHeadersOnly: [{ bubbleId: "real" }, { bubbleId: "sim" }],
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:real`, JSON.stringify({
      type: 1, text: "看看",
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:sim`, JSON.stringify({
      type: 1,
      text: "<user_query>Briefly inform the user about the task result.</user_query>",
      isSimulatedMsg: true,
      simulatedMsgReason: 3,
      simulatedMessageMetadata: {
        title: "Check empty excerpts and reextract samples",
        taskId: "421000",
      },
    }));
    const view = readComposerView(db, cid);
    const sim = view?.bubbles.find((b) => b.id === "sim");
    const real = view?.bubbles.find((b) => b.id === "real");
    expect(sim?.simulated).toBe(true);
    expect(sim?.simulatedReason).toBe(3);
    expect(sim?.simulatedTitle).toBe("Check empty excerpts and reextract samples");
    expect(real?.simulated).toBeUndefined();
    db.close();
  });

  test("readComposerView keeps selectedImages paths and richText mentions", () => {
    const db = new Database(":memory:");
    const cid = "media-cid";
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "completed",
      fullConversationHeadersOnly: [{ bubbleId: "u1" }],
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:u1`, JSON.stringify({
      type: 1,
      text: "@hualong/ai-web/sdk-chatkit 帮我看看",
      context: {
        selectedImages: [{ uuid: "img", path: "/tmp/cursor-shot.png" }],
      },
      richText: JSON.stringify({
        root: {
          children: [{
            children: [
              { type: "mention", text: "hualong/ai-web/sdk-chatkit", mentionName: "sdk-chatkit", typeaheadType: "folder" },
              { type: "text", text: " 帮我看看" },
            ],
          }],
        },
      }),
    }));
    const view = readComposerView(db, cid);
    const user = view?.bubbles.find((b) => b.id === "u1");
    expect(user?.imagePaths).toEqual(["/tmp/cursor-shot.png"]);
    expect(user?.mentions).toEqual([
      { text: "hualong/ai-web/sdk-chatkit", name: "sdk-chatkit", kind: "folder" },
    ]);
    db.close();
  });

  // aborted 壳 + 未 lived 的 uuid：续聊刚开轮，不得当拍 stop（否则进「已取消」）。
  test("an aborted turn with lingering uuid does not stop before the gen lived as generating", () => {
    const view = snap({
      cid: "cid-1",
      status: "aborted",
      bubbles: [
        bubble({ id: "u", type: 1, text: "do the thing" }),
        bubble({ id: "t", thinking: "looking" }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "loading", toolInput: { command: "sleep 1" } }),
      ],
    });
    const { events, cursor } = planComposerTick(view, [], emptyCursor());
    expect(events.map((e) => e.hook)).toEqual(["beforeSubmitPrompt", "afterAgentThought", "preToolUse"]);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(cursor.generationId).toBe("gen-1");
    expect(cursor.stopped).toBe(false);
  });

  test("a generating turn with chatGenerationUUID does not stop while tools load", () => {
    const view = snap({
      cid: "cid-1",
      status: "generating",
      bubbles: [
        bubble({ id: "u", type: 1, text: "do the thing" }),
        bubble({ id: "t", thinking: "looking" }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "loading", toolInput: { command: "sleep 1" } }),
      ],
    });
    const { events, cursor } = planComposerTick(view, [], emptyCursor());
    expect(events.map((e) => e.hook)).toEqual(["beforeSubmitPrompt", "afterAgentThought", "preToolUse"]);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(cursor.stopped).toBe(false);
  });

  // r-e07d45c5: Windows bind reads the user row before chatGenerationUUID exists.
  // Status is still "", "none", or "completed". That snapshot is not a finished turn.
  test("a new user with no chatGenerationUUID does not stop while status is still idle", () => {
    const user = bubble({
      id: "8e50237c-372e-4d64-87a6-60bfc37e3f08",
      type: 1,
      text: "任务明明已经派发成功并在正常执行，但为什么显示了异常？原因是什么？",
      requestId: "95556b84-5c23-485b-aab6-8e5d0cc77372",
    });
    for (const status of ["", "none", "completed"]) {
      const first = planComposerTick(snap({
        cid: "0ed11b82-8b27-4e72-a133-bd388fc5cd2c",
        status,
        generationId: null,
        bubbles: [user],
      }), [], emptyCursor());
      expect(first.events.map((e) => e.hook)).toEqual(["beforeSubmitPrompt"]);
      expect(first.cursor.stopped).toBe(false);
      const live = planComposerTick(snap({
        cid: "0ed11b82-8b27-4e72-a133-bd388fc5cd2c",
        status: "generating",
        generationId: "95556b84-5c23-485b-aab6-8e5d0cc77372",
        bubbles: [
          user,
          bubble({ id: "tool", toolName: "glob_file_search", toolStatus: "loading" }),
        ],
      }), [], first.cursor);
      expect(live.events.map((e) => e.hook)).toEqual(["preToolUse"]);
      expect(live.cursor.stopped).toBe(false);
    }
  });

  // Glass sidebar (c0n): aborted + lingering uuid is idle. A turn that already
  // wrote a reply closes even when chatGenerationUUID has not cleared yet.
  test("an aborted composer with a finished reply stops while chatGenerationUUID remains", () => {
    const user = bubble({ id: "u", type: 1, text: "那就测试", requestId: "gen-1" });
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "gen-1",
      bubbles: [
        user,
        bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
        bubble({ id: "s32", type: 2, text: "补测跑完了。", turnDurationMs: 219447 }),
      ],
    }), [], emptyCursor());
    expect(events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "补测跑完了。")).toBe(true);
    expect(cursor.stopped).toBe(true);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-1",
    });
  });

  // r-7d236cbc: mid-turn abort left chatGenerationUUID. Sidebar is idle; the gen
  // already lived as generating / has tool work — close without waiting forever.
  test("an aborted composer stops after the generation lived even when chatGenerationUUID remains", () => {
    const gen = "6c5caa7b-13cf-4c88-8d17-04d272702129";
    const userId = "e1ffe550-1b81-4266-93c0-e60bebac066d";
    const open = [
      bubble({ id: "u-pack", type: 1, text: "forcebuild打一个安装包给我", requestId: "6754adb7-e3d6-4bce-96f8-d8c3f9e5547c" }),
      bubble({ id: "a-pack", type: 2, text: "中国联通 0.1.7 已打完", turnDurationMs: 800000 }),
      bubble({ id: userId, type: 1, text: "代码推送并上传到77服务器", requestId: gen }),
      bubble({ id: `${userId}/t:call-1`, toolName: "Shell", toolStatus: "completed", toolInput: { command: "git status" } }),
      bubble({ id: `${userId}/s:14`, type: 2, thinking: "将使用 scp 上传到 77 服务器", text: "" }),
    ];
    const armed = planComposerTick(snap({
      cid: "f5560b93-d435-4a33-8bd6-8e9f03e2690e",
      status: "generating",
      generationId: gen,
      bubbles: open.slice(0, 4),
    }), [], emptyCursor()).cursor;
    expect(armed.stopped).toBe(false);
    expect(armed.livedGens).toContain(gen);

    const { events, cursor } = planComposerTick(snap({
      cid: "f5560b93-d435-4a33-8bd6-8e9f03e2690e",
      status: "aborted",
      abortReason: "user",
      generationId: gen,
      bubbles: open,
    }), [], armed);
    expect(cursor.stopped).toBe(true);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "aborted",
      generation_id: gen,
    });
  });


  // 续聊 aborted 壳、未见 generating：不 stop（避免奇怪「已取消」）。
  test("aborted follow-up without lived work does not stop on the new generation", () => {
    const gen = "14ab724d-26de-4413-8dcf-5e08ec454d26";
    const userId = "26b05d4d-bb5e-4c13-b4a1-aa5d540af54e";
    const first = planComposerTick(snap({
      cid: "8ea65976-2ba5-457d-98b4-00cb9e703ad8",
      status: "aborted",
      generationId: gen,
      bubbles: [
        bubble({ id: userId, type: 1, text: "你看刚才一派发任务就取消", requestId: gen }),
      ],
    }), [], emptyCursor());
    expect(first.events.some((e) => e.hook === "beforeSubmitPrompt")).toBe(true);
    expect(first.events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(first.cursor.stopped).toBe(false);
  });

  // r-6aeaa533：上一轮已 stop，新用户「先复述」落库时 status 仍是 completed、uuid 已空。
  // 不得同拍用旧 armedGen 发 stop:completed（否则 decideStop 对不上 live 或误收口）。
  test("follow-up user on stale completed shell does not stop before this turn lived", () => {
    const prior = stoppedAfterFirstTurn();
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      lastGenerationId: "gen-1",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once", turnDurationMs: 100 }),
        bubble({ id: "u2", type: 1, text: "先复述", requestId: "gen-2" }),
      ],
    }), [], prior);
    expect(events.filter((e) => e.hook === "beforeSubmitPrompt").map((e) => e.payload.prompt)).toEqual(["先复述"]);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(cursor.stopped).toBe(false);
  });

  // review Important：uuid 仍挂着上一轮 gen 时，新用户也不得靠「旧 gen ∈ livedGens」早停。
  test("follow-up user while uuid still equals prior gen does not stop before this turn lived", () => {
    const prior = stoppedAfterFirstTurn();
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once", turnDurationMs: 100 }),
        bubble({ id: "u2", type: 1, text: "续一句", requestId: "gen-2" }),
      ],
    }), [], prior);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(cursor.stopped).toBe(false);
  });

  test("aborted without unfinishedRunAt is not composerTurnInFlight even with leftover blocking flags", () => {
    expect(composerTurnInFlight({
      status: "aborted",
      hasBlockingPendingActions: true,
      hasPendingPlan: true,
    })).toBe(false);
    expect(composerTurnInFlight({
      status: "aborted",
      unfinishedRunAt: 1_700_000_000_000,
      generationId: "live-gen",
    })).toBe(true);
    expect(composerTurnInFlight({
      status: "aborted",
      unfinishedRunAt: 1_700_000_000_000,
    })).toBe(false);
    expect(composerTurnInFlight({ status: "generating" })).toBe(true);
  });

  test("cursorFromEmitted restores livedGens from prior work events", () => {
    const c = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "x", bubble_id: "u", generation_id: "g1" } },
      { source: "db", hook: "afterAgentThought", payload: { text: "t", bubble_id: "s", generation_id: "g1" } },
    ]);
    expect(c.livedGens).toContain("g1");
  });

  test("unlatchForStopResend is bounded", () => {
    let c = emptyCursor();
    c.stopped = true;
    for (let i = 0; i < STOP_RESEND_MAX; i++) {
      const u = unlatchForStopResend(c, "live-g");
      expect(u.allowed).toBe(true);
      expect(u.cursor.stopped).toBe(false);
      expect(u.cursor.armedGen).toBe("live-g");
      c = { ...u.cursor, stopped: true };
    }
    const denied = unlatchForStopResend(c, "live-g");
    expect(denied.allowed).toBe(false);
    expect(denied.cursor.stopResendCount).toBe(STOP_RESEND_MAX);
  });

  // Orphan loading after the gen lived as generating: sidebar idle → still close.
  test("aborted composer with an orphan loading tool stops after the generation lived", () => {
    const gen = "cc0e27f1-9d21-4d1c-af14-5b43d05ffd84";
    const userId = "df4ddb37-e6bb-4208-8fec-7755626f2d6a";
    const open = [
      bubble({ id: userId, type: 1, text: "切换到万悟的分支上去", requestId: gen }),
      bubble({
        id: `${userId}/t:call-1`,
        toolName: "run_terminal_command_v2",
        toolStatus: "loading",
        toolInput: { command: "git switch" },
      }),
    ];
    const armed = planComposerTick(snap({
      cid: "f5560b93-d435-4a33-8bd6-8e9f03e2690e",
      status: "generating",
      generationId: gen,
      bubbles: open,
    }), [], emptyCursor()).cursor;
    const { events, cursor } = planComposerTick(snap({
      cid: "f5560b93-d435-4a33-8bd6-8e9f03e2690e",
      status: "aborted",
      abortReason: "user",
      generationId: gen,
      bubbles: open,
    }), [], armed);
    expect(cursor.stopped).toBe(true);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "aborted",
      generation_id: gen,
    });
  });
  test("clearing the uuid with status completed emits the assistant text and stop for that generation", () => {
    const live = snap({
      cid: "cid-1",
      bubbles: [bubble({ id: "u", type: 1, text: "do the thing" })],
    });
    const armed = planComposerTick(live, [], emptyCursor()).cursor;
    const done = snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u", type: 1, text: "do the thing" }),
        bubble({ id: "a", type: 2, text: "finished" }),
      ],
    });
    const { events } = planComposerTick(done, [], armed);
    const stop = events.find((e) => e.hook === "stop");
    expect(stop?.payload.status).toBe("completed");
    expect(stop?.payload.generation_id).toBe("gen-1");
    expect(events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "finished")).toBe(true);
  });

  // r-4900ac33: reply has turnDurationMs while uuid lingers. Sidebar is idle under
  // aborted — settle and stop; do not wait for uuid clear.
  test("a reply step with turnDurationMs stops while chatGenerationUUID remains", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u", type: 1, text: "那就测试", requestId: "gen-1" }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
        bubble({ id: "s12", type: 2, text: "先看一眼" }),
      ],
    }), [], emptyCursor()).cursor;
    expect(armed.stopped).toBe(false);

    const done = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u", type: 1, text: "那就测试", requestId: "gen-1" }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
        bubble({ id: "s12", type: 2, text: "先看一眼" }),
        bubble({ id: "s32", type: 2, text: "补测跑完了。", turnDurationMs: 219447 }),
      ],
    }), [], armed);
    expect(done.events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "补测跑完了。")).toBe(true);
    expect(done.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-1",
    });
    expect(done.cursor.stopped).toBe(true);
  });

  // r-17a94c8c: chatGenerationUUID stayed a different id from the user requestId.
  // BSP arms the requestId; settled stop under aborted still carries that armed gen.
  test("stop uses the user requestId when chatGenerationUUID is a different id", () => {
    const requestId = "76558d8d-a104-459a-85bb-50e57ce1edc4";
    const uuid = "f5ac0d9f-6652-41e1-ac25-f4f9b8fc2f08";
    const bubbles = [
      bubble({ id: "u", type: 1, text: "你都帮我确认一下", requestId }),
      bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
      bubble({ id: "s1", type: 2, text: "先看一眼" }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1", status: "generating", generationId: uuid, bubbles,
    }), [], emptyCursor());
    expect(armed.events.find((e) => e.hook === "beforeSubmitPrompt")?.payload.generation_id).toBe(requestId);
    expect(armed.cursor.armedGen).toBe(requestId);
    expect(armed.events.some((e) => e.hook === "stop")).toBe(false);

    const done = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: uuid,
      bubbles: [...bubbles, bubble({ id: "s386", type: 2, text: "这一轮已经结束", turnDurationMs: 166890 })],
    }), [], armed.cursor);
    expect(done.events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "这一轮已经结束")).toBe(true);
    expect(done.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: requestId,
    });
    expect(done.cursor.stopped).toBe(true);
  });
  test("an in-progress step without turnDurationMs does not stop", () => {
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u", type: 1, text: "那就测试", requestId: "gen-1" }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
        bubble({ id: "s12", type: 2, text: "先看一眼" }),
      ],
    }), [], emptyCursor());
    expect(events.some((e) => e.hook === "stop")).toBe(false);
    expect(cursor.stopped).toBe(false);
  });

  test("uuid clear after the reply was already emitted still stops that turn", () => {
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "first", bubble_id: "u1", generation_id: "gen-1", conversation_id: "cid-1" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "old", bubble_id: "a1", generation_id: "gen-1", conversation_id: "cid-1" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-1", conversation_id: "cid-1" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "second", bubble_id: "u2", generation_id: "gen-2", conversation_id: "cid-1" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "the reply", bubble_id: "s18", generation_id: "gen-2", conversation_id: "cid-1" } },
    ]);
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "old" }),
        bubble({ id: "u2", type: 1, text: "second", requestId: "gen-2" }),
        bubble({ id: "s18", type: 2, text: "the reply", turnDurationMs: 101977 }),
      ],
    }), [], cursor);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-2",
    });
  });

  // r-af47f349 s:29: the reply was stored as "……0.4." and the same step later
  // grew to "……0.4.54 ……". The card had already shown the short snapshot.
  test("a reply step that grows after the first flush emits the full text", () => {
    const short = "所以不是没做。0.4.";
    const full = "所以不是没做。0.4.54 为了避免迟到 jsonl 把还在跑的任务打成异常，把整条 jsonl 停跑都停了。";
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "以前如果处理过", bubble_id: "u", generation_id: "gen-1", conversation_id: "cid-1" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: short, bubble_id: "s29", generation_id: "gen-1", conversation_id: "cid-1" } },
    ]);
    const grown = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u", type: 1, text: "以前如果处理过", requestId: "gen-1" }),
        bubble({ id: "s29", type: 2, text: full, turnDurationMs: 96762 }),
      ],
    }), [], cursor);
    const bodies = grown.events.filter((e) => e.hook === "afterAgentResponse" && e.payload.bubble_id === "s29");
    expect(bodies.map((e) => e.payload.text)).toEqual([full]);
    expect(grown.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-1",
    });
  });

  test("a generation swap does not stop on the previous turn's turnDurationMs", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "check", requestId: "gen-1" }),
        bubble({ id: "body", type: 2, text: "the real body" }),
      ],
    }), [], emptyCursor()).cursor;
    const swapped = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-2",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "check", requestId: "gen-1" }),
        bubble({ id: "body", type: 2, text: "the real body", turnDurationMs: 5000 }),
      ],
    }), [], armed);
    expect(swapped.events.some((e) => e.hook === "stop")).toBe(false);
    expect(swapped.events.some((e) => e.hook === "afterAgentResponse")).toBe(false);
  });

  // r-87f1e2cc: the reply /s:n already had turnDurationMs, then chatGenerationUUID
  // moved on before any new user bubble. The card stayed running until the next prompt.
  test("a finished /s:n of this user stops when chatGenerationUUID swaps and no new user exists", () => {
    const userId = "e2a0a477-42ff-4909-946c-719db1a3261d";
    const requestId = "37d01cbf-96f1-4382-8875-ddb1c4598637";
    const swapped = "5aa9bcb5-4c56-4a5b-a2dc-4d268dc0e4b8";
    const open = [
      bubble({ id: userId, type: 1, text: "Windows的任务状态更新很不及时", requestId }),
      bubble({ id: `${userId}/t:call-1`, type: 2, toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1", status: "generating", generationId: requestId, bubbles: open,
    }), [], emptyCursor()).cursor;
    expect(armed.stopped).toBe(false);

    const done = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: swapped,
      bubbles: [
        ...open,
        bubble({ id: `${userId}/s:99`, type: 2, text: "结论已经写完。", turnDurationMs: 441009 }),
      ],
    }), [], armed);
    const bodyAt = done.events.findIndex((e) => e.hook === "afterAgentResponse" && e.payload.text === "结论已经写完。");
    const stopAt = done.events.findIndex((e) => e.hook === "stop");
    expect(bodyAt).toBeGreaterThanOrEqual(0);
    expect(stopAt).toBeGreaterThan(bodyAt);
    expect(done.events[stopAt]?.payload).toMatchObject({ status: "completed", generation_id: requestId });
    expect(done.events.some((e) => e.hook === "beforeSubmitPrompt" && e.payload.generation_id === swapped)).toBe(false);
  });

  // r-37a32bff / r-2e0fb47d: the turn already stopped on the user requestId.
  // chatGenerationUUID then moved. A second submit of the same bubble reopened
  // the card onto a generation the later tools do not use.
  test("a uuid swap after the turn stopped does not submit that user again", () => {
    const bubbleId = "ad6ccff5-223e-472a-93d5-b6f47808a74b";
    const requestId = "18ce78b1-5679-461a-ae4c-0196e666f54f";
    const swapped = "b9501122-a2f3-469d-9b62-540ab979e9fb";
    const cid = "d82ea396-9577-478f-8c1f-666008aa5c18";
    const bubbles = [
      bubble({ id: bubbleId, type: 1, text: "对话，问题在回答下面去了", requestId }),
      bubble({ id: `${bubbleId}/t:call-1`, type: 2, toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
      bubble({ id: `${bubbleId}/s:1`, type: 2, text: "先看完这一轮。", turnDurationMs: 12000 }),
    ];
    const armed = planComposerTick(snap({
      cid, status: "generating", generationId: requestId, bubbles,
    }), [], emptyCursor());
    expect(armed.events.filter((e) => e.hook === "beforeSubmitPrompt")).toHaveLength(1);
    expect(armed.cursor.stopped).toBe(false);

    const stopped = planComposerTick(snap({
      cid, status: "completed", generationId: null, bubbles,
    }), [], armed.cursor);
    expect(stopped.events.find((e) => e.hook === "stop")?.payload.generation_id).toBe(requestId);
    expect(stopped.cursor.stopped).toBe(true);

    const moved = planComposerTick(snap({
      cid, status: "generating", generationId: swapped, bubbles,
    }), [], stopped.cursor);
    expect(moved.events.some((e) => e.hook === "beforeSubmitPrompt")).toBe(false);
    expect(moved.cursor.armedGen).toBe(requestId);
    expect(moved.cursor.stopped).toBe(true);
  });

  test("a recovered turn flushes its text and stops the old generation before the next user", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      bubbles: [bubble({ id: "u1", type: 1, text: "first" })],
    }), [], emptyCursor()).cursor;
    const next = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "gen-2",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first" }),
        bubble({ id: "a", type: 2, text: "the real body" }),
        bubble({ id: "u2", type: 1, text: "second" }),
      ],
    });
    const { events } = planComposerTick(next, [], armed);
    const bodyAt = events.findIndex((e) => e.hook === "afterAgentResponse" && e.payload.text === "the real body");
    const stopAt = events.findIndex((e) => e.hook === "stop");
    const secondAt = events.findIndex((e) => e.hook === "beforeSubmitPrompt" && e.payload.prompt === "second");
    expect(bodyAt).toBeGreaterThanOrEqual(0);
    expect(stopAt).toBeGreaterThan(bodyAt);
    expect(secondAt).toBeGreaterThan(stopAt);
    expect(events[stopAt]?.payload).toMatchObject({ status: "completed", generation_id: "gen-1" });
  });

  // Cursor idle（aborted）+ 协议句：按小豆子收口上一轮；协议真再 generating 时由 reopen 拉回。
  test("protocol inform while Cursor idle stops the prior turn", () => {
    const prior = "18326b5d-6d34-4ff3-a3c5-c0415e099e2f";
    const nextGen = "f422a6e7-8438-4de0-8749-2de83211c83f";
    const protocol = "<timestamp>Thursday, Nov 12, 2026, 3:25 PM (UTC+8)</timestamp>\n<system_notification>The beginning of the above subagent result is already visible to the user.</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed). If there's no follow-ups needed, don't explicitly say that.</user_query>";
    const open = [
      bubble({ id: "u1", type: 1, text: "upload the package", requestId: prior }),
      bubble({ id: "th", type: 2, thinking: "checking the directory", text: "" }),
      bubble({ id: "tool", type: 2, toolName: "Shell", toolStatus: "completed", text: "", toolInput: { command: "echo" } }),
      bubble({ id: "a1", type: 2, text: "uploaded already" }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: prior,
      bubbles: open,
    }), [], emptyCursor()).cursor;
    expect(armed.stopped).toBe(false);

    const cut = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: nextGen,
      bubbles: [
        ...open,
        bubble({ id: "u2", type: 1, text: protocol, requestId: nextGen }),
      ],
    }), [], armed);
    expect(cut.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: prior,
    });
    // 同 tick 会继续盯协议 gen（feed 内 reopen），stopped 可能被清掉。
    expect(cut.events.some((e) => e.hook === "beforeSubmitPrompt" && e.payload.bubble_id === "u2")).toBe(true);
  });

  test("protocol inform while still generating does not stop yet", () => {
    const prior = "18326b5d-6d34-4ff3-a3c5-c0415e099e2f";
    const nextGen = "f422a6e7-8438-4de0-8749-2de83211c83f";
    const protocol = "<timestamp>Thursday, Nov 12, 2026, 3:25 PM (UTC+8)</timestamp>\n<system_notification>subagent done</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>";
    const open = [
      bubble({ id: "u1", type: 1, text: "upload the package", requestId: prior }),
      bubble({ id: "tool", type: 2, toolName: "Shell", toolStatus: "running", text: "", toolInput: { command: "echo" } }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: prior,
      bubbles: open,
    }), [], emptyCursor()).cursor;
    const cut = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: nextGen,
      bubbles: [
        ...open,
        bubble({ id: "u2", type: 1, text: protocol, requestId: nextGen }),
      ],
    }), [], armed);
    expect(cut.events.some((e) => e.hook === "stop")).toBe(false);
    expect(cut.cursor.stopped).toBe(false);
  });

  // r-cf2d0a37: reload attaches with an empty cursor. The previous reply is
  // still in the composer. It must not become the new generation's body or stop.
  test("an older reply does not complete the generation that just opened", () => {
    const prior = "e50f0442-6d34-4ff3-a3c5-c0415e099e2f";
    const live = "f6663ddf-8438-4de0-8749-2de83211c83f";
    const older = "上传已经完成。ZA 0.1.7 安装包在 COS 上的地址是：";
    const view = snap({
      cid: "cid-1",
      status: "generating",
      generationId: live,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "upload the package", requestId: prior }),
        bubble({ id: "a1", type: 2, text: older }),
        bubble({ id: "u2", type: 1, text: "当前分支除开Finsafe，哪些是固定的能力缺陷", requestId: live }),
      ],
    });
    const first = planComposerTick(view, [], emptyCursor());
    expect(first.events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === older)).toBe(false);
    expect(first.events.some((e) => e.hook === "stop")).toBe(false);
    expect(first.events.find((e) => e.hook === "beforeSubmitPrompt" && e.payload.bubble_id === "u1")?.payload.generation_id).toBe(prior);
    expect(first.events.find((e) => e.hook === "beforeSubmitPrompt" && e.payload.bubble_id === "u2")?.payload.generation_id).toBe(live);

    // 旧正文可以后补进详情；不得当成 live 的 stop。
    const hold = planComposerTick(view, [], first.cursor);
    expect(hold.events.some((e) => e.hook === "stop")).toBe(false);
    expect(hold.cursor.stopped).toBe(false);

    const replied = {
      ...view,
      status: "aborted",
      generationId: null,
      bubbles: [...view.bubbles, bubble({ id: "a2", type: 2, text: "the new answer", turnDurationMs: 100 })],
    };
    const finished = planComposerTick(replied, [], hold.cursor);
    expect(finished.events.find((e) => e.hook === "afterAgentResponse" && e.payload.text === "the new answer")?.payload).toMatchObject({
      text: "the new answer",
      generation_id: live,
    });
    expect(finished.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: live,
    });
  });

  // 纯 system_notification：仍 generating 时不收口（agent 可能还在读）；
  // Cursor 已 idle（aborted）时必须 stop，否则换了 uuid 后永远不收口。
  test("a shell-finished notification while still generating does not stop yet", () => {
    const shell = "<timestamp>Tuesday, Nov 17, 2026, 4:50 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished. If you were already aware, ignore this notification and do not restate prior responses.\n</system_notification>";
    const open = [
      bubble({ id: "u1", type: 1, text: "落地处理一下", requestId: "gen-1" }),
      bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
      bubble({ id: "body", type: 2, text: "两处都已落在新进程上。" }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: open,
    }), [], emptyCursor()).cursor;
    const busy = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-2",
      bubbles: [
        ...open,
        bubble({ id: "u2", type: 1, text: shell, requestId: "gen-2" }),
      ],
    }), [], armed);
    expect(busy.events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "两处都已落在新进程上。")).toBe(true);
    expect(busy.events.some((e) => e.hook === "stop")).toBe(false);
    expect(busy.cursor.stopped).toBe(false);
  });

  test("a shell-finished notification while idle stops the prior turn", () => {
    const shell = "<timestamp>Tuesday, Nov 17, 2026, 4:50 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished. If you were already aware, ignore this notification and do not restate prior responses.\n</system_notification>";
    const open = [
      bubble({ id: "u1", type: 1, text: "落地处理一下", requestId: "gen-1" }),
      bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
      bubble({ id: "body", type: 2, text: "两处都已落在新进程上。" }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: open,
    }), [], emptyCursor()).cursor;
    expect(armed.stopped).toBe(false);

    const idleNote = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "gen-2",
      bubbles: [
        ...open,
        bubble({ id: "u2", type: 1, text: shell, requestId: "gen-2" }),
      ],
    }), [], armed);
    expect(idleNote.events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "两处都已落在新进程上。")).toBe(true);
    expect(idleNote.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-1",
    });
  });

  // r-dc6e907a: Agents Window 通知轮磁盘仍是 aborted+ura+uuid，工具已结束且没有回复。
  // Cursor wakelock 已 generation-ended。不得把这拍当成操作员续聊 busy。
  test("r-dc6e907a: hung notification with ura+uuid is idle and stops the prior turn", () => {
    const shell = "<timestamp>Wednesday, Dec 23, 2026, 2:36 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished. If you were already aware, ignore this notification and do not restate prior responses.\n</system_notification>";
    const hung = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "53b81870-261d-47a9-8b5d-4f9a72fad469",
      unfinishedRunAt: 1_798_007_816_000,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "开始落地吧", requestId: "df6a2400-51c5-455f-802f-4bed8c0ee877" }),
        bubble({ id: "a1", type: 2, text: "三个子仓都已提交。", turnDurationMs: 20 }),
        bubble({ id: "u2", type: 1, text: shell, requestId: "53b81870-261d-47a9-8b5d-4f9a72fad469" }),
        bubble({ id: "think", type: 2, thinking: "briefly inform" }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "git status" } }),
      ],
    });
    expect(composerTurnInFlight(hung)).toBe(false);

    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "df6a2400-51c5-455f-802f-4bed8c0ee877",
      bubbles: hung.bubbles.slice(0, 2),
    }), [], emptyCursor()).cursor;
    const stopped = planComposerTick(hung, [], armed);
    expect(stopped.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
    });
    expect(stopped.cursor.stopped).toBe(true);
  });

  test("r-dc6e907a: generating notification with ura+uuid stays busy", () => {
    const shell = "<timestamp>Wednesday, Dec 23, 2026, 2:36 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished.\n</system_notification>";
    expect(composerTurnInFlight({
      status: "generating",
      generationId: "53b81870-261d-47a9-8b5d-4f9a72fad469",
      unfinishedRunAt: 1_798_007_816_000,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "开始落地吧", requestId: "df6a2400-51c5-455f-802f-4bed8c0ee877" }),
        bubble({ id: "a1", type: 2, text: "三个子仓都已提交。", turnDurationMs: 20 }),
        bubble({ id: "u2", type: 1, text: shell, requestId: "53b81870-261d-47a9-8b5d-4f9a72fad469" }),
      ],
    })).toBe(true);
  });

  test("r-dc6e907a: operator Agents Window continue with ura+uuid stays busy", () => {
    expect(composerTurnInFlight({
      status: "aborted",
      generationId: "66144c2d-4012-433a-9d5e-fcf4f5d3a4a8",
      unfinishedRunAt: 1_798_008_033_776,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "开始落地吧", requestId: "df6a2400-51c5-455f-802f-4bed8c0ee877" }),
        bubble({ id: "a1", type: 2, text: "三个子仓都已提交。", turnDurationMs: 20 }),
        bubble({ id: "u2", type: 1, text: "你没有forcebuild启动起来实际测试么？", requestId: "66144c2d-4012-433a-9d5e-fcf4f5d3a4a8" }),
      ],
    })).toBe(true);
  });

  // r-f7b200f9: 后台任务完成气泡带 reason 3，并附上 Briefly inform。
  // 纯 notification 判定对不上，Cursor 已 idle 后卡片仍 loading。
  test("r-f7b200f9: finished reason-3 inform with ura+uuid is idle and stops", () => {
    const inform = "<timestamp>Thursday, Dec 24, 2026, 10:42 AM (UTC+8)</timestamp>\n<system_notification>\nThe following task has notified.\n</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed). If there's no follow-ups needed, don't explicitly say that.</user_query>";
    const hung = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "2e768521-6d36-469c-9ecd-7ffddf7c51d2",
      unfinishedRunAt: 1_798_080_138_390,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "拉取一下最新的Findesk", requestId: "1248b450-1be7-413e-8b81-84d98c354c3a" }),
        bubble({ id: "a1", type: 2, text: "并行抽取和继续上限都已按你的要求改完。", turnDurationMs: 20 }),
        bubble({
          id: "u2", type: 1, text: inform, requestId: "",
          simulated: true, simulatedReason: 3,
        }),
        bubble({ id: "a2", type: 2, text: "这些都是先前任务的补发通知，结果没有变化。" }),
      ],
    });
    expect(composerTurnInFlight(hung)).toBe(false);

    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "1248b450-1be7-413e-8b81-84d98c354c3a",
      bubbles: hung.bubbles.slice(0, 2),
    }), [], emptyCursor()).cursor;
    const stopped = planComposerTick(hung, [], armed);
    expect(stopped.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
    });
    expect(stopped.cursor.stopped).toBe(true);
  });

  test("r-f7b200f9: generating reason-3 inform with ura+uuid stays busy", () => {
    const inform = "<timestamp>t</timestamp>\n<system_notification>task notified</system_notification>\n<user_query>Briefly inform the user about the task result.</user_query>";
    expect(composerTurnInFlight({
      status: "generating",
      generationId: "2e768521-6d36-469c-9ecd-7ffddf7c51d2",
      unfinishedRunAt: 1_798_080_138_390,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "拉取一下最新的Findesk", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({
          id: "u2", type: 1, text: inform, requestId: "",
          simulated: true, simulatedReason: 3,
        }),
      ],
    })).toBe(true);
  });

  // r-1b059366: Agents Window reason-3 通知轮磁盘仍是 aborted+ura+uuid，
  // 但 conversationState.lastRun 仍是 RUNNING，且 runId 等于 live uuid。
  test("r-1b059366: reason-3 aborted ura+uuid with lastRun RUNNING stays busy", () => {
    const inform = "<timestamp>Thursday, Dec 24, 2026, 7:35 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished.\n</system_notification>\n<user_query>Briefly inform the user about the task result.</user_query>";
    const live = "f3b69656-4a63-437d-8858-0848579d52a5";
    const running = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: live,
      unfinishedRunAt: 1_798_112_571_219,
      lastRun: { runId: live, status: 1 },
      bubbles: [
        bubble({ id: "u1", type: 1, text: "主要是你现在任务的实现变成针对测试任务的逻辑跑偏", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "理解。现在要做的是通用闭环。", turnDurationMs: 10 }),
        bubble({
          id: "u2", type: 1, text: inform, requestId: "",
          simulated: true, simulatedReason: 3,
        }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "echo" } }),
      ],
    });
    expect(composerTurnInFlight(running)).toBe(true);

    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "g-old",
      bubbles: running.bubbles.slice(0, 2),
    }), [], emptyCursor()).cursor;
    const mid = planComposerTick(running, [], armed);
    expect(mid.events.find((e) => e.hook === "stop")).toBeUndefined();
    expect(mid.cursor.stopped).toBe(false);
  });

  test("r-1b059366: lastRun COMPLETED with leftover ura+uuid is idle and stops once", () => {
    const inform = "<timestamp>Thursday, Dec 24, 2026, 7:35 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished.\n</system_notification>\n<user_query>Briefly inform the user about the task result.</user_query>";
    const live = "f3b69656-4a63-437d-8858-0848579d52a5";
    const hung = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: live,
      unfinishedRunAt: 1_798_112_571_219,
      lastRun: { runId: live, status: 2, finishedAtMs: 1_798_112_580_000 },
      bubbles: [
        bubble({ id: "u1", type: 1, text: "主要是你现在任务的实现变成针对测试任务的逻辑跑偏", requestId: "g-old" }),
        bubble({ id: "a1", type: 2, text: "理解。现在要做的是通用闭环。", turnDurationMs: 10 }),
        bubble({
          id: "u2", type: 1, text: inform, requestId: "",
          simulated: true, simulatedReason: 3,
        }),
        bubble({ id: "a2", type: 2, text: "窗口文本那次 classic 重启也已被后续重启停掉。当前进程仍在运行。" }),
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
    expect(stopped.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
    });
    expect(stopped.cursor.stopped).toBe(true);
    const again = planComposerTick(hung, [], stopped.cursor);
    expect(again.events.find((e) => e.hook === "stop")).toBeUndefined();
  });

  test("an operator follow-up with no assistant text still closes the prior aborted shell", () => {
    const open = [
      bubble({ id: "u1", type: 1, text: "upload the package" }),
      bubble({ id: "tool", type: 2, toolName: "Shell", toolStatus: "completed", text: "", toolInput: { command: "echo" } }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: open,
    }), [], emptyCursor()).cursor;
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "gen-2",
      bubbles: [
        ...open,
        bubble({ id: "u2", type: 1, text: "second" }),
      ],
    }), [], armed);
    const stop = events.find((e) => e.hook === "stop");
    expect(stop?.payload).toMatchObject({ status: "completed", generation_id: "gen-1" });
    expect(events.some((e) => e.hook === "beforeSubmitPrompt" && e.payload.prompt === "second")).toBe(true);
  });

  test("uuid already swapped after the next user was emitted still flushes the previous body", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first" }),
        bubble({ id: "a", type: 2, text: "the real body" }),
        bubble({ id: "u2", type: 1, text: "second" }),
      ],
    }), [], emptyCursor()).cursor;
    expect(armed.users).toEqual(["u1", "u2"]);
    expect(armed.stopped).toBe(false);
    const swapped = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: "gen-2",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first" }),
        bubble({ id: "a", type: 2, text: "the real body" }),
        bubble({ id: "u2", type: 1, text: "second" }),
      ],
    });
    const { events } = planComposerTick(swapped, [], armed);
    const bodyAt = events.findIndex((e) => e.hook === "afterAgentResponse" && e.payload.text === "the real body");
    const stopAt = events.findIndex((e) => e.hook === "stop");
    expect(bodyAt).toBeGreaterThanOrEqual(0);
    expect(stopAt).toBeGreaterThan(bodyAt);
    expect(events[stopAt]?.payload).toMatchObject({ status: "completed", generation_id: "gen-1" });
  });

  // r-6ddc3f97: the answer is already in a text bubble, then chatGenerationUUID
  // swaps, and only the next tick brings "Briefly inform" with an empty requestId.
  // The swap tick must not emit the body. The protocol tick must, without stopping.
  test("a body already written before the generation swap flushes when the protocol user arrives later", () => {
    const protocol = "<timestamp>Thursday, Nov 12, 2026, 5:20 PM (UTC+8)</timestamp>\n<system_notification>The following task has finished.</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>";
    const open = [
      bubble({ id: "u1", type: 1, text: "check the package", requestId: "gen-1" }),
      bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "ls" } }),
      bubble({ id: "body", type: 2, text: "今天这份 ZA 包里，托管 Node 是齐的。" }),
    ];
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-1",
      bubbles: open,
    }), [], emptyCursor()).cursor;
    const swapped = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-2",
      bubbles: open,
    }), [], armed);
    expect(swapped.events.some((e) => e.hook === "afterAgentResponse")).toBe(false);
    expect(swapped.events.some((e) => e.hook === "stop")).toBe(false);

    const informed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-2",
      bubbles: [
        ...open,
        bubble({ id: "u2", type: 1, text: protocol, requestId: "" }),
      ],
    }), [], swapped.cursor);
    const body = informed.events.find((e) => e.hook === "afterAgentResponse");
    expect(body?.payload).toMatchObject({ text: "今天这份 ZA 包里，托管 Node 是齐的。", generation_id: "gen-1", bubble_id: "body" });
    expect(informed.events.some((e) => e.hook === "stop")).toBe(false);
    expect(informed.cursor.stopped).toBe(false);

    const done = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        ...open,
        bubble({ id: "u2", type: 1, text: protocol, requestId: "" }),
        bubble({ id: "tail", type: 2, text: "全盘查找已经结束。" }),
      ],
    }), [], informed.cursor);
    expect(done.events.find((e) => e.hook === "afterAgentResponse" && e.payload.bubble_id === "tail")?.payload.generation_id).toBe("gen-2");
    expect(done.events.filter((e) => e.payload.bubble_id === "body")).toHaveLength(0);
    expect(done.events.find((e) => e.hook === "stop")?.payload).toMatchObject({ status: "completed", generation_id: "gen-2" });
  });

  // r-97b7ca05: the packaged feed already emitted the users and a stop, then a
  // later turn went live. The earlier text bubbles were never afterAgentResponse.
  // A tick now must flush those closed bodies and leave the live sentence alone.
  test("closed bodies missed by an earlier tick flush while the next turn is live", () => {
    const protocol = "<timestamp>Thursday, Nov 12, 2026, 6:12 PM (UTC+8)</timestamp>\n<system_notification>The following task has finished.</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>";
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "check", bubble_id: "u1", generation_id: "gen-1", conversation_id: "cid-1" } },
      { source: "db", hook: "preToolUse", payload: { tool_name: "Shell", bubble_id: "tool", generation_id: "gen-1", conversation_id: "cid-1" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: protocol, bubble_id: "u2", generation_id: "gen-2", conversation_id: "cid-1" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-2", conversation_id: "cid-1" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "fix both", bubble_id: "u3", generation_id: "gen-3", conversation_id: "cid-1" } },
    ]);
    const { events, cursor: next } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-3",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "check", requestId: "gen-1" }),
        bubble({ id: "tool", toolName: "Shell", toolStatus: "completed", toolInput: { command: "ls" } }),
        bubble({ id: "body", type: 2, text: "续聊没有发出去。看板仍显示已完成。" }),
        bubble({ id: "u2", type: 1, text: protocol, requestId: "" }),
        bubble({ id: "tail", type: 2, text: "日志定位已经结束。" }),
        bubble({ id: "u3", type: 1, text: "fix both", requestId: "gen-3" }),
        bubble({ id: "live", type: 2, text: "正在看代码。" }),
      ],
    }), [], cursor);
    expect(events.find((e) => e.payload.bubble_id === "body")?.payload).toMatchObject({
      text: "续聊没有发出去。看板仍显示已完成。",
      generation_id: "gen-1",
    });
    expect(events.find((e) => e.payload.bubble_id === "tail")?.payload.text).toBe("日志定位已经结束。");
    expect(events.some((e) => e.payload.bubble_id === "live")).toBe(false);
    expect(events.some((e) => e.hook === "stop")).toBe(false);
    expect(next.stopped).toBe(false);
  });

  test("a new generation without a new user bubble does not stop the open turn", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      generationId: "gen-1",
      bubbles: [
        bubble({ id: "u", type: 1, text: "do the thing" }),
        bubble({ id: "a", type: 2, text: "partial" }),
      ],
    }), [], emptyCursor()).cursor;
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      generationId: "gen-2",
      bubbles: [
        bubble({ id: "u", type: 1, text: "do the thing" }),
        bubble({ id: "a", type: 2, text: "partial" }),
      ],
    }), [], armed);
    expect(events.some((e) => e.hook === "stop")).toBe(false);
    expect(events.some((e) => e.hook === "afterAgentResponse")).toBe(false);
  });

  // v1.1: 无 abortHold；uuid 清空且 aborted 当拍即 stop。
  test("uuid cleared with aborted shell and empty abortReason stops as completed", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      bubbles: [bubble({ id: "u", type: 1, text: "hi" })],
    }), [], emptyCursor()).cursor;
    const cleared = snap({ cid: "cid-1", status: "aborted", generationId: null, bubbles: [bubble({ id: "u", type: 1, text: "hi" })] });
    const hold = planComposerTick(cleared, [], armed);
    expect(hold.events.find((e) => e.hook === "stop")?.payload.status).toBe("completed");
    expect(hold.cursor.stopped).toBe(true);
  });

  test("an idle stop carries the armed generation, not an older thought's (r-ac71f2e4)", () => {
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "old", bubble_id: "u1", generation_id: "gen-old", conversation_id: "cid-1" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "finished", bubble_id: "a1", generation_id: "gen-old", conversation_id: "cid-1" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-old", conversation_id: "cid-1" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "old", bubble_id: "u1", generation_id: "gen-live", conversation_id: "cid-1" } },
      { source: "db", hook: "afterAgentThought", payload: { text: "old thought", bubble_id: "t1", generation_id: "gen-old", conversation_id: "cid-1" } },
    ]);
    expect(cursor.armedGen).toBe("gen-live");
    expect(cursor.generationId).toBe("gen-old");
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "old", requestId: "gen-old" }),
        bubble({ id: "a1", type: 2, text: "finished", turnDurationMs: 20 }),
      ],
    }), [], cursor);
    expect(events.find((e) => e.hook === "stop")?.payload.generation_id).toBe("gen-live");
  });

  test("a child whose launch tool already failed does not keep the parent running (r-ac71f2e4)", () => {
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "分析", bubble_id: "u", generation_id: "gen", conversation_id: "parent" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "报告写好了", bubble_id: "a", generation_id: "gen", conversation_id: "parent" } },
      { source: "db", hook: "subagentStart", payload: { conversation_id: "child", parent_conversation_id: "parent" } },
      { source: "subagent-transcript", hook: null, payload: { __subagent_cid: "child", role: "assistant", message: { content: [{ type: "text", text: "blocked" }] } } },
    ]);
    const parent = snap({
      cid: "parent",
      status: "completed",
      generationId: null,
      subagentIds: ["child"],
      bubbles: [
        bubble({ id: "u", type: 1, text: "分析", requestId: "gen" }),
        bubble({ id: "task", toolName: "task_v2", toolStatus: "error", subagentComposerId: "child" }),
        bubble({ id: "a", type: 2, text: "报告写好了", turnDurationMs: 1000 }),
      ],
    });
    const child = snap({
      cid: "child",
      status: "none",
      generationId: "stuck-gen",
      bubbles: [bubble({ id: "c", type: 2, text: "blocked" })],
    });
    const { events } = planComposerTick(parent, [child], cursor);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({ status: "completed", generation_id: "gen" });
    expect(events.find((e) => e.payload.type === "turn_ended")?.payload.status).toBe("error");
  });

  // 2026-12-14：middleware 假完成 — 子代理仍 generating/未 closed 时父卡不得 stop。
  test("parent does not stop while the child still has its own uuid", () => {
    const parent = snap({
      cid: "parent",
      status: "completed",
      generationId: null,
      subagentIds: ["child"],
      bubbles: [
        bubble({ id: "u", type: 1, text: "go" }),
        bubble({ id: "task", toolName: "task_v2", toolStatus: "loading", subagentComposerId: "child", toolInput: { description: "write" } }),
      ],
    });
    const child = snap({
      cid: "child",
      status: "generating",
      generationId: "child-gen",
      bubbles: [bubble({ id: "c", type: 2, text: "working" })],
    });
    const armed = planComposerTick(snap({
      cid: "parent",
      status: "generating",
      bubbles: [bubble({ id: "u", type: 1, text: "go" })],
    }), [], emptyCursor()).cursor;
    const { events, cursor } = planComposerTick(parent, [child], armed);
    expect(events.some((e) => e.hook === "stop")).toBe(false);
    expect(cursor.stopped).toBe(false);
    expect(events.some((e) => e.hook === "subagentStart")).toBe(true);
    expect(events.some((e) => e.source === "subagent-transcript" && e.payload.role === "assistant")).toBe(true);
  });

  // r-2aadbcbc: overlay restarted the hub after a follow-up armed gen-live.
  // Replay saw the previous stop first, so uuid-cleared never emitted this turn's text or stop.
  test("a rebuilt cursor drops the previous stop once a later submit arms a new generation", () => {
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "first", bubble_id: "u1", generation_id: "gen-old", conversation_id: "cid-1" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "done once", bubble_id: "a1", generation_id: "gen-old", conversation_id: "cid-1" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-old", conversation_id: "cid-1" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "????????", conversation_id: "cid-1" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "????????", bubble_id: "u2", generation_id: "gen-live", conversation_id: "cid-1" } },
      { source: "db", hook: "preToolUse", payload: { tool_name: "Shell", conversation_id: "cid-1", bubble_id: "tool1" } },
    ]);
    expect(cursor.stopped).toBe(false);
    expect(cursor.armedGen).toBe("gen-live");
    const done = snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: "u2", type: 1, text: "????????" }),
        bubble({ id: "tool1", toolName: "Shell", toolStatus: "completed" }),
        bubble({ id: "final", type: 2, text: "Armada ????????" }),
      ],
    });
    const { events } = planComposerTick(done, [], cursor);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({ status: "completed", generation_id: "gen-live" });
    expect(events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "Armada ????????")).toBe(true);
    expect(events.some((e) => e.payload.text === "done once")).toBe(false);
  });

  test("a rebuilt cursor stays stopped when the latest submit is the generation that already stopped", () => {
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "first", bubble_id: "u1", generation_id: "gen-1" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "done", bubble_id: "a1", generation_id: "gen-1" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-1" } },
    ]);
    expect(cursor.stopped).toBe(true);
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first" }),
        bubble({ id: "a1", type: 2, text: "done" }),
      ],
    }), [], cursor);
    expect(events.some((e) => e.hook === "stop")).toBe(false);
  });

  // r-2209d0b5: card already stopped. Operator typed in Cursor. The feed next saw the
  // finished turn only after an Armada follow-up. User requestId is the generation;
  // chatGenerationUUID was already gone, so the body was skipped and only the prompt landed.
  test("a stopped card emits a finished Cursor turn's prompt, body, and stop", () => {
    const cursor = stoppedAfterFirstTurn();
    expect(cursor.stopped).toBe(true);
    const done = snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: "u2", type: 1, text: "?????????", requestId: CURSOR_GEN }),
        bubble({ id: "a2", type: 2, text: "?????????? SynLoom???????????????" }),
      ],
    });
    const { events } = planComposerTick(done, [], cursor);
    const userAt = events.findIndex((e) => e.hook === "beforeSubmitPrompt" && e.payload.prompt === "?????????");
    const bodyAt = events.findIndex((e) => e.hook === "afterAgentResponse" && e.payload.text === "?????????? SynLoom???????????????");
    const stopAt = events.findIndex((e) => e.hook === "stop" && e.payload.generation_id === CURSOR_GEN);
    expect(userAt).toBeGreaterThanOrEqual(0);
    expect(events[userAt]?.payload.generation_id).toBe(CURSOR_GEN);
    expect(bodyAt).toBeGreaterThan(userAt);
    expect(stopAt).toBeGreaterThan(bodyAt);
    expect(events[stopAt]?.payload.status).toBe("completed");
    expect(events.some((e) => e.payload.text === "done once")).toBe(false);
  });

  test("a finished Cursor turn closes before the live follow-up that woke the feed", () => {
    const cursor = stoppedAfterFirstTurn();
    const liveGen = "f05540d0-5537-41d7-940f-bc6fabea1809";
    // v1.1: live 跟随时须 in flight；aborted 会连 live 一起收口。
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: liveGen,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: "u2", type: 1, text: "?????????", requestId: CURSOR_GEN }),
        bubble({ id: "a2", type: 2, text: "?????????? SynLoom???????????????" }),
        bubble({ id: "u3", type: 1, text: "???????????????????", requestId: liveGen }),
      ],
    }), [], cursor);
    const userAt = events.findIndex((e) => e.hook === "beforeSubmitPrompt" && e.payload.prompt === "?????????");
    const bodyAt = events.findIndex((e) => e.hook === "afterAgentResponse" && String(e.payload.text).includes("?????"));
    const stopAt = events.findIndex((e) => e.hook === "stop" && e.payload.generation_id === CURSOR_GEN);
    const liveAt = events.findIndex((e) => e.hook === "beforeSubmitPrompt" && e.payload.prompt === "???????????????????");
    expect(userAt).toBeGreaterThanOrEqual(0);
    expect(bodyAt).toBeGreaterThan(userAt);
    expect(stopAt).toBeGreaterThan(bodyAt);
    expect(liveAt).toBeGreaterThan(stopAt);
    expect(events[liveAt]?.payload.generation_id).toBe(liveGen);
    expect(events.some((e) => e.hook === "stop" && e.payload.generation_id === liveGen)).toBe(false);
  });

  // r-5d82dd7b 13:16:40: follow-up landed while status was still the previous
  // turn's completed, uuid already cleared, and an emitted step row sat after the
  // new user. That tick emitted BSP and stop completed for the new generation.
  test("a new user is not completed by an older step that sorts after it", () => {
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "first", bubble_id: "u1", generation_id: "gen-old" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "old reply", bubble_id: "a1", generation_id: "gen-old" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "step", bubble_id: "a1/s:1", generation_id: "gen-old" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-old" } },
    ]);
    const opened = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-new",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-old" }),
        bubble({ id: "a1", type: 2, text: "old reply" }),
        bubble({ id: "u2", type: 1, text: "还有哪些没有进行测试？", requestId: "gen-new" }),
        bubble({ id: "a1/s:1", type: 2, text: "step" }),
      ],
    }), [], cursor);
    expect(opened.events.find((e) => e.hook === "beforeSubmitPrompt")?.payload).toMatchObject({
      prompt: "还有哪些没有进行测试？",
      generation_id: "gen-new",
    });
    expect(opened.events.some((e) => e.hook === "stop")).toBe(false);
    expect(opened.cursor.stopped).toBe(false);

    const answered = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-old" }),
        bubble({ id: "a1", type: 2, text: "old reply" }),
        bubble({ id: "u2", type: 1, text: "还有哪些没有进行测试？", requestId: "gen-new" }),
        bubble({ id: "a1/s:1", type: 2, text: "step" }),
        bubble({ id: "a2", type: 2, text: "the new answer" }),
      ],
    }), [], opened.cursor);
    expect(answered.events.find((e) => e.hook === "afterAgentResponse")?.payload).toMatchObject({
      text: "the new answer",
      generation_id: "gen-new",
    });
    expect(answered.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-new",
    });
  });

  // r-7a755f88 18:10:56: header list empty, so the previous turn's /s:1
  // (turnDurationMs already set) sorts after the follow-up. Composer status
  // stays aborted. That tick emitted BSP and stop completed for the new
  // generation, and the later /s:11 body never became afterAgentResponse.
  test("an aborted composer does not complete a follow-up on an older step that sorts after it", () => {
    const prompt = "给我一个提示词，可以定位完问题，并让他从Armada把消息发回你这个卡片";
    const older = "后台那次全盘找日志的命令已经中止，没有影响结论。";
    const userId = "a69e1442-59ec-444a-8e42-a9232784df9c";
    const gen = "c5d3ee5d-30b6-4d47-a32c-f2b6897c46fa";
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "first", bubble_id: "u1", generation_id: "gen-old" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "done once", bubble_id: "a1", generation_id: "gen-old" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: older, bubble_id: "8dd0a101-44ec-4506-a44f-3dd4d8fd1321/s:1", generation_id: "gen-old" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-old" } },
    ]);
    const base = [
      bubble({ id: "u1", type: 1, text: "first", requestId: "gen-old" }),
      bubble({ id: "a1", type: 2, text: "done once" }),
      bubble({ id: userId, type: 1, text: prompt, requestId: gen }),
    ];
    const olderStep = bubble({
      id: "8dd0a101-44ec-4506-a44f-3dd4d8fd1321/s:1", type: 2, text: older, turnDurationMs: 4484,
    });
    const opened = planComposerTick(snap({
      cid: "cid-1", status: "generating", generationId: gen,
      bubbles: [...base, olderStep],
    }), [], cursor);
    expect(opened.events.find((e) => e.hook === "beforeSubmitPrompt")?.payload).toMatchObject({
      prompt, generation_id: gen,
    });
    expect(opened.events.some((e) => e.hook === "stop")).toBe(false);
    expect(opened.cursor.stopped).toBe(false);

    const tooling = planComposerTick(snap({
      cid: "cid-1", status: "generating", generationId: gen,
      bubbles: [
        ...base,
        bubble({ id: `${userId}/t:call-f3b9`, toolName: "ripgrep_raw_search", toolStatus: "completed" }),
        olderStep,
      ],
    }), [], opened.cursor);
    expect(tooling.events.some((e) => e.hook === "preToolUse")).toBe(true);
    expect(tooling.events.some((e) => e.hook === "stop")).toBe(false);
    expect(tooling.cursor.stopped).toBe(false);

    const answered = planComposerTick(snap({
      cid: "cid-1", status: "aborted", generationId: null,
      bubbles: [
        ...base,
        bubble({ id: `${userId}/t:call-f3b9`, toolName: "ripgrep_raw_search", toolStatus: "completed" }),
        bubble({ id: `${userId}/s:11`, type: 2, text: "派到 Win Destop。", turnDurationMs: 60989 }),
        olderStep,
      ],
    }), [], tooling.cursor);
    const bodyAt = answered.events.findIndex((e) => e.hook === "afterAgentResponse" && e.payload.text === "派到 Win Destop。");
    const stopAt = answered.events.findIndex((e) => e.hook === "stop");
    expect(bodyAt).toBeGreaterThanOrEqual(0);
    expect(stopAt).toBeGreaterThan(bodyAt);
    expect(answered.events[stopAt]?.payload).toMatchObject({ status: "completed", generation_id: gen });
  });

  test("a step that lands after the follow-up was already stopped still reaches the card", () => {
    const userId = "a69e1442-59ec-444a-8e42-a9232784df9c";
    const gen = "c5d3ee5d-30b6-4d47-a32c-f2b6897c46fa";
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "first", bubble_id: "u1", generation_id: "gen-old" } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "done once", bubble_id: "a1", generation_id: "gen-old" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-old" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "给我一个提示词", bubble_id: userId, generation_id: gen } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: gen } },
    ]);
    const { events } = planComposerTick(snap({
      cid: "cid-1", status: "aborted", generationId: gen,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-old" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: userId, type: 1, text: "给我一个提示词", requestId: gen }),
        bubble({ id: `${userId}/s:11`, type: 2, text: "派到 Win Destop。", turnDurationMs: 60989 }),
        bubble({ id: "8dd0a101-44ec-4506-a44f-3dd4d8fd1321/s:1", type: 2, text: "后台那次全盘找日志的命令已经中止，没有影响结论。", turnDurationMs: 4484 }),
      ],
    }), [], cursor);
    expect(events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === "派到 Win Destop。")).toBe(true);
    expect(events.some((e) => e.hook === "afterAgentResponse" && String(e.payload.text).includes("全盘找日志"))).toBe(false);
    expect(events.some((e) => e.hook === "stop")).toBe(false);
  });

  // r-6fcfec37：uuid 已空时 stop 须盖 hub live，不能盖已 retire 的 openReq。
  test("r-6fcfec37: idle stop stamps liveGenerationId not a stale openReq", () => {
    const openReq = "6ccc749b-eeda-41f8-9e55-d1b0ad5e8493";
    const live = "224c5b33-e778-4d1d-a017-f8f4cd2f073b";
    const prior = emptyCursor();
    prior.users = ["u-open", "u-live"];
    prior.assistants = ["a1"];
    prior.assistantText = { a1: "done" };
    prior.generationId = live;
    prior.armedGen = openReq;
    prior.sawGeneration = true;
    prior.livedGens = [openReq, live];
    prior.stopped = false;
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u-open", type: 1, text: "这个问题得处理一下", requestId: openReq }),
        bubble({ id: "a1", type: 2, text: "done", turnDurationMs: 10 }),
        bubble({
          id: "u-live",
          type: 1,
          text: "<timestamp>t</timestamp>\n<system_notification>task done</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
          requestId: live,
        }),
      ],
    }), [], prior, live);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: live,
    });
  });

  // r-d5b5658f：Agents Window 整轮 status 不是 generating，livedGens 为空。
  // 中途插话没有 requestId，但这一轮自己的 /s:n 已有 turnDurationMs，Cursor 已 completed。
  // 不得用游标上残留的上一轮 requestId 把这步切出结算，也不得再要求 live ∈ livedGens。
  test("Agents Window steer with empty requestId stops on its own settled step without livedGens", () => {
    const live = "0396b497-9af6-41a4-8c47-a4da045809c5";
    const steer = "f3d236d0-4a70-4a4c-8077-ed1fce49ed95";
    const prior = emptyCursor();
    prior.users = ["u1", steer];
    prior.generationId = live;
    prior.armedGen = live;
    prior.sawGeneration = true;
    prior.livedGens = [];
    prior.stopped = false;
    const finalText = "密码最短长度已改为 8 位。";
    const { events, cursor } = planComposerTick(snap({
      cid: "79bbf475-9e32-4d82-8667-e07a87088fac",
      status: "completed",
      generationId: null,
      lastGenerationId: live,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "改管理员密码", requestId: live }),
        bubble({ id: "u1/s:1", type: 2, text: "先改哈希", turnDurationMs: 10 }),
        bubble({ id: steer, type: 1, text: "密码逻辑改一下，只需要8位就行", requestId: "" }),
        bubble({ id: `${steer}/s:79`, type: 2, text: finalText, turnDurationMs: 278628 }),
      ],
    }), [], prior, live);
    expect(events.some((e) => e.hook === "afterAgentResponse" && e.payload.text === finalText)).toBe(true);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: live,
    });
    expect(cursor.stopped).toBe(true);
  });

  // r-6aeaa533 中途插话：running 时 steer 用户气泡 requestId 为空，Cursor 已 completed。
  // 这一轮自己的回复已经落上 turnDurationMs 就收口，不要求 live 先被记成 generating。
  test("mid-turn steer with empty requestId still stops when Cursor completed and live lived", () => {
    const live = "ed35fc6f-1111-1111-1111-111111111111";
    const prior = emptyCursor();
    prior.users = ["u1"];
    prior.assistants = ["a1"];
    prior.assistantText = { a1: "partial" };
    prior.thoughts = ["th"];
    prior.generationId = live;
    prior.armedGen = live;
    prior.sawGeneration = true;
    prior.livedGens = [live];
    prior.stopped = false;
    const { events, cursor } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "动手", requestId: live }),
        bubble({ id: "th", thinking: "thinking" }),
        bubble({ id: "a1", type: 2, text: "partial answer" }),
        bubble({ id: "u2", type: 1, text: "我插一句：逻辑要拆开", requestId: "" }),
        bubble({ id: "a2", type: 2, text: "final", turnDurationMs: 50 }),
      ],
    }), [], prior, live);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: live,
    });
    expect(cursor.stopped).toBe(true);
  });

  // Steer follow-up has no requestId. Status is already completed and the uuid is
  // cleared, so the sidebar dot is idle. The stop must carry the armed generation
  // or decideStop drops STOP_NO_GEN and the card stays running. Win and Mac share this tick.
  test("a finished steer with no requestId stops on the armed generation", () => {
    const cursor = stoppedAfterFirstTurn();
    expect(cursor.armedGen).toBe("gen-1");
    expect(cursor.stopped).toBe(true);
    const userId = "e29cb475";
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: userId, type: 1, text: "结论：这次授权失败不是 UAC", requestId: "" }),
        bubble({ id: `${userId}/s:31`, type: 2, text: "同事的主结论成立", turnDurationMs: 400623 }),
      ],
    }), [], cursor);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-1",
      conversation_id: "cid-1",
    });
  });

  // r-035c8fe1: Windows follow-up retires the previous requestId and arms a hub gen.
  // The steer bubble still has no requestId. Stopping on the retired id leaves the
  // card running, and the board then says 已无活动.
  test("a finished steer with no requestId stops on the hub generation", () => {
    const cursor = stoppedAfterFirstTurn();
    const userId = "f6f76ce6";
    const hubGen = "hub-gen-followup";
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "completed",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: userId, type: 1, text: "Findesk，Core，Finclaw，Finsafe都切成这个分支名", requestId: "" }),
        bubble({ id: `${userId}/s:31`, type: 2, text: "四个仓都已切到分支", turnDurationMs: 92930 }),
      ],
    }), [], cursor, hubGen);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: hubGen,
      conversation_id: "cid-1",
    });
  });

  test("a steer that is still generating does not stop", () => {
    const cursor = stoppedAfterFirstTurn();
    const { events, cursor: next } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: null,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: "u2", type: 1, text: "继续看", requestId: "" }),
        bubble({ id: "u2/s:1", type: 2, text: "还在写", turnDurationMs: 1000 }),
      ],
    }), [], cursor);
    expect(events.some((e) => e.hook === "stop")).toBe(false);
    expect(next.stopped).toBe(false);
  });

  test("a new user with no reply yet is not aborted by the previous completed status", () => {
    const cursor = stoppedAfterFirstTurn();
    const { events, cursor: next } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: "gen-new",
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: "u2", type: 1, text: "second", requestId: "gen-new" }),
      ],
    }), [], cursor);
    expect(events.some((e) => e.hook === "beforeSubmitPrompt" && e.payload.prompt === "second")).toBe(true);
    expect(events.some((e) => e.hook === "stop" && e.payload.generation_id === "gen-new")).toBe(false);
    expect(next.stopped).toBe(false);
  });

  test("a Cursor turn that still holds chatGenerationUUID is armed and not stopped", () => {
    const cursor = stoppedAfterFirstTurn();
    const { events } = planComposerTick(snap({
      cid: "cid-1",
      status: "generating",
      generationId: CURSOR_GEN,
      bubbles: [
        bubble({ id: "u1", type: 1, text: "first", requestId: "gen-1" }),
        bubble({ id: "a1", type: 2, text: "done once" }),
        bubble({ id: "u2", type: 1, text: "?????????", requestId: CURSOR_GEN }),
      ],
    }), [], cursor);
    expect(events.find((e) => e.hook === "beforeSubmitPrompt" && e.payload.prompt === "?????????")?.payload.generation_id).toBe(CURSOR_GEN);
    expect(events.some((e) => e.hook === "stop" && e.payload.generation_id === CURSOR_GEN)).toBe(false);
  });

  test("a rebuilt cursor keeps the new generation's own stop", () => {
    const cursor = cursorFromEmitted([
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-old" } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "again", bubble_id: "u2", generation_id: "gen-live" } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-live" } },
    ]);
    expect(cursor.stopped).toBe(true);
    expect(cursor.armedGen).toBe("gen-live");
  });
});

describe("composer feed watch", () => {
  test("a bound terminal card stays on the table feed; a closed card does not", () => {
    expect(composerFeedWatches({ status: "running", conversation_id: "cid" })).toBe(true);
    expect(composerFeedWatches({ status: "completed", conversation_id: "cid", end_reason: "completed" })).toBe(true);
    expect(composerFeedWatches({ status: "cancelled", conversation_id: "cid", end_reason: "cancelled" })).toBe(true);
    expect(composerFeedWatches({ status: "completed", conversation_id: "cid", end_reason: "OPERATOR_CLOSED" })).toBe(false);
    expect(composerFeedWatches({ status: "completed", conversation_id: null, end_reason: "completed" })).toBe(false);
    expect(composerFeedWatches({ status: "queued", conversation_id: "cid" })).toBe(false);
    const started = 1_000_000;
    expect(composerFeedWatches({
      status: "unknown", conversation_id: null, end_reason: "BIND_TIMEOUT", started_at: started, created_at: 1,
    }, started + 60_000)).toBe(true);
    expect(composerFeedWatches({
      status: "unknown", conversation_id: null, end_reason: "BIND_TIMEOUT", started_at: started, created_at: 1,
    }, started + TRANSCRIPT_BIND_WINDOW_MS)).toBe(false);
    expect(composerFeedWatches({
      status: "unknown", conversation_id: null, end_reason: "MACHINE_OFFLINE", started_at: started, created_at: 1,
    }, started)).toBe(false);
    expect(composerBindAnchor({ created_at: 1, started_at: started })).toBe(started);
    expect(composerBindAnchor({ created_at: 1, started_at: null })).toBe(1);
  });
});

describe("windows composer bind", () => {
  const cid = "251e2de9-fef2-4ef9-aadd-663258b24116";
  const bubbleId = "aa287f49-6f3b-4c12-972d-9da1fc11d66b";

  test("empty headers read bubble keys by index range, not a full-table LIKE", () => {
    const calls: { sql: string; args: unknown[] }[] = [];
    const db = {
      query(sql: string) {
        return {
          get(...args: unknown[]) {
            calls.push({ sql, args });
            const key = String(args[0] ?? "");
            if (key.startsWith("bubbleId:")) {
              return { value: JSON.stringify({ type: 1, text: "probe", requestId: "g" }) };
            }
            return {
              value: JSON.stringify({
                status: "completed",
                chatGenerationUUID: "",
                fullConversationHeadersOnly: [],
              }),
            };
          },
          all(...args: unknown[]) {
            calls.push({ sql, args });
            return [{ key: `bubbleId:${cid}:${bubbleId}` }];
          },
        };
      },
    };
    const view = readComposerView(db, cid);
    expect(view?.bubbles.map((b) => b.id)).toEqual([bubbleId]);
    expect(calls.some((c) => c.sql.includes("LIKE"))).toBe(false);
    const range = calls.find((c) => c.sql.includes("key >= ?1"));
    expect(range?.args).toEqual([`bubbleId:${cid}:`, `bubbleId:${cid};`]);
  });

  test("empty fullConversationHeadersOnly still reads bubbleId rows and ignores tool fragments", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "generating",
      chatGenerationUUID: CURSOR_GEN,
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${bubbleId}`, JSON.stringify({
      type: 1, text: "ARMADA-WIN-DB-PROBE-20261111-0922", requestId: CURSOR_GEN,
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(
      `bubbleId:${cid}:${bubbleId}/t:call-080fe9e1-e15f-4539-b136-2530bd70098e-0`,
      JSON.stringify({ type: 2, text: "tool fragment" }),
    );
    const live = readComposerView(db, cid);
    expect(live?.status).toBe("generating");
    expect(live?.generationId).toBe(CURSOR_GEN);
    expect(live?.bubbles.map((b) => b.id)).toEqual([bubbleId]);
    const armed = planComposerTick(live!, [], emptyCursor());
    expect(armed.events.some((e) => e.hook === "stop")).toBe(false);
    expect(armed.events.find((e) => e.hook === "beforeSubmitPrompt")?.payload.generation_id).toBe(CURSOR_GEN);
    db.query("UPDATE cursorDiskKV SET value=?1 WHERE key=?2").run(JSON.stringify({
      status: "completed",
      chatGenerationUUID: "",
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    }), `composerData:${cid}`);
    const done = planComposerTick(readComposerView(db, cid)!, [], armed.cursor);
    expect(done.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: CURSOR_GEN,
    });
    db.close();
  });

  test("empty headers order turns by createdAt, not bubble id (r-ac71f2e4)", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    const setComposer = (gen: string, status = "generating") => db.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status,
      chatGenerationUUID: gen,
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    }));
    const put = (id: string, value: unknown) => {
      db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${id}`, JSON.stringify(value));
    };
    const merge = "fda5ce29-799d-46c8-9d94-ac041c2b6464";
    const note = "12b6f6f6-501a-429d-bdf5-7e8e9451419f";
    const mergeGen = "1a76fe6e-d346-42d8-9165-e711eb453882";
    const noteGen = "54460902-63be-41e2-8bd8-873de32d4486";
    put(merge, { type: 1, text: "Findesk可以合并的先合并", requestId: mergeGen, createdAt: "2026-11-19T06:07:53.837Z" });
    put(`${merge}/s:1`, { type: 2, text: "合并完了", turnDurationMs: 298000, createdAt: "2026-11-19T06:12:52.000Z" });
    put(note, {
      type: 1,
      text: "<system_notification>subagent done</system_notification>\n<user_query>Perform any necessary follow-up actions in response to the subagent completion above.</user_query>",
      createdAt: "2026-11-19T06:51:37.170Z",
    });

    setComposer("");
    expect(readComposerView(db, cid)!.bubbles.map((b) => b.id)).toEqual([merge, `${merge}/s:1`, note]);

    const prior = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "Findesk可以合并的先合并", bubble_id: merge, generation_id: mergeGen, conversation_id: cid } },
      { source: "db", hook: "afterAgentResponse", payload: { text: "合并完了", bubble_id: `${merge}/s:1`, generation_id: mergeGen, conversation_id: cid } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: mergeGen, conversation_id: cid } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "<system_notification>", bubble_id: note, conversation_id: cid } },
    ]);
    setComposer(noteGen, "generating");
    const armed = planComposerTick(readComposerView(db, cid)!, [], prior);
    const rearmed = armed.events.filter((e) => e.hook === "beforeSubmitPrompt");
    expect(rearmed.map((e) => e.payload.bubble_id)).not.toContain(merge);
    expect(armed.events.some((e) => e.hook === "stop")).toBe(false);

    put(`${note}/s:1`, { type: 2, text: "HTML 报告已经写好", turnDurationMs: 280000, createdAt: "2026-11-19T06:56:10.000Z" });
    expect(readComposerView(db, cid)!.bubbles.map((b) => b.id)).toEqual([merge, `${merge}/s:1`, note, `${note}/s:1`]);
    setComposer("", "completed");
    const done = planComposerTick(readComposerView(db, cid)!, [], armed.cursor);
    expect(done.events.find((e) => e.hook === "stop")?.payload).toMatchObject({ status: "completed", generation_id: noteGen });
    db.close();
  });

  test("empty headers keep claude tool rows and drop their fragments", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "completed",
      chatGenerationUUID: "",
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    }));
    const tool = `${bubbleId}/t:toolu_vrtx_01HB1DfsiEzQRKiKCmZ8VarU`;
    const put = (id: string, value: unknown) => {
      db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${id}`, JSON.stringify(value));
    };
    put(bubbleId, { type: 1, text: "分析", requestId: CURSOR_GEN, createdAt: "2026-11-19T06:46:10.619Z" });
    put(tool, {
      type: 2,
      text: "",
      toolFormerData: {
        name: "task_v2",
        status: "error",
        additionalData: { status: "error", subagentComposerId: "63aa8de0-4c30-46c9-8779-e0d7da327d4a" },
      },
    });
    put(`${tool}/fc_59065b3b`, { type: 2, text: "fragment" });
    const view = readComposerView(db, cid);
    expect(view?.bubbles.map((b) => b.id)).toEqual([bubbleId, tool]);
    expect(view?.bubbles[1]).toMatchObject({
      toolName: "task_v2",
      toolStatus: "error",
      subagentComposerId: "63aa8de0-4c30-46c9-8779-e0d7da327d4a",
    });
    db.close();
  });

  test("empty headers read s: text and thinking, and empty tool calls", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "completed",
      chatGenerationUUID: "",
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    }));
    const put = (id: string, value: unknown) => {
      db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${id}`, JSON.stringify(value));
    };
    const call = `${bubbleId}/t:call-080fe9e1-e15f-4539-b136-2530bd70098e-0`;
    put(bubbleId, { type: 1, text: "do the thing", requestId: CURSOR_GEN });
    put(`${bubbleId}/s:1`, { type: 2, text: "", thinking: { text: "looking" } });
    put(`${bubbleId}/s:10`, { type: 1, text: "the long report", turnDurationMs: 219447 });
    put(`${bubbleId}/s:2`, { type: 2, text: "short note" });
    put(`${bubbleId}/s:3`, { type: 2, text: "tool said this", toolFormerData: { name: "read_file_v2", status: "completed" } });
    put(call, { type: 2, text: "", toolFormerData: { name: "read_file_v2", status: "completed" } });
    put(`${call}/fc_59065b3b`, { type: 2, text: "file body" });
    const view = readComposerView(db, cid);
    expect(view?.bubbles.map((b) => b.id)).toEqual([
      bubbleId,
      `${bubbleId}/s:1`,
      `${bubbleId}/s:2`,
      `${bubbleId}/s:10`,
      call,
    ]);
    expect(view?.bubbles.find((b) => b.id.endsWith("/s:10"))?.type).toBe(2);
    expect(view?.bubbles.find((b) => b.id.endsWith("/s:10"))?.turnDurationMs).toBe(219447);
    const { events } = planComposerTick(view!, [], emptyCursor());
    expect(events.filter((e) => e.hook === "afterAgentThought").map((e) => e.payload.text)).toEqual(["looking"]);
    expect(events.filter((e) => e.hook === "preToolUse").map((e) => e.payload.tool_name)).toEqual(["read_file_v2"]);
    expect(events.filter((e) => e.hook === "afterAgentResponse").map((e) => e.payload.text)).toEqual([
      "short note",
      "the long report",
    ]);
    db.close();
  });

  // v1.1: 无 abortHold；uuid 清空当拍 stop。
  test("a finished aborted composer with a reply stops as completed", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      bubbles: [bubble({ id: "u", type: 1, text: "hi" })],
    }), [], emptyCursor()).cursor;
    const cleared = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: null,
      bubbles: [
        bubble({ id: "u", type: 1, text: "hi" }),
        bubble({ id: "a", type: 2, text: "the reply" }),
      ],
    });
    const done = planComposerTick(cleared, [], armed);
    expect(done.events.find((e) => e.hook === "afterAgentResponse")?.payload.text).toBe("the reply");
    expect(done.events.find((e) => e.hook === "stop")?.payload.status).toBe("completed");
  });

  test("a finished aborted shell with no reply and empty abortReason stops as completed", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      bubbles: [bubble({ id: "u", type: 1, text: "hi" })],
    }), [], emptyCursor()).cursor;
    const cleared = snap({
      cid: "cid-1",
      status: "aborted",
      abortReason: "",
      generationId: null,
      bubbles: [bubble({ id: "u", type: 1, text: "hi" })],
    });
    const done = planComposerTick(cleared, [], armed);
    expect(done.events.find((e) => e.hook === "stop")?.payload.status).toBe("completed");
  });

  test("a finished user abort with abortReason user stops as aborted", () => {
    const armed = planComposerTick(snap({
      cid: "cid-1",
      bubbles: [bubble({ id: "u", type: 1, text: "hi" })],
    }), [], emptyCursor()).cursor;
    const cleared = snap({
      cid: "cid-1",
      status: "aborted",
      abortReason: "user",
      generationId: null,
      bubbles: [bubble({ id: "u", type: 1, text: "hi" })],
    });
    const done = planComposerTick(cleared, [], armed);
    expect(done.events.find((e) => e.hook === "stop")?.payload.status).toBe("aborted");
  });

  // r-bc2444c5: the hook already wrote beforeSubmitPrompt, then Cursor aborted
  // with an empty assistant bubble. The feed's first look never sees a live uuid.
  test("a hook submit plus an already-aborted empty composer stops on the error", () => {
    const cursor = cursorFromEmitted([
      { source: "hook", hook: "beforeSubmitPrompt", payload: { prompt: "看图", bubble_id: "u", generation_id: "gen-live", conversation_id: "cid-1" } },
    ]);
    expect(cursor.sawGeneration).toBe(true);
    expect(cursor.armedGen).toBe("gen-live");
    const aborted = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: null,
      lastGenerationId: "gen-live",
      errorText: "Cannot read properties of undefined (reading 'map')",
      bubbles: [
        bubble({ id: "u", type: 1, text: "看图", requestId: "gen-live" }),
        bubble({ id: "e", type: 2, errorText: "Cannot read properties of undefined (reading 'map')" }),
      ],
    });
    const { events, cursor: next } = planComposerTick(aborted, [], cursor);
    expect(events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "error",
      generation_id: "gen-live",
      error: "COMPOSER_ERROR",
    });
    expect(next.stopped).toBe(true);
  });

  test("an already-cleared aborted composer with no error stops without a hold", () => {
    const cursor = cursorFromEmitted([
      { source: "hook", hook: "beforeSubmitPrompt", payload: { prompt: "hi", bubble_id: "u", generation_id: "gen-live" } },
    ]);
    const cleared = snap({
      cid: "cid-1",
      status: "aborted",
      generationId: null,
      bubbles: [bubble({ id: "u", type: 1, text: "hi", requestId: "gen-live" })],
    });
    const done = planComposerTick(cleared, [], cursor);
    expect(done.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "completed",
      generation_id: "gen-live",
    });
  });

  test("the first aborted sample with an empty assistant still stops once sawGeneration is set from the submit", () => {
    const first = planComposerTick(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: null,
      errorText: "Cannot read properties of undefined (reading 'map')",
      bubbles: [bubble({ id: "u", type: 1, text: "看图", requestId: "gen-live" })],
    }), [], emptyCursor());
    expect(first.cursor.sawGeneration).toBe(true);
    expect(first.events.find((e) => e.hook === "stop")?.payload).toMatchObject({
      status: "error",
      generation_id: "gen-live",
      error: "COMPOSER_ERROR",
    });
  });

  test("seedCursor remembers a submit when the uuid is already gone", () => {
    const cursor = seedCursor(snap({
      cid: "cid-1",
      status: "aborted",
      generationId: null,
      lastGenerationId: "gen-live",
      bubbles: [bubble({ id: "u", type: 1, text: "hi", requestId: "gen-live" })],
    }), [], 1);
    expect(cursor.sawGeneration).toBe(true);
    expect(cursor.armedGen).toBe("gen-live");
    expect(cursor.users).toEqual(["u"]);
  });

  test("parseComposer keeps a cleared uuid empty and reads latestChatGenerationUUID plus errorDetails", () => {
    const view = parseComposer("cid-1", {
      status: "aborted",
      chatGenerationUUID: "",
      latestChatGenerationUUID: "gen-live",
      errorDetails: { message: "Cannot read properties of undefined (reading 'map')" },
    }, [bubble({ id: "u", type: 1, text: "看图" })]);
    expect(view?.generationId).toBeNull();
    expect(view?.lastGenerationId).toBe("gen-live");
    expect(view?.status).toBe("aborted");
    expect(composerErrorText(view?.errorText)).toContain("map");
    expect(view?.errorText).toContain("map");
  });

  test("parseComposer reads conversationState lastRun field 52", () => {
    const live = "f3b69656-4a63-437d-8858-0848579d52a5";
    const view = parseComposer("cid-1", {
      status: "aborted",
      chatGenerationUUID: live,
      unfinishedRunAt: 1_798_112_571_219,
      conversationState: encodeConversationStateLastRun(live, 1, 1_798_112_566_503),
    }, []);
    expect(view?.lastRun).toEqual({
      runId: live,
      status: 1,
      startedAtMs: 1_798_112_566_503,
    });
    expect(composerTurnInFlight(view!)).toBe(true);
  });

  test("binds the composer createNew wrote, without a user bubble and across Windows path case", () => {
    const anchor = 1_794_360_201_000;
    const headers = [
      {
        composerId: cid, createdAt: 1_794_360_201_518, isSubagent: false,
        workspacePath: "c:\\Users\\PC\\Desktop\\work", firstUserText: null,
      },
      {
        composerId: "later", createdAt: anchor + 20_000, isSubagent: false,
        workspacePath: "C:\\Users\\PC\\Desktop\\work", firstUserText: null,
      },
    ];
    expect(matchComposer(headers, {
      prompt: "ARMADA-WIN-DB-PROBE-20261111-0922",
      workspaceRoot: "c:\\Users\\PC\\Desktop\\work",
      createdAt: anchor,
    }, new Set())).toBeNull();
    expect(matchComposerByCreatedAt(headers, {
      workspaceRoot: "c:\\Users\\PC\\Desktop\\work",
      createdAt: anchor,
    }, new Set())).toBe(cid);
  });
});

describe("composer header bind", () => {
  test("matches workspace, time, and the first user bubble; skips a subagent and a second candidate", () => {
    const run = { prompt: "do the thing", workspaceRoot: "/ws/a", createdAt: 1_000_000 };
    const headers = [
      { composerId: "sub", createdAt: 1_000_010, isSubagent: true, workspacePath: "/ws/a", firstUserText: "do the thing" },
      { composerId: "ok", createdAt: 1_000_006, isSubagent: false, workspacePath: "/ws/a", firstUserText: "do the thing" },
      { composerId: "other", createdAt: 1_000_006, isSubagent: false, workspacePath: "/ws/b", firstUserText: "do the thing" },
      { composerId: "early", createdAt: 1_000_000 - 6_000, isSubagent: false, workspacePath: "/ws/a", firstUserText: "do the thing" },
    ];
    expect(matchComposer(headers, run, new Set())).toBe("ok");
    expect(matchComposer([...headers, { ...headers[1]!, composerId: "also" }], run, new Set())).toBeNull();
  });

  test("inbox file chip in front of the prompt still binds that prompt", () => {
    const prompt = "帮忙格式化一下这个小说的格式，调整成更加符合看小说的阅读习惯，而且把无关小说的内容做一下删除，包括但不限于打赏等内容";
    const chip = "@.armada/inbox/r-e4992caf-a504-4298-92ea-b1fa076b112c/0f3eacff-r-e4992caf-a504-4298-92ea-b1fa076b112c-鹏程万里一二未删减整理.txt ";
    const started = 1_795_071_908_000;
    const run = { prompt, workspaceRoot: "/Users/apple/Desktop/desk/generative-ui-customer", createdAt: started };
    const headers = [
      {
        composerId: "1855f0d1-98ef-4751-b808-d82162361e4e",
        createdAt: started - 600_000,
        isSubagent: false,
        workspacePath: run.workspaceRoot,
        firstUserText: chip + prompt,
      },
      {
        composerId: "3c0d9f35-b08d-43d1-8884-e33d91fa2751",
        createdAt: started,
        isSubagent: false,
        workspacePath: run.workspaceRoot,
        firstUserText: chip + prompt,
      },
    ];
    expect(matchComposer(headers, run, new Set())).toBe("3c0d9f35-b08d-43d1-8884-e33d91fa2751");
    expect(matchComposer(headers, { ...run, createdAt: started - 600_000 }, new Set())).toBeNull();
    expect(matchComposer([{
      composerId: "readme", createdAt: started, isSubagent: false,
      workspacePath: run.workspaceRoot, firstUserText: "@README.md " + prompt,
    }], run, new Set())).toBeNull();
  });

  test("Mac inbox file chip on the next line still binds that prompt", () => {
    const prompt = "仅测试文件派发，回复你好即可";
    const chip = "@.armada/inbox/r-8b6a97e5-446d-4ae6-91d6-6ca0c14d0d6e/aeca9309-r-8b6a97e5-446d-4ae6-91d6-6ca0c14d0d6e-2026-12-08.log";
    const started = 1_796_726_295_873;
    const run = {
      prompt,
      workspaceRoot: "/Users/apple/Desktop/desk",
      createdAt: started,
      attachmentCount: 1,
    };
    expect(matchComposer([{
      composerId: "1da438e8-d299-4bc8-a3b1-c455f8d6e9be",
      createdAt: started,
      isSubagent: false,
      workspacePath: run.workspaceRoot,
      firstUserText: `${prompt}\n${chip}`,
    }], run, new Set())).toBe("1da438e8-d299-4bc8-a3b1-c455f8d6e9be");
    expect(matchComposer([{
      composerId: "readme", createdAt: started, isSubagent: false,
      workspacePath: run.workspaceRoot, firstUserText: `${prompt}\n@README.md`,
    }], run, new Set())).toBeNull();
  });

  test("a later follow-up that sorts first is not the dispatch prompt", () => {
    const prompt = "帮忙格式化一下这个小说的格式，调整成更加符合看小说的阅读习惯，而且把无关小说的内容做一下删除，包括但不限于打赏等内容";
    const chip = "@.armada/inbox/r-e4992caf-a504-4298-92ea-b1fa076b112c/0f3eacff-r-e4992caf-a504-4298-92ea-b1fa076b112c-鹏程万里一二未删减整理.txt ";
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, createdAt INTEGER, isSubagent INTEGER, value TEXT);
      CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
    `);
    const cid = "3c0d9f35-b08d-43d1-8884-e33d91fa2751";
    const started = 1_795_071_908_763;
    db.query("INSERT INTO composerHeaders (composerId, createdAt, isSubagent, value) VALUES (?1,?2,0,?3)").run(
      cid, started, JSON.stringify({ workspaceIdentifier: { uri: { fsPath: "/Users/apple/Desktop/desk/generative-ui-customer" } } }),
    );
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "completed",
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    }));
    const follow = "3cb60800-e9e5-4c2f-8ae3-e54fba5393fc";
    const original = "7cc549a2-12a9-40ef-b3ac-ad6dd9c02626";
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${follow}`, JSON.stringify({
      type: 1, text: "新文件在哪里", startedAtMs: started + 240_000,
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${original}`, JSON.stringify({
      type: 1, text: chip + prompt, startedAtMs: started,
    }));
    const headers = readHeaderCandidates(db, started - 5_000);
    expect(headers[0]?.firstUserText).toBe(chip + prompt);
    expect(dispatchUserText([
      { id: follow, type: 1, text: "新文件在哪里", thinking: "", toolName: "", toolStatus: "", subagentComposerId: "", requestId: "", startedAtMs: started + 240_000 },
      { id: original, type: 1, text: chip + prompt, thinking: "", toolName: "", toolStatus: "", subagentComposerId: "", requestId: "", startedAtMs: started },
    ])).toBe(chip + prompt);
    expect(matchComposer(headers, {
      prompt, workspaceRoot: "/Users/apple/Desktop/desk/generative-ui-customer", createdAt: started,
    }, new Set())).toBe(cid);
    db.close();
  });
});

describe("composer sqlite read", () => {
  test("reads the header workspace and the first user bubble", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, createdAt INTEGER, isSubagent INTEGER, value TEXT);
      CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
    `);
    const cid = "cid-1";
    db.query("INSERT INTO composerHeaders (composerId, createdAt, isSubagent, value) VALUES (?1,?2,0,?3)").run(
      cid, 50, JSON.stringify({ workspaceIdentifier: { uri: { fsPath: "/Users/apple/Desktop/desk" } } }),
    );
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "aborted",
      chatGenerationUUID: "gen-1",
      fullConversationHeadersOnly: [{ bubbleId: "u" }, { bubbleId: "a" }],
      subagentComposerIds: [],
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:u`, JSON.stringify({
      type: 1, text: "hello", requestId: "6bc4f02c-7ae3-4e80-a2b3-b8f613605ee7",
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:a`, JSON.stringify({
      type: 2, text: "", thinking: { text: "hmm" },
    }));
    const headers = readHeaderCandidates(db, 0);
    expect(headers).toEqual([{
      composerId: cid, createdAt: 50, isSubagent: false,
      workspacePath: "/Users/apple/Desktop/desk", firstUserText: "hello",
    }]);
    const view = readComposerView(db, cid);
    expect(view?.generationId).toBe("gen-1");
    expect(view?.status).toBe("aborted");
    expect(view?.bubbles[0]?.requestId).toBe("6bc4f02c-7ae3-4e80-a2b3-b8f613605ee7");
    expect(view?.bubbles[1]?.thinking).toBe("hmm");
    db.close();
  });

  test("r-dc6e907a: probe reads notification bubbles so leftover ura+uuid is idle", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    const cid = "cid-note";
    const noteGen = "53b81870-261d-47a9-8b5d-4f9a72fad469";
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "aborted",
      chatGenerationUUID: noteGen,
      unfinishedRunAt: 1_798_007_816_000,
      fullConversationHeadersOnly: [{ bubbleId: "u-open" }, { bubbleId: "a1" }, { bubbleId: "u-note" }],
      subagentComposerIds: [],
    }));
    const put = (id: string, bubble: Record<string, unknown>) => {
      db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${id}`, JSON.stringify(bubble));
    };
    put("u-open", { type: 1, text: "开始落地吧", requestId: "df6a2400-51c5-455f-802f-4bed8c0ee877" });
    put("a1", { type: 2, text: "三个子仓都已提交。", turnDurationMs: 20 });
    put("u-note", {
      type: 1,
      text: "<timestamp>t</timestamp>\n<system_notification>task finished</system_notification>",
      requestId: noteGen,
    });
    expect(readComposerTurnInFlight(db, cid)).toBe(false);
    db.close();
  });

  test("r-f7b200f9: probe reads reason-3 inform so leftover ura+uuid is idle", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    const cid = "cid-inform";
    const liveGen = "2e768521-6d36-469c-9ecd-7ffddf7c51d2";
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "aborted",
      chatGenerationUUID: liveGen,
      unfinishedRunAt: 1_798_080_138_390,
      fullConversationHeadersOnly: [{ bubbleId: "u-open" }, { bubbleId: "a1" }, { bubbleId: "u-inform" }],
      subagentComposerIds: [],
    }));
    const put = (id: string, bubble: Record<string, unknown>) => {
      db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${id}`, JSON.stringify(bubble));
    };
    put("u-open", { type: 1, text: "拉取一下最新的Findesk", requestId: "1248b450-1be7-413e-8b81-84d98c354c3a" });
    put("a1", { type: 2, text: "并行抽取已经改完。", turnDurationMs: 20 });
    put("u-inform", {
      type: 1,
      text: "<timestamp>t</timestamp>\n<system_notification>task notified</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
      requestId: "",
      isSimulatedMsg: true,
      simulatedMsgReason: 3,
    });
    expect(readComposerTurnInFlight(db, cid)).toBe(false);
    db.close();
  });
});

describe("machine event source", () => {
  let hub: HubServer | null = null;
  afterEach(() => { hub?.stop(); hub = null; });

  test("hub host drops hook events and keeps table events; the source cannot be switched", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-cdb-"));
    hub = createServer({ port: 0, home, composerCursorPath: join(home, "missing.vscdb") });
    const openWs = () => new Promise<WebSocket>((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w);
      w.onerror = rej;
    });
    const ws = await openWs();
    ws.send(JSON.stringify({
      type: "register", machineId: "m-local", windowId: "w-1", name: hostname(), os: "darwin",
      openWorkspaces: ["/ws/a"], cdpReady: true,
    }));
    await new Promise((r) => setTimeout(r, 80));
    const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
    });
    const created = await (await api("/api/runs", {
      method: "POST", body: JSON.stringify({ machineId: "m-local", workspaceRoot: "/ws/a", prompt: "hi" }),
    })).json() as { run: { id: string } };
    ws.send(JSON.stringify({ type: "run.bound", runId: created.run.id, conversationId: "cid-1", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));

    ws.send(JSON.stringify({
      type: "run.event", runId: created.run.id, source: "hook", hookEventName: "afterAgentThought",
      payload: { text: "from hook", conversation_id: "cid-1" }, ts: Date.now(), seq: 1,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: created.run.id, source: "db", hookEventName: "afterAgentThought",
      payload: { text: "from table", conversation_id: "cid-1" }, ts: Date.now(), seq: 2,
    }));
    await new Promise((r) => setTimeout(r, 80));
    const events = await (await api(`/api/runs/${created.run.id}/events?limit=20`)).json() as { source: string; payload: string }[];
    const thoughts = events.filter((e) => e.payload.includes("from "));
    expect(thoughts.map((e) => e.source)).toEqual(["db"]);

    const switched = await api("/api/machines/m-local", { method: "PATCH", body: JSON.stringify({ eventSource: "hooks" }) });
    expect(switched.status).toBe(400);
    const machines = await (await api("/api/machines")).json() as { id: string; local: boolean; event_source?: string }[];
    const local = machines.find((m) => m.id === "m-local");
    expect(local).toMatchObject({ local: true });
    expect(local).not.toHaveProperty("event_source");

    const other = await openWs();
    other.send(JSON.stringify({
      type: "register", machineId: "m-other", windowId: "w-2", name: "other-host", os: "darwin",
      openWorkspaces: ["/ws/b"], cdpReady: true,
    }));
    await new Promise((r) => setTimeout(r, 80));
    const otherRun = await (await api("/api/runs", {
      method: "POST", body: JSON.stringify({ machineId: "m-other", workspaceRoot: "/ws/b", prompt: "hi" }),
    })).json() as { run: { id: string } };
    other.send(JSON.stringify({ type: "run.bound", runId: otherRun.run.id, conversationId: "cid-2", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    other.send(JSON.stringify({
      type: "run.event", runId: otherRun.run.id, source: "hook", hookEventName: "afterAgentThought",
      payload: { text: "from hook", conversation_id: "cid-2" }, ts: Date.now(), seq: 1,
    }));
    await new Promise((r) => setTimeout(r, 80));
    const otherEvents = await (await api(`/api/runs/${otherRun.run.id}/events?limit=20`)).json() as { source: string; payload: string }[];
    expect(otherEvents.filter((e) => e.payload.includes("from hook")).map((e) => e.source)).toEqual(["hook"]);
    ws.close();
    other.close();
  });
});

describe("empty-header step text", () => {
  const cid = "3a022492-bb6f-4868-98c1-5cda8b46a103";
  const parent = "54220031-fed1-444c-bc37-c005c7a64146";

  test("idle key changes when a step row gains text", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    const put = (key: string, value: unknown) => {
      db.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(key, JSON.stringify(value));
    };
    put(`composerData:${cid}`, {
      status: "aborted",
      chatGenerationUUID: "",
      fullConversationHeadersOnly: [],
    });
    put(`bubbleId:${cid}:${parent}`, { type: 1, text: "去掉并提交代码", requestId: "gen-follow" });
    const before = readComposerHead(db, cid);
    put(`bubbleId:${cid}:${parent}/s:61`, { type: 2, text: "派发框里的选择已经去掉。", turnDurationMs: 128681 });
    const after = readComposerHead(db, cid);
    expect(before?.idleKey).not.toBe(after?.idleKey);
    db.close();
  });

  test("a stopped turn flushes its step text before the next user", () => {
    const next = "a0e873b1-ab37-461a-b700-4a1b6470f62e";
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "去掉并提交代码", bubble_id: parent, generation_id: "gen-follow", conversation_id: cid } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "gen-follow", conversation_id: cid } },
    ]);
    const { events } = planComposerTick(snap({
      cid,
      status: "aborted",
      generationId: "gen-next",
      bubbles: [
        bubble({ id: parent, type: 1, text: "去掉并提交代码", requestId: "gen-follow" }),
        bubble({ id: `${parent}/s:61`, type: 2, text: "派发框里的选择已经去掉。", turnDurationMs: 128681 }),
        bubble({ id: next, type: 1, text: "怎么没有返回正文？", requestId: "gen-next" }),
      ],
    }), [], cursor);
    const bodyAt = events.findIndex((e) => e.hook === "afterAgentResponse" && e.payload.text === "派发框里的选择已经去掉。");
    const nextAt = events.findIndex((e) => e.hook === "beforeSubmitPrompt" && e.payload.bubble_id === next);
    expect(bodyAt).toBeGreaterThanOrEqual(0);
    expect(nextAt).toBeGreaterThan(bodyAt);
  });
});

describe("cheap composer busy", () => {
  test("completed header is idle without reading bubbles", () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run("composerData:cid-done", JSON.stringify({
      status: "completed",
      chatGenerationUUID: "",
      fullConversationHeadersOnly: [],
    }));
    expect(cheapComposerTreeBusy(db, "cid-done")).toBe(false);
    db.close();
  });

  test("cheap busy follows lastRun RUNNING without opening bubbles", () => {
    const live = "f3b69656-4a63-437d-8858-0848579d52a5";
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run("composerData:cid-run", JSON.stringify({
      status: "aborted",
      chatGenerationUUID: live,
      unfinishedRunAt: 1_798_112_571_219,
      conversationState: encodeConversationStateLastRun(live, 1, 1_798_112_566_503),
      fullConversationHeadersOnly: [],
    }));
    expect(cheapComposerTreeBusy(db, "cid-run")).toBe(true);
    expect(readComposerTurnInFlight(db, "cid-run")).toBe(true);
    db.close();
  });

  test("idle key changes when lastRun status changes and uuid stays", () => {
    const live = "f3b69656-4a63-437d-8858-0848579d52a5";
    const db = new Database(":memory:");
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    const put = (status: number, finished?: number) => {
      db.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run("composerData:cid-run", JSON.stringify({
        status: "aborted",
        chatGenerationUUID: live,
        unfinishedRunAt: 1_798_112_571_219,
        conversationState: encodeConversationStateLastRun(live, status, 1_798_112_566_503, finished),
        fullConversationHeadersOnly: [],
      }));
    };
    put(1);
    const before = readComposerHead(db, "cid-run");
    put(2, 1_798_112_580_000);
    const after = readComposerHead(db, "cid-run");
    expect(before?.idleKey).not.toBe(after?.idleKey);
    db.close();
  });

  test("cached header prompt is reused on the next bind scan", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, createdAt INTEGER, isSubagent INTEGER, value TEXT);
      CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
    `);
    db.query("INSERT INTO composerHeaders (composerId, createdAt, isSubagent, value) VALUES (?1,?2,0,?3)").run(
      "cid-1", 50, JSON.stringify({ workspaceIdentifier: { uri: { fsPath: "/Users/apple/Desktop/desk" } } }),
    );
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run("composerData:cid-1", JSON.stringify({
      status: "generating",
      fullConversationHeadersOnly: [{ bubbleId: "u" }],
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run("bubbleId:cid-1:u", JSON.stringify({
      type: 1, text: "hello",
    }));
    const cache = new Map<string, string | null>();
    expect(readHeaderCandidates(db, 0, cache)[0]?.firstUserText).toBe("hello");
    db.query("DELETE FROM cursorDiskKV WHERE key=?1").run("bubbleId:cid-1:u");
    expect(readHeaderCandidates(db, 0, cache)[0]?.firstUserText).toBe("hello");
    db.close();
  });
});

describe("on-demand composer scan", () => {
  const cid = "865f1c85-7c5f-422a-b4b4-9116291ffb3b";
  const live = "7c53d245-0533-44e6-99e9-74958f2639cb";
  const oldUser = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
  const openUser = "01a2ab04-e40f-755a-9b21-f20e2343a6a6";
  const fullStart = `bubbleId:${cid}:`;
  const fullEnd = `bubbleId:${cid};`;

  function track(db: Database) {
    const calls: { sql: string; args: unknown[] }[] = [];
    return {
      calls,
      db: {
        query(sql: string) {
          return {
            get(...args: unknown[]) {
              calls.push({ sql, args });
              return db.query(sql).get(...args);
            },
            all(...args: unknown[]) {
              calls.push({ sql, args });
              return db.query(sql).all(...args);
            },
          };
        },
      },
    };
  }

  function fullLengthScans(calls: { sql: string; args: unknown[] }[]) {
    return calls.filter((c) =>
      c.sql.includes("length(value)")
      && c.args[0] === fullStart
      && c.args[1] === fullEnd
    );
  }

  function seedLongChat(db: Database) {
    db.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    const put = (key: string, value: unknown) => {
      db.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(key, JSON.stringify(value));
    };
    put(`composerData:${cid}`, {
      status: "aborted",
      chatGenerationUUID: live,
      unfinishedRunAt: 1_798_165_555_579,
      conversationState: encodeConversationStateLastRun(live, 1, 1_798_165_550_000),
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    });
    put(`bubbleId:${cid}:${oldUser}`, {
      type: 1, text: "当前Findesk，Core，Finclaw，Finsafe的检出分支", requestId: "old-gen",
      createdAt: "2026-12-24T08:00:00.000Z",
    });
    for (let i = 0; i < 40; i++) {
      put(`bubbleId:${cid}:${oldUser}/t:call-hist-${String(i).padStart(2, "0")}`, {
        type: 2, text: "", toolFormerData: { name: "read_file", status: "completed", rawArgs: { path: `f${i}.ts` } },
      });
    }
    put(`bubbleId:${cid}:${oldUser}/s:1`, {
      type: 2, text: "上一轮已经结束。", turnDurationMs: 1200, createdAt: "2026-12-24T08:10:00.000Z",
    });
    put(`bubbleId:${cid}:${openUser}`, {
      type: 1, text: "继续核对当前分支", requestId: live, createdAt: "2026-12-25T02:25:55.579Z",
    });
    put(`bubbleId:${cid}:${openUser}/s:1`, { type: 2, text: "先看", thinking: "checking" });
    put(`bubbleId:${cid}:${openUser}/t:call-live-0`, {
      type: 2, text: "", toolFormerData: { name: "grep", status: "running", rawArgs: { pattern: "branch" } },
    });
    return put;
  }

  test("a primed cache does not length-scan the whole empty-header chat again", () => {
    const raw = new Database(":memory:");
    seedLongChat(raw);
    const cache = emptyComposerReadCache();
    expect(readComposerView(raw, cid, cache)?.bubbles.some((b) => b.id === `${openUser}/s:1`)).toBe(true);
    const watched = track(raw);
    const again = readComposerView(watched.db, cid, cache);
    expect(again?.bubbles.find((b) => b.id === `${openUser}/s:1`)?.text).toBe("先看");
    expect(fullLengthScans(watched.calls)).toEqual([]);
    raw.close();
  });

  test("a primed cache still sees the open step grow and a new user bubble", () => {
    const raw = new Database(":memory:");
    const put = seedLongChat(raw);
    const cache = emptyComposerReadCache();
    readComposerView(raw, cid, cache);
    put(`bubbleId:${cid}:${openUser}/s:1`, { type: 2, text: "先看当前分支和未提交改动", thinking: "checking" });
    const grown = readComposerView(raw, cid, cache);
    expect(grown?.bubbles.find((b) => b.id === `${openUser}/s:1`)?.text).toBe("先看当前分支和未提交改动");
    const next = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
    put(`bubbleId:${cid}:${next}`, {
      type: 1, text: "把结果写成表", requestId: "next-gen", createdAt: "2026-12-25T03:00:00.000Z",
    });
    const moved = readComposerView(raw, cid, cache);
    expect(moved?.bubbles.map((b) => b.id)).toContain(next);
    raw.close();
  });

  test("a primed cache sees a notification user and its reply after they fill in place", () => {
    const raw = new Database(":memory:");
    const put = seedLongChat(raw);
    const cache = emptyComposerReadCache();
    readComposerView(raw, cid, cache);
    const note = "b85d65fc-7314-42af-943b-e56da6528f97";
    put(`bubbleId:${cid}:${note}`, {
      type: 1, text: "", requestId: "6e37f6f8-a967-4904-82f2-96306b54d91f",
      createdAt: "2027-01-02T12:09:19.842Z", isSimulatedMsg: true, simulatedMsgReason: 3,
    });
    expect(readComposerView(raw, cid, cache)?.bubbles.some((b) => b.id === note)).toBe(true);
    put(`bubbleId:${cid}:${note}`, {
      type: 1, text: "<system_notification>Studio 已重启</system_notification>",
      requestId: "6e37f6f8-a967-4904-82f2-96306b54d91f",
      createdAt: "2027-01-02T12:09:19.842Z", isSimulatedMsg: true, simulatedMsgReason: 3,
    });
    const filledUser = readComposerView(raw, cid, cache);
    expect(filledUser?.bubbles.find((b) => b.id === note)?.text).toContain("Studio 已重启");
    put(`bubbleId:${cid}:${note}/s:0`, {
      type: 2, text: "", createdAt: "2027-01-02T12:09:22.064Z",
    });
    put(`bubbleId:${cid}:${note}/s:4`, {
      type: 2, text: "", createdAt: "2027-01-02T12:09:28.017Z",
    });
    readComposerView(raw, cid, cache);
    put(`bubbleId:${cid}:${note}/s:0`, {
      type: 2, text: "", thinking: { text: "The user wants me to briefly inform them" },
      createdAt: "2027-01-02T12:09:22.064Z",
    });
    put(`bubbleId:${cid}:${note}/s:4`, {
      type: 2, text: "刚才停掉的是上一轮用来验证对话层定位的 Studio 进程",
      createdAt: "2027-01-02T12:09:28.017Z", turnDurationMs: 8822,
    });
    const watched = track(raw);
    const done = readComposerView(watched.db, cid, cache);
    expect(done?.bubbles.find((b) => b.id === `${note}/s:0`)?.thinking).toContain("briefly inform");
    expect(done?.bubbles.find((b) => b.id === `${note}/s:4`)?.text).toContain("刚才停掉的是上一轮");
    expect(fullLengthScans(watched.calls)).toEqual([]);
    raw.close();
  });

  test("a primed cache retries a notification user that first landed unloadable", () => {
    const raw = new Database(":memory:");
    const put = seedLongChat(raw);
    const cache = emptyComposerReadCache();
    readComposerView(raw, cid, cache);
    const note = "5f4c3000-125f-4dbf-9b39-c058fd071b39";
    raw.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${note}`, "");
    put(`bubbleId:${cid}:${note}/t:call-ce58fda6`, {
      type: 2, text: "", createdAt: "2027-01-02T17:51:28.155Z",
      toolFormerData: { name: "read_file_v2", status: "completed" },
    });
    const unloaded = readComposerView(raw, cid, cache);
    expect(unloaded?.bubbles.some((b) => b.id === note)).toBe(false);
    expect(unloaded?.bubbles.some((b) => b.toolName === "read_file_v2" && b.id.startsWith(note))).toBe(true);
    put(`bubbleId:${cid}:${note}/s:0`, { type: 2, text: "", createdAt: "2027-01-02T17:51:26.485Z" });
    put(`bubbleId:${cid}:${note}/s:4`, { type: 2, text: "", createdAt: "2027-01-02T17:51:30.876Z" });
    readComposerView(raw, cid, cache);
    put(`bubbleId:${cid}:${note}`, {
      type: 1, text: "<system_notification>旧的 Studio 进程已经停掉</system_notification>",
      requestId: "7f0c5085-0b44-4b4f-8087-a667e1daf1f9",
      createdAt: "2027-01-02T17:51:24.646Z", isSimulatedMsg: true, simulatedMsgReason: 3,
    });
    put(`bubbleId:${cid}:${note}/s:0`, {
      type: 2, text: "", thinking: { text: "The user wants me to briefly inform them" },
      createdAt: "2027-01-02T17:51:26.485Z",
    });
    put(`bubbleId:${cid}:${note}/s:4`, {
      type: 2, text: "旧的 Studio 进程已经停掉，这是重启时主动结束的。",
      createdAt: "2027-01-02T17:51:30.876Z", turnDurationMs: 6770,
    });
    const watched = track(raw);
    const done = readComposerView(watched.db, cid, cache);
    expect(done?.bubbles.find((b) => b.id === note)?.text).toContain("旧的 Studio 进程已经停掉");
    expect(done?.bubbles.find((b) => b.id === `${note}/s:0`)?.thinking).toContain("briefly inform");
    expect(done?.bubbles.find((b) => b.id === `${note}/s:4`)?.text).toContain("旧的 Studio 进程已经停掉");
    expect(cache.lastParent).toBe(note);
    expect(fullLengthScans(watched.calls)).toEqual([]);
    raw.close();
  });

  test("a primed idle head does not length-scan history, and still notices open-step text", () => {
    const raw = new Database(":memory:");
    const put = seedLongChat(raw);
    const cache = emptyComposerReadCache();
    readComposerView(raw, cid, cache);
    const watched = track(raw);
    const before = readComposerHead(watched.db, cid, cache);
    expect(fullLengthScans(watched.calls)).toEqual([]);
    put(`bubbleId:${cid}:${openUser}/s:1`, { type: 2, text: "先看当前分支和未提交改动", thinking: "checking" });
    const after = readComposerHead(raw, cid, cache);
    expect(before?.idleKey).not.toBe(after?.idleKey);
    raw.close();
  });

  test("a warm cursor plans from the last seen user, not the whole history", () => {
    const historyTools = Array.from({ length: 30 }, (_, i) => bubble({
      id: `${oldUser}/t:call-hist-${String(i).padStart(2, "0")}`,
      toolName: "read_file",
      toolStatus: "completed",
    }));
    const full = snap({
      cid,
      status: "aborted",
      generationId: live,
      lastRun: { runId: live, status: 1 },
      bubbles: [
        bubble({ id: oldUser, type: 1, text: "当前Findesk，Core，Finclaw，Finsafe的检出分支", requestId: "old-gen" }),
        ...historyTools,
        bubble({ id: `${oldUser}/s:1`, type: 2, text: "上一轮已经结束。", turnDurationMs: 1200 }),
        bubble({ id: openUser, type: 1, text: "继续核对当前分支", requestId: live }),
        bubble({ id: `${openUser}/s:1`, type: 2, text: "先看", thinking: "checking" }),
        bubble({ id: `${openUser}/t:call-live-0`, toolName: "grep", toolStatus: "running" }),
      ],
    });
    const cursor = cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "当前Findesk", bubble_id: oldUser, generation_id: "old-gen", conversation_id: cid } },
      ...historyTools.map((b) => ({
        source: "db" as const, hook: "preToolUse",
        payload: { tool_name: "read_file", bubble_id: b.id, generation_id: "old-gen", conversation_id: cid },
      })),
      { source: "db", hook: "afterAgentResponse", payload: { text: "上一轮已经结束。", bubble_id: `${oldUser}/s:1`, generation_id: "old-gen", conversation_id: cid } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: "old-gen", conversation_id: cid } },
      { source: "db", hook: "beforeSubmitPrompt", payload: { prompt: "继续核对当前分支", bubble_id: openUser, generation_id: live, conversation_id: cid } },
    ]);
    const tick = composerTickView(full, cursor);
    expect(tick.bubbles[0]?.id).toBe(openUser);
    expect(tick.bubbles.some((b) => b.id.startsWith(`${oldUser}/t:`))).toBe(false);
    const cold = planComposerTick(full, [], cursor);
    const warm = planComposerTick(tick, [], cursor);
    expect(warm.events.map((e) => e.hook)).toEqual(cold.events.map((e) => e.hook));
    expect(warm.events.some((e) => e.hook === "preToolUse" && e.payload.bubble_id === `${openUser}/t:call-live-0`)).toBe(true);
  });
});
