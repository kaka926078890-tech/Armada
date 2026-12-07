import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import type { ConcurrencyLimits } from "../src/concurrency";
import { createServer, type HubServer } from "../src/index";
import { RELOAD_GRACE_MS } from "../src/registry";
import { SILENT_RUNNING_MS, hasOpenToolUse } from "../src/runs";

let hub: HubServer | null = null;
afterEach(() => { hub?.stop(); hub = null; });

async function startWithExt(opts: {
  extensionVersion?: string;
  openWorkspaces?: string[];
  concurrency?: ConcurrencyLimits;
  os?: string;
  cdpReady?: boolean | "omit";
  commandSubmit?: boolean;
  commandFollowup?: boolean;
  commandAnswerAsk?: boolean;
} = {}) {
  const home = mkdtempSync(join(tmpdir(), "armada-runs-"));
  hub = createServer({ port: 0, home, concurrency: opts.concurrency });
  const ws: WebSocket = await new Promise((res, rej) => {
    const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
    w.onopen = () => res(w); w.onerror = rej;
  });
  const inbound: any[] = [];
  ws.addEventListener("message", (e) => inbound.push(JSON.parse(String(e.data))));
  ws.send(JSON.stringify({
    type: "register", machineId: "m-1", windowId: "w-1", name: "Mac-A",
    os: opts.os ?? "darwin-arm64", openWorkspaces: opts.openWorkspaces ?? ["/ws/a"],
    extensionVersion: opts.extensionVersion,
    ...(opts.cdpReady === "omit" ? {} : { cdpReady: opts.cdpReady ?? true }),
    ...(opts.commandSubmit ? { commandSubmit: true } : {}),
    ...(opts.commandFollowup ? { commandFollowup: true } : {}),
    ...(opts.commandAnswerAsk ? { commandAnswerAsk: true } : {}),
  }));
  await new Promise((r) => setTimeout(r, 100));
  inbound.length = 0; // drop "registered"
  const api = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${hub!.port}${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
    });
  return { ws, inbound, api };
}

async function startTwoWindows(opts: {
  sameWorkspace?: boolean; os?: string; extA?: string; extB?: string;
} = {}) {
  const home = mkdtempSync(join(tmpdir(), "armada-runs-"));
  hub = createServer({ port: 0, home });
  const connect = async (windowId: string, openWorkspaces: string[], extensionVersion: string) => {
    const ws: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    const inbound: any[] = [];
    ws.addEventListener("message", (e) => inbound.push(JSON.parse(String(e.data))));
    ws.send(JSON.stringify({
      type: "register", machineId: "m-1", windowId, name: "Mac-A",
      os: opts.os ?? "darwin-arm64", openWorkspaces, extensionVersion, cdpReady: true,
    }));
    await new Promise((r) => setTimeout(r, 100));
    inbound.length = 0;
    return { ws, inbound };
  };
  const a = await connect("w-1", ["/ws/a"], opts.extA ?? "0.4.0");
  const b = await connect("w-2", opts.sameWorkspace ? ["/ws/a"] : ["/ws/b"], opts.extB ?? "0.4.0");
  const api = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${hub!.port}${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
    });
  return { wsA: a.ws, inboundA: a.inbound, wsB: b.ws, inboundB: b.inbound, api };
}

