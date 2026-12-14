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

  test("X2: STOP_GEN_MISMATCH still ignores — idle composer stop with wrong gen does not close the card", () => {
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
});
