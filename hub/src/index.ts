import { hostname } from "os";
import { join } from "path";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { openDb } from "./db";
import { loadToken, authMiddleware, ARMADA_HOME } from "./auth";
import { Registry } from "./registry";
import { RunService } from "./runs";
import { SseHub } from "./sse";
import { ingestEvent } from "./ingest";
import { pickLocalMachineId, usesComposerDb } from "./composerDb";
import { startComposerFeed } from "./composerDbFeed";
import { handleWsMessage, type WsData } from "./ws";
import { limitsFromEnv, httpStatusForRunError, followupOutcome, type ConcurrencyLimits } from "./concurrency";
import { BlobStore, MAX_BLOB_BYTES, contentDispositionHeader, isInlineRenderMime, responseContentType } from "./blobs";
import { applyReadOps, parseReadOps, readViewOf } from "./readSync";
import { assertPromptSnippets, fillSnippetIds, readUiPrefs, writeUiPrefs, mergeUiPrefs } from "./uiPrefs";
import { JoinTickets } from "./joinTickets";
import { startRelayClient } from "./relayClient";
import { cursorReloadView, findVsixPack, readPendingReload, vsixPackSearchDirs, writePendingReload } from "./cursorReloadStore";
import { REQUIRED_EXTENSION_VERSION } from "../web/src/boardState";
import { cmpSemver } from "../../desktop-core/src/cursorReload";
import { fileHttpStatus, WorkspaceFileBroker } from "./workspaceFileBroker";
import { operatorChatTurns, phoneChatItems } from "../web/src/chatView";
import { parseTurnLimit, readThreadPage } from "./threadPage";
import type { RunEvent } from "../web/src/types";
import { pruneHubLogs } from "./pruneLogs";
import { ChatgptBridge } from "./chatgptBridge";
import { parseChatgptRoot } from "./chatgptDesktop";
import { clientEventRows } from "./clientEvent";
import { defaultCursorDbPath, enrichComposerUserEvents, openCursorDb } from "./composerUserMedia";
import { cursorModelId, parseModelParamValues } from "../../extension/src/cursorModels";

export interface HubServer {
  server: ReturnType<typeof Bun.serve>;
  db: ReturnType<typeof openDb>;
  registry: Registry;
  runs: RunService;
  token: string;
  port: number;
  stop: () => void;
}