describe("Run dispatch", () => {
  test("win32 dispatches a second run into the same window once the first is running", async () => {
    const { ws, inbound, api } = await startWithExt({ os: "win32-x64", extensionVersion: "0.4.53" });
    const first = await (await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "one" }) })).json() as { run: { id: string } };
    ws.send(JSON.stringify({ type: "run.bound", runId: first.run.id, conversationId: "cid-1", promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    const second = await (await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "two" }) })).json() as { run: { status: string; window_id: string } };
    expect(second.run.status).toBe("dispatched");
    expect(second.run.window_id).toBe("w-1");
    expect(inbound.filter((m) => m.type === "run.start")).toHaveLength(2);
    ws.close();
  });

  test("POST /api/runs happy path: dispatched → binding → running", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    expect(r.status).toBe(201);
    const { run } = await r.json() as any;
    expect(run.status).toBe("dispatched");
    await new Promise((r2) => setTimeout(r2, 100));
    const start = inbound.find((m) => m.type === "run.start");
    expect(start).toMatchObject({ runId: run.id, workspaceRoot: "/ws/a", prompt: "hello" });

    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 100));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("binding");

    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: false }));
    await new Promise((r2) => setTimeout(r2, 100));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.conversation_id).toBe("cid-1");
    ws.close();
  });

  test("POST /api/runs malformed json is 400 INVALID", async () => {
    const { api, ws } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: "{not-json" });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "INVALID" });
    ws.close();
  });

  test("rejects offline machine (400 MACHINE_OFFLINE)", async () => {
    const { api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "ghost", workspaceRoot: "/ws/a", prompt: "x" }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toBe("MACHINE_OFFLINE");
  });

  test("rejects workspace not open (400 WORKSPACE_NOT_OPEN)", async () => {
    const { api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/nope", prompt: "x" }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toBe("WORKSPACE_NOT_OPEN");
  });

  test("rejects cdpReady false (400 CDP_NOT_READY) and does not send run.start", async () => {
    const { inbound, api } = await startWithExt({ cdpReady: false });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toBe("CDP_NOT_READY");
    expect(inbound.some((m) => m.type === "run.start")).toBe(false);
  });

  test("text dispatch without cdp is accepted when the extension can commandSubmit", async () => {
    const { inbound, api } = await startWithExt({ cdpReady: false, commandSubmit: true });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    expect(r.status).toBe(201);
    expect(inbound.some((m) => m.type === "run.start" && m.prompt === "hello")).toBe(true);
  });

  test("image dispatch without cdp is accepted when the extension can commandSubmit", async () => {
    const { inbound, api } = await startWithExt({ cdpReady: false, commandSubmit: true });
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const fd = new FormData();
    fd.append("file", new File([png], "a.png", { type: "image/png" }));
    const up = await fetch(`http://127.0.0.1:${hub!.port}/api/blobs`, {
      method: "POST",
      headers: { authorization: `Bearer ${hub!.token}` },
      body: fd,
    });
    const { blob } = await up.json() as { blob: { id: string } };
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({
      machineId: "m-1", workspaceRoot: "/ws/a", prompt: "see", attachmentIds: [blob.id],
    }) });
    expect(r.status).toBe(201);
    expect(inbound.some((m) => m.type === "run.start" && m.prompt === "see")).toBe(true);
  });

  test("followup without cdp is accepted when the window can commandFollowup", async () => {
    const { ws, inbound, api } = await startWithExt({
      cdpReady: false, commandSubmit: true, commandFollowup: true,
    });
    const created = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await created.json() as { run: { id: string } };
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((x) => setTimeout(x, 80));
    inbound.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    await new Promise((x) => setTimeout(x, 40));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      conversationId: "cid-1", prompt: "继续",
    });
    ws.close();
  });

  test("followup without cdp stays CDP_NOT_READY when the window cannot commandFollowup", async () => {
    const { ws, inbound, api } = await startWithExt({ cdpReady: false, commandSubmit: true });
    const created = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await created.json() as { run: { id: string } };
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((x) => setTimeout(x, 80));
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(400);
    expect(((await f.json()) as any).error).toBe("CDP_NOT_READY");
    expect(inbound.some((m) => m.type === "run.followup")).toBe(false);
    ws.close();
  });

  test("rejects missing cdpReady as CDP_NOT_READY", async () => {
    const { api } = await startWithExt({ cdpReady: "omit" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error).toBe("CDP_NOT_READY");
  });

  test("maps rejected CDP_UNREACHABLE ack to end_reason CDP_NOT_READY", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "CDP_UNREACHABLE" }));
    await new Promise((r2) => setTimeout(r2, 80));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("error");
    expect(after.end_reason).toBe("CDP_NOT_READY");
    ws.close();
  });

  test("second run queues while inject slot occupied, then createNews in the same window after bind", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    expect(r1.status).toBe(201);
    const { run: a } = await r1.json() as any;
    expect(a.status).toBe("dispatched");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    expect(r2.status).toBe(201);
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("queued");
    expect(body2.queuePosition).toBe(1);
    expect(inbound.filter((m) => m.type === "run.openWindow")).toEqual([]);
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-a", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("running");
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("dispatched");
    expect(inbound.filter((m) => m.type === "run.openWindow")).toEqual([]);
    expect(inbound.filter((m) => m.type === "run.start" && m.prompt === "b")).toHaveLength(1);
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).window_id).toBe("w-1");
    ws.close();
  });

  test("idle same-folder peer gets the second start; do not open Untitled", async () => {
    const { wsA, inboundA, wsB, inboundB, api } = await startTwoWindows({
      sameWorkspace: true, extA: "0.4.38", extB: "0.4.40",
    });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    wsA.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    wsA.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-a", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 150));
    inboundA.length = 0;
    inboundB.length = 0;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("dispatched");
    await new Promise((r) => setTimeout(r, 80));
    expect(inboundA.filter((m) => m.type === "run.openWindow")).toEqual([]);
    expect(inboundB.filter((m) => m.type === "run.openWindow")).toEqual([]);
    expect(inboundA.filter((m) => m.type === "run.start" && m.prompt === "b")).toEqual([]);
    expect(inboundB.find((m) => m.type === "run.start" && m.prompt === "b")).toBeTruthy();
    wsA.close();
    wsB.close();
  });

  test("identical prompt on same workspace → 409 PROMPT_COLLISION even after running", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "same" }) });
    const { run } = await r1.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "c1", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 100));
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: " same  " }) });
    expect(r2.status).toBe(409);
    expect(((await r2.json()) as any).error).toBe("PROMPT_COLLISION");
    ws.close();
  });

  test("two windows: second queues then starts after first bind, both can run", async () => {
    const { wsA, inboundA, wsB, inboundB, api } = await startTwoWindows();
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    expect(r1.status).toBe(201);
    const { run: runA } = await r1.json() as any;
    expect(runA.status).toBe("dispatched");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/b", prompt: "b" }) });
    expect(r2.status).toBe(201);
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("queued");
    wsA.send(JSON.stringify({ type: "run.ack", runId: runA.id, status: "accepted" }));
    wsA.send(JSON.stringify({ type: "run.bound", runId: runA.id, conversationId: "cid-a", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("dispatched");
    wsB.send(JSON.stringify({ type: "run.ack", runId: body2.run.id, status: "accepted" }));
    wsB.send(JSON.stringify({ type: "run.bound", runId: body2.run.id, conversationId: "cid-b", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${runA.id}`)).json()) as any).status).toBe("running");
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("running");
    expect(inboundA.filter((m) => m.type === "run.start").map((m) => m.prompt)).toEqual(["a"]);
    expect(inboundB.filter((m) => m.type === "run.start").map((m) => m.prompt)).toEqual(["b"]);
    wsA.close();
    wsB.close();
  });

  test("GET run reports window_connected so a second window can skip adopt", async () => {
    const { api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    expect(run.window_id).toBe("w-1");
    expect(run.window_connected).toBe(true);
  });

  test("third run on same workspace hits 429 RUN_LIMIT when M=2", async () => {
    const { api } = await startWithExt({
      extensionVersion: "0.4.0",
      concurrency: { maxPerMachine: 8, maxPerWorkspace: 2, multiRunPerWindow: true },
    });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    expect(r1.status).toBe(201);
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    expect(r2.status).toBe(201);
    const r3 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "c" }) });
    expect(r3.status).toBe(429);
    expect(((await r3.json()) as any).error).toBe("RUN_LIMIT");
    const rejected = hub!.db.query("SELECT payload FROM audit WHERE action='run.reject' ORDER BY id DESC LIMIT 1").get() as { payload: string };
    expect(JSON.parse(rejected.payload)).toMatchObject({
      via: "create", error: "RUN_LIMIT", machineId: "m-1", workspaceRoot: "/ws/a", attachmentCount: 0,
    });
  });

  test("old extension 0.3.8 same window stays queued and does not get second run.start", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.3.8" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-a", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 100));
    inbound.length = 0;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    expect(r2.status).toBe(201);
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("queued");
    await new Promise((r) => setTimeout(r, 100));
    expect(inbound.filter((m) => m.type === "run.start")).toEqual([]);
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("queued");
    ws.close();
  });

  test("late ack after DISPATCH_TIMEOUT does not revive when inject slot is taken", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("queued");
    hub!.db.query("UPDATE runs SET created_at=?1 WHERE id=?2").run(Date.now() - 35_000, a.id);
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("error");
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("dispatched");
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("error");
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("dispatched");
    const denied = hub!.db.query("SELECT action FROM audit WHERE action='inject_slot_revive_denied' AND target=?1").all(a.id) as any[];
    expect(denied.length).toBeGreaterThanOrEqual(1);
    ws.close();
  });

  test("closed-workspace queued is failed then next starts", async () => {
    const { ws, inbound, api } = await startWithExt({
      extensionVersion: "0.4.0",
      openWorkspaces: ["/ws/a", "/ws/gone"],
    });
    const rHold = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hold" }) });
    const { run: hold } = await rHold.json() as any;
    expect(hold.status).toBe("dispatched");
    const rGone = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/gone", prompt: "gone" }) });
    const gone = (await rGone.json() as any).run;
    expect(gone.status).toBe("queued");
    const rA = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const next = (await rA.json() as any).run;
    expect(next.status).toBe("queued");
    ws.send(JSON.stringify({ type: "heartbeat", openWorkspaces: ["/ws/a"] }));
    await new Promise((r) => setTimeout(r, 100));
    inbound.length = 0;
    ws.send(JSON.stringify({ type: "run.ack", runId: hold.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: hold.id, conversationId: "cid-hold", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${gone.id}`)).json()) as any).status).toBe("error");
    expect(((await (await api(`/api/runs/${gone.id}`)).json()) as any).end_reason).toBe("WORKSPACE_NOT_OPEN");
    expect(((await (await api(`/api/runs/${next.id}`)).json()) as any).status).toBe("dispatched");
    expect(inbound.filter((m) => m.type === "run.start").map((m) => m.prompt)).toEqual(["a"]);
    ws.close();
  });

  test("followup during window reload is held, then injected on the new session", async () => {
    const { wsA, inboundA, wsB, api } = await startTwoWindows();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    wsA.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    wsA.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    wsA.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 150));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");
    inboundA.length = 0;
    await new Promise<void>((resolve) => {
      wsA.addEventListener("close", () => resolve());
      wsA.close();
    });
    await new Promise((r2) => setTimeout(r2, 50));
    expect(hub!.registry.reloadGap("m-1", "/ws/a")).toBe("waiting");
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "会不会影响卡执行口子" }) });
    expect(f.status).toBe(200);
    const held = await f.json() as any;
    expect(held.run.status).toBe("completed");
    expect(held.run.outbound?.[0]).toMatchObject({ prompt: "会不会影响卡执行口子", state: "held" });
    hub!.runs.promoteNextQueued("m-1");
    const still = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(still.status).toBe("completed");
    expect(still.outbound?.[0]?.state).toBe("held");
    const wsC: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    const inboundC: any[] = [];
    wsC.addEventListener("message", (e) => inboundC.push(JSON.parse(String(e.data))));
    wsC.send(JSON.stringify({
      type: "register", machineId: "m-1", windowId: "w-3", name: "Mac-A",
      os: "darwin-arm64", openWorkspaces: ["/ws/a"], extensionVersion: "0.4.67", cdpReady: true,
    }));
    await new Promise((r2) => setTimeout(r2, 150));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("dispatched");
    expect(inboundC.find((m) => m.type === "run.followup")).toMatchObject({
      runId: run.id, conversationId: "cid-1", prompt: "会不会影响卡执行口子",
    });
    wsB.close();
    wsC.close();
  });

  test("reload grace expiry fails the held followup", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 150));
    await new Promise<void>((resolve) => {
      ws.addEventListener("close", () => resolve());
      ws.close();
    });
    await new Promise((r2) => setTimeout(r2, 50));
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(f.status).toBe(200);
    hub!.runs.sweepTimeouts(Date.now() + RELOAD_GRACE_MS + 1000);
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("completed");
    expect(after.outbound ?? []).toEqual([]);
    const events = (await (await api(`/api/runs/${run.id}/events`)).json()) as any[];
    const rejected = events.find((e) => e.hook_event_name === "followupRejected");
    expect(JSON.parse(rejected.payload).reason).toBe("WORKSPACE_NOT_OPEN");
    expect(JSON.parse(rejected.payload).text).toContain("工作区窗口不在");
  });

  test("queued other-root is not WORKSPACE_NOT_OPEN when a sibling window registers first after hub restart", async () => {
    const home = mkdtempSync(join(tmpdir(), "armada-runs-"));
    hub = createServer({ port: 0, home });
    const token = hub.token;
    const port = hub.port;
    const connect = async (windowId: string, openWorkspaces: string[]) => {
      const ws: WebSocket = await new Promise((res, rej) => {
        const w = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
        w.onopen = () => res(w); w.onerror = rej;
      });
      ws.send(JSON.stringify({
        type: "register", machineId: "m-1", windowId, name: "Mac-A",
        os: "darwin-arm64", openWorkspaces, extensionVersion: "0.4.39", cdpReady: true,
      }));
      await new Promise((r) => setTimeout(r, 80));
      return ws;
    };
    const wsA = await connect("w-a", ["/ws/a"]);
    const api = (path: string, init?: RequestInit) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        ...init,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(init?.headers ?? {}) },
      });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hold" }) });
    const { run: hold } = await r1.json() as any;
    expect(hold.status).toBe("dispatched");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "queued" }) });
    const queued = (await r2.json() as any).run;
    expect(queued.status).toBe("queued");
    wsA.close();
    hub.stop();
    hub = createServer({ port: 0, home });
    const token2 = hub.token;
    const port2 = hub.port;
    const wsB: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${port2}/ws?token=${token2}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    wsB.send(JSON.stringify({
      type: "register", machineId: "m-1", windowId: "w-b", name: "Mac-A",
      os: "darwin-arm64", openWorkspaces: ["/ws/b"], extensionVersion: "0.4.39", cdpReady: true,
    }));
    await new Promise((r) => setTimeout(r, 150));
    const after = await (await fetch(`http://127.0.0.1:${port2}/api/runs/${queued.id}`, {
      headers: { authorization: `Bearer ${token2}` },
    })).json() as any;
    expect(after.status).toBe("queued");
    expect(after.end_reason).toBeNull();
    wsB.close();
  });

  test("rejected ack → error with reason", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "NOT_AUTHORIZED" }));
    await new Promise((r2) => setTimeout(r2, 100));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("error");
    expect(after.end_reason).toBe("NOT_AUTHORIZED");
    ws.close();
  });

  test("image attachment stays dispatched past 30s and times out after 120s of silence", async () => {
    const { api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "看图" }) });
    const { run } = await r.json() as any;
    hub!.db.query("UPDATE runs SET attachments=?1, created_at=?2, started_at=NULL WHERE id=?3")
      .run(JSON.stringify(["sha-big"]), Date.now() - 35_000, run.id);
    hub!.runs.sweepTimeouts();
    const mid = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(mid.status).toBe("dispatched");
    expect(mid.end_reason).toBeNull();
    hub!.db.query("UPDATE runs SET started_at=?1 WHERE id=?2").run(Date.now() - 125_000, run.id);
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("error");
    expect(after.end_reason).toBe("DISPATCH_TIMEOUT");
  });

  test("dispatch timeout → error/DISPATCH_TIMEOUT", async () => {
    const { api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    hub!.db.query("UPDATE runs SET created_at=?1 WHERE id=?2").run(Date.now() - 35_000, run.id);
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("error");
    expect(after.end_reason).toBe("DISPATCH_TIMEOUT");
  });

  test("run.progress keeps dispatched past 30s so in-flight paste is not DISPATCH_TIMEOUT", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    hub!.db.query("UPDATE runs SET created_at=?1 WHERE id=?2").run(Date.now() - 35_000, run.id);
    ws.send(JSON.stringify({ type: "run.progress", runId: run.id, phase: "paste" }));
    await new Promise((r2) => setTimeout(r2, 100));
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("dispatched");
    expect(after.end_reason).toBeNull();
    ws.close();
  });

  test("DISPATCH_TIMEOUT still fires 30s after last run.progress", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.progress", runId: run.id, phase: "paste" }));
    await new Promise((r2) => setTimeout(r2, 100));
    hub!.db.query("UPDATE runs SET started_at=?1 WHERE id=?2").run(Date.now() - 35_000, run.id);
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("error");
    expect(after.end_reason).toBe("DISPATCH_TIMEOUT");
    ws.close();
  });

  test("run.progress after DISPATCH_TIMEOUT revives dispatched when inject slot is free", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    hub!.db.query("UPDATE runs SET created_at=?1 WHERE id=?2").run(Date.now() - 35_000, run.id);
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).end_reason).toBe("DISPATCH_TIMEOUT");
    ws.send(JSON.stringify({ type: "run.progress", runId: run.id, phase: "paste" }));
    await new Promise((r2) => setTimeout(r2, 100));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("dispatched");
    expect(after.end_reason).toBeNull();
    ws.close();
  });

  test("run.progress after DISPATCH_TIMEOUT does not revive when inject slot is taken", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("queued");
    hub!.db.query("UPDATE runs SET created_at=?1 WHERE id=?2").run(Date.now() - 35_000, a.id);
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("dispatched");
    ws.send(JSON.stringify({ type: "run.progress", runId: a.id, phase: "paste" }));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("error");
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("dispatched");
    ws.close();
  });

  test("迟到的 accepted ack 从 DISPATCH_TIMEOUT 收回为 binding", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    hub!.db.query("UPDATE runs SET created_at=?1 WHERE id=?2").run(Date.now() - 35_000, run.id);
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).end_reason).toBe("DISPATCH_TIMEOUT");
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 100));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("binding");
    expect(after.end_reason).toBeNull();
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("binding");
    ws.close();
  });

  test("darwin binding past 60s → BIND_TIMEOUT", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 100));
    hub!.db.query("UPDATE runs SET started_at=?1 WHERE id=?2").run(Date.now() - 61_000, run.id);
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("unknown");
    expect(after.end_reason).toBe("BIND_TIMEOUT");
    ws.close();
  });

  test("win32 binding still binding at 61s so a slow jsonl is not 异常", async () => {
    const { ws, api } = await startWithExt({ os: "win32-x64" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 100));
    hub!.db.query("UPDATE runs SET started_at=?1 WHERE id=?2").run(Date.now() - 61_000, run.id);
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("binding");
    expect(after.end_reason).toBeNull();
    ws.close();
  });

  test("win32 binding past 180s → BIND_TIMEOUT", async () => {
    const { ws, api } = await startWithExt({ os: "win32-x64" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 100));
    hub!.db.query("UPDATE runs SET started_at=?1 WHERE id=?2").run(Date.now() - 181_000, run.id);
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("unknown");
    expect(after.end_reason).toBe("BIND_TIMEOUT");
    ws.close();
  });

  test("machine offline → running run becomes unknown", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: false }));
    await new Promise((r2) => setTimeout(r2, 100));
    hub!.runs.onMachineOffline("m-1");
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("unknown");
    ws.close();
  });

  test("audit rows written for create + transitions", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 100));
    const rows = hub!.db.query("SELECT action FROM audit WHERE target=?1 ORDER BY id").all(run.id) as any[];
    expect(rows.map((x) => x.action)).toEqual(["run.create", "run.dispatched", "run.binding"]);
    ws.close();
  });

  test("followup of an old run must not BIND_TIMEOUT on original created_at", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 150));
    hub!.db.query("UPDATE runs SET created_at=?1 WHERE id=?2").run(Date.now() - 120_000, run.id);
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 100));
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("binding");
    ws.close();
  });

  test("cancel running marks cancelled immediately and still sends run.cancel", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 100));
    inbound.length = 0;
    const cr = await api(`/api/runs/${run.id}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 100));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("cancelled");
    expect(inbound.find((m) => m.type === "run.cancel")).toMatchObject({ runId: run.id, conversationId: "cid-1" });
    expect(inbound.find((m) => m.type === "run.answerAsk")).toBeUndefined();
    ws.close();
  });

  test("pending ask does not queue a new start in the same window", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.31" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "ask-hold" }) });
    const { run: a } = await r1.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-ask", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: a.id, conversationId: "cid-ask", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-ask",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((r) => setTimeout(r, 120));
    inbound.length = 0;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "next" }) });
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("dispatched");
    expect(body2.run.window_id).toBe(a.window_id);
    await new Promise((r) => setTimeout(r, 80));
    expect(inbound.filter((m) => m.type === "run.start" && m.prompt === "next")).toHaveLength(1);
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).pending_ask.request_id).toBe("ask-1");
    ws.close();
  });

  test("v4: running sibling without pending ask createNews in Desk, does not open Untitled", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.42" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "测试：10s后回复我，v1" }) });
    const { run: a } = await r1.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-live", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 80));
    inbound.length = 0;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "测试：10s后回复我, v4" }) });
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("dispatched");
    expect(body2.run.window_id).toBe("w-1");
    await new Promise((r) => setTimeout(r, 80));
    expect(inbound.find((m) => m.type === "run.openWindow")).toBeUndefined();
    expect(inbound.find((m) => m.type === "run.start" && m.prompt === "测试：10s后回复我, v4")).toBeTruthy();
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("running");
    ws.close();
  });

  test("cancel with pending ask sends skip then run.cancel", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.31" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    inbound.length = 0;
    const cr = await api(`/api/runs/${run.id}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 80));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("cancelled");
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).pending_ask).toBeNull();
    const types = inbound.map((m) => m.type);
    expect(types.indexOf("run.answerAsk")).toBeGreaterThanOrEqual(0);
    expect(types.indexOf("run.cancel")).toBeGreaterThan(types.indexOf("run.answerAsk"));
    expect(inbound.find((m) => m.type === "run.answerAsk")).toMatchObject({
      runId: run.id, request_id: "ask-1", action: "skip", conversationId: "cid-1",
    });
    ws.close();
  });

  test("cancel with plan pending ask sends run.cancel without skip", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.31" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-plan-1",
        kind: "plan",
        filename: "Markdown date line",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "Created Plan: Markdown date line", options: [{ id: "build", label: "Build", text: "Build" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    inbound.length = 0;
    const cr = await api(`/api/runs/${run.id}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 80));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("cancelled");
    expect(inbound.find((m) => m.type === "run.cancel")).toMatchObject({ runId: run.id, conversationId: "cid-1" });
    expect(inbound.find((m) => m.type === "run.answerAsk")).toBeUndefined();
    ws.close();
  });

  test("cancel dispatched before ack sends run.cancel so the inject can stop", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    expect(run.status).toBe("dispatched");
    inbound.length = 0;
    const cr = await api(`/api/runs/${run.id}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 80));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("cancelled");
    const cancel = inbound.find((m) => m.type === "run.cancel");
    expect(cancel).toMatchObject({ runId: run.id });
    expect(cancel.conversationId).toBeUndefined();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    const after = await (await api(`/api/runs/${run.id}`)).json() as any;
    expect(after.status).toBe("cancelled");
    expect(after.end_reason).toBe("cancelled");
    ws.close();
  });

  test("cancel binding without conversation_id still marks cancelled", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    inbound.length = 0;
    const cr = await api(`/api/runs/${run.id}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 80));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("cancelled");
    expect(inbound.filter((m) => m.type === "run.cancel")).toEqual([]);
    ws.close();
  });

  test("cancel queued does not send run.cancel and promotes next", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    expect(a.status).toBe("dispatched");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("queued");
    inbound.length = 0;
    const cancel = await api(`/api/runs/${body2.run.id}/cancel`, { method: "POST" });
    expect(cancel.status).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("cancelled");
    expect(inbound.filter((m) => m.type === "run.cancel")).toEqual([]);
    expect(inbound.filter((m) => m.type === "run.start")).toEqual([]);
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("dispatched");
    ws.close();
  });

  test("cancel after Cursor reload sends run.cancel to the live window, not the stale window_id", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 100));
    ws.close();
    await new Promise((r2) => setTimeout(r2, 50));

    const ws2: WebSocket = await new Promise((res, rej) => {
      const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
      w.onopen = () => res(w); w.onerror = rej;
    });
    const inbound2: any[] = [];
    ws2.addEventListener("message", (e) => inbound2.push(JSON.parse(String(e.data))));
    ws2.send(JSON.stringify({
      type: "register", machineId: "m-1", windowId: "w-2", name: "Mac-A",
      os: "darwin-arm64", openWorkspaces: ["/ws/a"], extensionVersion: "0.4.0", cdpReady: true,
    }));
    await new Promise((r2) => setTimeout(r2, 100));
    inbound2.length = 0;

    const cr = await api(`/api/runs/${run.id}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 100));
    expect(inbound2.find((m) => m.type === "run.cancel")).toMatchObject({ runId: run.id, conversationId: "cid-1" });
    ws2.close();
  });

  test("followup on a completed card while another run is generating in the same workspace", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-a", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: a.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r) => setTimeout(r, 150));
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const { run: b } = await r2.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: b.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: b.id, conversationId: "cid-b", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${b.id}`)).json()) as any).status).toBe("running");
    inbound.length = 0;
    const f = await api(`/api/runs/${a.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "帮我看看现在Armada是否还有代码没有提交" }) });
    expect(f.status).toBe(200);
    const { run: again } = await f.json() as any;
    expect(again.id).toBe(a.id);
    expect(again.status).toBe("dispatched");
    expect(((await (await api(`/api/runs/${b.id}`)).json()) as any).status).toBe("running");
    await new Promise((r) => setTimeout(r, 100));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      runId: a.id, conversationId: "cid-a", workspaceRoot: "/ws/a",
      prompt: "帮我看看现在Armada是否还有代码没有提交",
    });
    ws.close();
  });

  test("followup while another run is injecting waits, then injects the same card", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-a", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: a.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("completed");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const { run: b } = await r2.json() as any;
    expect(b.status).toBe("dispatched");
    inbound.length = 0;
    const f = await api(`/api/runs/${a.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(f.status).toBe(200);
    const held = await f.json() as any;
    expect(held.run.status).toBe("completed");
    expect(held.run.outbound?.[0]).toMatchObject({ prompt: "续", state: "held" });
    expect(inbound.find((m) => m.type === "run.followup")).toBeUndefined();
    ws.send(JSON.stringify({ type: "run.ack", runId: b.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: b.id, conversationId: "cid-b", transcriptPath: null, promptMatch: true }));
    await new Promise((r) => setTimeout(r, 150));
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("dispatched");
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      runId: a.id, conversationId: "cid-a", prompt: "续",
    });
    expect(inbound.find((m) => m.type === "run.followup").live).toBeUndefined();
    ws.close();
  });

  test("followup on running card stays running and records outbound", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 100));
    inbound.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(f.status).toBe(201);
    const againBody = await f.json() as any;
    const { run: again } = againBody;
    expect(againBody.outcome).toBe("queued");
    expect(again.status).toBe("running");
    expect(again.outbound?.[0]).toMatchObject({ prompt: "续", state: "injecting" });
    await new Promise((r2) => setTimeout(r2, 80));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      runId: run.id, prompt: "续", live: true,
    });
    expect(inbound.find((m) => m.type === "run.followup").generation_id).toBeUndefined();
    ws.close();
  });

  test("followup after complete while slot free still reopens same card", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 150));
    inbound.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    const againBody = await f.json() as any;
    const { run: again } = againBody;
    expect(againBody.outcome).toBe("injected");
    expect(again.id).toBe(run.id);
    expect(again.status).toBe("dispatched");
    expect(again.ended_at).toBeNull();
    expect(again.alert_prompt).toBe("继续");
    await new Promise((r2) => setTimeout(r2, 100));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      runId: run.id, conversationId: "cid-1", workspaceRoot: "/ws/a", prompt: "继续",
    });
    const events = (await (await api(`/api/runs/${run.id}/events`)).json()) as any[];
    expect(events.some((e) => e.hook_event_name === "beforeSubmitPrompt" && JSON.parse(e.payload).prompt === "继续")).toBe(false);
    expect(again.prompt).toBe("a");
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    const committed = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(committed.prompt).toBe("继续");
    const after = (await (await api(`/api/runs/${run.id}/events`)).json()) as any[];
    expect(after.some((e) => e.hook_event_name === "beforeSubmitPrompt" && JSON.parse(e.payload).prompt === "继续")).toBe(true);
    ws.close();
  });

  test("followup bound without a new turn is restored after 30s of silence", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 150));
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    const live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.status).toBe("running");
    hub!.runs.sweepTimeouts(Date.now() + 31_000);
    const restored = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(restored.status).toBe("error");
    expect(restored.end_reason).toBe("FOLLOWUP_NOT_STARTED");
    expect(restored.prompt).toBe("a");
    expect(restored.alert_prompt).toBe("继续");
    ws.close();
  });

  test("followup that already submitted is not restored by the silence sweep", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 150));
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 40));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "继续" }, ts: Date.now(), seq: 2,
    }));
    await new Promise((r2) => setTimeout(r2, 80));
    hub!.runs.sweepTimeouts(Date.now() + 31_000);
    const still = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(still.status).toBe("running");
    ws.close();
  });

  test("followup reopens the same run (same card) and sends run.followup", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 150));
    inbound.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    const { run: again } = await f.json() as any;
    expect(again.id).toBe(run.id);
    expect(again.status).toBe("dispatched");
    expect(again.prompt).toBe("a");
    expect(again.ended_at).toBeNull();
    expect(again.parent_run_id).toBeNull();
    await new Promise((r2) => setTimeout(r2, 100));
    expect(inbound.find((m) => m.type === "run.start")).toBeUndefined();
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      runId: run.id, conversationId: "cid-1", workspaceRoot: "/ws/a", prompt: "继续",
    });
    const listed = (await (await api("/api/runs")).json()) as any[];
    expect(listed.filter((x) => x.conversation_id === "cid-1")).toHaveLength(1);
    ws.close();
  });

  test("PATCH /api/runs/:id sets display title without changing inject prompt", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "第一句" }) });
    const { run } = await r.json() as any;
    const patched = await api(`/api/runs/${run.id}`, { method: "PATCH", body: JSON.stringify({ title: "看板标题" }) });
    expect(patched.status).toBe(200);
    const { run: renamed } = await patched.json() as any;
    expect(renamed.title).toBe("看板标题");
    expect(renamed.prompt).toBe("第一句");
    expect(renamed.status).toBe("dispatched");
    const listed = (await (await api("/api/runs")).json()) as any[];
    const row = listed.find((x) => x.id === run.id);
    expect(row.title).toBe("看板标题");
    expect(row.prompt).toBe("第一句");
    ws.close();
  });

  test("followup updates prompt but keeps operator title", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "第一句" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-title", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((r2) => setTimeout(r2, 80));
    await api(`/api/runs/${run.id}`, { method: "PATCH", body: JSON.stringify({ title: "固定名" }) });
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "继续" }) });
    expect(f.status).toBe(200);
    const { run: again } = await f.json() as any;
    expect(again.prompt).toBe("第一句");
    expect(again.title).toBe("固定名");
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((r2) => setTimeout(r2, 80));
    const committed = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(committed.prompt).toBe("继续");
    expect(committed.title).toBe("固定名");
    ws.close();
  });

  test("rename title is not blocked by occupying prompt collision", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const a = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    expect(a.status).toBe(201);
    const b = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "其它" }) });
    expect(b.status).toBe(201);
    const { run: other } = await b.json() as any;
    const patched = await api(`/api/runs/${other.id}`, { method: "PATCH", body: JSON.stringify({ title: "hello" }) });
    expect(patched.status).toBe(200);
    const { run: renamed } = await patched.json() as any;
    expect(renamed.title).toBe("hello");
    expect(renamed.prompt).toBe("其它");
    ws.close();
  });

  test("win32 dispatch arms a hub generation_id so synthesized stop can complete", async () => {
    const { ws, inbound, api } = await startWithExt({ os: "win32-x64" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    await new Promise((r2) => setTimeout(r2, 100));
    const start = inbound.find((m) => m.type === "run.start");
    expect(typeof start.generation_id).toBe("string");
    expect(start.generation_id.length).toBeGreaterThan(8);
    const live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.live_generation_id).toBe(start.generation_id);

    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: start.generation_id },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 80));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");

    inbound.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "下一轮" }) });
    expect(f.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 80));
    const follow = inbound.find((m) => m.type === "run.followup");
    expect(typeof follow.generation_id).toBe("string");
    expect(follow.generation_id).not.toBe(start.generation_id);
    ws.close();
  });

  test("failed followup marks the card error and keeps the failed sentence visible", async () => {
    const { ws, inbound, api } = await startWithExt({ os: "win32-x64" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    await new Promise((r2) => setTimeout(r2, 80));
    const start = inbound.find((m) => m.type === "run.start");
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((r2) => setTimeout(r2, 60));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: start.generation_id },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 60));
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "下一轮" }) });
    expect(f.status).toBe(200);
    const before = hub!.db.query(
      "SELECT COUNT(*) AS n FROM audit WHERE target=?1 AND action='run.completed'",
    ).get(run.id) as { n: number };
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "CDP_CALL_TIMEOUT" }));
    await new Promise((r2) => setTimeout(r2, 60));
    const live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.status).toBe("error");
    expect(live.end_reason).toBe("CDP_CALL_TIMEOUT");
    expect(live.prompt).toBe("hello");
    expect(live.alert_prompt).toBe("下一轮");
    expect(live.conversation_id).toBe("cid-1");
    const events = (await (await api(`/api/runs/${run.id}/events`)).json()) as any[];
    expect(events.some((e) => e.hook_event_name === "beforeSubmitPrompt" && JSON.parse(e.payload).prompt === "下一轮")).toBe(false);
    const rejected = events.find((e) => e.hook_event_name === "followupRejected");
    expect(JSON.parse(rejected.payload).text).toContain("续聊没有发出去");
    expect(JSON.parse(rejected.payload).reason).toBe("CDP_CALL_TIMEOUT");
    expect(JSON.parse(rejected.payload).prompt).toBe("下一轮");
    const after = hub!.db.query(
      "SELECT COUNT(*) AS n FROM audit WHERE target=?1 AND action='run.completed'",
    ).get(run.id) as { n: number };
    expect(after.n).toBe(before.n);
    ws.close();
  });

  test("darwin run.start has no hub-issued generation_id", async () => {
    const { inbound, api } = await startWithExt();
    await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    await new Promise((r2) => setTimeout(r2, 80));
    const start = inbound.find((m) => m.type === "run.start");
    expect(start.generation_id).toBeUndefined();
  });

  test("followup on operator-closed parent → 400 CLOSED", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "boom" }));
    await new Promise((r2) => setTimeout(r2, 100));
    expect((await api(`/api/runs/${run.id}/close`, { method: "POST" })).status).toBe(200);
    // closed runs may still have conversation_id from a prior bind; force one so we hit CLOSED not NO_CONVERSATION
    hub!.db.query("UPDATE runs SET conversation_id=?1 WHERE id=?2").run("cid-closed", run.id);
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(f.status).toBe(400);
    expect(((await f.json()) as any).error).toBe("CLOSED");
    ws.close();
  });

  test("close: error → cancelled via setStatus + SSE broadcast + audit", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "boom" }));
    await new Promise((r2) => setTimeout(r2, 100));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("error");

    const ac = new AbortController();
    const stream = await fetch(`http://127.0.0.1:${hub!.port}/api/runs/${run.id}/stream?token=${hub!.token}`, { signal: ac.signal });
    const reader = stream.body!.getReader();
    await reader.read(); // drain :ok

    const closeRes = await api(`/api/runs/${run.id}/close`, { method: "POST" });
    expect(closeRes.status).toBe(200);

    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("cancelled");
    expect(after.end_reason).toBe("OPERATOR_CLOSED");

    let sawStatus = false;
    const deadline = Date.now() + 500;
    while (Date.now() < deadline && !sawStatus) {
      const result = await Promise.race([
        reader.read().then((x) => ({ kind: "data" as const, ...x })),
        new Promise<{ kind: "timeout" }>((res) => setTimeout(() => res({ kind: "timeout" }), 50)),
      ]);
      if (result.kind === "timeout") continue;
      if (result.done) break;
      const chunk = new TextDecoder().decode(result.value);
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const msg = JSON.parse(line.slice(6));
        if (msg.type === "run.status" && msg.runId === run.id && msg.status === "cancelled") sawStatus = true;
      }
    }
    expect(sawStatus).toBe(true);

    const audit = hub!.db.query("SELECT action FROM audit WHERE target=?1 AND action='run.cancelled'").all(run.id) as any[];
    expect(audit.length).toBeGreaterThanOrEqual(1);
    ac.abort();
    ws.close();
  });

  test("close: running → 409 INVALID_STATE", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: false }));
    await new Promise((r2) => setTimeout(r2, 100));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");

    const closeRes = await api(`/api/runs/${run.id}/close`, { method: "POST" });
    expect(closeRes.status).toBe(409);
    expect(((await closeRes.json()) as any).error).toBe("INVALID_STATE");
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");
    ws.close();
  });

  test("BIND_AMBIGUOUS note marks injecting run unknown and promotes queued", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const body2 = await r2.json() as any;
    expect(body2.run.status).toBe("queued");
    ws.send(JSON.stringify({ type: "run.note", runId: a.id, level: "error", message: "BIND_AMBIGUOUS" }));
    await new Promise((r) => setTimeout(r, 150));
    const afterA = (await (await api(`/api/runs/${a.id}`)).json()) as any;
    expect(afterA.status).toBe("unknown");
    expect(afterA.end_reason).toBe("BIND_AMBIGUOUS");
    expect(((await (await api(`/api/runs/${body2.run.id}`)).json()) as any).status).toBe("dispatched");
    ws.close();
  });
});

