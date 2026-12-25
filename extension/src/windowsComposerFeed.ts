import { existsSync } from "fs";
import { homedir } from "os";
import { listAdoptCandidates, type AdoptCandidate } from "../../hub/src/composerAdopt";
import {
  cheapComposerTreeBusy, composerTickView, composerTreeBusy, emptyComposerReadCache, emptyCursor, matchComposerByCreatedAt,
  planComposerTick, readComposerHead, readComposerView, readHeaderRows, seedCursor, unlatchForStopResend,
  type ComposerCursor, type ComposerReadCache, type DbEvent,
} from "../../hub/src/composerDb";
import { cursorStateDbPath } from "./askStore";

type Kv = {
  query(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
};

const TERMINAL = new Set(["completed", "error", "aborted", "cancelled", "unknown"]);

export function createWindowsComposerFeed(opts: {
  enabled: boolean | (() => boolean);
  open: () => Promise<{ db: Kv; close: () => void } | null>;
  onBind: (run: { runId: string; workspaceRoot: string; prompt: string; dispatchedAt: number; anchorAt?: number }, conversationId: string) => void;
  onEvent: (runId: string, event: DbEvent) => void;
  /** Hub-issued generation for this run. A steer with no requestId stops on it. */
  liveGenerationId?: (runId: string) => string | null | undefined;
  runState?: (runId: string) => { status: string; endReason?: string | null } | null;
  /** 终态且本机父或子正在忙。返回中台武装后的 live 生成号。 */
  reopenBusy?: (runId: string, generationId: string | null) => Promise<string | null>;
  adoptContext?: () => {
    openWorkspaces: readonly string[];
    boundCids: ReadonlySet<string>;
    pendingWorkspaces: readonly string[];
  };
  onAdopt?: (candidate: AdoptCandidate) => Promise<{ runId: string; liveGenerationId?: string | null } | null>;
}) {
  const pending = new Map<string, { runId: string; workspaceRoot: string; prompt: string; dispatchedAt: number; anchorAt?: number | null }>();
  const cidByRun = new Map<string, string>();
  const cursors = new Map<string, ComposerCursor>();
  const eventCounts = new Map<string, number>();
  const views = new Map<string, ComposerReadCache>();
  const enabled = () => typeof opts.enabled === "function" ? opts.enabled() : opts.enabled;
  const cacheFor = (cid: string): ComposerReadCache => {
    let cache = views.get(cid);
    if (!cache) {
      cache = emptyComposerReadCache();
      views.set(cid, cache);
    }
    return cache;
  };

  return {
    note(run: { runId: string; workspaceRoot: string; prompt: string; dispatchedAt: number; anchorAt?: number }) {
      if (run.anchorAt == null) return;
      pending.set(run.runId, run);
    },
    /**
     * 挂上已知对话。已有游标时不覆盖。
     * restored 来自已有事件。不传则留给 poll：有历史事件数就 seedCursor，没有就空游标。
     */
    watch(runId: string, conversationId: string, restored?: ComposerCursor, priorEvents?: number) {
      if (!enabled() || !conversationId) return;
      if (cidByRun.get(runId) === conversationId && cursors.has(runId)) return;
      cidByRun.set(runId, conversationId);
      if (typeof priorEvents === "number") eventCounts.set(runId, priorEvents);
      if (restored) cursors.set(runId, restored);
    },
    forget(runId: string) {
      pending.delete(runId);
      const cid = cidByRun.get(runId);
      cidByRun.delete(runId);
      cursors.delete(runId);
      eventCounts.delete(runId);
      if (cid) views.delete(cid);
    },
    async poll() {
      if (!enabled() || (pending.size === 0 && cidByRun.size === 0 && !opts.adoptContext)) return;
      const opened = await opts.open();
      if (!opened) return;
      try {
        const bound = new Set(cidByRun.values());
        const waiting = [...pending.values()].filter((run) => !cidByRun.has(run.runId));
        if (waiting.length) {
          const since = Math.min(...waiting.map((run) => run.anchorAt ?? run.dispatchedAt)) - 1_000;
          const headers = readHeaderRows(opened.db, since);
          for (const run of waiting) {
            const cid = matchComposerByCreatedAt(headers, {
              workspaceRoot: run.workspaceRoot,
              createdAt: run.anchorAt ?? run.dispatchedAt,
            }, bound);
            if (!cid) continue;
            bound.add(cid);
            cidByRun.set(run.runId, cid);
            cursors.set(run.runId, emptyCursor());
            opts.onBind(run, cid);
          }
        }
        if (opts.adoptContext && opts.onAdopt) {
          const ctx = opts.adoptContext();
          for (const candidate of listAdoptCandidates(opened.db, ctx)) {
            const adopted = await opts.onAdopt(candidate);
            if (!adopted || cidByRun.has(adopted.runId)) continue;
            cidByRun.set(adopted.runId, candidate.conversationId);
            bound.add(candidate.conversationId);
          }
        }
        for (const [runId, cid] of cidByRun) {
          const cache = cacheFor(cid);
          let cur = cursors.get(runId);
          const busy = cheapComposerTreeBusy(opened.db, cid);
          let head = cur && !busy && cur.stopped ? readComposerHead(opened.db, cid, cache) : null;
          if (cur && head && !busy && cur.stopped && cur.idleKey === head.idleKey) continue;
          const view = readComposerView(opened.db, cid, cache);
          if (!view) continue;
          const children = [];
          for (const id of view.subagentIds) {
            const child = readComposerView(opened.db, id, cacheFor(id));
            if (child) children.push(child);
          }
          if (!cur) cur = seedCursor(view, children, eventCounts.get(runId) ?? 0);
          const state = opts.runState?.(runId) ?? null;
          if (state?.status === "running" && cur.stopped) {
            cur = { ...cur, stopped: false, stopResendCount: 0 };
          }
          let live = opts.liveGenerationId?.(runId) ?? null;
          const terminal = !!state
            && state.endReason !== "OPERATOR_CLOSED"
            && TERMINAL.has(state.status);
          if (terminal && composerTreeBusy(view, children) && opts.reopenBusy) {
            const reopened = await opts.reopenBusy(runId, view.generationId);
            if (reopened) {
              live = reopened;
              if (cur.stopped) cur = unlatchForStopResend(cur, reopened).cursor;
            }
          }
          const planned = planComposerTick(composerTickView(view, cur), children, cur, live);
          if (planned.cursor.stopped && !cheapComposerTreeBusy(opened.db, cid)) {
            head = head ?? readComposerHead(opened.db, cid, cache);
            planned.cursor.idleKey = head?.idleKey ?? "";
          } else planned.cursor.idleKey = "";
          cursors.set(runId, planned.cursor);
          for (const ev of planned.events) opts.onEvent(runId, ev);
        }
      } catch {
        /* locked or half-written cell: next poll retries */
      } finally {
        try { opened.close(); } catch { /* already closed */ }
      }
    },
  };
}

export async function openWindowsComposerDb(platform = process.platform, home = homedir()): Promise<{ db: Kv; close: () => void } | null> {
  const path = cursorStateDbPath(home, platform);
  if (!path || !existsSync(path)) return null;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const sqlite = new DatabaseSync(path, { readOnly: true });
    const db: Kv = {
      query(sql: string) {
        const stmt = sqlite.prepare(sql);
        return {
          all: (...args: unknown[]) => (stmt.all as (...a: unknown[]) => unknown[])(...args),
          get: (...args: unknown[]) => (stmt.get as (...a: unknown[]) => unknown)(...args),
        };
      },
    };
    return { db, close: () => sqlite.close() };
  } catch {
    return null;
  }
}
