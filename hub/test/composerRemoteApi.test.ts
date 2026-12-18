import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createServer, type HubServer } from "../src/index";

let hub: HubServer | null = null;
afterEach(() => { hub?.stop(); hub = null; });

async function start() {
  const home = mkdtempSync(join(tmpdir(), "armada-remote-"));
  hub = createServer({ port: 0, home, composerCursorPath: null });
  const ws: WebSocket = await new Promise((res, rej) => {
    const w = new WebSocket(`ws://127.0.0.1:${hub!.port}/ws?token=${hub!.token}`);
    w.onopen = () => res(w);
    w.onerror = rej;
  });
  ws.send(JSON.stringify({
    type: "register", machineId: "m-remote", windowId: "w-1", name: "remote-mac",
    os: "darwin-arm64", openWorkspaces: ["/ws/a"], extensionVersion: "0.4.108", cdpReady: true,
  }));
  await new Promise((r) => setTimeout(r, 80));
  const api = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${hub!.port}${path}`, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${hub!.token}`, ...(init?.headers ?? {}) },
  });
  return { api, ws };
}

describe("remote composer forwards", () => {
  test("adopt-cursor creates a running card for that machine", async () => {
    const { api, ws } = await start();
    const res = await api("/api/runs/adopt-cursor", {
      method: "POST",
      body: JSON.stringify({
        machineId: "m-remote",
        workspaceRoot: "/ws/a",
        conversationId: "cid-new",
        prompt: "hello from cursor",
        generationId: "gen-1",
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { run: { id: string; status: string; conversation_id: string; machine_id: string; live_generation_id: string } };
    expect(body.run.status).toBe("running");
    expect(body.run.conversation_id).toBe("cid-new");
    expect(body.run.machine_id).toBe("m-remote");
    expect(body.run.live_generation_id).toBe("gen-1");
    ws.close();
  });

  test("reopen-db-busy on a running card does not change status", async () => {
    const { api, ws } = await start();
    const created = await api("/api/runs/adopt-cursor", {
      method: "POST",
      body: JSON.stringify({
        machineId: "m-remote", workspaceRoot: "/ws/a", conversationId: "cid-live", prompt: "stay",
      }),
    });
    const run = (await created.json() as { run: { id: string } }).run;
    const res = await api(`/api/runs/${run.id}/reopen-db-busy`, {
      method: "POST",
      body: JSON.stringify({ generationId: "gen-x" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { reopened: boolean; run: { status: string } };
    expect(body.reopened).toBe(false);
    expect(body.run.status).toBe("running");
    ws.close();
  });

  test("reopen-db-busy is 404 for an unknown card", async () => {
    const { api, ws } = await start();
    const res = await api("/api/runs/r-missing/reopen-db-busy", {
      method: "POST",
      body: JSON.stringify({ generationId: "gen-x" }),
    });
    expect(res.status).toBe(404);
    ws.close();
  });
});
