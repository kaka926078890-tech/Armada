import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createServer, type HubServer } from "../src/index";
import { clearSubagentCidCache } from "../src/ingest";

let hub: HubServer | null = null;
afterEach(() => { hub?.stop(); hub = null; });

/** v1.1：reopen 只认读库 in flight；测试里用探针代替 state.vscdb。 */
function composerInFlight(value: boolean) {
  hub!.runs.setComposerInFlightProbe(() => value);
}

function auditCount(runId: string, action: string): number {
  return (hub!.db.query("SELECT COUNT(*) AS n FROM audit WHERE target=?1 AND action=?2").get(runId, action) as { n: number }).n;
}

async function startBoundRun() {
  const home = mkdtempSync(join(tmpdir(), "armada-ing-"));
  hub = createServer({ port: 0, home });
  const ws: WebSocket = await new Promise((res, rej) => {
    const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
    w.onopen = () => res(w); w.onerror = rej;
  });
  const inbound: any[] = [];
  ws.addEventListener("message", (e) => inbound.push(JSON.parse(String(e.data))));
  ws.send(JSON.stringify({ type: "register", machineId: "m-1", windowId: "w-1", name: "A", os: "darwin", openWorkspaces: ["/ws/a"], cdpReady: true }));
  await new Promise((r) => setTimeout(r, 100));
  const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${p}`, {
    ...init, headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}` },
  });
  const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hi" }) });
  const { run } = await r.json() as any;
  ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
  ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
  await new Promise((r2) => setTimeout(r2, 100));
  return { ws, inbound, api, runId: run.id as string };
}

function ev(runId: string, seq: number, hook: string, payload: any) {
  return { type: "run.event", runId, source: "hook", hookEventName: hook, payload, ts: Date.now(), seq };
}