describe("running followup outbound", () => {
  async function bindRunning(opts: { os?: string; mode?: string } = {}) {
    const ctx = await startWithExt({ extensionVersion: "0.4.0", os: opts.os });
    const r = await ctx.api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ctx.ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ctx.ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    if (opts.mode) {
      ctx.ws.send(JSON.stringify({
        type: "heartbeat", openWorkspaces: ["/ws/a"], queueMessageDefaultBehavior: opts.mode,
      }));
      await new Promise((x) => setTimeout(x, 40));
    }
    return { ...ctx, run };
  }

  test("A2 followup on occupying non-running card with cid is CONVERSATION_BUSY", async () => {
    const { ws, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    ws.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((x) => setTimeout(x, 80));
    const first = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续1" }) });
    expect(first.status).toBe(200);
    expect(((await first.json()) as any).run.status).toBe("dispatched");
    const second = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续2" }) });
    expect(second.status).toBe(409);
    expect(((await second.json()) as any).error).toBe("CONVERSATION_BUSY");
    ws.close();
  });

  test("running followup waits for the inject slot, then sends without a hub generation", async () => {
    const { wsA, inboundA, wsB, api } = await startTwoWindows();
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run } = await r1.json() as any;
    wsA.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    wsA.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    const dispatched = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/b", prompt: "b" }) });
    const { run: b } = await dispatched.json() as any;
    expect(b.status).toBe("dispatched");
    inboundA.length = 0;
    const busy = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(busy.status).toBe(201);
    const held = await busy.json() as any;
    expect(held.run.status).toBe("running");
    expect(held.run.outbound?.[0]).toMatchObject({ prompt: "续", state: "held" });
    expect(inboundA.find((m) => m.type === "run.followup")).toBeUndefined();
    wsB.send(JSON.stringify({ type: "run.ack", runId: b.id, status: "accepted" }));
    wsB.send(JSON.stringify({ type: "run.bound", runId: b.id, conversationId: "cid-b", transcriptPath: null, promptMatch: true }));
    await new Promise((x) => setTimeout(x, 120));
    const follow = inboundA.find((m) => m.type === "run.followup" && m.runId === run.id);
    expect(follow).toMatchObject({ prompt: "续", live: true });
    expect(follow.generation_id).toBeUndefined();
    const events = (await (await api(`/api/runs/${run.id}/events`)).json()) as any[];
    expect(events.some((e) => e.hook_event_name === "beforeSubmitPrompt" && JSON.parse(e.payload).prompt === "续")).toBe(false);
    const live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.status).toBe("running");
    expect(live.outbound.find((o: any) => o.prompt === "续").state).toBe("injecting");
    wsA.close();
    wsB.close();
  });

  test("held followup does not block stop; after the slot frees it reopens the same card", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0", os: "win32-x64" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const { run: b } = await r2.json() as any;
    expect(b.status).toBe("queued");
    const g1 = inbound.find((m) => m.type === "run.start" && m.runId === a.id)?.generation_id as string;
    expect(typeof g1).toBe("string");
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-a", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 150));
    expect(((await (await api(`/api/runs/${b.id}`)).json()) as any).status).toBe("dispatched");
    inbound.length = 0;
    const held = await api(`/api/runs/${a.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(held.status).toBe(201);
    expect(((await held.json()) as any).run.outbound?.[0].state).toBe("held");
    ws.send(JSON.stringify({
      type: "run.event", runId: a.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-a", generation_id: g1 },
      ts: Date.now(), seq: 4,
    }));
    await new Promise((x) => setTimeout(x, 80));
    const stopped = (await (await api(`/api/runs/${a.id}`)).json()) as any;
    expect(stopped.status).toBe("completed");
    expect(stopped.outbound.find((o: any) => o.prompt === "续").state).toBe("held");
    expect(inbound.find((m) => m.type === "run.followup")).toBeUndefined();
    ws.send(JSON.stringify({ type: "run.ack", runId: b.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: b.id, conversationId: "cid-b", transcriptPath: null, promptMatch: true }));
    await new Promise((x) => setTimeout(x, 150));
    const follow = inbound.find((m) => m.type === "run.followup" && m.runId === a.id);
    expect(follow).toMatchObject({ conversationId: "cid-a", prompt: "续" });
    expect(follow.live).toBeUndefined();
    expect(typeof follow.generation_id).toBe("string");
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("dispatched");
    ws.close();
  });

  test("held followup injects before a run queued behind it", async () => {
    const { ws, inbound, api } = await startWithExt({ extensionVersion: "0.4.0" });
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-a", transcriptPath: null, promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    const first = await api(`/api/runs/${a.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "一" }) });
    expect(first.status).toBe(201);
    const second = await api(`/api/runs/${a.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "二" }) });
    expect(second.status).toBe(201);
    expect(((await second.json()) as any).run.outbound.find((o: any) => o.prompt === "二").state).toBe("held");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    const { run: b } = await r2.json() as any;
    expect(b.status).toBe("queued");
    inbound.length = 0;
    ws.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 120));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({ runId: a.id, prompt: "二", live: true });
    expect(inbound.find((m) => m.type === "run.start" && m.prompt === "b")).toBeUndefined();
    expect(((await (await api(`/api/runs/${b.id}`)).json()) as any).status).toBe("queued");
    ws.close();
  });

  test("A6 onRunAck running injecting does not set binding or error", async () => {
    const { ws, api, run } = await bindRunning({ mode: "steer" });
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 60));
    let live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.status).toBe("running");
    expect(live.outbound[0].state).toBe("steered");
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "第二条" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "NON_EMPTY_INPUT" }));
    await new Promise((x) => setTimeout(x, 60));
    live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.status).toBe("running");
    expect(live.outbound.find((o: any) => o.prompt === "第二条")).toBeUndefined();
    const events = (await (await api(`/api/runs/${run.id}/events`)).json()) as any[];
    const rejected = events.find((e) => e.hook_event_name === "followupRejected");
    expect(JSON.parse(rejected.payload).prompt).toBe("第二条");
    expect(JSON.parse(rejected.payload).reason).toBe("NON_EMPTY_INPUT");
    ws.close();
  });

  test("A7 injecting does not block matching completed", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    await new Promise((x) => setTimeout(x, 40));
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    expect(typeof g1).toBe("string");
    inbound.length = 0;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    const injecting = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(injecting.outbound[0].state).toBe("injecting");
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 20,
    }));
    await new Promise((x) => setTimeout(x, 60));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("A4 queued matching completed ignores QUEUE_DRAIN and writes deferred_stop", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    inbound.length = 0;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 60));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).outbound[0].state).toBe("queued");
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 60));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");
    const snap = hub!.db.query("SELECT deferred_stop FROM runs WHERE id=?1").get(run.id) as { deferred_stop: string };
    expect(JSON.parse(snap.deferred_stop).live_generation_id).toBe(g1);
    const audit = hub!.db.query("SELECT action FROM audit WHERE target=?1 AND action='QUEUE_DRAIN'").all(run.id) as any[];
    expect(audit.length).toBeGreaterThanOrEqual(1);
    ws.close();
  });

  test("A8 unconsumed steer holds the previous completed until the user line lands", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "steer" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "直发句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 50));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).outbound[0].state).toBe("steered");
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 50));
    const held = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(held.status).toBe("running");
    expect(held.outbound[0].state).toBe("steered");
    const created = (hub!.db.query("SELECT created_at FROM run_outbound WHERE run_id=?1").get(run.id) as { created_at: number }).created_at;
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "transcript", seq: 31, ts: created + 10,
      payload: { role: "user", conversation_id: "cid-1", message: { content: [{ type: "text", text: "<user_query>\n直发句\n</user_query>" }] } },
    }));
    await new Promise((x) => setTimeout(x, 50));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.outbound).toEqual([]);
    const deferred = hub!.db.query("SELECT deferred_stop FROM runs WHERE id=?1").get(run.id) as { deferred_stop: string | null };
    expect(deferred.deferred_stop).toBeNull();
    ws.close();
  });

  test("transcript user during injecting is claimed (not waiting for ack)", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    inbound.length = 0;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    const created = (hub!.db.query("SELECT created_at FROM run_outbound WHERE run_id=?1").get(run.id) as { created_at: number }).created_at;
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "transcript", seq: 31, ts: created + 10,
      payload: { role: "user", conversation_id: "cid-1", message: { content: [{ type: "text", text: "<user_query>\n排队句\n</user_query>" }] } },
    }));
    await new Promise((x) => setTimeout(x, 60));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.outbound).toEqual([]);
    expect(typeof inbound.find((m) => m.type === "run.generation")?.generation_id).toBe("string");
    expect(inbound.find((m) => m.type === "run.generation").generation_id).not.toBe(g1);
    ws.close();
  });

  test("Win claim does not attach hub gen when sendTo cannot reach the window", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 50));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 50));
    ws.close();
    await new Promise((x) => setTimeout(x, 40));
    const created = (hub!.db.query("SELECT created_at FROM run_outbound WHERE run_id=?1").get(run.id) as { created_at: number }).created_at;
    hub!.runs.claimOutbound(run.id, "排队句", created + 10);
    const row = hub!.db.query("SELECT live_generation_id, deferred_stop FROM runs WHERE id=?1").get(run.id) as {
      live_generation_id: string | null; deferred_stop: string | null;
    };
    expect(row.live_generation_id).toBe(g1);
    expect(row.deferred_stop).toBeTruthy();
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).outbound[0].state).toBe("queued");
  });

  test("A9/A11 Win jsonl user claim issues run.generation then G2 stop completes (hub contract)", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    inbound.length = 0;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 50));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 50));
    const created = (hub!.db.query("SELECT created_at FROM run_outbound WHERE run_id=?1").get(run.id) as { created_at: number }).created_at;
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "transcript", seq: 30, ts: created - 5_000,
      payload: { role: "user", conversation_id: "cid-1", message: { content: [{ type: "text", text: "<timestamp>Thursday, Sep 17, 2026, 4:20 PM (UTC+8)</timestamp>\n<user_query>\n排队句\n</user_query>" }] } },
    }));
    await new Promise((x) => setTimeout(x, 50));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).outbound[0].state).toBe("queued");
    inbound.length = 0;
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "transcript", seq: 31, ts: created + 10,
      payload: { role: "user", conversation_id: "cid-1", message: { content: [{ type: "text", text: "<timestamp>Thursday, Sep 17, 2026, 4:29 PM (UTC+8)</timestamp>\n<user_query>\n排队句\n</user_query>" }] } },
    }));
    await new Promise((x) => setTimeout(x, 80));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.outbound).toEqual([]);
    const genMsg = inbound.find((m) => m.type === "run.generation");
    expect(typeof genMsg?.generation_id).toBe("string");
    expect(genMsg.generation_id).not.toBe(g1);
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: genMsg.generation_id },
      ts: Date.now(), seq: 32,
    }));
    await new Promise((x) => setTimeout(x, 60));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("A8 drain timeout fails an unclaimed steer and replays completed", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "steer" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "直发句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 50));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 50));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");
    hub!.runs.sweepTimeouts(Date.now() + 121_000);
    await new Promise((x) => setTimeout(x, 40));
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("completed");
    expect(after.outbound).toEqual([]);
    ws.close();
  });

  test("A9 drain timeout from deferred_stop fails queued and replays completed", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 50));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 50));
    hub!.runs.sweepTimeouts(Date.now() + 121_000);
    await new Promise((x) => setTimeout(x, 40));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("A10 Win new gen voids deferred_stop so G1 cannot complete the new turn", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 50));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 50));
    const created = (hub!.db.query("SELECT created_at FROM run_outbound WHERE run_id=?1").get(run.id) as { created_at: number }).created_at;
    inbound.length = 0;
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "transcript", seq: 31, ts: created + 10,
      payload: { role: "user", conversation_id: "cid-1", message: { content: [{ type: "text", text: "<user_query>\n排队句\n</user_query>" }] } },
    }));
    await new Promise((x) => setTimeout(x, 60));
    expect((hub!.db.query("SELECT deferred_stop FROM runs WHERE id=?1").get(run.id) as { deferred_stop: string | null }).deferred_stop).toBeNull();
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 33,
    }));
    await new Promise((x) => setTimeout(x, 50));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");
    ws.close();
  });

  test("A12 abort applies and fails outbound", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64", mode: "queue" });
    const g1 = inbound.find((m) => m.type === "run.start")?.generation_id as string;
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "排队句" }) });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 50));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "aborted", conversation_id: "cid-1", generation_id: g1 },
      ts: Date.now(), seq: 21,
    }));
    await new Promise((x) => setTimeout(x, 50));
    const live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.status).toBe("aborted");
    expect(live.outbound).toEqual([]);
    ws.close();
  });

  test("A13 OUTBOUND_LIMIT 429; A14 collision still", async () => {
    const { ws, api, run } = await bindRunning({ mode: "steer" });
    for (let i = 0; i < 8; i++) {
      const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: `续${i}` }) });
      expect(f.status).toBe(201);
      ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
      await new Promise((x) => setTimeout(x, 30));
    }
    const over = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "第九条" }) });
    expect(over.status).toBe(429);
    expect(((await over.json()) as any).error).toBe("OUTBOUND_LIMIT");
    const other = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    expect(other.status).toBe(409);
    expect(((await other.json()) as any).error).toBe("PROMPT_COLLISION");
    ws.close();
  });

  test("A15 injecting outbound occupies slot so next run queues; A16 offline fails outbound", async () => {
    const { ws, api, run } = await bindRunning();
    await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "b" }) });
    expect(((await r2.json()) as any).run.status).toBe("queued");
    hub!.registry.markOffline("m-1");
    hub!.runs.onMachineOffline("m-1");
    const live = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(live.status).toBe("unknown");
    expect(live.outbound).toEqual([]);
    ws.close();
  });

  test("running followup sends image attachments and claims the image turn", async () => {
    const { ws, inbound, api, run } = await bindRunning({ mode: "steer" });
    const missing = await api(`/api/runs/${run.id}/followup`, {
      method: "POST", body: JSON.stringify({ prompt: "续", attachmentIds: ["nope"] }),
    });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as any).error).toBe("ATTACHMENT_NOT_FOUND");
    const empty = await api(`/api/runs/${run.id}/followup`, {
      method: "POST", body: JSON.stringify({ prompt: "  ", attachmentIds: [] }),
    });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as any).error).toBe("EMPTY_PROMPT");

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const fd = new FormData();
    fd.append("file", new File([png], "a.png", { type: "image/png" }));
    const up = await fetch(`http://127.0.0.1:${hub!.port}/api/blobs`, {
      method: "POST",
      headers: { authorization: `Bearer ${hub!.token}` },
      body: fd,
    });
    const { blob } = await up.json() as any;
    inbound.length = 0;
    const img = await api(`/api/runs/${run.id}/followup`, {
      method: "POST", body: JSON.stringify({ prompt: "看图", attachmentIds: [blob.id] }),
    });
    expect(img.status).toBe(201);
    const sent = await img.json() as any;
    expect(sent.run.status).toBe("running");
    expect(sent.run.outbound[0]).toMatchObject({ prompt: "看图", state: "injecting", attachment_ids: [blob.id] });
    await new Promise((x) => setTimeout(x, 40));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      live: true,
      prompt: "看图",
      attachments: [expect.objectContaining({ id: blob.id, mime: "image/png" })],
    });
    expect(inbound.find((m) => m.type === "run.followup")?.generation_id).toBeUndefined();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 40));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: {
        prompt: "[Image]\n<image_files>a.png</image_files>\n看图",
        conversation_id: "cid-1",
      },
      ts: Date.now(), seq: 50,
    }));
    await new Promise((x) => setTimeout(x, 60));
    const after = await (await api(`/api/runs/${run.id}`)).json() as any;
    expect(after.status).toBe("running");
    expect(after.outbound).toEqual([]);
    expect(after.image_donors).toEqual([{ prompt: "看图", attachment_ids: [blob.id] }]);

    inbound.length = 0;
    const only = await api(`/api/runs/${run.id}/followup`, {
      method: "POST", body: JSON.stringify({ prompt: "", attachmentIds: [blob.id] }),
    });
    expect(only.status).toBe(201);
    await new Promise((x) => setTimeout(x, 40));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      live: true,
      prompt: "",
      attachments: [expect.objectContaining({ id: blob.id })],
    });
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    await new Promise((x) => setTimeout(x, 40));
    const created = (hub!.db.query(
      "SELECT created_at FROM run_outbound WHERE run_id=?1 AND state='steered'",
    ).get(run.id) as { created_at: number }).created_at;
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "[Image]\n<image_files>a.png</image_files>", conversation_id: "cid-1" },
      ts: created + 10, seq: 51,
    }));
    await new Promise((x) => setTimeout(x, 60));
    const done = await (await api(`/api/runs/${run.id}`)).json() as any;
    expect(done.outbound).toEqual([]);
    expect(done.image_donors).toEqual([
      { prompt: "看图", attachment_ids: [blob.id] },
      { prompt: "", attachment_ids: [blob.id] },
    ]);
    ws.close();
  });

  test("A5 terminal win32 followup still issues hub gen; running does not", async () => {
    const { ws, inbound, api, run } = await bindRunning({ os: "win32-x64" });
    const startGen = inbound.find((m) => m.type === "run.start")?.generation_id;
    inbound.length = 0;
    const liveF = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续" }) });
    expect(liveF.status).toBe(201);
    await new Promise((x) => setTimeout(x, 40));
    expect(inbound.find((m) => m.type === "run.followup")?.generation_id).toBeUndefined();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "NON_EMPTY_INPUT" }));
    await new Promise((x) => setTimeout(x, 40));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: startGen },
      ts: Date.now(), seq: 40,
    }));
    await new Promise((x) => setTimeout(x, 60));
    inbound.length = 0;
    const term = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "终态续" }) });
    expect(term.status).toBe(200);
    await new Promise((x) => setTimeout(x, 40));
    expect(typeof inbound.find((m) => m.type === "run.followup")?.generation_id).toBe("string");
    ws.close();
  });
});

