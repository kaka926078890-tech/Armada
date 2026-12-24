import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cursorFromEmitted, emptyCursor } from "../../hub/src/composerDb";
import { createWindowsComposerFeed } from "../src/windowsComposerFeed";

const cid = "251e2de9-fef2-4ef9-aadd-663258b24116";
const bubbleId = "aa287f49-6f3b-4c12-972d-9da1fc11d66b";
const gen = "6bc4f02c-7ae3-4e80-a2b3-b8f613605ee7";

function db() {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, createdAt INTEGER, isSubagent INTEGER, value TEXT);
    CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
  `);
  sqlite.query("INSERT INTO composerHeaders (composerId, createdAt, isSubagent, value) VALUES (?1,?2,0,?3)").run(
    cid, 1_000, JSON.stringify({ workspaceIdentifier: { uri: { fsPath: "c:\\Users\\PC\\Desktop\\work" } } }),
  );
  sqlite.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`composerData:${cid}`, JSON.stringify({
    status: "aborted", chatGenerationUUID: gen, fullConversationHeadersOnly: [], subagentComposerIds: [],
  }));
  sqlite.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:${bubbleId}`, JSON.stringify({
    type: 1, text: "probe", requestId: gen,
  }));
  return sqlite;
}

describe("windows composer feed", () => {
  test("binds the createNew composer and does not stop while its uuid is set", async () => {
    const sqlite = db();
    const binds: string[] = [];
    const hooks: Array<string | null> = [];
    const feed = createWindowsComposerFeed({
      enabled: true,
      open: async () => ({ db: sqlite, close: () => {} }),
      onBind: (_run, conversationId) => { binds.push(conversationId); },
      onEvent: (_runId, ev) => { hooks.push(ev.hook); },
    });
    feed.note({
      runId: "r-1", workspaceRoot: "C:\\Users\\PC\\Desktop\\work", prompt: "probe",
      dispatchedAt: 2_000, anchorAt: 1_000,
    });
    await feed.poll();
    expect(binds).toEqual([cid]);
    expect(hooks).toContain("beforeSubmitPrompt");
    expect(hooks).not.toContain("stop");
    sqlite.close();
  });

  test("reload watches the known composer without a new createNew anchor", async () => {
    const sqlite = db();
    const hooks: Array<string | null> = [];
    const feed = createWindowsComposerFeed({
      enabled: true,
      open: async () => ({ db: sqlite, close: () => {} }),
      onBind: () => { throw new Error("reload must not bind a second composer"); },
      onEvent: (_runId, ev) => { hooks.push(ev.hook); },
    });
    feed.watch("r-1", cid);
    await feed.poll();
    expect(hooks).toContain("beforeSubmitPrompt");
    expect(hooks).not.toContain("stop");
    sqlite.close();
  });

  test("a restored cursor does not replay the user line already stored", async () => {
    const sqlite = db();
    const hooks: Array<string | null> = [];
    const feed = createWindowsComposerFeed({
      enabled: true,
      open: async () => ({ db: sqlite, close: () => {} }),
      onBind: () => { throw new Error("restored watch must not bind"); },
      onEvent: (_runId, ev) => { hooks.push(ev.hook); },
    });
    feed.watch("r-1", cid, cursorFromEmitted([{
      source: "db",
      hook: "beforeSubmitPrompt",
      payload: { bubble_id: bubbleId, generation_id: gen, conversation_id: cid },
    }]), 1);
    await feed.poll();
    expect(hooks).not.toContain("beforeSubmitPrompt");
    sqlite.close();
  });

  test("a finished card reopens when the local composer is busy", async () => {
    const sqlite = db();
    sqlite.query("UPDATE cursorDiskKV SET value=?1 WHERE key=?2").run(JSON.stringify({
      status: "generating", chatGenerationUUID: gen, fullConversationHeadersOnly: [], subagentComposerIds: [],
    }), `composerData:${cid}`);
    const reopened: Array<string | null> = [];
    const feed = createWindowsComposerFeed({
      enabled: true,
      open: async () => ({ db: sqlite, close: () => {} }),
      onBind: () => {},
      onEvent: () => {},
      runState: () => ({ status: "completed", endReason: "completed" }),
      reopenBusy: async (_runId, generationId) => {
        reopened.push(generationId);
        return generationId;
      },
    });
    feed.watch("r-1", cid, cursorFromEmitted([{
      source: "db",
      hook: "beforeSubmitPrompt",
      payload: { bubble_id: bubbleId, generation_id: gen, conversation_id: cid },
    }]), 1);
    await feed.poll();
    expect(reopened).toEqual([gen]);
    sqlite.close();
  });

  test("r-dc6e907a: a finished card does not reopen for a hung notification turn", async () => {
    const sqlite = db();
    const noteGen = "53b81870-261d-47a9-8b5d-4f9a72fad469";
    sqlite.query("UPDATE cursorDiskKV SET value=?1 WHERE key=?2").run(JSON.stringify({
      status: "aborted",
      chatGenerationUUID: noteGen,
      unfinishedRunAt: 1_798_007_816_000,
      fullConversationHeadersOnly: [{ bubbleId: "u-open" }, { bubbleId: "a1" }, { bubbleId: "u-note" }],
      subagentComposerIds: [],
    }), `composerData:${cid}`);
    const put = (id: string, bubble: Record<string, unknown>) => {
      sqlite.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(
        `bubbleId:${cid}:${id}`, JSON.stringify(bubble),
      );
    };
    put("u-open", { type: 1, text: "开始落地吧", requestId: gen });
    put("a1", { type: 2, text: "三个子仓都已提交。", turnDurationMs: 20 });
    put("u-note", {
      type: 1,
      text: "<timestamp>t</timestamp>\n<system_notification>task finished</system_notification>",
      requestId: noteGen,
    });
    const reopened: Array<string | null> = [];
    const feed = createWindowsComposerFeed({
      enabled: true,
      open: async () => ({ db: sqlite, close: () => {} }),
      onBind: () => {},
      onEvent: () => {},
      runState: () => ({ status: "completed", endReason: "completed" }),
      reopenBusy: async (_runId, generationId) => {
        reopened.push(generationId);
        return generationId;
      },
    });
    feed.watch("r-1", cid, cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { bubble_id: "u-open", generation_id: gen, conversation_id: cid } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: gen, conversation_id: cid } },
    ]), 2);
    await feed.poll();
    expect(reopened).toEqual([]);
    sqlite.close();
  });

  test("r-f7b200f9: a finished card does not reopen for a hung reason-3 inform turn", async () => {
    const sqlite = db();
    const noteGen = "2e768521-6d36-469c-9ecd-7ffddf7c51d2";
    sqlite.query("UPDATE cursorDiskKV SET value=?1 WHERE key=?2").run(JSON.stringify({
      status: "aborted",
      chatGenerationUUID: noteGen,
      unfinishedRunAt: 1_798_080_138_390,
      fullConversationHeadersOnly: [{ bubbleId: "u-open" }, { bubbleId: "a1" }, { bubbleId: "u-inform" }],
      subagentComposerIds: [],
    }), `composerData:${cid}`);
    const put = (id: string, bubble: Record<string, unknown>) => {
      sqlite.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(
        `bubbleId:${cid}:${id}`, JSON.stringify(bubble),
      );
    };
    put("u-open", { type: 1, text: "拉取一下最新的Findesk", requestId: gen });
    put("a1", { type: 2, text: "并行抽取已经改完。", turnDurationMs: 20 });
    put("u-inform", {
      type: 1,
      text: "<timestamp>t</timestamp>\n<system_notification>task notified</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
      requestId: "",
      isSimulatedMsg: true,
      simulatedMsgReason: 3,
    });
    const reopened: Array<string | null> = [];
    const feed = createWindowsComposerFeed({
      enabled: true,
      open: async () => ({ db: sqlite, close: () => {} }),
      onBind: () => {},
      onEvent: () => {},
      runState: () => ({ status: "completed", endReason: "completed" }),
      reopenBusy: async (_runId, generationId) => {
        reopened.push(generationId);
        return generationId;
      },
    });
    feed.watch("r-1", cid, cursorFromEmitted([
      { source: "db", hook: "beforeSubmitPrompt", payload: { bubble_id: "u-open", generation_id: gen, conversation_id: cid } },
      { source: "db", hook: "stop", payload: { status: "completed", generation_id: gen, conversation_id: cid } },
    ]), 2);
    await feed.poll();
    expect(reopened).toEqual([]);
    sqlite.close();
  });

  test("idle stop uses the hub live generation, not a retired request id", async () => {
    const hubLive = "163fe013-2b74-4c50-b038-16a4ce681443";
    const retired = "2cf567a9-2d6b-4577-9ba5-65ebff00fa87";
    const sqlite = db();
    sqlite.query("UPDATE cursorDiskKV SET value=?1 WHERE key=?2").run(JSON.stringify({
      status: "completed",
      chatGenerationUUID: null,
      fullConversationHeadersOnly: [
        { bubbleId: "u-open" },
        { bubbleId: "a1" },
        { bubbleId: "u-live" },
      ],
      subagentComposerIds: [],
    }), `composerData:${cid}`);
    const put = (id: string, bubble: Record<string, unknown>) => {
      sqlite.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(
        `bubbleId:${cid}:${id}`, JSON.stringify(bubble),
      );
    };
    put("u-open", { type: 1, text: "这个问题得处理一下", requestId: retired });
    put("a1", { type: 2, text: "done", turnDurationMs: 10 });
    put("u-live", {
      type: 1,
      text: "<timestamp>t</timestamp>\n<system_notification>task done</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
      requestId: hubLive,
    });
    const prior = emptyCursor();
    prior.users = ["u-open", "u-live"];
    prior.assistants = ["a1"];
    prior.assistantText = { a1: "done" };
    prior.generationId = hubLive;
    prior.armedGen = retired;
    prior.sawGeneration = true;
    prior.livedGens = [retired, hubLive];
    const stops: Record<string, unknown>[] = [];
    const feed = createWindowsComposerFeed({
      enabled: true,
      open: async () => ({ db: sqlite, close: () => {} }),
      onBind: () => {},
      onEvent: (_runId, ev) => {
        if (ev.hook === "stop") stops.push(ev.payload);
      },
      liveGenerationId: () => hubLive,
      runState: () => ({ status: "running", endReason: null }),
    });
    feed.watch("r-1", cid, prior, 1);
    await feed.poll();
    expect(stops[0]).toMatchObject({ status: "completed", generation_id: hubLive });
    sqlite.close();
  });
});
