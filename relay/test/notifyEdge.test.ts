import { describe, expect, test } from "bun:test";
import { notifyEdges, NEED_INPUT_TITLE, ALERT_TITLE, operatorNotifyKey } from "../src/notifyEdge";

const snap = {
  runId: "r-1",
  prompt: "fix the bug",
  status: "running",
  pendingAsk: null as unknown,
};

const emptyPrev = {
  notifiedStatus: null as string | null,
  notifiedAskId: null as string | null,
  notifiedPromptKey: null as string | null,
};

describe("notifyEdges terminal", () => {
  test("does not fire on seed snapshot already completed", () => {
    const prev = {
      notifiedStatus: "completed",
      notifiedAskId: null,
      notifiedPromptKey: operatorNotifyKey(snap),
    };
    expect(notifyEdges(prev, { ...snap, status: "completed" })).toEqual({
      edges: [],
      notifiedStatus: "completed",
      notifiedAskId: null,
      notifiedPromptKey: operatorNotifyKey(snap),
    });
  });

  test("terminal body is the latest prompt, not the first dispatch", () => {
    const done = notifyEdges(emptyPrev, {
      ...snap,
      status: "completed",
      prompt: "第一句",
      alertPrompt: "代码改在哪里？",
    });
    expect(done.edges[0].body).toBe("代码改在哪里？");
  });

  test("terminal body falls back to the latest prompt when dispatch is empty", () => {
    const done = notifyEdges(emptyPrev, {
      ...snap,
      status: "completed",
      prompt: "  ",
      alertPrompt: "代码改在哪里？",
    });
    expect(done.edges[0].body).toBe("代码改在哪里？");
  });

  test("fires once when running becomes completed", () => {
    const first = notifyEdges(emptyPrev, { ...snap, status: "completed" });
    expect(first.edges.map((e) => e.kind)).toEqual(["completed"]);
    expect(first.edges[0].title).toBe(ALERT_TITLE.completed);
    expect(first.edges[0].body).toBe("fix the bug");
    const again = notifyEdges(
      {
        notifiedStatus: first.notifiedStatus,
        notifiedAskId: first.notifiedAskId,
        notifiedPromptKey: first.notifiedPromptKey,
      },
      { ...snap, status: "completed" },
    );
    expect(again.edges).toEqual([]);
  });

  test("reopen to running keeps completed latch; same round does not fire again", () => {
    const afterDone = notifyEdges(
      {
        notifiedStatus: "completed",
        notifiedAskId: null,
        notifiedPromptKey: operatorNotifyKey(snap),
      },
      { ...snap, status: "running" },
    );
    expect(afterDone.edges).toEqual([]);
    expect(afterDone.notifiedStatus).toBe("completed");
    const again = notifyEdges(
      {
        notifiedStatus: afterDone.notifiedStatus,
        notifiedAskId: afterDone.notifiedAskId,
        notifiedPromptKey: afterDone.notifiedPromptKey,
      },
      { ...snap, status: "completed" },
    );
    expect(again.edges).toEqual([]);
    expect(again.notifiedStatus).toBe("completed");
  });

  test("new operator followup after complete can notify again", () => {
    const first = notifyEdges(emptyPrev, { ...snap, status: "completed" });
    expect(first.edges.map((e) => e.kind)).toEqual(["completed"]);
    const nextSnap = { ...snap, alertPrompt: "结论是什么？", prompt: "fix the bug" };
    const running = notifyEdges(
      {
        notifiedStatus: first.notifiedStatus,
        notifiedAskId: first.notifiedAskId,
        notifiedPromptKey: first.notifiedPromptKey,
      },
      { ...nextSnap, status: "running" },
    );
    expect(running.edges).toEqual([]);
    expect(running.notifiedStatus).toBeNull();
    const again = notifyEdges(
      {
        notifiedStatus: running.notifiedStatus,
        notifiedAskId: running.notifiedAskId,
        notifiedPromptKey: running.notifiedPromptKey,
      },
      { ...nextSnap, status: "completed" },
    );
    expect(again.edges.map((e) => e.kind)).toEqual(["completed"]);
  });

  test("new id that appears already completed fires", () => {
    const first = notifyEdges(emptyPrev, { ...snap, runId: "r-2", status: "completed" });
    expect(first.edges.map((e) => e.kind)).toEqual(["completed"]);
  });

  test("running -> error/unknown/aborted fires; cancelled does not", () => {
    expect(notifyEdges(emptyPrev, { ...snap, status: "error" }).edges[0].kind).toBe("error");
    expect(notifyEdges(emptyPrev, { ...snap, status: "unknown" }).edges[0].kind).toBe("unknown");
    expect(notifyEdges(emptyPrev, { ...snap, status: "aborted" }).edges[0].kind).toBe("aborted");
    expect(notifyEdges(emptyPrev, { ...snap, status: "cancelled" }).edges).toEqual([]);
  });

  test("archived completed does not fire; cursor still advances so unhide will not backfill", () => {
    const hidden = notifyEdges(emptyPrev, { ...snap, status: "completed", archived: true });
    expect(hidden.edges).toEqual([]);
    expect(hidden.notifiedStatus).toBe("completed");
    const shown = notifyEdges(
      {
        notifiedStatus: hidden.notifiedStatus,
        notifiedAskId: hidden.notifiedAskId,
        notifiedPromptKey: hidden.notifiedPromptKey,
      },
      { ...snap, status: "completed", archived: false },
    );
    expect(shown.edges).toEqual([]);
  });

  test("hide after an unread complete does not fire again", () => {
    const first = notifyEdges(emptyPrev, { ...snap, status: "completed" });
    expect(first.edges).toHaveLength(1);
    const hidden = notifyEdges(
      {
        notifiedStatus: first.notifiedStatus,
        notifiedAskId: first.notifiedAskId,
        notifiedPromptKey: first.notifiedPromptKey,
      },
      { ...snap, status: "completed", archived: true },
    );
    expect(hidden.edges).toEqual([]);
    expect(hidden.notifiedStatus).toBe("completed");
  });
});

