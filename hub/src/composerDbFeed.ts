import { Database } from "bun:sqlite";
import { existsSync } from "fs";
import { homedir, hostname } from "os";
import { join } from "path";
import { parseAttachmentIds } from "./blobs";
import { ACTIVE_STATUSES } from "./concurrency";
import { listAdoptCandidates } from "./composerAdopt";
import {
  cheapComposerTreeBusy, composerBindAnchor, composerFeedWatches, composerTreeBusy,
  composerTickView, cursorFromEmitted, emptyComposerReadCache, HEADER_CREATED_SKEW_MS, matchComposer, pickLocalMachineId, planComposerTick,
  readComposerHead, readComposerTurnInFlight, readComposerView, readHeaderCandidates, seedCursor,
  unlatchForStopResend,
  type ComposerCursor, type ComposerReadCache, type ComposerView,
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

type FeedDb = {
  query(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
};

/** feed 编排层：候选人扫描与落库分开，这里只串起来并合并进本拍 runs。 */
function adoptCursorComposers(
  opts: { hub: FeedDb; runs: RunService; registry: Registry },
  localId: string,
  cursorDb: FeedDb,
  runs: RunLite[],
): RunLite[] {
  const machine = opts.registry.getMachine(localId);
  const openWorkspaces = machine ? (JSON.parse(machine.open_workspaces || "[]") as string[]) : [];
  const boundCids = new Set(
    (opts.hub.query(
      `SELECT conversation_id AS cid FROM runs
       WHERE machine_id=?1 AND archived_at IS NULL AND conversation_id IS NOT NULL`,
    ).all(localId) as { cid: string }[]).map((r) => r.cid),
  );
  const pendingWorkspaces = runs
    .filter((r) => !r.conversation_id && (
      r.status === "dispatched" || r.status === "binding" || r.end_reason === "BIND_TIMEOUT"
    ))
    .map((r) => r.workspace_root);

  const next = [...runs];
  for (const c of listAdoptCandidates(cursorDb, { openWorkspaces, boundCids, pendingWorkspaces })) {
    const adopted = opts.runs.adoptFromCursorComposer({
      machineId: localId,
      workspaceRoot: c.workspaceRoot,
      conversationId: c.conversationId,
      prompt: c.prompt,
      generationId: c.generationId,
    });
    if ("error" in adopted) {
      console.warn(`composer-db adopt skip ${c.conversationId} ${adopted.error}`);
      continue;
    }
    const run = adopted.run as RunLite;
    console.log(`composer-db adopt ${run.id} ${c.conversationId}`);
    boundCids.add(c.conversationId);
    if (!next.some((r) => r.id === run.id)) {
      next.push({
        id: run.id,
        workspace_root: run.workspace_root,
        prompt: run.prompt,
        status: run.status,
        conversation_id: run.conversation_id,
        created_at: run.created_at,
        started_at: run.started_at,
        attachments: run.attachments ?? "[]",
        end_reason: run.end_reason,
        live_generation_id: run.live_generation_id,
      });
    }
  }
  return next;
}

export function startComposerFeed(opts: {
  hub: Database;
  runs: RunService;
  sse: SseHub;
  registry: Registry;
  intervalMs?: number;
  cursorPath?: string | null;
}): { stop(): void } {
  const cursors = new Map<string, ComposerCursor>();
  const views = new Map<string, ComposerReadCache>();
  const promptCache = new Map<string, string | null>();
  let cursor: Database | null = null;
  let ticking = false;
  let seq = Date.now() * 1000;
  const nextSeq = () => ++seq;
  const cacheFor = (cid: string): ComposerReadCache => {
    let cache = views.get(cid);
    if (!cache) {
      cache = emptyComposerReadCache();
      views.set(cid, cache);
    }
    return cache;
  };

  const closeCursor = () => {
    try { cursor?.close(); } catch { /* already closed */ }
    cursor = null;
  };

  const open = (): Database | null => {
    if (cursor) return cursor;
    const path = opts.cursorPath === undefined ? cursorDbPath() : opts.cursorPath;
    if (!path || !existsSync(path)) return null;
    try {
      cursor = new Database(path, { readonly: true });
      cursor.exec("PRAGMA cache_size=-32768");
    } catch {
      return null;
    }
    return cursor;
  };

  // Cursor writes state.vscdb in WAL mode. A long-lived readonly bun connection
  // can keep a snapshot from an earlier tick: r-babc191c finished the
  // notification turn at 02:22:16, hub last ingested tools at 02:22:14, and the
  // card stayed running until 02:39:49. Reopening each tick starts a new read
  // snapshot so later commits are visible without waiting for the window to
  // regain focus.
  const refreshCursor = (): Database | null => {
    closeCursor();
    return open();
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
    if (ticking) return;
    ticking = true;
    try {
      tickBody();
    } catch (err) {
      console.error("composer-db tick", err);
      closeCursor();
    } finally {
      ticking = false;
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
    const db = refreshCursor();
    if (!db) return;

    let runs = (opts.hub.query(
      `SELECT id, workspace_root, prompt, status, conversation_id, created_at, started_at, attachments, end_reason, live_generation_id
       FROM runs
       WHERE machine_id=?1 AND archived_at IS NULL
         AND status IN ('dispatched','binding','running','completed','error','aborted','cancelled','unknown')`,
    ).all(localId) as RunLite[]).filter((r) => composerFeedWatches(r));
    const active = new Set(runs.map((r) => r.id));
    for (const id of cursors.keys()) if (!active.has(id)) cursors.delete(id);

    const pending = runs.filter((r) => !r.conversation_id && (
      r.status === "dispatched" || r.status === "binding" || r.end_reason === "BIND_TIMEOUT"
    ));
    if (pending.length) {
      const since = Math.min(...pending.map((r) => composerBindAnchor(r))) - HEADER_CREATED_SKEW_MS;
      const headers = readHeaderCandidates(db, since, promptCache);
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

    // 编排：扫候选人（composerAdopt）→ 落库（RunService）→ 本拍并进盯梢列表。
    runs = adoptCursorComposers(opts, localId, db, runs);

    if (!runs.length) return;

    for (const run of runs) {
      const cid = run.conversation_id;
      if (!cid) continue;
      const cache = cacheFor(cid);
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
      const busy = cheapComposerTreeBusy(db, cid);
      // Busy cards always ingest. Idle skip must not fingerprint every historical bubble.
      let head = cur && !busy && cur.stopped ? readComposerHead(db, cid, cache) : null;
      if (cur && !busy && cur.stopped && head && cur.idleKey === head.idleKey) continue;
      const snap = readComposerView(db, cid, cache);
      if (!snap) continue;
      const children: ComposerView[] = [];
      for (const id of snap.subagentIds) {
        const child = readComposerView(db, id, cacheFor(id));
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
      // 单一入口：终态 ∧ 父∪子 busy → reopen + 武装 Cursor uuid（解闩，避免假转圈/假 loading）。
      const dbBusy = composerTreeBusy(snap, children);
      if (dbBusy && ["completed", "error", "aborted", "cancelled", "unknown"].includes(run.status)) {
        if (opts.runs.reopenWhenDbBusy(run.id, {
          busyConfirmed: true,
          preferredGen: snap.generationId,
        })) {
          run.status = "running";
          const fresh = opts.runs.get(run.id) as { live_generation_id?: string | null } | null;
          if (fresh) run.live_generation_id = fresh.live_generation_id ?? null;
          const latched = cursors.get(run.id) ?? cur;
          if (latched.stopped) {
            const u = unlatchForStopResend(latched, run.live_generation_id);
            cur = u.cursor;
            cursors.set(run.id, cur);
          }
        }
      }
      const planned = planComposerTick(composerTickView(snap, cur), children, cur, run.live_generation_id);
      if (planned.cursor.stopped && !cheapComposerTreeBusy(db, cid)) {
        head = head ?? readComposerHead(db, cid, cache);
        planned.cursor.idleKey = head?.idleKey ?? "";
      } else planned.cursor.idleKey = "";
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
      views.clear();
      promptCache.clear();
      closeCursor();
    },
  };
}
