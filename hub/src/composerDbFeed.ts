import { Database } from "bun:sqlite";
import { existsSync } from "fs";
import { homedir, hostname } from "os";
import { join } from "path";
import { parseAttachmentIds } from "./blobs";
import { ACTIVE_STATUSES } from "./concurrency";
import {
  composerBindAnchor, composerFeedWatches, composerTurnInFlight, cursorFromEmitted, HEADER_CREATED_SKEW_MS, matchComposer, pickLocalMachineId, planComposerTick,
  readComposerHead, readComposerTurnInFlight, readComposerView, readHeaderCandidates, seedCursor, unlatchForStopResend,
  type ComposerCursor, type ComposerView,
} from "./composerDb";
import { ingestEvent } from "./ingest";
import type { Registry } from "./registry";
import type { RunService } from "./runs";
import type { SseHub } from "./sse";

function cursorDbPath(): string | null {
  const home = homedir();
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  if (process.platform === "win32") {
    return join(home, "AppData", "Roaming", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  return null;
}

type RunLite = {
  id: string;
  workspace_root: string;
  prompt: string;
  status: string;
  conversation_id: string | null;
  created_at: number;
  started_at: number | null;
  attachments: string | null;
  end_reason: string | null;
  live_generation_id: string | null;
};

export function startComposerFeed(opts: {
  hub: Database;
  runs: RunService;
  sse: SseHub;
  registry: Registry;
  intervalMs?: number;
  cursorPath?: string | null;
}): { stop(): void } {
  const cursors = new Map<string, ComposerCursor>();
  let cursor: Database | null = null;
  let seq = Date.now() * 1000;
  const nextSeq = () => ++seq;

  const open = (): Database | null => {
    if (cursor) return cursor;
    const path = opts.cursorPath === undefined ? cursorDbPath() : opts.cursorPath;
    if (!path || !existsSync(path)) return null;
    try {
      cursor = new Database(path, { readonly: true });
      return cursor;
    } catch {
      return null;
    }
  };

  // reopen 只认读库 in flight：把本机 state.vscdb 的读法借给 RunService。
  // 远端 / 库打不开 → null（未知），不得当成 idle 假收口，也不得 reopen。
  opts.runs.setComposerInFlightProbe((machineId, cid) => {
    const localId = pickLocalMachineId(
      opts.registry.listMachines(),
      hostname(),
      (id) => opts.registry.isMachineConnected(id),
    );
    if (!localId || localId !== machineId) return null;
    const db = open();
    if (!db) return null;
    return readComposerTurnInFlight(db, cid);
  });

  const tick = () => {
    try {
      tickBody();
    } catch (err) {
      console.error("composer-db tick", err);
      try { cursor?.close(); } catch { /* retry next tick */ }
      cursor = null;
    }
  };

  const tickBody = () => {
    const localId = pickLocalMachineId(
      opts.registry.listMachines(),
      hostname(),
      (id) => opts.registry.isMachineConnected(id),
    );
    if (!localId) {
      cursors.clear();
      return;
    }
    const runs = (opts.hub.query(
      `SELECT id, workspace_root, prompt, status, conversation_id, created_at, started_at, attachments, end_reason, live_generation_id
       FROM runs
       WHERE machine_id=?1 AND archived_at IS NULL
         AND status IN ('dispatched','binding','running','completed','error','aborted','cancelled','unknown')`,
    ).all(localId) as RunLite[]).filter((r) => composerFeedWatches(r));
    const active = new Set(runs.map((r) => r.id));
    for (const id of cursors.keys()) if (!active.has(id)) cursors.delete(id);
    if (!runs.length) return;
    const db = open();
    if (!db) return;

    const pending = runs.filter((r) => !r.conversation_id && (
      r.status === "dispatched" || r.status === "binding" || r.end_reason === "BIND_TIMEOUT"
    ));
    if (pending.length) {
      const since = Math.min(...pending.map((r) => composerBindAnchor(r))) - HEADER_CREATED_SKEW_MS;
      const headers = readHeaderCandidates(db, since);
      const bound = new Set(runs.map((r) => r.conversation_id).filter((x): x is string => !!x));
      for (const run of pending) {
        const cid = matchComposer(headers, {
          prompt: run.prompt,
          workspaceRoot: run.workspace_root,
          createdAt: composerBindAnchor(run),
          attachmentCount: parseAttachmentIds(run.attachments).length,
        }, bound);
        if (!cid) continue;
        bound.add(cid);
        opts.runs.onRunBound(localId, { runId: run.id, conversationId: cid, promptMatch: true });
        console.log(`composer-db bind ${run.id} ${cid}`);
        run.conversation_id = cid;
        run.status = "running";
      }
    }

    for (const run of runs) {
      const cid = run.conversation_id;
      if (!cid) continue;
      // v1.1 R2：每拍读库；终态且父 composer in flight 立刻拉回 running（不靠 BSP 时序）。
      if (opts.runs.reopenWhenComposerInFlight(run.id)) {
        run.status = "running";
        const latched = cursors.get(run.id);
        // reopen 成功必须解开 stopped 闩，否则本轮结束后不再发 stop（假转圈）。
        if (latched?.stopped) {
          const u = unlatchForStopResend(latched, run.live_generation_id);
          cursors.set(run.id, u.cursor);
        }
      }
      const head = readComposerHead(db, cid);
      if (!head) continue;
      let cur = cursors.get(run.id);
      if (!cur) {
        const dbEvents = opts.hub.query(
          `SELECT source, hook_event_name AS hook, payload FROM run_events
           WHERE run_id=?1 AND (
             source IN ('db','subagent-transcript')
             OR (source='hook' AND hook_event_name='beforeSubmitPrompt')
           ) ORDER BY seq`,
        ).all(run.id) as { source: string; hook: string | null; payload: string }[];
        if (dbEvents.length) {
          cur = cursorFromEmitted(dbEvents.map((e) => ({
            source: e.source,
            hook: e.hook,
            payload: JSON.parse(e.payload) as Record<string, unknown>,
          })));
        }
      }
      // 有过子代理记录时仍要读库看子 inFlight；勿用 closed 粘滞跳过。
      const trackedKids = !!cur && Object.keys(cur.children).length > 0;
      if (cur && !head.generationId && cur.stopped && !trackedKids && cur.idleKey === head.idleKey) continue;
      const snap = readComposerView(db, cid);
      if (!snap) continue;
      const children: ComposerView[] = [];
      for (const id of snap.subagentIds) {
        const child = readComposerView(db, id);
        if (child) children.push(child);
      }
      if (!cur) {
        const n = opts.hub.query("SELECT COUNT(*) AS n FROM run_events WHERE run_id=?1").get(run.id) as { n: number };
        cur = seedCursor(snap, children, n.n);
      }
      // hub 重启 / reopen 后：DB 已是 running，但 cursor 仍被历史 stop 闩住 → idle 永不再发 stop。
      if (run.status === "running" && cur.stopped) {
        cur = { ...cur, stopped: false, stopResendCount: 0 };
        cursors.set(run.id, cur);
      }
      // loading 并集：终态但父或 Task 子仍 inFlight → 拉回 running（读库视图，非 transcript 兜底）。
      const dbBusy = composerTurnInFlight(snap) || children.some((c) => composerTurnInFlight(c));
      if (dbBusy && ["completed", "error", "aborted", "cancelled", "unknown"].includes(run.status)) {
        if (opts.runs.reopenWhenDbBusy(run.id)) {
          run.status = "running";
          const latched = cursors.get(run.id) ?? cur;
          if (latched.stopped) {
            const u = unlatchForStopResend(latched, run.live_generation_id);
            cur = u.cursor;
            cursors.set(run.id, cur);
          }
        }
      }
      const planned = planComposerTick(snap, children, cur, run.live_generation_id);
      planned.cursor.idleKey = !head.generationId && planned.cursor.stopped ? head.idleKey : "";
      cursors.set(run.id, planned.cursor);
      let sentStop = false;
      for (const ev of planned.events) {
        if (ev.hook === "stop") {
          sentStop = true;
          console.log(`composer-db stop ${run.id} ${String(ev.payload.status)}`);
        }
        ingestEvent(opts.hub, opts.runs, opts.sse, localId, {
          type: "run.event",
          runId: run.id,
          source: ev.source,
          hookEventName: ev.hook,
          conversationId: ev.conversationId,
          payload: ev.payload,
          ts: Date.now(),
          seq: nextSeq(),
        });
      }
      // decideStop ignore（RETIRED/MISMATCH）后卡仍 active，但 cursor.stopped 已闩死。
      // 有界解闩 + hub live 重武装；超 STOP_RESEND_MAX 则放弃，避免每秒刷 stop。
      if (sentStop) {
        const after = opts.runs.get(run.id);
        if (after && (ACTIVE_STATUSES as readonly string[]).includes(after.status)) {
          const live = typeof after.live_generation_id === "string" ? after.live_generation_id : null;
          const unlocked = cursors.get(run.id);
          if (unlocked) {
            const u = unlatchForStopResend(unlocked, live);
            cursors.set(run.id, u.cursor);
            if (!u.allowed) {
              console.warn(`composer-db stop-resend giveup ${run.id} live=${live ?? ""}`);
            }
          }
        }
      }
    }
  };

  const timer = setInterval(tick, opts.intervalMs ?? 1000);
  return {
    stop() {
      clearInterval(timer);
      opts.runs.setComposerInFlightProbe(null);
      try { cursor?.close(); } catch { /* already closed */ }
      cursor = null;
    },
  };
}