describe("run retry", () => {
  test("image DISPATCH_TIMEOUT retry waits once and does not send another run.start", async () => {
    const { inbound, api } = await startWithExt({ os: "win32-x64" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "看大图" }) });
    const { run } = await r.json() as any;
    const live = run.live_generation_id as string;
    expect(live).toBeTruthy();
    inbound.length = 0;
    hub!.db.query("UPDATE runs SET status='error', end_reason='DISPATCH_TIMEOUT', attachments=?1, conversation_id=NULL WHERE id=?2")
      .run(JSON.stringify(["sha-big"]), run.id);
    const retry = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(retry.status).toBe(200);
    const body = await retry.json() as any;
    expect(body.run.status).toBe("dispatched");
    expect(body.run.end_reason).toBeNull();
    expect(body.run.live_generation_id).toBe(live);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.start")).toBeUndefined();
    hub!.db.query("UPDATE runs SET status='error', end_reason='DISPATCH_TIMEOUT' WHERE id=?1").run(run.id);
    inbound.length = 0;
    const again = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(again.status).toBe(200);
    const second = await again.json() as any;
    expect(second.run.status).toBe("dispatched");
    expect(second.run.live_generation_id).not.toBe(live);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.start")).toMatchObject({ runId: run.id, prompt: "看大图" });
  });

  test("rejected inject retries same card with run.start", async () => {
    const { inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "修好它" }) });
    const { run } = await r.json() as any;
    inbound.length = 0;
    hub!.db.query("UPDATE runs SET status='error', end_reason='REJECTED', conversation_id=NULL WHERE id=?1").run(run.id);
    const retry = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(retry.status).toBe(200);
    const body = await retry.json() as any;
    expect(body.run.id).toBe(run.id);
    expect(body.run.status).toBe("dispatched");
    expect(body.run.end_reason).toBeNull();
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.start")).toMatchObject({
      runId: run.id, prompt: "修好它",
    });
  });

  test("retry after a rejected followup resends that sentence, not the previous prompt", async () => {
    const { ws, inbound, api } = await startWithExt({ os: "win32-x64" });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "第一句" }) });
    const { run } = await r.json() as any;
    await new Promise((x) => setTimeout(x, 80));
    const start = inbound.find((m) => m.type === "run.start");
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 60));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: start.generation_id },
      ts: Date.now(), seq: 1,
    }));
    await new Promise((x) => setTimeout(x, 60));
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "刚被拒的这一句" }) });
    expect(f.status).toBe(200);
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "rejected", reason: "NON_EMPTY_INPUT" }));
    await new Promise((x) => setTimeout(x, 60));
    const failed = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(failed.status).toBe("error");
    expect(failed.prompt).toBe("第一句");
    expect(failed.alert_prompt).toBe("刚被拒的这一句");
    inbound.length = 0;
    const retry = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(retry.status).toBe(200);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      runId: run.id, conversationId: "cid-1", prompt: "刚被拒的这一句",
    });
    expect(inbound.find((m) => m.type === "run.followup" && m.prompt === "第一句")).toBeUndefined();
    ws.close();
  });

  test("aborted with cid retries via run.followup", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "第一句" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    hub!.db.query("UPDATE runs SET status='aborted', end_reason='aborted' WHERE id=?1").run(run.id);
    inbound.length = 0;
    const retry = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as any).run.status).toBe("dispatched");
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.followup")).toMatchObject({
      runId: run.id, conversationId: "cid-1", prompt: "第一句",
    });
    ws.close();
  });

  test("completed and cancelled cannot retry", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "x" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: null, promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    hub!.db.query("UPDATE runs SET status='completed', end_reason='completed' WHERE id=?1").run(run.id);
    const done = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(done.status).toBe(409);
    expect(((await done.json()) as any).error).toBe("INVALID_STATE");
    hub!.db.query("UPDATE runs SET status='cancelled', end_reason='OPERATOR_CLOSED' WHERE id=?1").run(run.id);
    const closed = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(closed.status).toBe(409);
    expect(((await closed.json()) as any).error).toBe("INVALID_STATE");
    ws.close();
  });
});

