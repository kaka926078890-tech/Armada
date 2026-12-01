import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createServer, type HubServer } from "../src/index";

let hub: HubServer | null = null;
afterEach(() => { hub?.stop(); hub = null; });

const models = [
  { id: "default", label: "Auto", params: [] },
  {
    id: "grok-4.7",
    label: "Grok 4.7",
    params: [
      { id: "fast", label: "Fast", kind: "toggle", options: [{ value: "false", label: "关" }, { value: "true", label: "Fast" }], defaultValue: "true" },
      { id: "context", label: "Context", kind: "choice", options: [{ value: "256k", label: "256K" }, { value: "500k", label: "500K" }], defaultValue: "256k" },
      { id: "reasoning_effort", label: "Effort", kind: "choice", options: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], defaultValue: "high" },
    ],
  },
];
const grokDefault = [
  { id: "fast", value: "true" },
  { id: "context", value: "256k" },
  { id: "reasoning_effort", value: "high" },
];

async function start() {
  const home = mkdtempSync(join(tmpdir(), "armada-model-"));
  hub = createServer({ port: 0, home });
  const ws: WebSocket = await new Promise((res, rej) => {
    const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
    w.onopen = () => res(w);
    w.onerror = rej;
  });
  const inbound: any[] = [];
  ws.addEventListener("message", (e) => inbound.push(JSON.parse(String(e.data))));
  ws.send(JSON.stringify({
    type: "register", machineId: "m-1", windowId: "w-1", name: "Mac-A",
    os: "darwin-arm64", openWorkspaces: ["/ws/a"], cdpReady: true, models, currentModel: "grok-4.7",
    currentModelParams: [{ id: "reasoning_effort", value: "low" }, { id: "fast", value: "true" }],
  }));
  await new Promise((r) => setTimeout(r, 80));
  inbound.length = 0;
  const api = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${hub!.port}${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
    });
  return { ws, inbound, api };
}

describe("model choice", () => {
  test("new dispatch sends the chosen model and rejects one this Cursor did not report", async () => {
    const { ws, inbound, api } = await start();
    const machines = await (await api("/api/machines")).json() as { models: { id: string }[]; current_model?: string | null; current_model_params?: { id: string; value: string }[] }[];
    expect(machines[0]?.models.map((item) => item.id)).toEqual(["default", "grok-4.7"]);
    expect(machines[0]?.current_model).toBe("grok-4.7");
    expect(machines[0]?.current_model_params).toEqual([{ id: "reasoning_effort", value: "low" }, { id: "fast", value: "true" }]);

    const plain = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "沿用当前" }),
    });
    expect(plain.status).toBe(201);
    expect(inbound.find((m) => m.prompt === "沿用当前").model).toBeUndefined();
    const plainRun = (await plain.json() as { run: { id: string } }).run;
    ws.send(JSON.stringify({ type: "run.ack", runId: plainRun.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: plainRun.id, conversationId: "cid-plain", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: plainRun.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed" }, ts: Date.now(), seq: 1,
    }));
    await new Promise((r) => setTimeout(r, 120));

    const picked = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "换模型", model: "grok-4.7" }),
    });
    expect(picked.status).toBe(201);
    const started = inbound.find((m) => m.prompt === "换模型");
    expect(started.type).toBe("run.start");
    expect(started.model).toBe("grok-4.7");
    expect(started.modelParams).toEqual(grokDefault);
    const pickedRun = (await picked.json() as { run: { id: string } }).run;
    const row = await (await api(`/api/runs/${pickedRun.id}`)).json() as { model: string; model_params: string };
    expect(row.model).toBe("grok-4.7");
    expect(JSON.parse(row.model_params)).toEqual(grokDefault);
    ws.send(JSON.stringify({ type: "run.ack", runId: pickedRun.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: pickedRun.id, conversationId: "cid-picked", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: pickedRun.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed" }, ts: Date.now(), seq: 1,
    }));
    await new Promise((r) => setTimeout(r, 120));

    const bad = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "不行", model: "not-a-model" }),
    });
    const fastOff = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({
        machineId: "m-1", workspaceRoot: "/ws/a", prompt: "关掉 Fast", model: "grok-4.7",
        modelParams: [{ id: "fast", value: "false" }],
      }),
    });
    expect(fastOff.status).toBe(201);
    const fastRun = (await fastOff.json() as { run: { model_params: string } }).run;
    expect(JSON.parse(fastRun.model_params)).toEqual([
      { id: "fast", value: "false" },
      { id: "context", value: "256k" },
      { id: "reasoning_effort", value: "high" },
    ]);
    const badParam = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({
        machineId: "m-1", workspaceRoot: "/ws/a", prompt: "坏参数", model: "grok-4.7",
        modelParams: [{ id: "fast", value: "nope" }],
      }),
    });
    expect(badParam.status).toBe(400);

    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("INVALID");
    ws.close();
  });

  test("followup sends the chosen model and rejects a bad id", async () => {
    const { ws, inbound, api } = await start();
    const created = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "先跑" }),
    });
    const { run } = await created.json() as { run: { id: string } };
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed" }, ts: Date.now(), seq: 1,
    }));
    await new Promise((r) => setTimeout(r, 120));
    inbound.length = 0;
    const junk = await api(`/api/runs/${run.id}/followup`, {
      method: "POST",
      body: JSON.stringify({ prompt: "坏模型", model: "../x" }),
    });
    expect(junk.status).toBe(400);
    const followed = await api(`/api/runs/${run.id}/followup`, {
      method: "POST",
      body: JSON.stringify({ prompt: "接着用这个", model: "grok-4.7" }),
    });
    expect(followed.status).toBe(200);
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      conversationId: "cid-1", prompt: "接着用这个", model: "grok-4.7", modelParams: grokDefault,
    });
    ws.close();
  });

  test("a followup chosen during reload is still sent with that model", async () => {
    const { ws, api } = await start();
    const created = await api("/api/runs", {
      method: "POST",
      body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "先跑" }),
    });
    const { run } = await created.json() as { run: { id: string } };
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed" }, ts: Date.now(), seq: 1,
    }));
    await new Promise((r) => setTimeout(r, 120));
    await new Promise<void>((resolve) => {
      ws.addEventListener("close", () => resolve());
      ws.close();
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(hub!.registry.reloadGap("m-1", "/ws/a")).toBe("waiting");
    const held = await api(`/api/runs/${run.id}/followup`, {
      method: "POST",
      body: JSON.stringify({ prompt: "等窗口回来", model: "default" }),
    });
    expect(held.status).toBe(200);
    const next: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w);
      w.onerror = rej;
    });
    const again: any[] = [];
    next.addEventListener("message", (e) => again.push(JSON.parse(String(e.data))));
    next.send(JSON.stringify({
      type: "register", machineId: "m-1", windowId: "w-2", name: "Mac-A",
      os: "darwin-arm64", openWorkspaces: ["/ws/a"], cdpReady: true, models,
    }));
    await new Promise((r) => setTimeout(r, 150));
    expect(again.find((m) => m.type === "run.followup" && m.prompt === "等窗口回来")?.model).toBe("default");
    next.close();
  });
});