describe("event ingest", () => {
  test("events get per-run seq and are queryable; ack sent back", async () => {
    const { ws, inbound, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "preToolUse", { tool_name: "Shell" })));
    ws.send(JSON.stringify(ev(runId, 2, "postToolUse", { tool_name: "Shell", duration_ms: 42 })));
    await new Promise((r) => setTimeout(r, 150));
    const evRes = await api(`/api/runs/${runId}/events`);
    expect(evRes.headers.get("cache-control")).toBe("no-store");
    const events = (await evRes.json()) as any[];
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    expect(events[0].hook_event_name).toBe("preToolUse");
    const acks = inbound.filter((m) => m.type === "event.ack");
    expect(acks.at(-1)).toEqual({ type: "event.ack", machineId: "m-1", lastSeq: 2 });
    ws.close();
  });

  test("duplicate ext_seq is deduped but still acked", async () => {
    const { ws, inbound, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "preToolUse", { tool_name: "Shell" })));
    ws.send(JSON.stringify(ev(runId, 1, "preToolUse", { tool_name: "Shell" })));
    await new Promise((r) => setTimeout(r, 150));
    expect((await (await api(`/api/runs/${runId}/events`)).json()) as any[]).toHaveLength(1);
    expect(inbound.filter((m) => m.type === "event.ack").length).toBeGreaterThanOrEqual(2);
    ws.close();
  });

  test("two tailers of the same jsonl user line store once (r-182f5c19 dual ext_seq)", async () => {
    // Real shape: Win Desktop two Cursor windows tailed 32f5e647.jsonl; hub UNIQUE(machine_id, ext_seq)
    // let both in because createExtSeq() seeds per process. Detail then painted two user pills.
    const { ws, inbound, api, runId } = await startBoundRun();
    const payload = {
      role: "user",
      message: { content: [{ type: "text", text: "<timestamp>Thursday, Sep 17, 2026, 4:29 PM (UTC+8)</timestamp>\n<user_query>\ncommit  push一下代码，然后告诉我修改了哪些仓库的哪些分支，我让别的同事review一下代码，不要在main\n</user_query>" }] },
    };
    ws.send(JSON.stringify({ type: "run.event", runId, source: "transcript", seq: 1789619097212, ts: 1_726_563_356_000, payload }));
    ws.send(JSON.stringify({ type: "run.event", runId, source: "transcript", seq: 1789542803229, ts: 1_726_563_356_000, payload }));
    await new Promise((r) => setTimeout(r, 150));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    const users = events.filter((e) => e.source === "transcript");
    expect(users).toHaveLength(1);
    expect(JSON.parse(users[0].payload).message.content[0].text).toContain("commit  push一下代码");
    expect(inbound.filter((m) => m.type === "event.ack").length).toBeGreaterThanOrEqual(2);
    ws.close();
  });

  test("two operator turns with the same words but different jsonl timestamps both store", async () => {
    const { ws, api, runId } = await startBoundRun();
    const user = (stamp: string) => ({
      role: "user",
      message: { content: [{ type: "text", text: `<timestamp>${stamp}</timestamp>\n<user_query>\n继续\n</user_query>` }] },
    });
    ws.send(JSON.stringify({ type: "run.event", runId, source: "transcript", seq: 10, ts: 1_000, payload: user("4:24 PM") }));
    ws.send(JSON.stringify({ type: "run.event", runId, source: "transcript", seq: 20, ts: 2_000, payload: user("4:29 PM") }));
    await new Promise((r) => setTimeout(r, 150));
    const users = ((await (await api(`/api/runs/${runId}/events`)).json()) as any[]).filter((e) => e.source === "transcript");
    expect(users).toHaveLength(2);
    ws.close();
  });

  test("second tailer's turn_ended of the same turn is dropped; a later turn still stores", async () => {
    const { ws, api, runId } = await startBoundRun();
    const ended = { type: "turn_ended", status: "success" };
    ws.send(JSON.stringify({ type: "run.event", runId, source: "transcript", seq: 1, ts: 1_000, payload: ended }));
    ws.send(JSON.stringify({ type: "run.event", runId, source: "transcript", seq: 2, ts: 1_050, payload: ended }));
    ws.send(JSON.stringify({ type: "run.event", runId, source: "transcript", seq: 3, ts: 120_000, payload: ended }));
    await new Promise((r) => setTimeout(r, 150));
    const endedRows = ((await (await api(`/api/runs/${runId}/events`)).json()) as any[])
      .filter((e) => e.source === "transcript" && JSON.parse(e.payload).type === "turn_ended");
    expect(endedRows).toHaveLength(2);
    ws.close();
  });

  test("stop completed → run completed; later events flagged post_terminal", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.send(JSON.stringify(ev(runId, 2, "sessionEnd", {})));
    await new Promise((r) => setTimeout(r, 100));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events[1].post_terminal).toBe(1);
    ws.close();
  });

  test("r-fc35e97f: IDE beforeSubmitPrompt after completed reopens when composer is in flight; its stop completes again", async () => {
    // 10:46 stop of f2fd16b2 left the card completed. 10:48 the same cid got a new
    // owner BSP (976677b1, typed in Cursor, not hub followup). Card stayed completed
    // and the later stop was ignored.
    const G1 = "f2fd16b2-08c8-4d64-bd40-6be3e637159e";
    const G2 = "976677b1-cd08-4819-9c2a-0ef944d4eaae";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "好像有些问题，看看是什么情况",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 100));
    const done = await snap();
    expect(done.status).toBe("completed");
    expect(done.live_generation_id).toBeNull();
    const started = done.started_at as number;

    composerInFlight(true);
    ws.send(JSON.stringify(ev(runId, 3, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      generation_id: G2,
      composer_mode: "agent",
      prompt: "finloretest的网站地址是什么来着？",
      session_id: "cid-1",
      hook_event_name: "beforeSubmitPrompt",
    })));
    await new Promise((r) => setTimeout(r, 100));
    const again = await snap();
    expect(again.status).toBe("running");
    expect(again.end_reason).toBeNull();
    expect(again.ended_at).toBeNull();
    expect(again.live_generation_id).toBe(G2);
    expect(again.started_at).toBeGreaterThan(started);
    expect(again.prompt).toBe("hi");
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.find((e) => e.ext_seq === 3).post_terminal).toBe(0);

    ws.send(JSON.stringify(ev(runId, 4, "preToolUse", {
      conversation_id: "cid-1", generation_id: G1, tool_name: "Shell",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("running");
    expect((await snap()).live_generation_id).toBe(G2);

    ws.send(JSON.stringify(ev(runId, 5, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G2,
    })));
    await new Promise((r) => setTimeout(r, 100));
    expect((await snap()).status).toBe("completed");
    expect((await snap()).live_generation_id).toBeNull();
    ws.close();
  });

  test("r-b9633b43: shell-notify preToolUse after completed does not reopen or complete again", async () => {
    // 23:07 the card was already completed. Cursor's shell ping armed e13c4cfe
    // on preToolUse (Read of a terminal file) before the protocol user line
    // arrived, then stop completed that gen ~9s later and the phone rang again.
    const G1 = "61192e2d-998b-4139-b37b-8e25f3abf2a9";
    const G2 = "e13c4cfe-dc1b-49cc-9e2a-8155ffb19cba";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "重新仔细检查一下，预览问题还有没有遗留的问题",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    const done = await snap();
    expect(done.status).toBe("completed");
    expect(done.live_generation_id).toBeNull();
    const started = done.started_at as number;

    ws.send(JSON.stringify(ev(runId, 3, "preToolUse", {
      conversation_id: "cid-1",
      generation_id: G2,
      model: "grok-4.7",
      tool_name: "Read",
      tool_input: { file_path: "/Users/apple/.cursor/projects/Users-apple-Desktop-desk/terminals/295397.txt" },
    })));
    await new Promise((r) => setTimeout(r, 80));
    const armed = await snap();
    expect(armed.status).toBe("completed");
    expect(armed.live_generation_id).toBeNull();
    expect(armed.started_at).toBe(started);

    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 4, ts: Date.now(),
      payload: {
        role: "user",
        message: {
          content: [{
            type: "text",
            text: "<timestamp>Monday, Oct 19, 2026, 11:07 PM (UTC+8)</timestamp>\n\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed). If there's no follow-ups needed, don't explicitly say that.</user_query>",
          }],
        },
      },
    }));
    ws.send(JSON.stringify(ev(runId, 5, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G2,
    })));
    await new Promise((r) => setTimeout(r, 100));
    const after = await snap();
    expect(after.status).toBe("completed");
    expect(after.live_generation_id).toBeNull();
    expect(after.started_at).toBe(started);
    expect(after.end_reason).toBe("completed");
    ws.close();
  });

  test("protocol Briefly inform BSP after completed does not reopen while idle", async () => {
    const G1 = "61192e2d-998b-4139-b37b-8e25f3abf2a1";
    const G2 = "a1b2c3d4-e5f6-7890-abcd-ef1234567891";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "先跑一轮", bubble_id: "b1",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("completed");
    ws.send(JSON.stringify(ev(runId, 3, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      generation_id: G2,
      bubble_id: "b2",
      prompt: "<timestamp>Friday, Dec 11, 2026, 4:50 PM (UTC+8)</timestamp>\n<system_notification>\nsubagent done\n</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("completed");
    ws.close();
  });

  test("v1.1: afterAgentThought after completed does not reopen, even when composer is in flight", async () => {
    const G1 = "61192e2d-998b-4139-b37b-8e25f3abf2a2";
    const G2 = "a1b2c3d4-e5f6-7890-abcd-ef1234567892";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "先跑一轮", bubble_id: "b1",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    composerInFlight(true);
    ws.send(JSON.stringify(ev(runId, 3, "afterAgentThought", {
      conversation_id: "cid-1", generation_id: G2, text: "subagent 回来了，整理一下。",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const mid = await snap();
    expect(mid.status).toBe("completed");
    expect(mid.live_generation_id).toBeNull();
    const audits = hub!.db.query("SELECT payload FROM audit WHERE target=?1 AND action='GEN_ARMED'").all(runId) as any[];
    expect(audits.some((a) => String(a.payload).includes("reopen_activity"))).toBe(false);
    ws.close();
  });

  // r-def80545 / v1.1: 协议 BSP 是否复活只看读库 in flight，不看文案；AAR 不复活。
  test("v1.1: protocol BSP after completed reopens only when composer is in flight; AAR alone never reopens", async () => {
    const G1 = "61192e2d-998b-4139-b37b-8e25f3abf2a3";
    const G2 = "a1b2c3d4-e5f6-7890-abcd-ef1234567893";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "切主干验证", bubble_id: "b1",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("completed");
    const protocol = "<timestamp>Friday, Dec 11, 2026, 5:31 PM (UTC+8)</timestamp>\n<system_notification>\nsubagent done\n</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>";
    composerInFlight(false);
    ws.send(JSON.stringify(ev(runId, 3, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G2, bubble_id: "b2", prompt: protocol,
    })));
    ws.send(JSON.stringify(ev(runId, 4, "afterAgentResponse", {
      conversation_id: "cid-1", generation_id: G2, text: "后台健康检查已恢复，结论不变。",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("completed");
    composerInFlight(true);
    ws.send(JSON.stringify(ev(runId, 5, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G2, bubble_id: "b3", prompt: protocol,
    })));
    await new Promise((r) => setTimeout(r, 80));
    const mid = await snap();
    expect(mid.status).toBe("running");
    expect(mid.live_generation_id).toBe(G2);
    ws.send(JSON.stringify(ev(runId, 6, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G2,
    })));
    await new Promise((r) => setTimeout(r, 80));
    const done = await snap();
    expect(done.status).toBe("completed");
    expect(done.live_generation_id).toBeNull();
    ws.close();
  });

  test("system_notification BSP after completed does not reopen", async () => {
    const G1 = "61192e2d-998b-4139-b37b-8e25f3abf2a9";
    const G2 = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "帮我在OPC上测试一下",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 3, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      generation_id: G2,
      prompt: "<timestamp>Tuesday, Oct 27, 2026, 2:38 PM (UTC+8)</timestamp>\n<system_notification>\nThe beginning of the above subagent result is already visible to the user.\n</system_notification>",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const after = await snap();
    expect(after.status).toBe("completed");
    expect(after.live_generation_id).toBeNull();
    expect(after.end_reason).toBe("completed");
    ws.close();
  });

  // r-7d236cbc: shell 轮询结束的纯通知在卡仍 running 时进 BSP，旧逻辑 rearm 退役真轮 gen，
  // 随后 composer 合成的 stop(真轮) 变成 STOP_GEN_RETIRED，卡片停在「已无活动」。
  test("r-7d236cbc: notification-only BSP while running does not retire the live gen", async () => {
    const G1 = "15b279d1-aaaa-4bbb-8ccc-ddddeeee0001";
    const G2 = "18e255cc-aaaa-4bbb-8ccc-ddddeeee0002";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "轮询 Windows 打包结果",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "afterAgentResponse", {
      conversation_id: "cid-1", generation_id: G1, text: "包已打完。",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).live_generation_id).toBe(G1);
    ws.send(JSON.stringify(ev(runId, 3, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      generation_id: G2,
      prompt: "<timestamp>Friday, Dec 11, 2026, 3:41 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished. If you were already aware, ignore this notification and do not restate prior responses.\n</system_notification>",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const mid = await snap();
    expect(mid.status).toBe("running");
    expect(mid.live_generation_id).toBe(G1);
    expect(JSON.parse(mid.retired_generation_ids || "[]")).not.toContain(G1);
    ws.send(JSON.stringify(ev(runId, 4, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    const after = await snap();
    expect(after.status).toBe("completed");
    expect(after.live_generation_id).toBeNull();
    expect(after.end_reason).toBe("completed");
    ws.close();
  });

  test("notification plus user_query BSP while running still rearms", async () => {
    const G1 = "25b279d1-aaaa-4bbb-8ccc-ddddeeee0001";
    const G2 = "28e255cc-aaaa-4bbb-8ccc-ddddeeee0002";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "先跑一轮",
    })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 2, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      generation_id: G2,
      prompt: "<timestamp>Friday, Dec 11, 2026, 3:42 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished.\n</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const mid = await snap();
    expect(mid.status).toBe("running");
    expect(mid.live_generation_id).toBe(G2);
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G2,
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("completed");
    ws.close();
  });

  test("later operator prompt is what the reminder will say; the card title stays", async () => {
    const { ws, api, runId } = await startBoundRun();
    const renamed = await api(`/api/runs/${runId}`, { method: "PATCH", body: JSON.stringify({ title: "看板标题" }) });
    expect(renamed.status).toBe(200);
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      prompt: "<timestamp>Friday, Nov 13, 2026, 4:10 PM (UTC+8)</timestamp>\n<user_query>\n代码改在哪里？\n</user_query>",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      prompt: "<user_query>Briefly inform the user about the task result and perform any follow-up actions.</user_query>",
    })));
    ws.send(JSON.stringify(ev(runId, 3, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      prompt: "<timestamp>Friday, Nov 13, 2026, 4:11 PM (UTC+8)</timestamp>\n<system_notification>\nThe following task has finished.\n</system_notification>",
    })));
    await new Promise((r) => setTimeout(r, 100));
    const row = await (await api(`/api/runs/${runId}`)).json() as any;
    expect(row.prompt).toBe("hi");
    expect(row.title).toBe("看板标题");
    expect(row.alert_prompt).toBe("代码改在哪里？");
    hub!.db.query("UPDATE runs SET alert_prompt=NULL WHERE id=?1").run(runId);
    const filled = await (await api(`/api/runs/${runId}`)).json() as any;
    expect(filled.prompt).toBe("hi");
    expect(filled.title).toBe("看板标题");
    expect(filled.alert_prompt).toBe("代码改在哪里？");
    ws.close();
  });

  test("r-fc35e97f: retired preToolUse after completed does not reopen", async () => {
    const G1 = "f2fd16b2-08c8-4d64-bd40-6be3e637159e";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "好像有些问题，看看是什么情况",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 3, "preToolUse", {
      conversation_id: "cid-1", generation_id: G1, tool_name: "Shell",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const after = await snap();
    expect(after.status).toBe("completed");
    expect(after.live_generation_id).toBeNull();
    ws.close();
  });

  test("r-fc35e97f: operator-closed card stays closed when a new owner BSP arrives", async () => {
    const G2 = "976677b1-cd08-4819-9c2a-0ef944d4eaae";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "error", error: "boom", conversation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 80));
    composerInFlight(true);
    const closed = await api(`/api/runs/${runId}/close`, { method: "POST" });
    expect(closed.status).toBe(200);
    expect((await snap()).end_reason).toBe("OPERATOR_CLOSED");
    ws.send(JSON.stringify(ev(runId, 2, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G2, prompt: "finloretest的网站地址是什么来着？",
    })));
    await new Promise((r) => setTimeout(r, 100));
    const after = await snap();
    expect(after.status).toBe("cancelled");
    expect(after.end_reason).toBe("OPERATOR_CLOSED");
    ws.close();
  });

  test("after completed stop, subagent-transcript still stores (child jsonl follow)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed", conversation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "subagent-transcript", seq: 2, ts: Date.now(),
      payload: {
        __subagent_cid: "a7bcf55d-baaa-41fb-95ec-e4b600bc9773",
        role: "assistant",
        message: { content: [{ type: "text", text: "**结论：可合并，无 Critical。**" }] },
      },
    }));
    await new Promise((r) => setTimeout(r, 100));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events).toHaveLength(2);
    expect(events[1].source).toBe("subagent-transcript");
    expect(events[1].post_terminal).toBe(1);
    expect(JSON.parse(events[1].payload).__subagent_cid).toBe("a7bcf55d-baaa-41fb-95ec-e4b600bc9773");
    ws.close();
  });

  test("r-43b92cc0: matching stop while child jsonl is open completes (no BG_DRAIN)", async () => {
    const { ws, api, runId } = await startBoundRun();
    const live = "6da7b38e-c959-461a-bb2d-b97197179771";
    const child = "3bbb8d10-f709-49c6-9e4d-dcca569d5e75";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: live,
      prompt: "一直使用subagent的方式处理到所有功能完整落地",
    })));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "subagent-transcript", seq: 2, ts: Date.now(),
      payload: {
        __subagent_cid: child,
        role: "assistant",
        message: { content: [{ type: "text", text: "landing P3 select" }] },
      },
    }));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: live,
    })));
    await new Promise((r) => setTimeout(r, 120));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("completed");
    expect(after.live_generation_id).toBeNull();
    ws.close();
  });

  test("r-43b92cc0: v1.1 G1 stop completes despite open children; in-flight BSP reopen then G2 stop", async () => {
    const G1 = "6da7b38e-c959-461a-bb2d-b97197179771";
    const G2 = "012de2b6-ebc5-4846-b36b-17c0f54b82df";
    const c1 = "3bbb8d10-f709-49c6-9e4d-dcca569d5e75";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;

    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "一直使用subagent的方式",
    })));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "subagent-transcript", seq: 2, ts: Date.now(),
      payload: { __subagent_cid: c1, role: "assistant", message: { content: [{ type: "text", text: "P3" }] } },
    }));
    ws.send(JSON.stringify(ev(runId, 4, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 100));
    expect((await snap()).status).toBe("completed");

    composerInFlight(true);
    ws.send(JSON.stringify(ev(runId, 10, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G2,
      prompt: "Checking whether any follow-up work is needed.",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("running");
    expect((await snap()).live_generation_id).toBe(G2);

    ws.send(JSON.stringify(ev(runId, 13, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G2,
    })));
    await new Promise((r) => setTimeout(r, 120));
    const done = await snap();
    expect(done.status).toBe("completed");
    expect(done.live_generation_id).toBeNull();
    ws.close();
  });

  test("v1.1: open child jsonl does not block parent matching completed stop", async () => {
    const live = "b855863b-cbb8-4c00-a0ba-23b6c69ddcf0";
    const child = "e5a49ca6-853c-443c-8cb9-ae22b9f2dd9d";
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: live, prompt: "hi",
    })));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "subagent-transcript", seq: 2, ts: Date.now(),
      payload: { __subagent_cid: child, role: "assistant", message: { content: [{ type: "text", text: "review" }] } },
    }));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: live,
    })));
    await new Promise((r) => setTimeout(r, 80));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("completed");
    expect(after.live_generation_id).toBeNull();
    ws.close();
  });

  test("r-b770619c: orphan child from previous turn does not BG_DRAIN this live gen", async () => {
    // Real 09:03 explore jsonl never got turn_ended; 09:07 error applied;
    // 09:13 followup armed ba7ae966; 09:19 parent turn_ended success + matching
    // v1.1: orphan child jsonl must not block parent completed stop.
    const G1 = "857428ca-cd4f-4685-8161-9c38bfd23183";
    const G2 = "ba7ae966-02ab-44c4-b411-90bfa9f91a0e";
    const orphan = "e4e91cbf-1b8f-4f92-9595-d1ce30665502";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;

    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "部署+打包",
    })));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "subagent-transcript", seq: 2, ts: Date.now() - 60_000,
      payload: { __subagent_cid: orphan, role: "assistant", message: { content: [{ type: "text", text: "Find relay" }] } },
    }));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "error", conversation_id: "cid-1", generation_id: G1,
      error: "Agent turn stopped after repeated resume attempts made no progress",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("error");

    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "这个问题修复部署了么？也就是部署+打包" }) });
    expect(f.ok).toBe(true);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    ws.send(JSON.stringify(ev(runId, 4, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G2, prompt: "这个问题修复部署了么？也就是部署+打包",
    })));
    await new Promise((r) => setTimeout(r, 120));
    expect((await snap()).status).toBe("running");
    expect((await snap()).live_generation_id).toBe(G2);

    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 5, ts: Date.now(),
      payload: { type: "turn_ended", status: "success" },
    }));
    ws.send(JSON.stringify(ev(runId, 6, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G2,
    })));
    await new Promise((r) => setTimeout(r, 120));
    const done = await snap();
    expect(done.status).toBe("completed");
    expect(done.live_generation_id).toBeNull();
    ws.close();
  });

  test("v1.1: jsonl turn_ended (success / error / resume stall) never changes card status; events stay in detail", async () => {
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    const stall = "Agent turn stopped after repeated resume attempts made no progress";
    const lines = [
      { type: "turn_ended", status: "error", error: stall },
      { type: "turn_ended", status: "error", error: "boom" },
      { type: "turn_ended", status: "success" },
      { type: "turn_ended", status: "aborted" },
    ];
    for (const [i, payload] of lines.entries()) {
      ws.send(JSON.stringify({
        type: "run.event", runId, source: "transcript", seq: i + 1, ts: Date.now() + i * 120_000, payload,
      }));
      await new Promise((r) => setTimeout(r, 80));
      const now = await snap();
      expect(now.status).toBe("running");
      expect(now.end_reason).toBeNull();
    }
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.filter((e) => e.source === "transcript" && JSON.parse(e.payload).type === "turn_ended")).toHaveLength(4);
    ws.close();
  });

  test("v1.1: a user prompt after a stop error does not reopen the card without composer in flight", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "error", error: "boom", conversation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 2, ts: Date.now(),
      payload: {
        role: "user",
        message: { content: [{ type: "text", text: "<user_query>continue</user_query>" }] },
      },
    }));
    await new Promise((r) => setTimeout(r, 120));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("error");
    expect(after.end_reason).toBe("boom");
    ws.close();
  });

  test("v1.1: parent completed stop applies even if child jsonl never turn_ended", async () => {
    const live = "ba7ae966-02ab-44c4-b411-90bfa9f91a0e";
    const child = "e4e91cbf-1b8f-4f92-9595-d1ce30665502";
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: live, prompt: "hi",
    })));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "subagent-transcript", seq: 2, ts: Date.now(),
      payload: { __subagent_cid: child, role: "assistant", message: { content: [{ type: "text", text: "review" }] } },
    }));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: live,
    })));
    await new Promise((r) => setTimeout(r, 80));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("completed");
    expect(after.live_generation_id).toBeNull();
    ws.close();
  });

  test("v1.1: G1 completed while child open still finishes; G2 preToolUse may rearm after", async () => {
    const G1 = "b855863b-cbb8-4c00-a0ba-23b6c69ddcf0";
    const G2 = "b89b8455-84de-4c1c-823d-4aeba602fdee";
    const child = "e5a49ca6-853c-443c-8cb9-ae22b9f2dd9d";
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G1, prompt: "hi",
    })));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "subagent-transcript", seq: 2, ts: Date.now(),
      payload: { __subagent_cid: child, role: "assistant", message: { content: [{ type: "text", text: "review" }] } },
    }));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: G1,
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.send(JSON.stringify(ev(runId, 5, "preToolUse", {
      conversation_id: "cid-1", generation_id: G2, tool_name: "Read",
    })));
    await new Promise((r) => setTimeout(r, 100));
    // preToolUse alone does not reopen (v1 Critical)；卡保持 completed
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("after completed stop, later transcript assistant still stores (background Task follow-up)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed", conversation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 2, ts: Date.now(),
      payload: {
        role: "assistant",
        message: { content: [{ type: "text", text: "**结论：可合并，无 Critical。**" }] },
      },
    }));
    await new Promise((r) => setTimeout(r, 100));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events).toHaveLength(2);
    expect(events[1].source).toBe("transcript");
    expect(events[1].post_terminal).toBe(1);
    expect(JSON.parse(events[1].payload).message.content[0].text).toContain("可合并，无 Critical");
    ws.close();
  });

  test("cancel requested keeps running until stop aborted → cancelled", async () => {
    const { ws, inbound, api, runId } = await startBoundRun();
    const cr = await api(`/api/runs/${runId}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    const cancelMsg = inbound.find((m) => m.type === "run.cancel");
    expect(cancelMsg).toMatchObject({ runId, conversationId: "cid-1" });
    // v1.1：取消不先改卡，等 Cursor idle/aborted 的 stop。
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "aborted" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("cancelled");
    ws.close();
  });

  test("cancel then Windows stop error User aborted stays cancelled not error", async () => {
    const { ws, api, runId } = await startBoundRun();
    expect((await api(`/api/runs/${runId}/cancel`, { method: "POST" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "error", error: "User aborted request" })));
    await new Promise((r) => setTimeout(r, 100));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("cancelled");
    expect(after.end_reason).toBe("cancelled");
    ws.close();
  });

  test("natural abort (no cancel request) → aborted", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "aborted" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("aborted");
    ws.close();
  });

  test("events resolvable by conversationId when runId absent", async () => {
    const { ws, api, runId } = await startBoundRun();
    const msg = ev("", 1, "afterAgentResponse", { text: "hi" });
    delete (msg as any).runId;
    (msg as any).conversationId = "cid-1";
    ws.send(JSON.stringify(msg));
    await new Promise((r) => setTimeout(r, 100));
    expect((await (await api(`/api/runs/${runId}/events`)).json()) as any[]).toHaveLength(1);
    ws.close();
  });

  test("tool file bodies stay in sqlite and stay off the run stream and events API", async () => {
    const { ws, api, runId } = await startBoundRun();
    const body = "fn main() {}\n".repeat(400);
    const ac = new AbortController();
    const resp = await fetch(`http://127.0.0.1:${hub!.port}/api/runs/${runId}/stream?token=${hub!.token}`, { signal: ac.signal });
    const reader = resp.body!.getReader();
    ws.send(JSON.stringify(ev(runId, 1, "preToolUse", {
      tool_name: "Write",
      tool_input: { file_path: "/ws/a/src/lib.rs", content: body },
    })));
    let text = "";
    for (let i = 0; i < 10 && !text.includes("preToolUse"); i++) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    expect(text).toContain("preToolUse");
    expect(text).not.toContain(body.slice(0, 80));
    expect(text).toContain("/ws/a/src/lib.rs");
    ac.abort();
    const stored = hub!.db.query("SELECT payload FROM run_events WHERE run_id=?1").get(runId) as { payload: string };
    expect((JSON.parse(stored.payload) as { tool_input: { content: string } }).tool_input.content).toBe(body);
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as { payload: string }[];
    const shown = JSON.parse(events[0]!.payload) as { tool_input: { file_path: string; content: string } };
    expect(shown.tool_input.file_path).toBe("/ws/a/src/lib.rs");
    expect(shown.tool_input.content).toBe("");
    ws.close();
  });

  test("SSE stream receives events for the run", async () => {
    const { ws, runId } = await startBoundRun();
    const ac = new AbortController();
    const resp = await fetch(`http://127.0.0.1:${hub!.port}/api/runs/${runId}/stream?token=${hub!.token}`, { signal: ac.signal });
    expect(resp.status).toBe(200);
    const reader = resp.body!.getReader();
    ws.send(JSON.stringify(ev(runId, 1, "preToolUse", { tool_name: "Grep" })));
    let text = "";
    for (let i = 0; i < 10 && !text.includes("preToolUse"); i++) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    expect(text).toContain("preToolUse");
    ac.abort();
    ws.close();
  });

  test("global SSE receives exactly one run.status per status change", async () => {
    const { ws, runId } = await startBoundRun();
    const ac = new AbortController();
    const resp = await fetch(`http://127.0.0.1:${hub!.port}/api/events?token=${hub!.token}`, { signal: ac.signal });
    expect(resp.status).toBe(200);
    const reader = resp.body!.getReader();
    // Drain the :ok comment frame so we only count post-subscribe broadcasts.
    await reader.read();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed" })));
    const statusMsgs: any[] = [];
    const deadline = Date.now() + 500;
    while (Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now());
      const result = await Promise.race([
        reader.read().then((r) => ({ kind: "data" as const, ...r })),
        new Promise<{ kind: "timeout" }>((res) =>
          setTimeout(() => res({ kind: "timeout" }), Math.min(100, remaining)),
        ),
      ]);
      if (result.kind === "timeout") continue;
      if (result.done) break;
      const chunk = new TextDecoder().decode(result.value);
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const msg = JSON.parse(line.slice(6));
        if (msg.type === "run.status" && msg.runId === runId && msg.status === "completed") {
          statusMsgs.push(msg);
        }
      }
    }
    expect(statusMsgs).toHaveLength(1);
    ac.abort();
    ws.close();
  });

  test("stop labeled with a completed runId is redirected to the active run on the same conversation", async () => {
    const { ws, api, runId: oldId } = await startBoundRun();
    ws.send(JSON.stringify(ev(oldId, 1, "stop", { status: "completed", conversation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${oldId}`)).json()) as any).status).toBe("completed");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hi2" }) });
    const { run: neu } = await r2.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: neu.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: neu.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 100));
    ws.send(JSON.stringify({
      type: "run.event", runId: oldId, conversationId: "cid-1", source: "hook",
      hookEventName: "stop", payload: { status: "completed", conversation_id: "cid-1" }, ts: Date.now(), seq: 99,
    }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${neu.id}`)).json()) as any).status).toBe("completed");
    expect(((await (await api(`/api/runs/${oldId}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("stop after false BIND_TIMEOUT still completes the run", async () => {
    const { ws, api, runId } = await startBoundRun();
    hub!.db.query("UPDATE runs SET status='unknown', end_reason='BIND_TIMEOUT', ended_at=?1 WHERE id=?2").run(Date.now(), runId);
    ws.send(JSON.stringify(ev(runId, 9, "stop", { status: "completed" })));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("audit export returns JSONL", async () => {
    const { api } = await startBoundRun();
    const r = await api("/api/audit/export");
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body.trim().split("\n").length).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(body.trim().split("\n")[0])).toHaveProperty("action");
  });

  test("beforeSubmitPrompt without runId binds only when prompt matches the waiting run", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-ing-"));
    hub = createServer({ port: 0, home });
    const ws: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    ws.send(JSON.stringify({ type: "register", machineId: "m-1", windowId: "w-1", name: "A", os: "darwin", openWorkspaces: ["/ws/a"], cdpReady: true }));
    await new Promise((r) => setTimeout(r, 100));
    const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${p}`, {
      ...init, headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}` },
    });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hi" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({
      type: "run.event", source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { conversation_id: "cid-stolen", workspace_roots: ["/ws/a"], prompt: "hi" },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.conversation_id).toBe("cid-stolen");
    ws.close();
  });

  test("beforeSubmitPrompt without runId binds Windows path variants of the same workspace", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-ing-"));
    hub = createServer({ port: 0, home });
    const ws: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    const winRoot = "c:\\Users\\PC\\Desktop\\work";
    ws.send(JSON.stringify({
      type: "register", machineId: "m-win", windowId: "w-1", name: "W", os: "win32",
      openWorkspaces: [winRoot], cdpReady: true,
    }));
    await new Promise((r) => setTimeout(r, 100));
    const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${p}`, {
      ...init, headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}` },
    });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-win", workspaceRoot: winRoot, prompt: "你好" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({
      type: "run.event", source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: {
        conversation_id: "cid-win",
        workspace_roots: ["/C:/Users/PC/Desktop/work"],
        prompt: "你好",
      },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.conversation_id).toBe("cid-win");
    ws.close();
  });

  test("beforeSubmitPrompt without runId does not bind a different prompt in the same workspace", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-ing-"));
    hub = createServer({ port: 0, home });
    const ws: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    ws.send(JSON.stringify({ type: "register", machineId: "m-1", windowId: "w-1", name: "A", os: "darwin", openWorkspaces: ["/ws/a"], cdpReady: true }));
    await new Promise((r) => setTimeout(r, 100));
    const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${p}`, {
      ...init, headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}` },
    });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "说一句你好" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({
      type: "run.event", source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { conversation_id: "cid-other", workspace_roots: ["/ws/a"], prompt: "样式优化一下" },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("binding");
    expect(after.conversation_id).toBeNull();
    expect((await (await api(`/api/runs/${run.id}/events`)).json()) as any[]).toHaveLength(0);
    ws.close();
  });

  test("bound run drops hooks from another conversation_id (same workspace)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "afterAgentThought", {
      conversation_id: "cid-other", text: "别的标签在说话",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "afterAgentThought", {
      conversation_id: "cid-1", text: "本任务思考",
    })));
    await new Promise((r) => setTimeout(r, 150));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].payload).text).toBe("本任务思考");
    ws.close();
  });

  test("CDP askQuestion from another composer cid does not enter this run", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "cdp", hookEventName: "askQuestion",
      conversationId: "15eba46c-1011-44b3-9535-f00596728279",
      payload: {
        request_id: "ask-foreign", detect_via: "cdp",
        conversation_id: "15eba46c-1011-44b3-9535-f00596728279",
        questions: [{ id: "q0", prompt: "三机全绿", options: [{ id: "a", label: "A", text: "同题" }] }],
      },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((r) => setTimeout(r, 150));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.filter((e) => e.hook_event_name === "askQuestion")).toHaveLength(0);
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).pending_ask).toBeNull();
    ws.close();
  });

  test("Windows-shape CDP askQuestion with runId and no cid still sets pending_ask", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "cdp", hookEventName: "askQuestion",
      seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-r-2001848f-11dc-41ce-a1e9-754c44a9e88a-1789348617882",
        detect_via: "cdp",
        questions: [{
          id: "q0",
          prompt: "南银法巴 POC 测试数据集组织方式",
          options: [
            { id: "hybrid", label: "A", text: "按场景分目录 + 总索引" },
            { id: "per_scene", label: "B", text: "仅按场景" },
          ],
        }],
      },
    }));
    await new Promise((r) => setTimeout(r, 150));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.filter((e) => e.hook_event_name === "askQuestion")).toHaveLength(1);
    const run = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(run.status).toBe("running");
    expect(run.pending_ask).toMatchObject({
      request_id: "ask-r-2001848f-11dc-41ce-a1e9-754c44a9e88a-1789348617882",
      detect_via: "cdp",
    });
    expect(run.pending_ask.questions[0].prompt).toContain("南银法巴");
    ws.close();
  });

  test("Windows last-key ask on a dead runId rematches the live owner by cid", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify({
      type: "run.event",
      runId: "r-645dd1c8-1054-4c88-be6c-2143cdfaba53",
      conversationId: "cid-1",
      source: "cdp",
      hookEventName: "askQuestion",
      seq: 1,
      ts: Date.now(),
      payload: {
        request_id: "ask-r-645dd1c8-1054-4c88-be6c-2143cdfaba53-1789470761886",
        detect_via: "cdp",
        conversation_id: "cid-1",
        questions: [{
          id: "q0",
          prompt: "这批修复你更想先落地哪一层？",
          options: [{ id: "b", label: "B", text: "给 ACP 开 Git bash" }],
        }],
      },
    }));
    await new Promise((r) => setTimeout(r, 150));
    const liveBody = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(liveBody.status).toBe("running");
    expect(liveBody.pending_ask).toMatchObject({
      request_id: "ask-r-645dd1c8-1054-4c88-be6c-2143cdfaba53-1789470761886",
      conversation_id: "cid-1",
    });
    ws.close();
  });

  test("completed run does not ingest another conversation via cid lookup", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed", conversation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 100));
    const stray = ev("", 2, "beforeSubmitPrompt", {
      conversation_id: "cid-idle", workspace_roots: ["/ws/a"], prompt: "闲聊",
    });
    delete (stray as any).runId;
    (stray as any).conversationId = "cid-idle";
    ws.send(JSON.stringify(stray));
    await new Promise((r) => setTimeout(r, 120));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.filter((e) => e.hook_event_name === "beforeSubmitPrompt")).toHaveLength(0);
    ws.close();
  });

  test("v1.1: followup then stop of the retired generation is ignored (audit STOP_GEN_RETIRED)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: "g-first", prompt: "hi",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", { status: "completed", conversation_id: "cid-1", generation_id: "g-first" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "帮我仓内的所有仓库都更新到最新的main分支，然后拉取一下最新的OCR相关代码" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 10, "stop", { status: "aborted", conversation_id: "cid-1", generation_id: "g-first" })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    expect(auditCount(runId, "STOP_GEN_RETIRED")).toBe(1);
    ws.close();
  });

  test("v1.1: followup then gen-less stop is ignored (audit STOP_NO_GEN); jsonl user text never decides", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "Findesk，core还有代码没有提交pr" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 10,
      payload: { role: "user", message: { content: [{ type: "text", text: "<user_query>\n上传一下77 服务器\n</user_query>" }] } },
      ts: Date.now(),
    }));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    ws.send(JSON.stringify(ev(runId, 11, "stop", { status: "completed" })));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    expect(auditCount(runId, "STOP_NO_GEN")).toBe(1);
    ws.close();
  });

  test("v1.1: followup after gen-less complete: late foreign generation abort is ignored (audit only)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed" })));
    await new Promise((r) => setTimeout(r, 80));
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "下一轮" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 10, "stop", { status: "aborted", conversation_id: "cid-1", generation_id: "g-old" })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    expect(auditCount(runId, "STOP_GEN_MISMATCH") + auditCount(runId, "STOP_UNARMED")).toBe(1);
    ws.close();
  });

  // Intel 2026-09-14 r-4510dd36: followup「怎么还有团队的事？」injected while Cursor
  // was in a protocol turn (Perform any necessary follow-up…). Composer never sent
  // BSP. Synth stop stamped retired e1c10295 → STOP_GEN_RETIRED; card stuck 运行中.
  test("darwin followup after complete arms hub gen; retired gen stop does not complete the new turn", async () => {
    const { ws, inbound, api, runId } = await startBoundRun();
    const retired = "e1c10295-b88f-4580-ae6a-320f2b7e70a5";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: retired, prompt: "hi",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", { status: "completed", conversation_id: "cid-1", generation_id: retired })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    inbound.length = 0;
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "怎么还有团队的事？" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    const follow = inbound.find((m) => m.type === "run.followup");
    expect(typeof follow?.generation_id).toBe("string");
    const live = ((await (await api(`/api/runs/${runId}`)).json()) as any).live_generation_id;
    expect(live).toBe(follow.generation_id);
    // 退役 gen 的迟到 stop 不得砍掉新一轮。
    ws.send(JSON.stringify(ev(runId, 10, "stop", { status: "completed", conversation_id: "cid-1", generation_id: retired })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    expect(auditCount(runId, "STOP_GEN_RETIRED")).toBe(1);
    ws.close();
  });

  test("v1.1: retired generation stop after armed followup is ignored (audit only)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: "g-old", prompt: "hi",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", { status: "completed", conversation_id: "cid-1", generation_id: "g-old" })));
    await new Promise((r) => setTimeout(r, 80));
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "下一轮" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 10, "stop", { status: "completed", conversation_id: "cid-1", generation_id: "g-old" })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    expect(auditCount(runId, "STOP_GEN_RETIRED")).toBe(1);
    ws.close();
  });

  // Intel 2026-09-07 r-47657619: MACHINE_OFFLINE unlocked followup while Grok gen
  // 7bdd3717 was still live. followup retired it; Cursor never sent BSP for 「继续」;
  // 14:28 stops 7bdd3717 / 836ee87e were STOP_GEN_RETIRED / STOP_UNARMED; card stuck 运行中.
  test("darwin followup after MACHINE_OFFLINE keeps in-flight gen so its stop still completes", async () => {
    const { ws, api, runId } = await startBoundRun();
    const live = "7bdd3717-c359-4673-b3a2-593564232bf6";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: live, prompt: "那就单独测试一遍Grok",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).live_generation_id).toBe(live);
    hub!.runs.onMachineOffline("m-1");
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("unknown");
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).live_generation_id).toBe(live);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 10, "stop", { status: "completed", conversation_id: "cid-1", generation_id: live })));
    ws.send(JSON.stringify(ev(runId, 11, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: "836ee87e-798d-45db-a766-c6dac22b0382",
    })));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  // Win PF39WTSM 2026-11-18 r-5d82dd7b: await 之后心跳超过 45s，sweep 写成
  // unknown/MACHINE_OFFLINE。同一 generation 的 read_file 随后才到，被记成 post_terminal，
  // stop 在 onStopEvent 入口被丢掉。夹具工具名和 generation 取自 seq 38421 / 38425。
  test("same live generation after MACHINE_OFFLINE returns to running and its stop completes", async () => {
    const { ws, api, runId } = await startBoundRun();
    const live = "d0923af4-4f40-40ca-8406-aa6f207822da";
    const cid = "cid-1";
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "db", seq: 1, ts: Date.now(), hookEventName: "preToolUse",
      payload: {
        tool_name: "await", tool_input: {}, conversation_id: cid,
        bubble_id: "94a1b5f3-9579-48c9-99dd-76f4afcf6138/t:call-3e14461f-7ee0-4161-9ee8-3f9cb3423f97-191\nfc_0ea589f8-cea4-908b-a6ae-5bdb7d2c783e_0",
        generation_id: live,
      },
    }));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).live_generation_id).toBe(live);
    hub!.runs.onMachineOffline("m-1");
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("unknown");
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "db", seq: 2, ts: Date.now(), hookEventName: "preToolUse",
      payload: {
        tool_name: "read_file_v2",
        tool_input: { path: "C:\\Users\\PC\\.cursor\\projects\\c-Users-PC-Desktop-work\\terminals\\805526.txt" },
        conversation_id: cid,
        bubble_id: "94a1b5f3-9579-48c9-99dd-76f4afcf6138/t:call-045999ba-17fa-4bac-bc60-4cfdcb8c0af1-192\nfc_b95a275f-47ff-9772-8aec-b76956b3c3fb_0",
        generation_id: live,
      },
    }));
    await new Promise((r) => setTimeout(r, 80));
    const resumed = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(resumed.status).toBe("running");
    expect(resumed.end_reason).toBeNull();
    expect(resumed.live_generation_id).toBe(live);
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    const resumedEv = events.find((e) => JSON.parse(e.payload).tool_name === "read_file_v2");
    expect(resumedEv.post_terminal).toBe(0);
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "db", seq: 3, ts: Date.now(), hookEventName: "stop",
      payload: { status: "completed", conversation_id: cid, generation_id: live },
    }));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("other generation after MACHINE_OFFLINE stays unknown", async () => {
    const { ws, api, runId } = await startBoundRun();
    const live = "d0923af4-4f40-40ca-8406-aa6f207822da";
    ws.send(JSON.stringify(ev(runId, 1, "preToolUse", {
      conversation_id: "cid-1", generation_id: live, tool_name: "await", tool_input: {},
    })));
    await new Promise((r) => setTimeout(r, 80));
    hub!.runs.onMachineOffline("m-1");
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "db", seq: 2, ts: Date.now(), hookEventName: "preToolUse",
      payload: {
        tool_name: "read_file_v2", tool_input: {}, conversation_id: "cid-1",
        generation_id: "836ee87e-798d-45db-a766-c6dac22b0382",
      },
    }));
    await new Promise((r) => setTimeout(r, 80));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("unknown");
    expect(after.end_reason).toBe("MACHINE_OFFLINE");
    ws.close();
  });

  test("v1.1: dirty session-id generation does not arm; child stop is ignored; owner stop completes (audit STOP_UNARMED)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: "cid-1", prompt: "hi",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).live_generation_id).toBeNull();
    ws.send(JSON.stringify(ev(runId, 3, "subagentStart", {
      conversation_id: "cid-child", parent_conversation_id: "cid-1",
    })));
    ws.send(JSON.stringify(ev(runId, 4, "stop", { status: "completed", conversation_id: "cid-child", generation_id: "g-child" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.some((e) => e.hook_event_name === "stop" && JSON.parse(e.payload).conversation_id === "cid-child")).toBe(true);
    ws.send(JSON.stringify(ev(runId, 5, "stop", { status: "completed", conversation_id: "cid-1", generation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    expect(auditCount(runId, "STOP_UNARMED")).toBe(1);
    ws.close();
  });

  test("cancel then followup then matching abort is aborted not cancelled", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: "g-1", prompt: "hi",
    })));
    expect((await api(`/api/runs/${runId}/cancel`, { method: "POST" })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    // v1.1：取消不先改卡；Cursor idle 的 aborted stop 才收成 cancelled。
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    ws.send(JSON.stringify(ev(runId, 2, "stop", { status: "aborted", conversation_id: "cid-1", generation_id: "g-1" })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("cancelled");
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "下一轮" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 10, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: "g-new", prompt: "下一轮",
    })));
    ws.send(JSON.stringify(ev(runId, 11, "stop", { status: "aborted", conversation_id: "cid-1", generation_id: "g-new" })));
    await new Promise((r) => setTimeout(r, 120));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("aborted");
    expect(after.end_reason).toBe("aborted");
    ws.close();
  });

  test("subagent hooks with parent_conversation_id still attach to the parent run", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "subagentStart", {
      conversation_id: "cid-child",
      parent_conversation_id: "cid-1",
      description: "说一句你好",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "preToolUse", {
      conversation_id: "cid-child",
      parent_conversation_id: "cid-1",
      tool_name: "Grep",
    })));
    await new Promise((r) => setTimeout(r, 150));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.hook_event_name)).toEqual(["subagentStart", "preToolUse"]);
    ws.close();
  });

  test("subagent cid ownership reconstructs from run_events after cache drop", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "subagentStart", {
      conversation_id: "cid-child",
      parent_conversation_id: "cid-1",
      description: "说一句你好",
    })));
    await new Promise((r) => setTimeout(r, 120));
    clearSubagentCidCache();
    ws.send(JSON.stringify(ev(runId, 2, "preToolUse", {
      conversation_id: "cid-child",
      tool_name: "Grep",
    })));
    await new Promise((r) => setTimeout(r, 150));
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.map((e) => e.hook_event_name)).toEqual(["subagentStart", "preToolUse"]);
    ws.close();
  });

  test("image-only beforeSubmitPrompt without runId binds unique waiting run", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-ing-"));
    hub = createServer({ port: 0, home });
    const ws: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    ws.send(JSON.stringify({ type: "register", machineId: "m-1", windowId: "w-1", name: "A", os: "darwin", openWorkspaces: ["/ws/a"], cdpReady: true }));
    await new Promise((r) => setTimeout(r, 100));
    const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${p}`, {
      ...init, headers: { authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
    });
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const fd = new FormData();
    fd.append("file", new File([png], "a.png", { type: "image/png" }));
    const { blob } = await (await api("/api/blobs", { method: "POST", body: fd })).json() as any;
    const r = await api("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "", attachmentIds: [blob.id] }),
    });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({
      type: "run.event", source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: {
        conversation_id: "cid-img",
        workspace_roots: ["/ws/a"],
        prompt: "[Image]\n<image_files>a.png</image_files>",
      },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.conversation_id).toBe("cid-img");
    const events = (await (await api(`/api/runs/${run.id}/events`)).json()) as any[];
    expect(events).toHaveLength(1);
    ws.close();
  });

  test("stop status success with matching gen completes (Cursor jsonl/hook uses success, not completed)", async () => {
    const { ws, api, runId } = await startBoundRun();
    const live = "c65e24cc-3c30-4b57-8dc1-45b2b78b9a4d";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: live, prompt: "现在测试进度卡在哪里了？",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      conversation_id: "cid-1", generation_id: live, status: "success",
    })));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  // r-6fcfec37：同拍协议 BSP 把 live 推到新号并 retire openReq，idle stop 仍盖 openReq →
  // STOP_GEN_RETIRED。live 已在事件里出现过时按 live 收口（不改 decideStop 出口表）。
  test("r-6fcfec37: retired idle stop repairs to seen live and completes", async () => {
    const { ws, api, runId } = await startBoundRun();
    const openReq = "6ccc749b-eeda-41f8-9e55-d1b0ad5e8493";
    const live = "224c5b33-e778-4d1d-a017-f8f4cd2f073b";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: openReq, prompt: "这个问题得处理一下",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "beforeSubmitPrompt", {
      conversation_id: "cid-1",
      generation_id: live,
      prompt: "<timestamp>t</timestamp>\n<system_notification>done</system_notification>\n<user_query>Briefly inform the user about the task result and perform any follow-up actions (if needed).</user_query>",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).live_generation_id).toBe(live);
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      conversation_id: "cid-1", generation_id: openReq, status: "completed",
    })));
    await new Promise((r) => setTimeout(r, 120));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("completed");
    expect(auditCount(runId, "STOP_GEN_RETIRED")).toBe(1);
    expect(auditCount(runId, "STOP_STAMP_REPAIR")).toBe(1);
    ws.close();
  });

  // hub 刚签发的 live 还没进 run_events：RETIRED stop 不得修理，否则续聊竞态被提前收口。
  test("r-6fcfec37: retired stop does not repair unseen hub live", async () => {
    const { ws, api, runId } = await startBoundRun();
    const prev = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const hubLive = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: prev, prompt: "上一轮",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      conversation_id: "cid-1", generation_id: prev, status: "completed",
    })));
    await new Promise((r) => setTimeout(r, 80));
    hub!.db.query(
      `UPDATE runs SET status='running', ended_at=NULL, end_reason=NULL,
       live_generation_id=?1, retired_generation_ids=?2 WHERE id=?3`,
    ).run(hubLive, JSON.stringify([prev]), runId);
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      conversation_id: "cid-1", generation_id: prev, status: "completed",
    })));
    await new Promise((r) => setTimeout(r, 120));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.live_generation_id).toBe(hubLive);
    expect(auditCount(runId, "STOP_GEN_RETIRED")).toBeGreaterThanOrEqual(1);
    expect(auditCount(runId, "STOP_STAMP_REPAIR")).toBe(0);
    ws.close();
  });

  test("sidecar stop after live afterAgentResponse is ignored (Cursor 3.18 background gen)", async () => {
    const { ws, api, runId } = await startBoundRun();
    const live = "c65e24cc-3c30-4b57-8dc1-45b2b78b9a4d";
    const sidecar = "6ff69bf9-237c-45c6-a7fb-a77b554fb0cb";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: live, prompt: "hi",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "afterAgentResponse", {
      conversation_id: "cid-1", generation_id: live, text: "## 根因（不是样式改坏了）",
    })));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      conversation_id: "cid-1", generation_id: sidecar, status: "completed", model: "default",
    })));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    expect(auditCount(runId, "STOP_GEN_MISMATCH")).toBe(1);
    ws.close();
  });

  test("v1.1: sidecar stop before live afterAgentResponse is ignored (audit STOP_GEN_MISMATCH)", async () => {
    const { ws, api, runId } = await startBoundRun();
    const live = "c65e24cc-3c30-4b57-8dc1-45b2b78b9a4d";
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: live, prompt: "hi",
    })));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      conversation_id: "cid-1", generation_id: "6ff69bf9-237c-45c6-a7fb-a77b554fb0cb", status: "completed",
    })));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    expect(auditCount(runId, "STOP_GEN_MISMATCH")).toBe(1);
    ws.close();
  });

  test("cdp askQuestion sets pending_ask while status stays running", async () => {
    const { ws, api, runId } = await startBoundRun();
    const payload = {
      request_id: "ask-1",
      conversation_id: "cid-1",
      questions: [{
        id: "q0",
        prompt: "选一个",
        options: [
          { id: "a", label: "A", text: "甲" },
          { id: "b", label: "B", text: "乙" },
        ],
      }],
      detected_at: 1_700_000_000_000,
      detect_via: "cdp",
    };
    ws.send(JSON.stringify({
      type: "run.event", runId, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", payload, ts: Date.now(), seq: 1,
    }));
    await new Promise((r) => setTimeout(r, 150));
    const run = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(run.status).toBe("running");
    expect(run.pending_ask).toMatchObject({ request_id: "ask-1", detect_via: "cdp" });
    expect(run.pending_ask.questions[0].prompt).toBe("选一个");
    expect(run.pending_ask.questions[0].options).toHaveLength(2);
    ws.close();
  });

  test("askQuestionResolved clears pending_ask; followup still busy", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify({
      type: "run.event", runId, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "q", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((r) => setTimeout(r, 120));
    const busy = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as any).error).toBe("CONVERSATION_BUSY");
    const ans = await api(`/api/runs/${runId}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "continue", answers: [{ question_id: "q0", option_ids: ["a"] }] }),
    });
    expect(ans.status).toBe(202);
    const body = await ans.json() as any;
    expect(body.run.pending_ask.request_id).toBe("ask-1");
    ws.send(JSON.stringify({
      type: "run.event", runId, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestionResolved", seq: 2, ts: Date.now(),
      payload: { request_id: "ask-1", via: "cdp", conversation_id: "cid-1" },
    }));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).pending_ask).toBeNull();
    ws.close();
  });

  test("plan askQuestion after plan-writing stop reopens running with pending Build", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", { conversation_id: "cid-1", generation_id: "g-plan", prompt: "hi" })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 2, "stop", { status: "completed", conversation_id: "cid-1", generation_id: "g-plan" })));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("completed");
    ws.send(JSON.stringify({
      type: "run.event", runId, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 3, ts: Date.now(),
      payload: {
        request_id: "ask-plan-1",
        kind: "plan",
        filename: "Markdown date line",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "Created Plan: Markdown date line", options: [{ id: "build", label: "Build", text: "Build" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((r) => setTimeout(r, 150));
    const run = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(run.status).toBe("running");
    expect(run.pending_ask).toMatchObject({ request_id: "ask-plan-1", kind: "plan" });
    const skip = await api(`/api/runs/${runId}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-plan-1", action: "skip" }),
    });
    expect(skip.status).toBe(409);
    expect(((await skip.json()) as any).error).toBe("ASK_INVALID_OPTION");
    ws.close();
  });

  test("same request_id plan askQuestion with a longer body replaces the short overview", async () => {
    const { ws, api, runId } = await startBoundRun();
    const base = {
      request_id: "ask-plan-1",
      kind: "plan",
      filename: "Markdown date line",
      conversation_id: "cid-1",
      questions: [{ id: "q0", prompt: "Created Plan: Markdown date line", options: [{ id: "build", label: "Build", text: "追加一行日期" }] }],
      detected_at: 1, detect_via: "cdp",
    };
    ws.send(JSON.stringify({
      type: "run.event", runId, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: base,
    }));
    await new Promise((r) => setTimeout(r, 120));
    ws.send(JSON.stringify({
      type: "run.event", runId, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 2, ts: Date.now(),
      payload: {
        ...base,
        questions: [{ id: "q0", prompt: "Created Plan: Markdown date line", options: [{ id: "build", label: "Build", text: "# 在 markdown 追加日期\n\n在任意一份现有 markdown 末尾追加一行。" }] }],
      },
    }));
    await new Promise((r) => setTimeout(r, 120));
    const run = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(run.pending_ask.request_id).toBe("ask-plan-1");
    expect(run.pending_ask.questions[0].options[0].text).toContain("# 在 markdown 追加日期");
    ws.close();
  });

  test("regular askQuestion on completed does not reopen", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed", conversation_id: "cid-1" })));
    await new Promise((r) => setTimeout(r, 100));
    ws.send(JSON.stringify({
      type: "run.event", runId, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 2, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((r) => setTimeout(r, 120));
    const run = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(run.status).toBe("completed");
    expect(run.pending_ask).toBeNull();
    ws.close();
  });

  test("v1.1: sessionEnd (generating / user_close+aborted / window close) never changes card status", async () => {
    const CID = "a7b63dc9-1d51-45b7-a9f6-59a10c8bb5d9";
    const G = "46e45631-22f2-4d0e-aec7-4d9db35db614";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G, prompt: "hi",
    })));
    const ends = [
      { reason: "user_close", duration_ms: 545094, final_status: "generating" },
      { reason: "user_close", duration_ms: 0, final_status: "aborted" },
      { reason: "window_close", duration_ms: 0, final_status: "completed" },
      { reason: "completed", duration_ms: 0, final_status: "success" },
    ];
    for (const [i, end] of ends.entries()) {
      ws.send(JSON.stringify(ev(runId, 2 + i, "sessionEnd", {
        conversation_id: "cid-1", generation_id: G, is_background_agent: false,
        session_id: "cid-1", hook_event_name: "sessionEnd", ...end,
      })));
      await new Promise((r) => setTimeout(r, 80));
      const now = await snap();
      expect(now.status).toBe("running");
      expect(now.live_generation_id).toBe(G);
    }
    expect(CID).toBeTruthy();
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.filter((e) => e.hook_event_name === "sessionEnd")).toHaveLength(4);
    ws.close();
  });

  test("v1.1: already-stored sessionEnd is not replayed into a stop on sweep", async () => {
    const G = "46e45631-22f2-4d0e-aec7-4d9db35db614";
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: G, prompt: "hi",
    })));
    await new Promise((r) => setTimeout(r, 80));
    hub!.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1, 2, 'm-1', 90001, 'hook', 'sessionEnd', ?2, ?3, 0)`,
    ).run(runId, JSON.stringify({
      conversation_id: "cid-1",
      generation_id: G,
      reason: "user_close",
      duration_ms: 0,
      is_background_agent: false,
      final_status: "aborted",
      session_id: "cid-1",
      hook_event_name: "sessionEnd",
    }), Date.now());
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("running");
    ws.close();
  });

  // r-3d1f1169 11:51 jsonl turn_ended success, no BSP, no live gen. Extension
  // synthesizedStopPayload returns ok:false without lastGenerationId, so no hook stop.
  test("v1.1 (was r-3d1f1169): owner jsonl turn_ended without BSP does not complete; the event stays in detail", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 23, ts: Date.now(),
      payload: { type: "turn_ended", status: "success" },
    }));
    await new Promise((r) => setTimeout(r, 120));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.end_reason).toBeNull();
    const events = (await (await api(`/api/runs/${runId}/events`)).json()) as any[];
    expect(events.filter((e) => e.source === "transcript" && JSON.parse(e.payload).type === "turn_ended")).toHaveLength(1);
    ws.close();
  });

  test("idle followup jsonl turn_ended before the new user line stays running", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed" })));
    await new Promise((r) => setTimeout(r, 80));
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "下一轮" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 10, ts: Date.now(),
      payload: { type: "turn_ended", status: "success" },
    }));
    await new Promise((r) => setTimeout(r, 120));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    ws.close();
  });

  test("v1.1: idle followup user jsonl then turn_ended stays running (only composer idle / stop hook completes)", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify(ev(runId, 1, "stop", { status: "completed" })));
    await new Promise((r) => setTimeout(r, 80));
    const f = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: "为什么还是显示loading状态？" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 10, ts: Date.now(),
      payload: { role: "user", message: { content: [{ type: "text", text: "<user_query>\n为什么还是显示loading状态？\n</user_query>" }] } },
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId, source: "transcript", seq: 11, ts: Date.now(),
      payload: { type: "turn_ended", status: "success" },
    }));
    await new Promise((r) => setTimeout(r, 120));
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.end_reason).toBeNull();
    ws.close();
  });

  // r-6aa7207c: seq 171 turn_ended error retires live today; seq 191 internal user
  // reopens running; seq 199/200 then hit STOP_NO_GEN / STOP_GEN_RETIRED.
  const STALL = "Agent turn stopped after repeated resume attempts made no progress";
  const STALL_GEN = "3b920548-784b-4d5c-9b54-2d7ee2676bbe";

  function transcriptEv(runId: string, seq: number, payload: unknown) {
    return { type: "run.event", runId, source: "transcript", seq, ts: Date.now(), payload };
  }

  test("r-6aa7207c: internal catalog does not reopen; jsonl turn_ended success does not complete a stalled card", async () => {
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: STALL_GEN, prompt: "打完包了再通知我",
    })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(transcriptEv(runId, 2, {
      type: "turn_ended", status: "error", error: STALL,
    })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "error", error: STALL, generation_id: STALL_GEN, conversation_id: "cid-1",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const stalled = await snap();
    expect(stalled.status).toBe("error");
    expect(stalled.end_reason).toBe(STALL);
    expect(stalled.live_generation_id).toBe(STALL_GEN);
    expect(JSON.parse(stalled.retired_generation_ids || "[]")).not.toContain(STALL_GEN);

    ws.send(JSON.stringify(transcriptEv(runId, 4, {
      role: "user",
      message: { content: [{ type: "text", text: "<available_subagent_types>\nAvailable subagent_types and a quick description of what they do:\n</available_subagent_types>" }] },
    })));
    await new Promise((r) => setTimeout(r, 80));
    const catalog = await snap();
    expect(catalog.status).toBe("error");
    expect(catalog.live_generation_id).toBe(STALL_GEN);

    ws.send(JSON.stringify(transcriptEv(runId, 5, { type: "turn_ended", status: "success" })));
    await new Promise((r) => setTimeout(r, 120));
    const after = await snap();
    expect(after.status).toBe("error");
    expect(after.end_reason).toBe(STALL);
    expect(after.live_generation_id).toBe(STALL_GEN);
    ws.close();
  });

  test("r-6aa7207c: same generation stop completed after resume stall completes", async () => {
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: STALL_GEN, prompt: "打完包了再通知我",
    })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(transcriptEv(runId, 2, {
      type: "turn_ended", status: "error", error: STALL,
    })));
    await new Promise((r) => setTimeout(r, 80));
    const stalled = await snap();
    expect(stalled.live_generation_id).toBe(STALL_GEN);
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "completed", generation_id: STALL_GEN, conversation_id: "cid-1",
    })));
    await new Promise((r) => setTimeout(r, 120));
    const done = await snap();
    expect(done.status).toBe("completed");
    expect(done.end_reason).toBe("completed");
    expect(done.live_generation_id).toBeNull();
    ws.close();
  });

  test("v1.1: resume stall keeps live; in-flight BSP reopens and rearms; the old generation stop still applies (audit only)", async () => {
    const next = "836ee87e-798d-45db-a766-c6dac22b0382";
    const { ws, api, runId } = await startBoundRun();
    const snap = async () => (await (await api(`/api/runs/${runId}`)).json()) as any;
    ws.send(JSON.stringify(ev(runId, 1, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: STALL_GEN, prompt: "打完包了再通知我",
    })));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify(ev(runId, 2, "stop", {
      status: "error", error: STALL, generation_id: STALL_GEN, conversation_id: "cid-1",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const stalled = await snap();
    expect(stalled.status).toBe("error");
    expect(stalled.live_generation_id).toBe(STALL_GEN);

    // 读库没有 in flight：用户句 / BSP 都不复活。
    composerInFlight(false);
    ws.send(JSON.stringify(transcriptEv(runId, 3, {
      role: "user",
      message: { content: [{ type: "text", text: "<user_query>\n打完包了再通知我\n</user_query>" }] },
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("error");

    composerInFlight(true);
    ws.send(JSON.stringify(ev(runId, 4, "beforeSubmitPrompt", {
      conversation_id: "cid-1", generation_id: next, prompt: "下一轮",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const armed = await snap();
    expect(armed.status).toBe("running");
    expect(armed.live_generation_id).toBe(next);
    expect(JSON.parse(armed.retired_generation_ids || "[]")).toContain(STALL_GEN);

    ws.send(JSON.stringify(ev(runId, 5, "stop", {
      status: "completed", generation_id: STALL_GEN, conversation_id: "cid-1",
    })));
    await new Promise((r) => setTimeout(r, 80));
    expect((await snap()).status).toBe("running");
    expect(auditCount(runId, "STOP_GEN_RETIRED")).toBe(1);
    ws.close();
  });

  test("sweepTimeouts does not orphan-complete a running card with empty live after turn_ended", async () => {
    const { ws, api, runId } = await startBoundRun();
    hub!.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1, 1, 'm-1', 91001, 'hub', 'beforeSubmitPrompt', ?2, ?3, 0)`,
    ).run(runId, JSON.stringify({ prompt: "打完包了再通知我" }), Date.now());
    ws.send(JSON.stringify(transcriptEv(runId, 2, {
      role: "user",
      message: { content: [{ type: "text", text: "<user_query>\n打完包了再通知我\n</user_query>" }] },
    })));
    ws.send(JSON.stringify(transcriptEv(runId, 3, {
      role: "user",
      message: { content: [{ type: "text", text: "<available_subagent_types>\nAvailable subagent_types\n</available_subagent_types>" }] },
    })));
    ws.send(JSON.stringify(transcriptEv(runId, 4, { type: "turn_ended", status: "success" })));
    await new Promise((r) => setTimeout(r, 120));
    hub!.db.query(
      "UPDATE runs SET status='running', live_generation_id=NULL, end_reason=NULL, ended_at=NULL, retired_generation_ids=?1 WHERE id=?2",
    ).run(JSON.stringify([STALL_GEN]), runId);
    const before = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(before.status).toBe("running");
    expect(before.live_generation_id).toBeNull();
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(after.status).toBe("running");
    const audits = hub!.db.query(
      "SELECT COUNT(*) AS n FROM audit WHERE target=?1 AND action='STOP_ORPHAN_RUNNING'",
    ).get(runId) as { n: number };
    expect(audits.n).toBe(0);
    ws.close();
  });

  test("sweepTimeouts leaves the card running when a user_query or outbound follows turn_ended", async () => {
    const { ws, api, runId } = await startBoundRun();
    const park = () => hub!.db.query(
      "UPDATE runs SET status='running', live_generation_id=NULL, end_reason=NULL, ended_at=NULL WHERE id=?1",
    ).run(runId);
    ws.send(JSON.stringify(transcriptEv(runId, 1, { type: "turn_ended", status: "success" })));
    ws.send(JSON.stringify(transcriptEv(runId, 2, {
      role: "user",
      message: { content: [{ type: "text", text: "<user_query>\n再改一处\n</user_query>" }] },
    })));
    await new Promise((r) => setTimeout(r, 120));
    park();
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");

    hub!.db.query(
      `INSERT INTO run_outbound (id, run_id, prompt, attachments, expected_mode, state, created_at)
       VALUES ('o-stall', ?1, '还在注入', '[]', 'queue', 'injecting', ?2)`,
    ).run(runId, Date.now());
    hub!.db.query("DELETE FROM run_events WHERE run_id=?1 AND seq=2").run(runId);
    park();
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).status).toBe("running");
    ws.close();
  });

  test("r-fcfa0548 lost steer is failed when a later user sentence lands", async () => {
    // Real shape: Mac Intel work card. Live steer ACK became steered, Cursor never
    // wrote the user sentence, then a later operator line was consumed. The lost
    // sentence stayed steered, so the completed detail kept painting it at the end.
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify({
      type: "heartbeat", openWorkspaces: ["/ws/a"], queueMessageDefaultBehavior: "steer",
    }));
    await new Promise((r) => setTimeout(r, 40));
    const lost = "停一下。我觉得你现在的实现特别有问题。";
    const later = "现在的实现卡顿特别久，特别不流畅。按个键，然后等一会，然后我就看到Findesk Standard应用启动，然后有关掉，这样反复处理特别多遍。延迟也久，压根达不到别人的dive的效果。";
    const first = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: lost }) });
    expect(first.status).toBe(201);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    await new Promise((r) => setTimeout(r, 60));
    expect(((await (await api(`/api/runs/${runId}`)).json()) as any).outbound[0]).toMatchObject({
      prompt: lost, state: "steered",
    });
    const second = await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: later }) });
    expect(second.status).toBe(201);
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    await new Promise((r) => setTimeout(r, 60));
    ws.send(JSON.stringify(ev(runId, 3, "beforeSubmitPrompt", {
      prompt: later, conversation_id: "cid-1", generation_id: "g-later",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const live = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(live.outbound.find((o: any) => o.prompt === later)).toBeUndefined();
    expect(live.outbound.find((o: any) => o.prompt === lost)).toBeUndefined();
    const rows = hub!.db.query("SELECT prompt, state FROM run_outbound WHERE run_id=?1 ORDER BY created_at").all(runId) as { prompt: string; state: string }[];
    expect(rows).toEqual([
      { prompt: lost, state: "failed" },
      { prompt: later, state: "consumed" },
    ]);
    ws.send(JSON.stringify(ev(runId, 4, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: "g-later",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const done = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(done.status).toBe("completed");
    expect(done.outbound).toEqual([]);
    expect(done.alert_prompt).toBe(later);
    ws.close();
  });

  test("r-fcfa0548 leftover steered is failed when the run completes", async () => {
    const { ws, api, runId } = await startBoundRun();
    ws.send(JSON.stringify({
      type: "heartbeat", openWorkspaces: ["/ws/a"], queueMessageDefaultBehavior: "steer",
    }));
    await new Promise((r) => setTimeout(r, 40));
    const lost = "停一下。我觉得你现在的实现特别有问题。";
    await api(`/api/runs/${runId}/followup`, { method: "POST", body: JSON.stringify({ prompt: lost }) });
    ws.send(JSON.stringify({ type: "run.ack", runId, status: "accepted" }));
    await new Promise((r) => setTimeout(r, 60));
    ws.send(JSON.stringify(ev(runId, 3, "stop", {
      status: "completed", conversation_id: "cid-1", generation_id: "g-live",
    })));
    await new Promise((r) => setTimeout(r, 80));
    const done = (await (await api(`/api/runs/${runId}`)).json()) as any;
    expect(done.status).toBe("completed");
    expect(done.outbound).toEqual([]);
    const row = hub!.db.query("SELECT state FROM run_outbound WHERE run_id=?1").get(runId) as { state: string };
    expect(row.state).toBe("failed");
    ws.close();
  });
});
