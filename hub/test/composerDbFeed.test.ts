import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "fs";
import { hostname, tmpdir } from "os";
import { join } from "path";
import { createServer, type HubServer } from "../src/index";

const CID = "09c1f22e-8fad-48f1-8310-371b0cf9eb33";
const PREV_USER = "d3215155-38f0-4e44-b896-5cc10d3b27f9";
const NOTE_USER = "797aff46-cd45-4aa3-8974-6270895b9959";
const PREV_GEN = "bc82bbf9-828b-41db-9f08-097059b80e00";
const NOTE_GEN = "4ea0b2e0-3416-44d9-9f12-befa10d027a3";
const REPLY = "检查任务已经跑完，结果和上一轮全流程报告一致。";

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

describe("composer db feed WAL", () => {
  let hub: HubServer | null = null;
  let writer: Database | null = null;
  afterEach(() => {
    hub?.stop();
    hub = null;
    try { writer?.close(); } catch { /* closed */ }
    writer = null;
  });

  test("r-babc191c: a finished notification turn reaches the card from a WAL writer", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-feed-"));
    const cursorPath = join(home, "state.vscdb");
    writer = new Database(cursorPath);
    writer.exec("PRAGMA journal_mode=WAL");
    writer.exec(`
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, createdAt INTEGER, isSubagent INTEGER, value TEXT);
      CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
    `);
    const put = (key: string, value: unknown) => {
      writer!.query("INSERT OR REPLACE INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(
        key,
        typeof value === "string" ? value : JSON.stringify(value),
      );
    };
    writer.query("INSERT INTO composerHeaders (composerId, createdAt, isSubagent, value) VALUES (?1,?2,0,?3)").run(
      CID, Date.now(), JSON.stringify({ workspaceIdentifier: { uri: { fsPath: "/Users/apple/Desktop/小程序Skill化" } } }),
    );
    put(`composerData:${CID}`, {
      status: "completed",
      chatGenerationUUID: null,
      fullConversationHeadersOnly: [],
      unfinishedRunAt: null,
    });
    put(`bubbleId:${CID}:${PREV_USER}`, {
      type: 1, text: "按完整链路来", requestId: PREV_GEN, createdAt: "2027-01-02T18:00:00.000Z",
    });
    put(`bubbleId:${CID}:${PREV_USER}/s:1`, {
      type: 2, text: "全流程已跑完。", turnDurationMs: 1200, createdAt: "2027-01-02T18:22:07.000Z",
    });

    hub = createServer({ port: 0, home, composerCursorPath: cursorPath });
    const ws = await new Promise<WebSocket>((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w);
      w.onerror = rej;
    });
    ws.send(JSON.stringify({
      type: "register", machineId: "m-local", windowId: "w-1", name: hostname(), os: "darwin",
      openWorkspaces: ["/Users/apple/Desktop/小程序Skill化"], cdpReady: true,
    }));
    await sleep(80);
    const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
    });
    const created = await (await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({
        machineId: "m-local",
        workspaceRoot: "/Users/apple/Desktop/小程序Skill化",
        prompt: "按完整链路来",
      }),
    })).json() as { run: { id: string } };
    ws.send(JSON.stringify({
      type: "run.bound", runId: created.run.id, conversationId: CID, promptMatch: true,
    }));

    const waitFor = async (pred: (events: { hook_event_name: string | null; payload: string }[], status: string) => boolean) => {
      const deadline = Date.now() + 8_000;
      const read = async () => {
        const run = await (await api(`/api/runs/${created.run.id}`)).json() as { status: string };
        const events = await (await api(`/api/runs/${created.run.id}/events?limit=50`)).json() as {
          hook_event_name: string | null; payload: string;
        }[];
        return { events, status: run.status };
      };
      while (Date.now() < deadline) {
        const snap = await read();
        if (pred(snap.events, snap.status)) return snap;
        await sleep(100);
      }
      return read();
    };

    const first = await waitFor((_e, status) => status === "completed");
    expect(first.status).toBe("completed");

    put(`bubbleId:${CID}:${NOTE_USER}`, "");
    put(`composerData:${CID}`, {
      status: "aborted",
      chatGenerationUUID: NOTE_GEN,
      fullConversationHeadersOnly: [],
      unfinishedRunAt: Date.now(),
    });
    put(`bubbleId:${CID}:${NOTE_USER}/t:call-670012a6-485d-4b81-8fd1-2e34db8bdad9-51`, {
      type: 2, text: "", createdAt: "2027-01-02T18:22:11.144Z",
      toolFormerData: { name: "glob_file_search", status: "completed" },
    });

    const tools = await waitFor((events) => events.some((e) => e.hook_event_name === "preToolUse"
      && e.payload.includes(NOTE_USER)));
    expect(tools.events.some((e) => e.payload.includes("glob_file_search"))).toBe(true);

    put(`bubbleId:${CID}:${NOTE_USER}`, {
      type: 1,
      text: "<timestamp>Sunday, Jan 3, 2027, 2:22 AM (UTC+8)</timestamp>\n<system_notification>task finished</system_notification>",
      requestId: NOTE_GEN,
      createdAt: "2027-01-02T18:22:07.895Z",
      isSimulatedMsg: true,
      simulatedMsgReason: 3,
    });
    put(`bubbleId:${CID}:${NOTE_USER}/s:0`, {
      type: 2, text: "", thinking: { text: "The user wants me to briefly inform them about a finished shell task" },
      createdAt: "2027-01-02T18:22:09.649Z",
    });
    put(`bubbleId:${CID}:${NOTE_USER}/s:9`, {
      type: 2, text: REPLY, createdAt: "2027-01-02T18:22:15.749Z", turnDurationMs: 8822,
    });
    put(`composerData:${CID}`, {
      status: "completed",
      chatGenerationUUID: null,
      fullConversationHeadersOnly: [],
      unfinishedRunAt: null,
    });

    const done = await waitFor((events, status) => status === "completed"
      && events.some((e) => e.hook_event_name === "afterAgentResponse" && e.payload.includes("检查任务已经跑完")));
    expect(done.events.some((e) => e.hook_event_name === "beforeSubmitPrompt" && e.payload.includes(NOTE_USER))).toBe(true);
    expect(done.events.some((e) => e.hook_event_name === "afterAgentResponse" && e.payload.includes(REPLY))).toBe(true);
    expect(done.status).toBe("completed");
    ws.close();
  }, 15_000);
});
