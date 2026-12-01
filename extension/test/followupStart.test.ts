import { describe, expect, test } from "bun:test";
import { waitForFollowupStart } from "../src/followupStart";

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
