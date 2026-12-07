import { describe, expect, test } from "bun:test";
import { parseRetiredIds, appendRetired, decideArm, decideStop, isWindowsMachineOs, stopFromCursorSessionEnd, stopFromJsonlTurnEnded } from "../src/generationOwnership";

const CID = "cid-1";
const G = "gen-new";
const GOLD = "gen-old";

describe("isWindowsMachineOs", () => {
  test("win32 prefix only", () => {
    expect(isWindowsMachineOs("win32")).toBe(true);
    expect(isWindowsMachineOs("win32-x64")).toBe(true);
    expect(isWindowsMachineOs("darwin-arm64")).toBe(false);
    expect(isWindowsMachineOs("linux-x64")).toBe(false);
    expect(isWindowsMachineOs(undefined)).toBe(false);
  });
});

describe("parseRetiredIds", () => {
  test("parses array; garbage becomes empty and parseFailed", () => {
    expect(parseRetiredIds('["a"]')).toEqual({ ids: ["a"], parseFailed: false });
    expect(parseRetiredIds("not-json").parseFailed).toBe(true);
    expect(parseRetiredIds("not-json").ids).toEqual([]);
    expect(parseRetiredIds(null).ids).toEqual([]);
  });
});

describe("appendRetired", () => {
  test("skips empty and duplicate ids and does not forget earlier ones", () => {
    expect(appendRetired([], null)).toEqual([]);
    expect(appendRetired(["a"], "b")).toEqual(["a", "b"]);
    expect(appendRetired(["a"], "a")).toEqual(["a"]);
    const many = Array.from({ length: 32 }, (_, i) => `gen-${i}`);
    const next = appendRetired(many, "gen-new");
    expect(next).toEqual([...many, "gen-new"]);
  });
});

