import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  listAdoptCandidates,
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

describe("listAdoptCandidates cheap head", () => {
  test("a completed unbound chat is not opened for bubbles", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, createdAt INTEGER, isSubagent INTEGER, value TEXT);
      CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
    `);
    const cid = "done-cid";
    const now = Date.now();
    db.query("INSERT INTO composerHeaders (composerId, createdAt, isSubagent, value) VALUES (?1,?2,0,?3)").run(
      cid, now, JSON.stringify({ workspaceIdentifier: { uri: { fsPath: "/Users/apple/Desktop/desk" } } }),
    );
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
      status: "completed",
      fullConversationHeadersOnly: [],
      subagentComposerIds: [],
    }));
    db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:u1`, JSON.stringify({
      type: 1, text: "很长的旧对话",
    }));
    let bubbleReads = 0;
    const wrapped = {
      query(sql: string) {
        const q = db.query(sql);
        return {
          all: (...args: unknown[]) => {
            if (sql.includes("bubbleId:")) bubbleReads += 1;
            return q.all(...args);
          },
          get: (...args: unknown[]) => {
            if (sql.includes("bubbleId:")) bubbleReads += 1;
            return q.get(...args);
          },
        };
      },
    };
    const got = listAdoptCandidates(wrapped, {
      openWorkspaces: ["/Users/apple/Desktop/desk"],
      boundCids: new Set(),
      pendingWorkspaces: [],
      now,
    });
    expect(got).toEqual([]);
    expect(bubbleReads).toBe(0);
    db.close();
  });
});