describe("notifyEdges ask", () => {
  const pending = {
    request_id: "ask-1",
    questions: [{ id: "q0", prompt: "这是本机验证用的 Questions 框", options: [] }],
  };

  test("fires once when pending_ask appears; clearing does not fire completed", () => {
    const first = notifyEdges(emptyPrev, { ...snap, pendingAsk: pending });
    expect(first.edges.map((e) => e.kind)).toEqual(["ask"]);
    expect(first.edges[0].title).toBe(NEED_INPUT_TITLE);
    expect(first.edges[0].body).toContain("Questions 框");
    const same = notifyEdges(
      {
        notifiedStatus: first.notifiedStatus,
        notifiedAskId: first.notifiedAskId,
        notifiedPromptKey: first.notifiedPromptKey,
      },
      { ...snap, pendingAsk: pending },
    );
    expect(same.edges).toEqual([]);
    const cleared = notifyEdges(
      {
        notifiedStatus: same.notifiedStatus,
        notifiedAskId: same.notifiedAskId,
        notifiedPromptKey: same.notifiedPromptKey,
      },
      snap,
    );
    expect(cleared.edges).toEqual([]);
    expect(cleared.notifiedAskId).toBeNull();
  });

  test("new request_id fires ask again", () => {
    const prev = {
      notifiedStatus: null,
      notifiedAskId: "ask-1",
      notifiedPromptKey: operatorNotifyKey(snap),
    };
    const next = notifyEdges(prev, {
      ...snap,
      pendingAsk: { ...pending, request_id: "ask-2" },
    });
    expect(next.edges.map((e) => e.kind)).toEqual(["ask"]);
    expect(next.notifiedAskId).toBe("ask-2");
  });

  test("plan/build pendingAsk is treated as ask", () => {
    const first = notifyEdges(emptyPrev, {
      ...snap,
      pendingAsk: { request_id: "plan-1", kind: "plan", questions: [{ prompt: "Created Plan" }] },
    });
    expect(first.edges.map((e) => e.kind)).toEqual(["ask"]);
  });

  test("archived pending ask does not fire", () => {
    const hidden = notifyEdges(emptyPrev, { ...snap, pendingAsk: pending, archived: true });
    expect(hidden.edges).toEqual([]);
    expect(hidden.notifiedAskId).toBe("ask-1");
  });
});
