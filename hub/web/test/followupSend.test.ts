import { describe, expect, test } from "bun:test";
import { DISPATCH_SEND_PLACEHOLDER, endFollowupSend, isDispatchSendChord, isFollowupSendEnter, tryBeginFollowupSend } from "../src/followupSend";

describe("isFollowupSendEnter", () => {
  test("Enter sends; Shift+Enter does not", () => {
    expect(isFollowupSendEnter({ key: "Enter", shiftKey: false })).toBe(true);
    expect(isFollowupSendEnter({ key: "Enter", shiftKey: true })).toBe(false);
    expect(isFollowupSendEnter({ key: "a", shiftKey: false })).toBe(false);
  });

  test("IME composition Enter does not send (Chinese confirm)", () => {
    expect(isFollowupSendEnter({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
    expect(isFollowupSendEnter({
      key: "Enter", shiftKey: false, nativeEvent: { isComposing: true },
    })).toBe(false);
    expect(isFollowupSendEnter({
      key: "Enter", shiftKey: false, isComposing: true, nativeEvent: { keyCode: 229 },
    })).toBe(false);
  });

  test("WKWebView Enter after CJK still sends even if keyCode stays 229", () => {
    expect(isFollowupSendEnter({
      key: "Enter", shiftKey: false, nativeEvent: { keyCode: 229 },
    })).toBe(true);
  });
});

describe("isDispatchSendChord", () => {
  test("Enter sends and Shift+Enter stays a newline", () => {
    expect(isDispatchSendChord({ key: "Enter", shiftKey: false })).toBe(true);
    expect(isDispatchSendChord({ key: "NumpadEnter", shiftKey: false })).toBe(true);
    expect(isDispatchSendChord({ key: "Enter", shiftKey: true })).toBe(false);
    expect(isDispatchSendChord({ key: "a", shiftKey: false })).toBe(false);
  });

  test("IME composition does not send", () => {
    expect(isDispatchSendChord({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
    expect(isDispatchSendChord({
      key: "Enter", shiftKey: false, nativeEvent: { isComposing: true },
    })).toBe(false);
  });

  test("placeholder documents Enter send", () => {
    expect(DISPATCH_SEND_PLACEHOLDER).toContain("Enter 发送，Shift+Enter 换行");
    expect(DISPATCH_SEND_PLACEHOLDER).not.toContain("Shift+Enter 发送，Enter 换行");
  });
});

describe("tryBeginFollowupSend", () => {
  test("second call while in-flight is ignored", () => {
    const lock = { current: false };
    expect(tryBeginFollowupSend(lock)).toBe(true);
    expect(tryBeginFollowupSend(lock)).toBe(false);
    endFollowupSend(lock);
    expect(tryBeginFollowupSend(lock)).toBe(true);
  });
});