describe("answerAsk kind on wire", () => {
  test("plan pending_ask includes kind=plan on run.answerAsk", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-plan-1",
        kind: "plan",
        filename: "Markdown date line",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "Created Plan: Markdown date line", options: [{ id: "build", label: "Build", text: "Build" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inbound.length = 0;
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-plan-1", action: "continue", answers: [{ question_id: "q0", option_ids: ["build"] }] }),
    });
    expect(ans.status).toBe(202);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.answerAsk")).toMatchObject({
      type: "run.answerAsk",
      runId: run.id,
      request_id: "ask-plan-1",
      action: "continue",
      kind: "plan",
    });
    ws.close();
  });

  test("regular pending_ask does not put kind on run.answerAsk", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inbound.length = 0;
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "continue", answers: [{ question_id: "q0", option_ids: ["a"] }] }),
    });
    expect(ans.status).toBe(202);
    await new Promise((x) => setTimeout(x, 80));
    const msg = inbound.find((m) => m.type === "run.answerAsk");
    expect(msg).toMatchObject({ type: "run.answerAsk", request_id: "ask-1", action: "continue" });
    expect(msg.kind).toBeUndefined();
    ws.close();
  });

  test("freeform posts text and empty answers; plan and empty text are rejected", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }, { id: "d", label: "D", text: "Other...", freeform: true }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inbound.length = 0;
    const empty = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "freeform", text: "  " }),
    });
    expect(empty.status).toBe(409);
    expect(((await empty.json()) as any).error).toBe("ASK_TEXT_EMPTY");
    const tooLong = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "freeform", text: "x".repeat(4001) }),
    });
    expect(tooLong.status).toBe(409);
    expect(((await tooLong.json()) as any).error).toBe("ASK_TEXT_TOO_LONG");
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "freeform", text: "走平台合同", answers: [{ question_id: "q0", option_ids: ["a"] }] }),
    });
    expect(ans.status).toBe(202);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.answerAsk")).toMatchObject({
      type: "run.answerAsk",
      request_id: "ask-1",
      action: "freeform",
      text: "走平台合同",
      answers: [],
      freeformLetter: "d",
    });
    ws.close();
  });

  test("ask continue without cdp is sent when the window can commandFollowup", async () => {
    const { ws, inbound, api } = await startWithExt({
      cdpReady: false, commandSubmit: true, commandFollowup: true,
    });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1", conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "db",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inbound.length = 0;
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "continue", answers: [{ question_id: "q0", option_ids: ["a"] }] }),
    });
    expect(ans.status).toBe(202);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.answerAsk")).toMatchObject({
      action: "continue", answers: [{ question_id: "q0", option_ids: ["a"] }],
    });
    ws.close();
  });

  test("ask continue without cdp is sent when the window can commandAnswerAsk", async () => {
    const { ws, inbound, api } = await startWithExt({
      cdpReady: false, commandSubmit: true, commandAnswerAsk: true,
    });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1", conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "db",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inbound.length = 0;
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "continue", answers: [{ question_id: "q0", option_ids: ["a"] }] }),
    });
    expect(ans.status).toBe(202);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.answerAsk")).toMatchObject({
      action: "continue", answers: [{ question_id: "q0", option_ids: ["a"] }],
    });
    ws.close();
  });

  test("ask without cdp stays CDP_NOT_READY when the window cannot commandFollowup", async () => {
    const { ws, api } = await startWithExt({ cdpReady: false, commandSubmit: true });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1", conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "db",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "skip" }),
    });
    expect(ans.status).toBe(400);
    expect(((await ans.json()) as any).error).toBe("CDP_NOT_READY");
    ws.close();
  });

  test("plan ask without cdp stays CDP_NOT_READY even when the window can commandFollowup", async () => {
    const { ws, inbound, api } = await startWithExt({
      cdpReady: false, commandSubmit: true, commandFollowup: true,
    });
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-plan-1", kind: "plan", filename: "plan", conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "Created Plan", options: [{ id: "build", label: "Build", text: "Build" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inbound.length = 0;
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-plan-1", action: "continue", answers: [{ question_id: "q0", option_ids: ["build"] }] }),
    });
    expect(ans.status).toBe(400);
    expect(((await ans.json()) as any).error).toBe("CDP_NOT_READY");
    expect(inbound.find((m) => m.type === "run.answerAsk")).toBeUndefined();
    ws.close();
  });

  test("multi continue accepts Other text on one question", async () => {
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-1",
        questions: [
          { id: "q0", prompt: "第一题", options: [{ id: "a", label: "A", text: "甲" }, { id: "d", label: "D", text: "Other...", freeform: true }] },
          { id: "q1", prompt: "第二题", options: [{ id: "a", label: "A", text: "乙" }, { id: "d", label: "D", text: "Other...", freeform: true }] },
        ],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inbound.length = 0;
    const missing = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({
        request_id: "ask-1",
        action: "continue",
        answers: [
          { question_id: "q0", option_ids: ["a"] },
          { question_id: "q1", option_ids: ["d"] },
        ],
      }),
    });
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as any).error).toBe("ASK_TEXT_EMPTY");
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({
        request_id: "ask-1",
        action: "continue",
        answers: [
          { question_id: "q0", option_ids: ["a"] },
          { question_id: "q1", option_ids: ["d"], text: "自己写" },
        ],
      }),
    });
    expect(ans.status).toBe(202);
    await new Promise((x) => setTimeout(x, 80));
    expect(inbound.find((m) => m.type === "run.answerAsk")).toMatchObject({
      action: "continue",
      answers: [
        { question_id: "q0", option_ids: ["a"] },
        { question_id: "q1", option_ids: ["d"], text: "自己写" },
      ],
    });
    ws.close();
  });

  test("plan ask rejects freeform", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-plan-1",
        kind: "plan",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "Created Plan: x", options: [{ id: "build", label: "Build", text: "Build" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    const planFree = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-plan-1", action: "freeform", text: "不要 Build" }),
    });
    expect(planFree.status).toBe(409);
    expect(((await planFree.json()) as any).error).toBe("ASK_INVALID_OPTION");
    ws.close();
  });
});

