import { describe, expect, test } from "bun:test";
import { followupTurnStarted, waitForFollowupStart } from "../src/followupStart";

describe("waitForFollowupStart", () => {
  test("resolves once hasStarted becomes true before timeout", async () => {
    let started = false;
    const pending = waitForFollowupStart({
      timeoutMs: 1_000,
      sleep: async () => { started = true; },
      hasStarted: () => started,
    });
    await expect(pending).resolves.toEqual({ ok: true });
  });

  test("returns FOLLOWUP_NOT_STARTED when Cursor never starts the turn", async () => {
    let t = 0;
    const result = await waitForFollowupStart({
      timeoutMs: 250,
      now: () => t,
      sleep: async (ms) => { t += ms; },
      hasStarted: () => false,
    });
    expect(result).toEqual({ ok: false, reason: "FOLLOWUP_NOT_STARTED" });
  });

  test("does not claim started after abort", async () => {
    const result = await waitForFollowupStart({
      timeoutMs: 1_000,
      now: () => 0,
      sleep: async () => {},
      hasStarted: () => false,
      shouldAbort: () => true,
    });
    expect(result).toEqual({ ok: false, reason: "CANCELLED" });
  });
});

describe("followupTurnStarted", () => {
  test("does not treat a leftover hook as this followup", () => {
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 406,
      originSize: 406,
      want: "天气？",
    })).toBe(false);
  });

  test("does not treat the previous user turn as started when the old transcript is found later", () => {
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 406,
      originSize: null,
      want: "天气？",
    })).toBe(false);
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 406,
      originSize: 0,
      want: "天气？",
    })).toBe(false);
  });

  test("a matching new transcript turn counts only after the file grows", () => {
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "天气？",
      size: 406,
      originSize: 406,
      want: "天气？",
    })).toBe(false);
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "天气？",
      size: 520,
      originSize: 406,
      want: "天气？",
    })).toBe(true);
  });

  test("Cursor still holding the previous turn is not proof this steer started", () => {
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "上一轮",
      size: 406,
      originSize: 406,
      want: "停一下。我觉得你现在的实现特别有问题。",
      composerInFlight: true,
      expectedMode: "steer",
    })).toBe(false);
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "上一轮",
      size: 406,
      originSize: 406,
      want: "刚才Windows派发任务失败了",
      composerInFlight: false,
    })).toBe(false);
  });

  test("queue mode may treat an in-flight composer as the queued submit", () => {
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "上一轮",
      size: 406,
      originSize: 406,
      want: "排队句",
      composerInFlight: true,
      expectedMode: "queue",
    })).toBe(true);
  });

  test("a hook recorded after reset counts only when it is this prompt", () => {
    expect(followupTurnStarted({
      hookStarted: true,
      hookPrompt: "天气？",
      lastPrompt: "你好",
      size: 406,
      originSize: 406,
      want: "天气？",
    })).toBe(true);
    expect(followupTurnStarted({
      hookStarted: true,
      hookPrompt: "上一轮还在跑",
      lastPrompt: "你好",
      size: 406,
      originSize: 406,
      want: "停一下。我觉得你现在的实现特别有问题。",
    })).toBe(false);
  });

  test("attachment-only followup needs the transcript to grow", () => {
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 500,
      originSize: 400,
      want: "",
    })).toBe(true);
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 400,
      originSize: 400,
      want: "",
    })).toBe(false);
    expect(followupTurnStarted({
      hookStarted: false,
      lastPrompt: "你好",
      size: 400,
      originSize: null,
      want: "",
    })).toBe(false);
  });
});