export function createServer(opts: { port?: number; hostname?: string; home?: string; concurrency?: ConcurrencyLimits; vsixSearchDirs?: string[]; fileReadTimeoutMs?: number; chatgpt?: boolean; composerCursorPath?: string | null; relayReconcileMs?: number } = {}): HubServer {
  const home = ARMADA_HOME(opts.home);
  const token = loadToken(home);
  const db = openDb(home);
  const pruned = pruneHubLogs(db);
  if (pruned.events >= 10_000) db.exec("VACUUM");
  const registry = new Registry(db);
  const sse = new SseHub();
  const envLimits = limitsFromEnv();
  const stored = opts.concurrency ? null : readUiPrefs(home);
  const limits = opts.concurrency ?? (stored?.ok
    ? {
      maxPerMachine: stored.prefs.maxRunsPerMachine,
      maxPerWorkspace: stored.prefs.maxRunsPerWorkspace,
      multiRunPerWindow: envLimits.multiRunPerWindow,
    }
    : envLimits);
  const blobs = new BlobStore(db, home);
  if (stored?.ok) blobs.setMaxAttachments(stored.prefs.maxAttachments);
  const tickets = new JoinTickets(db);
  const runs = new RunService(db, registry, sse, { limits, blobs });
  const chatgpt = new ChatgptBridge(db, runs, registry, sse, blobs);
  const fileBroker = new WorkspaceFileBroker(opts.fileReadTimeoutMs);
  const cursorPath = opts.composerCursorPath === undefined ? defaultCursorDbPath() : opts.composerCursorPath;
  const enrichRunEvents = <T extends { seq?: number; hook_event_name?: string | null; payload?: unknown }>(runId: string, rows: T[]): T[] => {
    const run = runs.get(runId) as { conversation_id?: string | null } | null;
    const cursor = openCursorDb(cursorPath);
    if (!cursor) return rows;
    try {
      return enrichComposerUserEvents(rows, {
        conversationId: run?.conversation_id,
        cursor,
        blobs,
        persist: (seq, payload) => {
          db.query("UPDATE run_events SET payload=?1 WHERE run_id=?2 AND seq=?3").run(payload, runId, seq);
        },
      });
    } finally {
      cursor.close();
    }
  };
  const vsixDirs = opts.vsixSearchDirs ?? vsixPackSearchDirs(process.cwd());
  const packPresent = () => findVsixPack(REQUIRED_EXTENSION_VERSION, vsixDirs) != null;
  const reloadView = () => cursorReloadView(home, registry.listMachines(), packPresent());
  const pushCursorReload = (pending: ReturnType<typeof readPendingReload>, machineId?: string) => {
    registry.sendToConnected({ type: "ext.cursorReload", pending }, machineId);
  };
  registry.onMachinesChanged = () => sse.broadcast("*", { type: "machine.updated" });
  registry.onRegistered = (machineId, windowId) => {
    runs.promoteNextQueued(machineId);
    const pending = readPendingReload(home);
    if (!pending) return;
    if (pending.machineId && pending.machineId !== machineId) return;
    const ver = registry.getMachine(machineId)?.extension_version;
    if (ver && cmpSemver(ver, pending.vsix) >= 0) return;
    registry.sendTo(machineId, windowId, { type: "ext.cursorReload", pending });
  };

  registry.inboundHandler = (ws, msg) => {
    const machineId = ws.data.machineId!;
    if (msg.type === "workspace.file") {
      fileBroker.onReply(msg);
      return;
    }
    switch (msg.type) {
      case "run.ack": runs.onRunAck(machineId, msg); break;
      case "run.progress": runs.onRunProgress(machineId, msg); break;
      case "run.bound": runs.onRunBound(machineId, msg); break;
      case "run.event": {
        const source = typeof msg.source === "string" ? msg.source : "hook";
        const localId = pickLocalMachineId(registry.listMachines(), hostname(), (id) => registry.isMachineConnected(id));
        if (usesComposerDb(machineId, localId) && source !== "db" && source !== "cdp" && source !== "hub") {
          if (typeof msg.seq === "number") {
            registry.sendTo(machineId, ws.data.windowId!, { type: "event.ack", machineId, lastSeq: msg.seq });
          }
          break;
        }
        ingestEvent(db, runs, sse, machineId, msg);
        const ack = (msg as any).__ack;
        if (ack) registry.sendTo(machineId, ws.data.windowId!, ack);
        break;
      }
      case "run.note": {
        db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'extension','run.note',?2,?3)")
          .run(Date.now(), msg.runId, JSON.stringify({ level: msg.level, message: msg.message }));
        if (msg.message === "BIND_AMBIGUOUS") runs.onBindAmbiguous(msg.runId);
        break;
      }
      case "hooks.status": {
        db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'extension','hooks.status',?2,?3)")
          .run(Date.now(), machineId, JSON.stringify(msg));
        break;
      }
    }
  };

  const app = new Hono();
  // 详情会反复 GET 同一条 fromEnd / afterSeq。WKWebView 把空尾页缓存住之后，
  // 库里已经有回复，打开的线程仍只剩第一句。
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.get("/api/health", (c) => c.json({ ok: true, name: "armada-hub" }));
  app.post("/join/ticket", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { ticket?: string };
    const ticket = typeof body.ticket === "string" ? body.ticket.trim() : "";
    if (!tickets.exchange(ticket)) return c.json({ error: "unauthorized" }, 401);
    return c.json({ token });
  });
  app.use("/api/*", authMiddleware(token));
  app.post("/api/join-tickets", (c) => c.json(tickets.mint(), 201));
  app.delete("/api/join-tickets", (c) => {
    tickets.revoke();
    return c.json({ ok: true });
  });
  app.get("/api/machines", (c) => {
    const rows = chatgpt.machines(registry.listMachines());
    const localId = pickLocalMachineId(rows, hostname(), (id) => registry.isMachineConnected(id));
    return c.json(rows.map((m) => {
      const view = { ...m, local: m.id === localId };
      delete view.event_source;
      return view;
    }));
  });
  app.post("/api/chatgpt/monitor", async (c) => {
    const result = await chatgpt.launchMonitor();
    if ("error" in result) return c.json(result, 409);
    return c.json(result);
  });
  app.post("/api/chatgpt/open", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { root?: string; action?: string };
    if (body.action === "create") {
      const created = await chatgpt.createProject();
      if ("error" in created) return c.json(created, 409);
      return c.json(created);
    }
    const root = typeof body.root === "string" ? body.root : "";
    const result = await chatgpt.focusWorkspace(root);
    if ("error" in result) return c.json(result, 409);
    return c.json(result);
  });
  app.get("/api/cursor-reload", (c) => {
    return c.json(reloadView());
  });
  app.post("/api/cursor-reload", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { action?: string; vsix?: string; notBefore?: number; machineId?: string };
    const action = body.action;
    if (action !== "now" && action !== "when-idle" && action !== "skip") {
      return c.json({ error: "INVALID" }, 400);
    }
    const machineId = typeof body.machineId === "string" && body.machineId.trim() ? body.machineId.trim() : undefined;
    if (machineId && !registry.getMachine(machineId)) return c.json({ error: "NOT_FOUND" }, 404);
    if (action !== "skip" && !packPresent()) {
      const view = reloadView();
      return c.json({ error: "PACK_MISSING", required: view.required, notice: view.notice }, 409);
    }
    const vsix = typeof body.vsix === "string" && body.vsix.trim() ? body.vsix.trim() : REQUIRED_EXTENSION_VERSION;
    const notBefore = typeof body.notBefore === "number" && Number.isFinite(body.notBefore) ? body.notBefore : undefined;
    const pending = writePendingReload(home, action, vsix, Date.now(), notBefore, machineId);
    pushCursorReload(action === "skip" ? null : pending, machineId);
    sse.broadcast("*", { type: "machine.updated" });
    return c.json(reloadView());
  });
  app.patch("/api/machines/:id", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const id = c.req.param("id");
    if (body.eventSource !== undefined) return c.json({ error: "INVALID" }, 400);
    if (typeof body.displayName !== "string") return c.json({ error: "INVALID" }, 400);
    const { machine, error } = registry.setDisplayName(id, body.displayName);
    if (error) return c.json({ error }, 404);
    return c.json({ machine });
  });

  app.post("/api/blobs", async (c) => {
    const rawLen = c.req.header("content-length");
    if (rawLen == null || rawLen === "") return c.json({ error: "INVALID" }, 400);
    const len = Number(rawLen);
    if (!Number.isFinite(len) || len <= 0) return c.json({ error: "INVALID" }, 400);
    if (len > MAX_BLOB_BYTES) return c.json({ error: "ATTACHMENT_TOO_LARGE" }, 413);
    const gate = blobs.beginUpload();
    if (gate.error) return c.json({ error: gate.error }, (gate.status as 429) ?? 429);
    try {
      const body = await c.req.parseBody();
      const file = body["file"];
      if (!(file instanceof File)) return c.json({ error: "INVALID" }, 400);
      const bytes = Buffer.from(await file.arrayBuffer());
      const { blob, error, status } = blobs.put(bytes, file.type || "", file.name || "");
      if (error) return c.json({ error }, (status as 400 | 413 | 429) ?? 400);
      return c.json({ blob }, 201);
    } finally {
      blobs.endUpload();
    }
  });
  app.get("/api/blobs/:id", (c) => {
    const hit = blobs.get(c.req.param("id"));
    if (!hit) return c.json({ error: "ATTACHMENT_NOT_FOUND" }, 404);
    const headers: Record<string, string> = {
      "content-type": responseContentType(hit.mime),
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=3600",
      "content-disposition": contentDispositionHeader(hit.name, isInlineRenderMime(hit.mime)),
    };
    return new Response(hit.bytes, { headers });
  });

  app.post("/api/runs", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "INVALID" }, 400);
    const attachmentIds = Array.isArray(body.attachmentIds) ? body.attachmentIds.filter((x: unknown) => typeof x === "string") : [];
    const model = body.model == null || body.model === "" ? undefined : cursorModelId(body.model);
    if ((body.model != null && body.model !== "") && !model) return c.json({ error: "INVALID" }, 400);
    const modelParams = body.modelParams == null ? undefined : parseModelParamValues(body.modelParams);
    if (body.modelParams != null && !modelParams) return c.json({ error: "INVALID" }, 400);
    const { run, error, queuePosition } = runs.create(body.machineId, body.workspaceRoot, body.prompt ?? "", {
      attachmentIds,
      ...(model ? { model } : {}),
      ...(modelParams ? { modelParams } : {}),
    });
    if (error) {
      runs.noteRejected("create", {
        error,
        machineId: typeof body.machineId === "string" ? body.machineId : null,
        workspaceRoot: typeof body.workspaceRoot === "string" ? body.workspaceRoot : null,
        attachmentCount: attachmentIds.length,
      });
      return c.json({ error }, httpStatusForRunError(error));
    }
    return c.json({ run, queuePosition }, 201);
  });
  app.post("/api/runs/adopt-cursor", async (c) => {
    const body = await c.req.json().catch(() => null) as {
      machineId?: string; workspaceRoot?: string; conversationId?: string; prompt?: string; generationId?: string | null;
    } | null;
    if (!body) return c.json({ error: "INVALID" }, 400);
    const adopted = runs.adoptFromCursorComposer({
      machineId: body.machineId ?? "",
      workspaceRoot: body.workspaceRoot ?? "",
      conversationId: body.conversationId ?? "",
      prompt: body.prompt ?? "",
      generationId: body.generationId,
    });
    if ("error" in adopted) return c.json({ error: adopted.error }, httpStatusForRunError(adopted.error));
    return c.json({ run: adopted.run }, 201);
  });
  app.get("/api/runs", (c) => c.json(runs.list(c.req.query("status"), c.req.query("machineId"), c.req.query("archived"))));
  app.get("/api/runs/:id", (c) => {
    const r = runs.get(c.req.param("id"));
    return r ? c.json(r) : c.json({ error: "NOT_FOUND" }, 404);
  });
  app.get("/api/runs/:id/file", async (c) => {
    const run = runs.get(c.req.param("id"));
    if (!run) return c.json({ error: "NOT_FOUND" }, 404);
    const path = c.req.query("path") ?? "";
    const result = await fileBroker.request({
      registry,
      machineId: run.machine_id,
      workspaceRoot: run.workspace_root,
      path,
    });
    if (!result.ok) return c.json({ error: result.error }, fileHttpStatus(result.error));
    return c.json({ path: result.path, name: result.name, mime: result.mime, text: result.text });
  });
  app.get("/api/runs/:id/chat", (c) => {
    const id = c.req.param("id");
    if (!runs.get(id)) return c.json({ error: "NOT_FOUND" }, 404);
    const beforeRaw = c.req.query("beforeSeq");
    const beforeSeq = beforeRaw != null && beforeRaw !== "" ? Number(beforeRaw) : undefined;
    const page = readThreadPage(db, id, {
      turns: parseTurnLimit(c.req.query("turns"), 1),
      beforeSeq: Number.isFinite(beforeSeq) ? beforeSeq : undefined,
    });
    const events = enrichRunEvents(id, page.events);
    const items = phoneChatItems(events).filter((item) => item.kind !== "process");
    return c.json({
      turns: operatorChatTurns(events),
      items,
      hasOlder: page.hasOlder,
      oldestSeq: page.oldestSeq,
    });
  });
  app.get("/api/runs/:id/thread", (c) => {
    const id = c.req.param("id");
    if (!runs.get(id)) return c.json({ error: "NOT_FOUND" }, 404);
    const beforeRaw = c.req.query("beforeSeq");
    const beforeSeq = beforeRaw != null && beforeRaw !== "" ? Number(beforeRaw) : undefined;
    const page = readThreadPage(db, id, {
      turns: parseTurnLimit(c.req.query("turns"), 1),
      beforeSeq: Number.isFinite(beforeSeq) ? beforeSeq : undefined,
    });
    return c.json({
      events: clientEventRows(enrichRunEvents(id, page.events)),
      hasOlder: page.hasOlder,
      oldestSeq: page.oldestSeq,
    });
  });
  app.patch("/api/runs/:id", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const title = typeof body.title === "string" ? body.title
      : typeof body.prompt === "string" ? body.prompt
      : null;
    if (title == null) return c.json({ error: "INVALID" }, 400);
    const { run, error } = runs.rename(c.req.param("id"), title);
    if (error) return c.json({ error }, httpStatusForRunError(error));
    return c.json({ run });
  });
  app.post("/api/runs/:id/cancel", async (c) => {
    const id = c.req.param("id");
    const before = runs.get(id);
    const { error } = runs.onCancelRequested(id);
    if (error) return c.json({ error }, error === "NOT_FOUND" ? 404 : 409);
    if (before && parseChatgptRoot(before.workspace_root) && ["dispatched", "binding", "running"].includes(before.status)) {
      await chatgpt.stopVisible();
    }
    return c.json({ ok: true });
  });

  app.get("/api/runs/:id/events", (c) => {
    const afterSeq = Number(c.req.query("afterSeq") ?? 0);
    const beforeRaw = c.req.query("beforeSeq");
    const beforeSeq = beforeRaw != null && beforeRaw !== "" ? Number(beforeRaw) : NaN;
    const fromEnd = c.req.query("fromEnd") === "1";
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 500) || 500, 1), 2000);
    const runId = c.req.param("id");
    const afterOk = Number.isFinite(afterSeq) ? afterSeq : 0;
    if (Number.isFinite(beforeSeq) && beforeSeq > 0) {
      const rows = db.query(
        "SELECT * FROM run_events WHERE run_id=?1 AND seq<?2 ORDER BY seq DESC LIMIT ?3",
      ).all(runId, beforeSeq, limit) as any[];
      return c.json(clientEventRows(enrichRunEvents(runId, rows.reverse())));
    }
    if (fromEnd && afterOk <= 0) {
      const rows = db.query(
        "SELECT * FROM run_events WHERE run_id=?1 ORDER BY seq DESC LIMIT ?2",
      ).all(runId, limit) as any[];
      return c.json(clientEventRows(enrichRunEvents(runId, rows.reverse())));
    }
    const rows = db.query("SELECT * FROM run_events WHERE run_id=?1 AND seq>?2 ORDER BY seq LIMIT ?3")
      .all(runId, afterOk, limit);
    return c.json(clientEventRows(enrichRunEvents(runId, rows as any[])));
  });
  app.get("/api/runs/:id/stream", (c) => sse.response(c.req.param("id"), c.req.raw.signal));
  app.get("/api/events", (c) => sse.response("*", c.req.raw.signal));
  app.get("/api/audit/export", (c) => {
    const from = Number(c.req.query("from") ?? 0);
    const to = Number(c.req.query("to") ?? Date.now());
    const rows = db.query("SELECT * FROM audit WHERE ts BETWEEN ?1 AND ?2 ORDER BY id").all(from, to) as any[];
    return new Response(rows.map((r) => JSON.stringify(r)).join("\n") + "\n", {
      headers: { "content-type": "application/x-ndjson", "content-disposition": "attachment; filename=armada-audit.jsonl" },
    });
  });

  app.get("/api/ui-prefs", (c) => {
    const r = readUiPrefs(home);
    if (!r.ok) {
      db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','UI_PREFS_READ_FAIL',?2,?3)")
        .run(Date.now(), home, JSON.stringify({ error: r.error }));
      return c.json({ error: "READ_FAIL" }, 503);
    }
    return c.json({ ...r.prefs, source: r.source });
  });
  app.put("/api/ui-prefs", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "INVALID" }, 400);
    const cur = readUiPrefs(home);
    if (!cur.ok) {
      db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','UI_PREFS_READ_FAIL',?2,?3)")
        .run(Date.now(), home, JSON.stringify({ error: cur.error }));
      return c.json({ error: "READ_FAIL" }, 503);
    }
    try {
      const patch = body as Record<string, unknown>;
      const next = mergeUiPrefs(cur.prefs, patch);
      writeUiPrefs(home, next);
      if (Object.prototype.hasOwnProperty.call(patch, "maxRunsPerMachine")
        || Object.prototype.hasOwnProperty.call(patch, "maxRunsPerWorkspace")) {
        const live = runs.limitsSnapshot();
        runs.setLimits({
          maxPerMachine: next.maxRunsPerMachine,
          maxPerWorkspace: next.maxRunsPerWorkspace,
          multiRunPerWindow: live.multiRunPerWindow,
        });
      }
      if (Object.prototype.hasOwnProperty.call(patch, "maxAttachments")) {
        blobs.setMaxAttachments(next.maxAttachments);
      }
      if (Object.prototype.hasOwnProperty.call(patch, "maxRunsPerMachine")
        || Object.prototype.hasOwnProperty.call(patch, "maxRunsPerWorkspace")
        || Object.prototype.hasOwnProperty.call(patch, "maxAttachments")) {
        sse.broadcast("*", { type: "limits.updated" });
      }
      return c.json(next);
    } catch {
      db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','UI_PREFS_WRITE_FAIL',?2,?3)")
        .run(Date.now(), home, "{}");
      return c.json({ error: "WRITE_FAIL" }, 500);
    }
  });

  const readView = () => {
    const cur = readUiPrefs(home);
    if (!cur.ok) return cur;
    return { ok: true as const, prefs: cur.prefs, view: readViewOf({ seq: cur.prefs.readSeq, marks: cur.prefs.readMarks }) };
  };
  app.get("/api/read-runs", (c) => {
    const cur = readView();
    if (!cur.ok) return c.json({ error: "READ_FAIL" }, 503);
    return c.json(cur.view);
  });
  app.post("/api/read-runs", async (c) => {
    const parsed = parseReadOps(await c.req.json().catch(() => null));
    if (!parsed.ok) return c.json({ error: "INVALID" }, 400);
    const cur = readView();
    if (!cur.ok) return c.json({ error: "READ_FAIL" }, 503);
    try {
      const nextState = applyReadOps(
        { seq: cur.prefs.readSeq, marks: cur.prefs.readMarks },
        parsed.baseSeq,
        parsed.ops,
      );
      const view = readViewOf(nextState);
      writeUiPrefs(home, { ...cur.prefs, readSeq: nextState.seq, readMarks: nextState.marks, readRuns: view.readRuns });
      if (view.seq !== cur.view.seq) sse.broadcast("*", { type: "read.updated", seq: view.seq });
      return c.json(view);
    } catch {
      return c.json({ error: "WRITE_FAIL" }, 500);
    }
  });

  app.get("/api/prompt-snippets", (c) => {
    const r = readUiPrefs(home);
    if (!r.ok) {
      db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','UI_PREFS_READ_FAIL',?2,?3)")
        .run(Date.now(), home, JSON.stringify({ error: r.error }));
      return c.json({ error: "READ_FAIL" }, 503);
    }
    return c.json({ snippets: r.prefs.promptSnippets });
  });
  app.put("/api/prompt-snippets", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "SNIPPET_INVALID" }, 400);
    }
    const asserted = assertPromptSnippets((body as { snippets?: unknown }).snippets);
    if (!asserted.ok) return c.json({ error: asserted.error }, 400);
    const cur = readUiPrefs(home);
    if (!cur.ok) {
      db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','UI_PREFS_READ_FAIL',?2,?3)")
        .run(Date.now(), home, JSON.stringify({ error: cur.error }));
      return c.json({ error: "READ_FAIL" }, 503);
    }
    try {
      const snippets = fillSnippetIds(asserted.snippets);
      const next = mergeUiPrefs(cur.prefs, { promptSnippets: snippets });
      writeUiPrefs(home, next);
      db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','PROMPT_SNIPPETS_WRITE',?2,?3)")
        .run(Date.now(), home, JSON.stringify({ count: snippets.length }));
      return c.json({ snippets: next.promptSnippets });
    } catch {
      db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','UI_PREFS_WRITE_FAIL',?2,?3)")
        .run(Date.now(), home, "{}");
      return c.json({ error: "WRITE_FAIL" }, 500);
    }
  });

  app.post("/api/runs/:id/followup", async (c) => {
    const parent = runs.get(c.req.param("id"));
    if (!parent) return c.json({ error: "NOT_FOUND" }, 404);
    if (!parent.conversation_id && !(parseChatgptRoot(parent.workspace_root) && parent.chatgpt_thread_id)) {
      return c.json({ error: "NO_CONVERSATION" }, 409);
    }
    if (parent.end_reason === "OPERATOR_CLOSED") {
      return c.json({ error: "CLOSED" }, 400);
    }
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "INVALID" }, 400);
    const prompt = (body as { prompt?: unknown }).prompt;
    const rawIds = (body as { attachmentIds?: unknown }).attachmentIds;
    const rawModel = (body as { model?: unknown }).model;
    const attachmentIds = Array.isArray(rawIds) ? rawIds.filter((x: unknown) => typeof x === "string") : [];
    const model = rawModel == null || rawModel === "" ? null : cursorModelId(rawModel);
    if (rawModel != null && rawModel !== "" && !model) return c.json({ error: "INVALID" }, 400);
    const rawParams = (body as { modelParams?: unknown }).modelParams;
    const modelParams = rawParams == null ? undefined : parseModelParamValues(rawParams);
    if (rawParams != null && !modelParams) return c.json({ error: "INVALID" }, 400);
    const { run, error } = runs.followup(parent.id, typeof prompt === "string" ? prompt : "", attachmentIds, model, modelParams);
    if (error) {
      runs.noteRejected("followup", {
        error,
        machineId: parent.machine_id,
        workspaceRoot: parent.workspace_root,
        attachmentCount: attachmentIds.length,
        runId: parent.id,
      });
      return c.json({ error }, httpStatusForRunError(error));
    }
    const outcome = followupOutcome(run.status);
    return c.json({ run, outcome }, outcome === "queued" ? 201 : 200);
  });
  app.post("/api/runs/:id/reopen-db-busy", async (c) => {
    const id = c.req.param("id");
    if (!runs.get(id)) return c.json({ error: "NOT_FOUND" }, 404);
    const body = await c.req.json().catch(() => ({})) as { generationId?: unknown };
    const generationId = typeof body.generationId === "string" ? body.generationId : null;
    const reopened = runs.reopenWhenDbBusy(id, { busyConfirmed: true, preferredGen: generationId });
    return c.json({ reopened, run: runs.get(id) });
  });
  app.post("/api/runs/:id/retry", (c) => {
    const { run, error } = runs.retry(c.req.param("id"));
    if (error) return c.json({ error }, httpStatusForRunError(error));
    return c.json({ run }, 200);
  });
  app.post("/api/runs/:id/answer-ask", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { run, error, already } = runs.answerAsk(c.req.param("id"), body);
    if (already) return c.json({ ok: true, already: true }, 200);
    if (error) return c.json({ error }, httpStatusForRunError(error));
    return c.json({ run }, 202);
  });
  app.post("/api/runs/:id/close", (c) => {
    const { error } = runs.close(c.req.param("id"));
    if (error) return c.json({ error }, error === "NOT_FOUND" ? 404 : 409);
    return c.json({ ok: true });
  });
  app.post("/api/runs/:id/archive", (c) => {
    const { error, run } = runs.archive(c.req.param("id"));
    if (error) return c.json({ error }, error === "NOT_FOUND" ? 404 : 409);
    return c.json({ run });
  });
  app.post("/api/runs/:id/unarchive", (c) => {
    const { error, run } = runs.unarchive(c.req.param("id"));
    if (error) return c.json({ error }, error === "NOT_FOUND" ? 404 : 409);
    return c.json({ run });
  });

  const webRoot = join(import.meta.dir, "../web/dist");
  app.use("/*", serveStatic({ root: webRoot }));
  app.get("*", serveStatic({ path: join(webRoot, "index.html") }));

  const server = Bun.serve<WsData>({
    port: opts.port ?? 7380,
    hostname: opts.hostname ?? "127.0.0.1",
    // Bun's default idleTimeout is 10s. WKWebView keeps the board socket and
    // reuses it; the next POST then fails as TypeError: Load failed after the
    // handler has already committed. 0 disables the idle close (same as relay).
    idleTimeout: 0,
    fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === "/ws") {
        if (url.searchParams.get("token") !== token) {
          return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
        }
        if (server.upgrade(req, { data: { registered: false } })) return;
        return new Response("upgrade failed", { status: 400 });
      }
      return app.fetch(req);
    },
    websocket: {
      open(ws) { registry.onOpen(ws as any); },
      message(ws, data) { handleWsMessage(registry, ws as any, String(data)); },
      close(ws) { registry.onClose(ws as any); },
    },
  });

  blobs.sweep();
  const composerFeed = startComposerFeed({ hub: db, runs, sse, registry, cursorPath: opts.composerCursorPath });
  // Windows 扩展无 stop 解闩；hub 重启后把已 IGNORE 的 idle RETIRED stop 按 live 收口。
  const repaired = runs.reconcileRetiredIdleStops();
  if (repaired > 0) console.log(`hub reconcile retired-idle stops: ${repaired}`);
  const sweepTimer = setInterval(() => {
    registry.sweep();
    runs.sweepTimeouts();
    blobs.sweep();
  }, 15_000);
  const logTimer = setInterval(() => {
    const dropped = pruneHubLogs(db);
    if (dropped.events >= 10_000) db.exec("VACUUM");
  }, 60 * 60 * 1000);
  const port = server.port!;
  if (opts.chatgpt) chatgpt.start();
  const relay = startRelayClient({
    home, hubPort: port, token, registry, runs, db, sse,
    listMachines: () => chatgpt.machines(registry.listMachines()),
    maxAttachments: () => blobs.maxAttachmentsSnapshot(),
    reconcileMs: opts.relayReconcileMs,
  });
  return {
    server, db, registry, runs, token,
    port,
    stop() {
      fileBroker.dispose();
      chatgpt.stop();
      relay?.stop();
      composerFeed.stop();
      clearInterval(sweepTimer);
      clearInterval(logTimer);
      sse.closeAll();
      server.stop(true);
      db.close();
    },
  };
}

if (import.meta.main) {
  const lan = process.argv.includes("--lan");
  const s = createServer({ hostname: lan ? "0.0.0.0" : "127.0.0.1", chatgpt: true });
  const limits = s.runs.limitsSnapshot();
  console.log(`armada-hub listening on http://${s.server.hostname}:${s.port} (token in ${ARMADA_HOME()}/token)`);
  console.log(`armada-hub concurrency=v2-slot N=${limits.maxPerMachine} M=${limits.maxPerWorkspace} multiWindow=${limits.multiRunPerWindow ? 1 : 0}`);
}