describe("resolveInjectWindow", () => {
  async function bindThenRetarget(api: (path: string, init?: RequestInit) => Promise<Response>, wsA: WebSocket) {
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    wsA.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    wsA.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    hub!.db.query("UPDATE runs SET window_id=?1 WHERE id=?2").run("w-2", run.id);
    return run;
  }

  test("followup sends to bound window_id, not the first workspace window", async () => {
    const { wsA, inboundA, wsB, inboundB, api } = await startTwoWindows({ sameWorkspace: true });
    const run = await bindThenRetarget(api, wsA);
    wsA.send(JSON.stringify({ type: "run.event", runId: run.id, source: "hook", hookEventName: "stop", payload: { status: "completed" }, ts: Date.now(), seq: 1 }));
    await new Promise((x) => setTimeout(x, 80));
    inboundA.length = 0;
    inboundB.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "续聊" }) });
    expect(f.status).toBe(200);
    await new Promise((x) => setTimeout(x, 80));
    expect(inboundA.find((m) => m.type === "run.followup")).toBeUndefined();
    expect(inboundB.find((m) => m.type === "run.followup")).toMatchObject({ runId: run.id, prompt: "续聊" });
    wsA.close();
    wsB.close();
  });

  test("followupWhileRunning sends to bound window_id, not the first workspace window", async () => {
    const { wsA, inboundA, wsB, inboundB, api } = await startTwoWindows({ sameWorkspace: true });
    const run = await bindThenRetarget(api, wsA);
    inboundA.length = 0;
    inboundB.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "边跑边续" }) });
    expect(f.status).toBe(201);
    await new Promise((x) => setTimeout(x, 80));
    expect(inboundA.find((m) => m.type === "run.followup")).toBeUndefined();
    expect(inboundB.find((m) => m.type === "run.followup")).toMatchObject({ runId: run.id, prompt: "边跑边续", live: true });
    wsA.close();
    wsB.close();
  });

  test("answerAsk sends to bound window_id, not the first workspace window", async () => {
    const { wsA, inboundA, wsB, inboundB, api } = await startTwoWindows({ sameWorkspace: true });
    const run = await bindThenRetarget(api, wsA);
    wsA.send(JSON.stringify({
      type: "run.event", runId: run.id, conversationId: "cid-1", source: "cdp", hookEventName: "askQuestion", seq: 1, ts: Date.now(),
      payload: {
        request_id: "ask-1",
        conversation_id: "cid-1",
        questions: [{ id: "q0", prompt: "选一个", options: [{ id: "a", label: "A", text: "甲" }] }],
        detected_at: 1, detect_via: "cdp",
      },
    }));
    await new Promise((x) => setTimeout(x, 120));
    inboundA.length = 0;
    inboundB.length = 0;
    const ans = await api(`/api/runs/${run.id}/answer-ask`, {
      method: "POST",
      body: JSON.stringify({ request_id: "ask-1", action: "continue", answers: [{ question_id: "q0", option_ids: ["a"] }] }),
    });
    expect(ans.status).toBe(202);
    await new Promise((x) => setTimeout(x, 80));
    expect(inboundA.find((m) => m.type === "run.answerAsk")).toBeUndefined();
    expect(inboundB.find((m) => m.type === "run.answerAsk")).toMatchObject({ runId: run.id, request_id: "ask-1" });
    wsA.close();
    wsB.close();
  });

  test("cancel sends to bound window_id, not the first workspace window", async () => {
    const { wsA, inboundA, wsB, inboundB, api } = await startTwoWindows({ sameWorkspace: true });
    const run = await bindThenRetarget(api, wsA);
    inboundA.length = 0;
    inboundB.length = 0;
    const cr = await api(`/api/runs/${run.id}/cancel`, { method: "POST" });
    expect(cr.status).toBe(200);
    await new Promise((x) => setTimeout(x, 80));
    expect(inboundA.find((m) => m.type === "run.cancel")).toBeUndefined();
    expect(inboundB.find((m) => m.type === "run.cancel")).toMatchObject({ runId: run.id, conversationId: "cid-1" });
    wsA.close();
    wsB.close();
  });
});

