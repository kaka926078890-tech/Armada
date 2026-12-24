import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createServer, type HubServer } from "../src/index";

let hub: HubServer | null = null;
afterEach(() => { hub?.stop(); hub = null; });

describe("GET /api/runs/:id/thread", () => {
  test("opens on the last body turn and skips thoughts and tools", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-thread-"));
    hub = createServer({ port: 0, home });
    const ws: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    ws.send(JSON.stringify({
      type: "register", machineId: "m-1", windowId: "w-1", name: "A", os: "darwin",
      openWorkspaces: ["/ws/a"], cdpReady: true,
    }));
    await new Promise((r) => setTimeout(r, 80));
    const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${p}`, {
      ...init, headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}` },
    });
    const created = await (await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "第一问" }),
    })).json() as { run: { id: string } };
    const runId = created.run.id;
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({
      type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true,
    }));
    await new Promise((r) => setTimeout(r, 80));
    const insert = hub.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1,?2,'m-1',?2,'db',?3,?4,?5,0)`,
    );
    insert.run(runId, 1, "beforeSubmitPrompt", JSON.stringify({ prompt: "第一问" }), 1);
    insert.run(runId, 2, "afterAgentThought", JSON.stringify({ text: "想一下" }), 2);
    insert.run(runId, 3, "preToolUse", JSON.stringify({ tool_name: "read_file_v2" }), 3);
    insert.run(runId, 4, "afterAgentResponse", JSON.stringify({ text: "第一答" }), 4);
    insert.run(runId, 5, "beforeSubmitPrompt", JSON.stringify({ prompt: "第二问" }), 5);
    insert.run(runId, 6, "afterAgentThought", JSON.stringify({ text: "再想" }), 6);
    insert.run(runId, 7, "afterAgentResponse", JSON.stringify({ text: "第二答" }), 7);

    const open = await (await api(`/api/runs/${runId}/thread?turns=1`)).json() as {
      events: { hook_event_name: string; payload: string }[];
      hasOlder: boolean;
    };
    expect(open.hasOlder).toBe(true);
    expect(open.events.map((e) => e.hook_event_name)).toEqual(["beforeSubmitPrompt", "afterAgentResponse"]);
    expect(open.events.map((e) => JSON.parse(e.payload).prompt || JSON.parse(e.payload).text)).toEqual(["第二问", "第二答"]);

    const more = await (await api(`/api/runs/${runId}/thread?turns=5`)).json() as {
      events: { hook_event_name: string }[];
      hasOlder: boolean;
    };
    expect(more.hasOlder).toBe(false);
    expect(more.events.map((e) => e.hook_event_name)).toEqual([
      "beforeSubmitPrompt", "afterAgentResponse", "beforeSubmitPrompt", "afterAgentResponse",
    ]);
    ws.close();
  });
});