describe("decideArm", () => {
  const base = {
    hookEventName: "beforeSubmitPrompt",
    generationId: G,
    eventCid: CID,
    runConversationId: CID,
    liveGenerationId: null as string | null,
    retired: [] as string[],
  };
  test("arms owner BSP", () => {
    expect(decideArm(base)).toEqual({ action: "arm", gen: G });
  });
  test("skips non-BSP, missing gen, cid mismatch, gen===cid, retired", () => {
    expect(decideArm({ ...base, hookEventName: "afterAgentResponse" }).action).toBe("skip");
    expect(decideArm({ ...base, generationId: "" }).action).toBe("skip");
    expect(decideArm({ ...base, eventCid: "other" }).action).toBe("skip");
    expect(decideArm({ ...base, generationId: CID }).action).toBe("skip");
    expect(decideArm({ ...base, retired: [G] }).action).toBe("skip");
  });
  test("same live gen is skip already_armed_same (idempotent, no overwrite needed)", () => {
    const d = decideArm({ ...base, liveGenerationId: G });
    expect(d.action).toBe("skip");
    expect(d).toMatchObject({ reason: "already_armed_same" });
  });
  test("new owner BSP while armed rearms and retires the stale live gen", () => {
    expect(decideArm({ ...base, liveGenerationId: GOLD })).toEqual({
      action: "rearm", gen: G, retire: GOLD,
    });
  });

  // r-43b92cc0 17:05:25: protocol resume has no BSP. UUID preToolUse rearms;
  // afterAgentThought and sidecar suffix gens must not.
  const G2 = "012de2b6-ebc5-4846-b36b-17c0f54b82df";
  const G1 = "6da7b38e-c959-461a-bb2d-b97197179771";
  const SIDECAR = "012de2b6-ebc5-4846-b36b-17c0f54b82df-0-6k9b";
  const resume = {
    ...base,
    generationId: G2,
    liveGenerationId: G1,
  };
  test("owner-cid UUID preToolUse rearms and retires the drained parent gen", () => {
    expect(decideArm({ ...resume, hookEventName: "preToolUse" })).toEqual({
      action: "rearm", gen: G2, retire: G1,
    });
  });
  test("afterAgentThought does not arm, even with a UUID gen", () => {
    const d = decideArm({ ...resume, hookEventName: "afterAgentThought" });
    expect(d.action).toBe("skip");
  });
  test("a replayed preToolUse of a retired id cannot steal the live turn", () => {
    const older = Array.from({ length: 32 }, (_, i) =>
      `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const replayed = older[0]!;
    const live = "f8edb856-622a-47ff-af10-53dd1ca74aff";
    const retired = appendRetired(older, "56adaf70-372d-4124-898c-6f94a29f1282");
    expect(retired).toContain(replayed);
    expect(decideArm({
      hookEventName: "preToolUse",
      generationId: replayed,
      eventCid: CID,
      runConversationId: CID,
      liveGenerationId: live,
      retired,
    })).toEqual({ action: "skip", reason: "retired" });
    expect(decideStop({
      stopCid: CID,
      runConversationId: CID,
      stopGenerationId: live,
      liveGenerationId: live,
      hasHubFollowup: true,
      retired,
    })).toEqual({ action: "apply" });
  });
  test("sidecar suffix preToolUse does not rearm (r-43b92cc0 -0-6k9b)", () => {
    const d = decideArm({
      ...resume, hookEventName: "preToolUse", generationId: SIDECAR,
    });
    expect(d.action).toBe("skip");
    expect(d).toMatchObject({ reason: "sidecar_gen" });
  });

  // r-72d5465a: NO_ACTIVITY retired 685b222e, retry minted unseen hub gen 9aa089e6.
  // Composer kept 685b222e. Stop of that id was STOP_GEN_RETIRED and the card stayed running.
  const OPEN = "685b222e-905e-42ad-966e-3cad0d5c4eea";
  const HUB = "9aa089e6-be36-4c7c-837b-2bc698ba82f9";
  const OWNER = "95a98d87-a707-4fd0-a419-846846b917db";
  const reclaim = {
    hookEventName: "beforeSubmitPrompt" as const,
    generationId: OPEN,
    eventCid: OWNER,
    runConversationId: OWNER,
    liveGenerationId: HUB,
    retired: [OPEN],
    liveUnseen: true,
  };
  test("r-72d5465a: unseen hub gen yields the still-open composer generation", () => {
    expect(decideArm(reclaim)).toEqual({ action: "rearm", gen: OPEN, retire: HUB });
    expect(decideArm({ ...reclaim, hookEventName: "preToolUse" })).toEqual({
      action: "rearm", gen: OPEN, retire: HUB,
    });
  });
  test("unseen hub gen does not yield an older retired id or a seen live gen", () => {
    expect(decideArm({ ...reclaim, generationId: "older-gen", retired: ["older-gen", OPEN] }).action).toBe("skip");
    expect(decideArm({ ...reclaim, liveUnseen: false })).toMatchObject({ action: "skip", reason: "retired" });
    expect(decideArm({ ...reclaim, hookEventName: "afterAgentThought" }).action).toBe("skip");
  });
});

describe("decideStop", () => {
  const base = {
    stopCid: CID,
    runConversationId: CID,
    stopGenerationId: G,
    liveGenerationId: G as string | null,
    hasHubFollowup: false,
    retired: [] as string[],
  };
  test("matching gen applies", () => {
    expect(decideStop(base)).toEqual({ action: "apply" });
  });
  test("child cid ignored; retired; mismatch; unarmed; no-gen after followup; initial gen-less applies", () => {
    expect(decideStop({ ...base, stopCid: "child" })).toEqual({ action: "ignore", audit: "STOP_CID_MISMATCH" });
    expect(decideStop({ ...base, retired: [G] })).toEqual({ action: "ignore", audit: "STOP_GEN_RETIRED" });
    expect(decideStop({ ...base, liveGenerationId: GOLD })).toEqual({ action: "ignore", audit: "STOP_GEN_MISMATCH" });
    expect(decideStop({ ...base, liveGenerationId: null })).toEqual({ action: "ignore", audit: "STOP_UNARMED" });
    expect(decideStop({ ...base, stopGenerationId: null, liveGenerationId: G })).toEqual({ action: "ignore", audit: "STOP_NO_GEN" });
    expect(decideStop({ ...base, stopGenerationId: null, liveGenerationId: null, hasHubFollowup: true }))
      .toEqual({ action: "ignore", audit: "STOP_NO_GEN" });
    expect(decideStop({ ...base, stopGenerationId: null, liveGenerationId: null, hasHubFollowup: false }))
      .toEqual({ action: "apply", audit: "STOP_NO_GEN_INITIAL" });
  });
  test("missing stop cid still can apply (Windows synth)", () => {
    expect(decideStop({ ...base, stopCid: undefined })).toEqual({ action: "apply" });
  });
  test("Cursor 3.18 session stop uses a sidecar gen; apply only after live turn settled", () => {
    // Real 17:43: AAR c65e24cc then stop 6ff69bf9 same cid — composer never emits its own stop.
    const sidecar = { ...base, stopGenerationId: "6ff69bf9-237c-45c6-a7fb-a77b554fb0cb", liveGenerationId: G };
    expect(decideStop(sidecar)).toEqual({ action: "ignore", audit: "STOP_GEN_MISMATCH" });
    expect(decideStop({ ...sidecar, liveTurnSettled: true })).toEqual({ action: "apply", audit: "STOP_SESSION_GEN" });
    expect(decideStop({ ...sidecar, liveTurnSettled: true, retired: ["6ff69bf9-237c-45c6-a7fb-a77b554fb0cb"] }))
      .toEqual({ action: "ignore", audit: "STOP_GEN_RETIRED" });
  });
  test("queued outstanding turns matching completed into QUEUE_DRAIN, including STOP_SESSION_GEN", () => {
    expect(decideStop({ ...base, hasOutstandingOutbound: true }))
      .toEqual({ action: "ignore", audit: "QUEUE_DRAIN" });
    const sidecar = { ...base, stopGenerationId: "6ff69bf9-237c-45c6-a7fb-a77b554fb0cb", liveGenerationId: G };
    expect(decideStop({ ...sidecar, liveTurnSettled: true, hasOutstandingOutbound: true }))
      .toEqual({ action: "ignore", audit: "QUEUE_DRAIN" });
  });
  test("outstanding does not rewrite ignores; missing flag keeps apply", () => {
    expect(decideStop({ ...base, liveGenerationId: GOLD, hasOutstandingOutbound: true }))
      .toEqual({ action: "ignore", audit: "STOP_GEN_MISMATCH" });
    expect(decideStop({ ...base, hasOutstandingOutbound: false })).toEqual({ action: "apply" });
    expect(decideStop(base)).toEqual({ action: "apply" });
  });
  test("queued outstanding does not block aborted or error", () => {
    expect(decideStop({ ...base, hasOutstandingOutbound: true, stopStatus: "aborted" })).toEqual({ action: "apply" });
    expect(decideStop({ ...base, hasOutstandingOutbound: true, stopStatus: "error" })).toEqual({ action: "apply" });
    expect(decideStop({ ...base, hasOutstandingOutbound: true, stopStatus: "completed" }))
      .toEqual({ action: "ignore", audit: "QUEUE_DRAIN" });
  });
  test("open child jsonl turns matching completed into BG_DRAIN, including STOP_SESSION_GEN", () => {
    expect(decideStop({ ...base, hasOutstandingBackground: true }))
      .toEqual({ action: "ignore", audit: "BG_DRAIN" });
    const sidecar = { ...base, stopGenerationId: "6ff69bf9-237c-45c6-a7fb-a77b554fb0cb", liveGenerationId: G };
    expect(decideStop({ ...sidecar, liveTurnSettled: true, hasOutstandingBackground: true }))
      .toEqual({ action: "ignore", audit: "BG_DRAIN" });
  });
  test("open child jsonl does not block aborted or error", () => {
    expect(decideStop({ ...base, hasOutstandingBackground: true, stopStatus: "aborted" })).toEqual({ action: "apply" });
    expect(decideStop({ ...base, hasOutstandingBackground: true, stopStatus: "error" })).toEqual({ action: "apply" });
  });
});

describe("stopFromJsonlTurnEnded", () => {
  test("maps owner jsonl turn_ended the same way synth stop does", () => {
    expect(stopFromJsonlTurnEnded({ type: "turn_ended", status: "success" })).toEqual({ status: "completed" });
    expect(stopFromJsonlTurnEnded({ type: "turn_ended", status: "aborted" })).toEqual({ status: "aborted" });
    expect(stopFromJsonlTurnEnded({ type: "turn_ended", status: "error", error: "boom" }))
      .toEqual({ status: "error", error: "boom" });
    expect(stopFromJsonlTurnEnded({ role: "assistant" })).toBeNull();
    expect(stopFromJsonlTurnEnded(null)).toBeNull();
  });
});

describe("stopFromCursorSessionEnd", () => {
  // r-a0bc34a5 18:05:27 / 18:33:10 — real hub.db sessionEnd payloads (Cursor 3.21.9)
  const CID = "a7b63dc9-1d51-45b7-a9f6-59a10c8bb5d9";
  const G = "46e45631-22f2-4d0e-aec7-4d9db35db614";
  const generating = {
    conversation_id: CID,
    generation_id: G,
    reason: "user_close",
    duration_ms: 545094,
    is_background_agent: false,
    final_status: "generating",
    session_id: CID,
    hook_event_name: "sessionEnd",
  };
  const userCloseAborted = {
    conversation_id: CID,
    generation_id: G,
    reason: "user_close",
    duration_ms: 0,
    is_background_agent: false,
    final_status: "aborted",
    session_id: CID,
    hook_event_name: "sessionEnd",
  };

  test("r-a0bc34a5: final_status=generating is still busy (do not synthesize stop)", () => {
    expect(stopFromCursorSessionEnd(generating)).toBeNull();
  });

  test("r-a0bc34a5: user_close + aborted is composer teardown after idle ? completed stop", () => {
    expect(stopFromCursorSessionEnd(userCloseAborted)).toEqual({
      status: "completed",
      generation_id: G,
      conversation_id: CID,
    });
  });

  test("explicit cancel stays aborted; error stays error; missing final_status is fail-closed", () => {
    expect(stopFromCursorSessionEnd({ ...userCloseAborted, reason: "aborted" }))
      .toEqual({ status: "aborted", generation_id: G, conversation_id: CID });
    expect(stopFromCursorSessionEnd({
      conversation_id: CID, generation_id: G, reason: "error", final_status: "error", error_message: "boom",
    })).toEqual({ status: "error", generation_id: G, conversation_id: CID, error: "boom" });
    expect(stopFromCursorSessionEnd({ conversation_id: CID, generation_id: G, reason: "user_close" })).toBeNull();
    expect(stopFromCursorSessionEnd(null)).toBeNull();
  });
});