describe("onRunBound cid unique", () => {
  test("binding a second live run to an occupied cid is BIND_AMBIGUOUS, not unique-index throw", async () => {
    const { wsA, wsB, api } = await startTwoWindows();
    const r1 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "a" }) });
    const { run: a } = await r1.json() as any;
    wsA.send(JSON.stringify({ type: "run.ack", runId: a.id, status: "accepted" }));
    wsA.send(JSON.stringify({ type: "run.bound", runId: a.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 150));
    expect(((await (await api(`/api/runs/${a.id}`)).json()) as any).status).toBe("running");
    const r2 = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/b", prompt: "b" }) });
    const { run: b } = await r2.json() as any;
    expect(b.status).toBe("dispatched");
    wsB.send(JSON.stringify({ type: "run.ack", runId: b.id, status: "accepted" }));
    wsB.send(JSON.stringify({ type: "run.bound", runId: b.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 150));
    const afterA = (await (await api(`/api/runs/${a.id}`)).json()) as any;
    const afterB = (await (await api(`/api/runs/${b.id}`)).json()) as any;
    expect(afterA.status).toBe("running");
    expect(afterA.conversation_id).toBe("cid-1");
    expect(afterB.status).toBe("unknown");
    expect(afterB.end_reason).toBe("BIND_AMBIGUOUS");
    wsA.close();
    wsB.close();
  });
});

