import { describe, expect, test } from "bun:test";
import { composerCursorEvents, extensionReadsComposerDb } from "../src/remoteComposer";

describe("extensionReadsComposerDb", () => {
  test("hub host never reads again", () => {
    expect(extensionReadsComposerDb(true)).toBe(false);
  });

  test("every other controlled machine reads", () => {
    expect(extensionReadsComposerDb(false)).toBe(true);
  });

  test("until placement is known, nobody reads", () => {
    expect(extensionReadsComposerDb(null)).toBe(false);
  });
});

describe("composerCursorEvents", () => {
  test("keeps the same sources the hub feed restores from", () => {
    const got = composerCursorEvents([
      { source: "db", hook_event_name: "beforeSubmitPrompt", payload: { bubble_id: "u1" } },
      { source: "hook", hook_event_name: "afterAgentThought", payload: { text: "skip" } },
      { source: "hook", hook_event_name: "beforeSubmitPrompt", payload: { bubble_id: "u2" } },
      { source: "subagent-transcript", hook_event_name: "stop", payload: { status: "success" } },
      { source: "cdp", hook_event_name: "askQuestion", payload: { request_id: "a" } },
    ]);
    expect(got.map((e) => `${e.source}:${e.hook}`)).toEqual([
      "db:beforeSubmitPrompt",
      "hook:beforeSubmitPrompt",
      "subagent-transcript:stop",
    ]);
  });
});
