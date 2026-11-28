import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createServer, type HubServer } from "../src/index";
import { attachChatgpt } from "../src/chatgptAttach";

let hub: HubServer | null = null;
afterEach(() => { hub?.stop(); hub = null; });

function start() {
  const home = mkdtempSync(join(tmpdir(), "armada-chatgpt-dispatch-"));
  hub = createServer({ port: 0, home });
  hub.db.query(
    "INSERT INTO machines (id, name, os, open_workspaces, status) VALUES ('m-1','Mac','darwin','[]','online')",
  ).run();
  hub.runs.setChatgptRoots(["chatgpt:", "chatgpt:desk"]);
  const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${path}`, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
  });
  const upload = async (name: string, text: string) => {
    const form = new FormData();
    form.append("file", new File([text], name, { type: "text/plain" }));
    const res = await fetch(`http://127.0.0.1:${hub!.port}/api/blobs`, {
      method: "POST", headers: { authorization: `Bearer ${hub!.token}` }, body: form,
    });
    return await res.json() as { blob?: { id: string } };
  };
  return { api, upload };
}

describe("chatgpt dispatch", () => {
  test("creates a run without a Cursor window or conversation id", async () => {
    const { api } = start();
    const res = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "chatgpt:desk", prompt: "只回复 armada-hub-ok" }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { run: { status: string; conversation_id: string | null; window_id: string | null; workspace_root: string } };
    expect(body.run.status).toBe("dispatched");
    expect(body.run.conversation_id).toBeNull();
    expect(body.run.window_id).toBeNull();
    expect(body.run.workspace_root).toBe("chatgpt:desk");
  });

  test("a second send waits until the first user line is bound", async () => {
    const { api } = start();
    await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "chatgpt:", prompt: "第一句" }),
    });
    const second = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "chatgpt:desk", prompt: "第二句" }),
    });
    const body = await second.json() as { run: { status: string } };
    expect(body.run.status).toBe("queued");
  });

  test("dispatch stores a Codex file attachment and includes it in the claimed send", async () => {
    const { api, upload } = start();
    const file = await upload("armada-probe.txt", "ARMADA-ATTACHMENT-PROBE");
    const res = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "chatgpt:desk", prompt: "读取附件", attachmentIds: [file.blob!.id] }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { run: { id: string; attachments: string } };
    expect(JSON.parse(body.run.attachments)).toEqual([file.blob!.id]);
    expect(hub!.runs.claimChatgptSend()?.attachmentIds).toEqual([file.blob!.id]);
  });

  test("Codex follow-up accepts an attachment and records its id on the run", async () => {
    const { api, upload } = start();
    const file = await upload("armada-followup-probe.txt", "ARMADA-FOLLOWUP-ATTACHMENT");
    hub!.db.query(
      `INSERT INTO runs (id, machine_id, workspace_root, prompt, status, created_at, started_at, chatgpt_thread_id)
       VALUES ('r-1','m-1','chatgpt:desk','hello','completed',?1,?1,'session-1')`,
    ).run(Date.now());
    const res = await api("/api/runs/r-1/followup", {
      method: "POST",
      body: JSON.stringify({ prompt: "读取续聊附件", attachmentIds: [file.blob!.id] }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(hub!.runs.get("r-1").attachments)).toEqual([file.blob!.id]);
  });

  test("the user line moves a dispatched card to running", () => {
    start();
    const started = Date.now();
    hub!.db.query(
      `INSERT INTO runs (id, machine_id, workspace_root, prompt, status, created_at, started_at)
       VALUES ('r-1','m-1','chatgpt:desk','只回复 armada-hub-ok','dispatched',?1,?1)`,
    ).run(started);
    hub!.runs.noteChatgptRollout("r-1", JSON.stringify({
      timestamp: new Date(started + 1000).toISOString(),
      type: "event_msg",
      payload: {
        type: "item_completed",
        thread_id: "thread-1",
        turn_id: "turn-1",
        item: { type: "UserMessage", content: [{ type: "text", text: "只回复 armada-hub-ok\n" }] },
      },
    }));
    const run = hub!.runs.get("r-1");
    expect(run.status).toBe("running");
    expect(run.chatgpt_thread_id).toBe("thread-1");
    expect(run.conversation_id).toBeNull();
  });

  test("follow-up on a bound thread stays on that thread and clears the old turn", async () => {
    const { api } = start();
    hub!.db.query(
      `INSERT INTO runs (id, machine_id, workspace_root, prompt, status, created_at, started_at, chatgpt_thread_id, chatgpt_turn_id)
       VALUES ('r-1','m-1','chatgpt:desk','你好','completed',?1,?1,'session-1','turn-old')`,
    ).run(Date.now());
    const res = await api("/api/runs/r-1/followup", {
      method: "POST",
      body: JSON.stringify({ prompt: "下一句" }),
    });
    expect(res.status).toBe(200);
    const run = hub!.runs.get("r-1");
    expect(run.status).toBe("dispatched");
    expect(run.prompt).toBe("下一句");
    expect(run.chatgpt_thread_id).toBe("session-1");
    expect(run.chatgpt_turn_id).toBeNull();
    expect(run.conversation_id).toBeNull();
  });
});

describe("attachChatgpt", () => {
  test("the column hangs on the online local Windows machine", () => {
    const rows = attachChatgpt([
      { id: "win", name: "PF39WTSM", os: "win32-x64", status: "online" },
      { id: "mac", name: "appledeMacBook-Pro.local", os: "darwin-arm64", status: "online" },
      { id: "old", name: "appledeMacBook-Pro.local", os: "darwin-arm64", status: "offline" },
    ], { port: "ready", targets: [{ root: "chatgpt:", label: "普通区" }] }, "PF39WTSM");
    const mac = rows.find((row) => row.id === "mac");
    const win = rows.find((row) => row.id === "win");
    expect(mac?.chatgpt_workspaces).toBeUndefined();
    expect(win?.chatgpt_workspaces).toEqual([{ root: "chatgpt:", label: "普通区", ready: true }]);
  });

  test("a down debug port is a monitor row, not a dispatch target", () => {
    const rows = attachChatgpt([
      { id: "mac", name: "appledeMacBook-Pro.local", os: "darwin-arm64", status: "online" },
    ], { port: "down", targets: [] }, "appledeMacBook-Pro.local");
    expect(rows[0].chatgpt_workspaces).toEqual([
      { root: "chatgpt:monitor", label: "需要用监控启动", ready: false },
    ]);
  });
});