describe("replayCursorSessionEndStops", () => {
  test("same sessionEnd seq is not replayed on a later sweep (no ignore-audit flood)", async () => {
    const G = "46e45631-22f2-4d0e-aec7-4d9db35db614";
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hi" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { conversation_id: "cid-1", generation_id: G, prompt: "hi" }, ts: Date.now(), seq: 1,
    }));
    await new Promise((x) => setTimeout(x, 80));
    hub!.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1, 2, 'm-1', 90001, 'hook', 'sessionEnd', ?2, ?3, 0)`,
    ).run(run.id, JSON.stringify({
      conversation_id: "cid-1",
      generation_id: "other-gen",
      reason: "user_close",
      duration_ms: 0,
      is_background_agent: false,
      final_status: "aborted",
      session_id: "cid-1",
      hook_event_name: "sessionEnd",
    }), Date.now());
    hub!.runs.sweepTimeouts();
    const count = () => (hub!.db.query(
      "SELECT COUNT(*) AS n FROM audit WHERE target=?1 AND action='STOP_GEN_MISMATCH'",
    ).get(run.id) as { n: number }).n;
    expect(count()).toBe(1);
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");
    hub!.runs.sweepTimeouts();
    expect(count()).toBe(1);
    ws.close();
  });

  test("a newer sessionEnd seq is still replayed", async () => {
    const G = "46e45631-22f2-4d0e-aec7-4d9db35db614";
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hi" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", transcriptPath: "/tmp/t.jsonl", promptMatch: true }));
    await new Promise((x) => setTimeout(x, 80));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { conversation_id: "cid-1", generation_id: G, prompt: "hi" }, ts: Date.now(), seq: 1,
    }));
    await new Promise((x) => setTimeout(x, 80));
    hub!.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1, 2, 'm-1', 90001, 'hook', 'sessionEnd', ?2, ?3, 0)`,
    ).run(run.id, JSON.stringify({
      conversation_id: "cid-1",
      generation_id: "other-gen",
      reason: "user_close",
      final_status: "aborted",
      session_id: "cid-1",
      hook_event_name: "sessionEnd",
    }), Date.now());
    hub!.runs.sweepTimeouts();
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");
    hub!.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1, 3, 'm-1', 90002, 'hook', 'sessionEnd', ?2, ?3, 0)`,
    ).run(run.id, JSON.stringify({
      conversation_id: "cid-1",
      generation_id: G,
      reason: "user_close",
      final_status: "aborted",
      session_id: "cid-1",
      hook_event_name: "sessionEnd",
    }), Date.now());
    hub!.runs.sweepTimeouts();
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("completed");
    ws.close();
  });
});

describe("silent running sweep", () => {
  test("a started run with only beforeSubmitPrompt becomes unknown after several quiet minutes", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "看图" }) });
    const { run } = await r.json() as any;
    const t0 = Date.now();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "看图", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0, seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    hub!.runs.sweepTimeouts(t0 + SILENT_RUNNING_MS - 1_000);
    const still = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(still.status).toBe("running");
    expect(still.live_generation_id).toBeTruthy();
    hub!.runs.sweepTimeouts(t0 + SILENT_RUNNING_MS + 1_000);
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("unknown");
    expect(after.end_reason).toBe("NO_ACTIVITY");
    expect(after.live_generation_id).toBeFalsy();
    expect(after.ended_at).toBeTruthy();
    ws.close();
  });

  test("a thought inside the quiet window keeps the card running", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "想" }) });
    const { run } = await r.json() as any;
    const t0 = Date.now();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "想", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0, seq: 1,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "afterAgentThought",
      payload: { text: "还在看", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0 + SILENT_RUNNING_MS - 30_000, seq: 2,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    hub!.runs.sweepTimeouts(t0 + SILENT_RUNNING_MS + 1_000);
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    ws.close();
  });

  test("a pending ask is not reclaimed as silence", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "问" }) });
    const { run } = await r.json() as any;
    const t0 = Date.now();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "问", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0, seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    hub!.db.query("UPDATE runs SET pending_ask=?1 WHERE id=?2").run(JSON.stringify({
      request_id: "ask-1", questions: [],
    }), run.id);
    hub!.runs.sweepTimeouts(t0 + SILENT_RUNNING_MS + 5_000);
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    ws.close();
  });

  test("an unfinished preToolUse is still activity and is not marked NO_ACTIVITY", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "查" }) });
    const { run } = await r.json() as any;
    const t0 = Date.now();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "查", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0, seq: 1,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "preToolUse",
      payload: { tool_name: "Shell", bubble_id: "tool-1", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0 + 1_000, seq: 2,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    hub!.runs.sweepTimeouts(t0 + SILENT_RUNNING_MS + 5_000);
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("running");
    expect(after.end_reason).toBeFalsy();
    ws.close();
  });

  test("a finished user bubble submitted again does not reopen, and a new bubble does", async () => {
    const bubbleId = "ad6ccff5-223e-472a-93d5-b6f47808a74b";
    const requestId = "18ce78b1-5679-461a-ae4c-0196e666f54f";
    const swapped = "b9501122-a2f3-469d-9b62-540ab979e9fb";
    const cid = "d82ea396-9577-478f-8c1f-666008aa5c18";
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "对话，问题在回答下面去了" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: cid, promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "db", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "对话，问题在回答下面去了", conversation_id: cid, bubble_id: bubbleId, generation_id: requestId },
      ts: Date.now(), seq: 1,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "db", hookEventName: "stop",
      payload: { status: "completed", conversation_id: cid, generation_id: requestId },
      ts: Date.now(), seq: 2,
    }));
    await new Promise((r2) => setTimeout(r2, 150));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "db", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "对话，问题在回答下面去了", conversation_id: cid, bubble_id: bubbleId, generation_id: swapped },
      ts: Date.now(), seq: 3,
    }));
    await new Promise((r2) => setTimeout(r2, 150));
    const replayed = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(replayed.status).toBe("completed");
    expect(replayed.live_generation_id).toBeFalsy();
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "db", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "下一句", conversation_id: cid, bubble_id: "c47800a8-d874-40e2-89e0-f8a93b54e647", generation_id: "efab4006-26e6-4508-9613-91abaa096020" },
      ts: Date.now(), seq: 4,
    }));
    await new Promise((r2) => setTimeout(r2, 150));
    const fresh = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(fresh.status).toBe("running");
    expect(fresh.live_generation_id).toBe("efab4006-26e6-4508-9613-91abaa096020");
    ws.close();
  });

  test("a phantom rearm of an already stopped bubble completes after the quiet window", async () => {
    const bubbleId = "c47800a8-d874-40e2-89e0-f8a93b54e647";
    const requestId = "a49095d3-3938-497b-85e4-2370997c1688";
    const swapped = "efab4006-26e6-4508-9613-91abaa096020";
    const cid = "d1541f8e-2358-45f2-b037-a3e57769fe36";
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "测试同事说" }) });
    const { run } = await r.json() as any;
    const t0 = Date.now() - SILENT_RUNNING_MS - 60_000;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: cid, promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "db", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "测试同事说", conversation_id: cid, bubble_id: bubbleId, generation_id: requestId },
      ts: t0, seq: 1,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "db", hookEventName: "stop",
      payload: { status: "completed", conversation_id: cid, generation_id: requestId },
      ts: t0 + 1_000, seq: 2,
    }));
    await new Promise((r2) => setTimeout(r2, 150));
    hub!.db.query(
      `UPDATE runs SET status='running', end_reason=NULL, ended_at=NULL, live_generation_id=?1, last_event_at=?2 WHERE id=?3`,
    ).run(swapped, t0 + 10_000, run.id);
    hub!.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1, 3, 'm-1', 3, 'db', 'beforeSubmitPrompt', ?2, ?3, 0)`,
    ).run(run.id, JSON.stringify({
      prompt: "测试同事说", conversation_id: cid, bubble_id: bubbleId, generation_id: swapped,
    }), t0 + 2_000);
    hub!.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1, 4, 'm-1', 4, 'db', 'preToolUse', ?2, ?3, 0)`,
    ).run(run.id, JSON.stringify({
      tool_name: "Shell", bubble_id: `${bubbleId}/t:call-1`, conversation_id: cid, generation_id: requestId,
    }), t0 + 10_000);
    hub!.runs.sweepTimeouts(t0 + 10_000 + SILENT_RUNNING_MS - 1_000);
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("running");
    hub!.runs.sweepTimeouts(t0 + 10_000 + SILENT_RUNNING_MS + 1_000);
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("completed");
    expect(after.end_reason).toBe("completed");
    expect(after.live_generation_id).toBeFalsy();
    ws.close();
  });

  test("NO_ACTIVITY retry yields the still-open composer generation so its stop completes (r-72d5465a)", async () => {
    const A = "685b222e-905e-42ad-966e-3cad0d5c4eea";
    const cid = "95a98d87-a707-4fd0-a419-846846b917db";
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "看万悟" }) });
    const { run } = await r.json() as any;
    const t0 = Date.now();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: cid, promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "看万悟", conversation_id: cid, generation_id: A },
      ts: t0, seq: 1,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    hub!.runs.sweepTimeouts(t0 + SILENT_RUNNING_MS + 1_000);
    const quiet = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(quiet.status).toBe("unknown");
    expect(quiet.end_reason).toBe("NO_ACTIVITY");
    inbound.length = 0;
    const retry = await api(`/api/runs/${run.id}/retry`, { method: "POST" });
    expect(retry.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 80));
    const follow = inbound.find((m) => m.type === "run.followup");
    const hubGen = follow?.generation_id as string;
    expect(typeof hubGen).toBe("string");
    expect(hubGen).not.toBe(A);
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "看万悟", conversation_id: cid, generation_id: A },
      ts: t0 + SILENT_RUNNING_MS + 2_000, seq: 2,
    }));
    await new Promise((r2) => setTimeout(r2, 80));
    const yielded = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(yielded.live_generation_id).toBe(A);
    const retired = JSON.parse(yielded.retired_generation_ids) as string[];
    expect(retired).toContain(hubGen);
    expect(retired).not.toContain(A);
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: cid, generation_id: A },
      ts: t0 + SILENT_RUNNING_MS + 3_000, seq: 3,
    }));
    await new Promise((r2) => setTimeout(r2, 80));
    const done = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(done.status).toBe("completed");
    expect(done.end_reason).toBe("completed");
    ws.close();
  });

  test("a completed generation stays retired when its BSP arrives after the hub followup gen", async () => {
    const A = "e1c10295-b88f-4580-ae6a-320f2b7e70a5";
    const { ws, inbound, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "hello" }) });
    const { run } = await r.json() as any;
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "hello", conversation_id: "cid-1", generation_id: A },
      ts: Date.now(), seq: 1,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: A },
      ts: Date.now(), seq: 2,
    }));
    await new Promise((r2) => setTimeout(r2, 80));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");
    inbound.length = 0;
    const f = await api(`/api/runs/${run.id}/followup`, { method: "POST", body: JSON.stringify({ prompt: "下一轮" }) });
    expect(f.status).toBe(200);
    await new Promise((r2) => setTimeout(r2, 80));
    const hubGen = inbound.find((m) => m.type === "run.followup")?.generation_id as string;
    expect(typeof hubGen).toBe("string");
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "hello", conversation_id: "cid-1", generation_id: A },
      ts: Date.now(), seq: 3,
    }));
    await new Promise((r2) => setTimeout(r2, 80));
    const held = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(held.live_generation_id).toBe(hubGen);
    expect(JSON.parse(held.retired_generation_ids) as string[]).toContain(A);
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "stop",
      payload: { status: "completed", conversation_id: "cid-1", generation_id: hubGen },
      ts: Date.now(), seq: 4,
    }));
    await new Promise((r2) => setTimeout(r2, 80));
    expect(((await (await api(`/api/runs/${run.id}`)).json()) as any).status).toBe("completed");
    ws.close();
  });

  test("a finished tool then several quiet minutes still becomes unknown", async () => {
    const { ws, api } = await startWithExt();
    const r = await api("/api/runs", { method: "POST", body: JSON.stringify({ machineId: "m-1", workspaceRoot: "/ws/a", prompt: "查完" }) });
    const { run } = await r.json() as any;
    const t0 = Date.now();
    ws.send(JSON.stringify({ type: "run.ack", runId: run.id, status: "accepted" }));
    ws.send(JSON.stringify({ type: "run.bound", runId: run.id, conversationId: "cid-1", promptMatch: true }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "beforeSubmitPrompt",
      payload: { prompt: "查完", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0, seq: 1,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "preToolUse",
      payload: { tool_name: "Shell", bubble_id: "tool-1", conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0 + 1_000, seq: 2,
    }));
    ws.send(JSON.stringify({
      type: "run.event", runId: run.id, source: "hook", hookEventName: "postToolUse",
      payload: { tool_name: "Shell", bubble_id: "tool-1", duration_ms: 20, conversation_id: "cid-1", generation_id: "gen-live" },
      ts: t0 + 2_000, seq: 3,
    }));
    await new Promise((r2) => setTimeout(r2, 120));
    hub!.runs.sweepTimeouts(t0 + SILENT_RUNNING_MS + 5_000);
    const after = (await (await api(`/api/runs/${run.id}`)).json()) as any;
    expect(after.status).toBe("unknown");
    expect(after.end_reason).toBe("NO_ACTIVITY");
    ws.close();
  });
});

describe("hasOpenToolUse", () => {
  test("pairs bubble ids and treats unmatched preToolUse as open", () => {
    expect(hasOpenToolUse([])).toBe(false);
    expect(hasOpenToolUse([
      { hook_event_name: "preToolUse", payload: { tool_name: "Shell", bubble_id: "a" } },
    ])).toBe(true);
    expect(hasOpenToolUse([
      { hook_event_name: "preToolUse", payload: JSON.stringify({ tool_name: "Shell", bubble_id: "a" }) },
      { hook_event_name: "postToolUse", payload: JSON.stringify({ tool_name: "Shell", bubble_id: "a" }) },
    ])).toBe(false);
    expect(hasOpenToolUse([
      { hook_event_name: "preToolUse", payload: { bubble_id: "a" } },
      { hook_event_name: "preToolUse", payload: { bubble_id: "b" } },
      { hook_event_name: "postToolUse", payload: { bubble_id: "b" } },
    ])).toBe(true);
    expect(hasOpenToolUse([
      { hook_event_name: "preToolUse", payload: { tool_name: "Shell" } },
      { hook_event_name: "postToolUseFailure", payload: { tool_name: "Shell" } },
    ])).toBe(false);
  });
});

