import { describe, expect, test } from "bun:test";
import {
  shouldAdoptComposer,
  workspaceHasPendingDispatch,
} from "../src/composerAdopt";

describe("composer adopt gates", () => {
  const ok = {
    isSubagent: false,
    alreadyBound: false,
    workspaceOpen: true,
    pendingDispatchInWorkspace: false,
    busy: true,
    firstUserText: "do the thing",
  };

  test("allows busy unbound main chat with prompt in open workspace", () => {
    expect(shouldAdoptComposer(ok)).toBe(true);
  });

  test("rejects subagent / bound / closed workspace / pending dispatch / idle / empty prompt", () => {
    expect(shouldAdoptComposer({ ...ok, isSubagent: true })).toBe(false);
    expect(shouldAdoptComposer({ ...ok, alreadyBound: true })).toBe(false);
    expect(shouldAdoptComposer({ ...ok, workspaceOpen: false })).toBe(false);
    expect(shouldAdoptComposer({ ...ok, pendingDispatchInWorkspace: true })).toBe(false);
    expect(shouldAdoptComposer({ ...ok, busy: false })).toBe(false);
    expect(shouldAdoptComposer({ ...ok, firstUserText: "  " })).toBe(false);
    expect(shouldAdoptComposer({ ...ok, firstUserText: null })).toBe(false);
  });

  test("pending dispatch workspace match is path-aware", () => {
    expect(workspaceHasPendingDispatch("/Users/a/proj", ["/Users/a/proj"])).toBe(true);
    expect(workspaceHasPendingDispatch("/Users/a/other", ["/Users/a/proj"])).toBe(false);
  });
});
