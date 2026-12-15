/**
 * 交付用反例证据：这些断言描述「仍可能翻车」的边界，不是声称已消灭。
 * 失败 = 行为漂移，需重审产品取舍。
 */
import { describe, expect, test } from "bun:test";
import { STOP_RESEND_MAX, emptyCursor, unlatchForStopResend } from "../src/composerDb";
import { decideStop } from "../src/generationOwnership";

describe("known counterexample evidence", () => {
  test("X1: after STOP_RESEND_MAX, further unlatch is denied (card may stay running if stop keeps ignoring)", () => {
    let c = emptyCursor();
    c.stopped = true;
    for (let i = 0; i < STOP_RESEND_MAX; i++) {
      c = { ...unlatchForStopResend(c, "live").cursor, stopped: true };
    }
    const last = unlatchForStopResend(c, "live");
    expect(last.allowed).toBe(false);
    expect(last.cursor.stopped).toBe(true);
  });

  test("X2: STOP_GEN_MISMATCH still ignores in decideStop — onStopEvent does not repair mismatch (sidecar)", () => {
    const d = decideStop({
      stopCid: "cid",
      runConversationId: "cid",
      stopGenerationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      liveGenerationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      hasHubFollowup: true,
      retired: [],
    });
    expect(d).toEqual({ action: "ignore", audit: "STOP_GEN_MISMATCH" });
  });

  test("X3: composer probe contract — only explicit true reopens; null/false do not", () => {
    // 与 RunService.composerInFlight 同构：=== true 才 busy。
    const asBusy = (v: boolean | null | undefined) => v === true;
    expect(asBusy(true)).toBe(true);
    expect(asBusy(false)).toBe(false);
    expect(asBusy(null)).toBe(false);
    expect(asBusy(undefined)).toBe(false);
  });

  test("X4: open Task child still blocks parent stop (regression guard for middleware)", async () => {
    const { planComposerTick, emptyCursor } = await import("../src/composerDb");
    type Bubble = import("../src/composerDb").ComposerBubble;
    type View = import("../src/composerDb").ComposerView;
    const bubble = (p: Partial<Bubble> & { id: string }): Bubble => ({
      type: 2, text: "", thinking: "", toolName: "", toolStatus: "", subagentComposerId: "", requestId: "", ...p,
    });
    const parent: View = {
      cid: "p", status: "aborted", generationId: null, subagentIds: ["c"],
      bubbles: [
        bubble({ id: "u", type: 1, text: "go", requestId: "g1" }),
        bubble({ id: "a", type: 2, text: "ok", turnDurationMs: 1, subagentComposerId: "c" }),
      ],
    };
    const child: View = {
      cid: "c", status: "generating", generationId: "cg", subagentIds: [],
      bubbles: [bubble({ id: "t", type: 2, text: "still working" })],
    };
    const prior = emptyCursor();
    prior.sawGeneration = true;
    prior.livedGens = ["g1"];
    prior.armedGen = "g1";
    prior.users = ["u"];
    prior.assistants = ["a"];
    prior.assistantText = { a: "ok" };
    prior.children = { c: { texts: [], closed: false } };
    const { events } = planComposerTick(parent, [child], prior);
    expect(events.find((e) => e.hook === "stop")).toBeUndefined();
  });

  test("X5: aborted Task child does not pin parent via closed sticky (no reopen兜底)", async () => {
    const { planComposerTick, emptyCursor } = await import("../src/composerDb");
    type Bubble = import("../src/composerDb").ComposerBubble;
    type View = import("../src/composerDb").ComposerView;
    const bubble = (p: Partial<Bubble> & { id: string }): Bubble => ({
      type: 2, text: "", thinking: "", toolName: "", toolStatus: "", subagentComposerId: "", requestId: "", ...p,
    });
    const parent: View = {
      cid: "p", status: "aborted", generationId: null, subagentIds: ["c"],
      bubbles: [
        bubble({ id: "u", type: 1, text: "go", requestId: "g1" }),
        bubble({ id: "a", type: 2, text: "ok", turnDurationMs: 1, subagentComposerId: "c" }),
      ],
    };
    const child: View = {
      cid: "c", status: "aborted", generationId: "cg", subagentIds: [],
      bubbles: [bubble({ id: "t", type: 2, text: "leftover growth" })],
    };
    const prior = emptyCursor();
    prior.sawGeneration = true;
    prior.livedGens = ["g1"];
    prior.armedGen = "g1";
    prior.users = ["u"];
    prior.assistants = ["a"];
    prior.assistantText = { a: "ok" };
    prior.children = { c: { texts: ["old"], closed: false } };
    const { events, cursor } = planComposerTick(parent, [child], prior);
    expect(events.find((e) => e.hook === "stop")?.payload.status).toBe("completed");
    expect(cursor.stopped).toBe(true);
  });
});
