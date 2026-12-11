import type { Database } from "bun:sqlite";
import { randomUUID } from "crypto";
import type { InjectRoute, Registry } from "./registry";
import type { SseHub } from "./sse";
import {
  type ConcurrencyLimits,
  clampRunLimit,
  limitsFromEnv,
  normalizePrompt,
  OCCUPYING_STATUSES,
  ACTIVE_STATUSES,
  ENDED_STATUSES,
  TERMINAL_STATUSES,
  INJECTING_STATUSES,
  PROGRESSING_STATUSES,
  sqlStatusIn,
  isStatus,
  canRetryStatus,
  extensionSupportsMultiRunPerWindow,
} from "./concurrency";
import { cursorModelId, parseModelParamValues, resolveModelParams, type CursorModelParamValue } from "../../extension/src/cursorModels";
import { workspacePathIn } from "../../extension/src/workspacePath";
import { BIND_TIMEOUT_MS, WINDOWS_BIND_TIMEOUT_MS } from "../../extension/src/transcriptBind";
import { collisionKey, hasImageMarkers, stripImageMarkers } from "../../extension/src/imageMarkers";
import { BlobStore, parseAttachmentIds, type BlobMeta } from "./blobs";
import { appendRetired, decideArm, decideStop, parseRetiredIds, retiredAfterRearm, isWindowsMachineOs, genOf, stopFromCursorSessionEnd, isResumeStallError } from "./generationOwnership";
import { parsePendingAsk, continueAllowed, optionInAsk, isPlanAsk, mergePendingAskRecord, ASK_TEXT_MAX, ASK_SUBMIT_TIMEOUT_MS } from "./pendingAsk";
import {
  OUTBOUND_LIMIT, QUEUE_DRAIN_MS, hookSubmitPrompt, isCursorProtocolUser, isNotificationOnlyPrompt,
  operatorAlertPrompt, queueModeOf, statusUserPrompt,
} from "./outboundClaim";

type ChosenModel = { id: string; params: CursorModelParamValue[] };

function paramsColumn(params: CursorModelParamValue[] | null | undefined): string | null {
  return params && params.length ? JSON.stringify(params) : null;
}

function paramsFromColumn(raw: string | null | undefined): CursorModelParamValue[] | undefined {
  if (!raw) return undefined;
  try {
    return parseModelParamValues(JSON.parse(raw)) ?? undefined;
  } catch {
    return undefined;
  }
}
import { matchRolloutTurn, parseChatgptRoot, readRollout, rolloutCardText, type RolloutTurn } from "./chatgptDesktop";

const DISPATCH_TIMEOUT_MS = 30_000;
/**
 * 已经看到提交，但没有思考、工具、记录或回复。
 * 跟 30 秒「续聊根本没开始」分开：那条路把 beforeSubmitPrompt 当成活动。
 */
export const SILENT_RUNNING_MS = 5 * 60 * 1000;

export type ToolUseEvent = {
  hook_event_name?: string | null;
  payload?: string | object | null;
};

/**
 * 还有未完成的工具调用：preToolUse 没有对应的 postToolUse / postToolUseFailure。
 * 进行中的工具视为活动，不因 5 分钟没有新事件就标 NO_ACTIVITY。
 */
export function hasOpenToolUse(events: ToolUseEvent[]): boolean {
  const open = new Set<string>();
  let anonymous = 0;
  for (const ev of events) {
    const hook = ev.hook_event_name ?? "";
    if (hook !== "preToolUse" && hook !== "postToolUse" && hook !== "postToolUseFailure") continue;
    let payload: any = ev.payload;
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { payload = null; }
    }
    const id = typeof payload?.bubble_id === "string" && payload.bubble_id.trim()
      ? payload.bubble_id.trim()
      : null;
    if (hook === "preToolUse") {
      if (id) open.add(id);
      else anonymous += 1;
    } else if (id) {
      open.delete(id);
    } else if (anonymous > 0) {
      anonymous -= 1;
    }
  }
  return open.size > 0 || anonymous > 0;
}

/**
 * 带附件的派发静默上限。大图写剪贴板会堵住扩展宿主，这段时间发不出 run.progress。
 * 芯片等待期间进度仍会把 started_at 续上，所以这不是贴图总时长。
 */
const IMAGE_DISPATCH_TIMEOUT_MS = 120_000;

function publicRunError(reason: string): string {
  if (reason === "CDP_UNREACHABLE" || reason.startsWith("CDP_CONNECT_FAIL")) return "CDP_NOT_READY";
  return reason;
}

/** 续聊被拒绝后卡片进异常。上一轮正文还在，详情里仍要看见这一轮没发出去。 */
function followupRejectText(reason: string): string {
  if (reason === "MENTION_CLICK:NO_MENU") return "续聊没有发出去。文件菜单没有出现，这一轮没有提交。";
  if (reason === "MENTION_CLICK:AMBIGUOUS") return "续聊没有发出去。文件菜单对上了不止一条，这一轮没有提交。";
  if (reason.startsWith("MENTION_CLICK")) return "续聊没有发出去。文件没有挂上，这一轮没有提交。";
  if (reason === "CDP_CALL_TIMEOUT" || reason === "CDP_NOT_READY") return "续聊没有发出去。注入没有完成，这一轮没有提交。";
  if (reason === "FOLLOWUP_NOT_STARTED") return "续聊没有发出去。Cursor 没有开始这一轮，没有提交。";
  if (reason === "FOLLOWUP_COMPOSER_UNCONFIRMED") return "续聊没有发出去。没有确认已经打开绑定会话，所以没有发出按键。";
  if (reason === "WORKSPACE_NOT_OPEN") return "续聊没有发出去。工作区窗口不在，这一轮没有提交。";
  return `续聊没有发出去。这一轮没有提交（${reason}）。`;
}

export class RunService {
  private cancelRequested = new Set<string>();
  private promoting = false;
  /**
   * 续聊在被接受之前只是一次尝试。拒绝时卡片进异常，不新写一次完成。
   * prompt 和用户句也要等接受后才落卡。
   */
  private followupRestore = new Map<string, {
    status: string;
    end_reason: string | null;
    prompt: string;
    attachments: string | null;
    ended_at: number | null;
    started_at: number | null;
    live_generation_id: string | null;
    retired_generation_ids: string | null;
  }>();
  private limits: ConcurrencyLimits;
  private sessionEndReplaySeq = new Map<string, number>();

  constructor(
    private db: Database,
    private registry: Registry,
    private sse: SseHub,
    opts: { limits?: ConcurrencyLimits; blobs?: BlobStore } = {},
  ) {
    this.limits = opts.limits ?? limitsFromEnv();
    this.blobs = opts.blobs;
    registry.onMachineOffline = (id) => this.onMachineOffline(id);
  }

  setLimits(next: ConcurrencyLimits): void {
    const maxPerMachine = clampRunLimit(next.maxPerMachine, this.limits.maxPerMachine);
    let maxPerWorkspace = clampRunLimit(next.maxPerWorkspace, this.limits.maxPerWorkspace);
    if (maxPerWorkspace > maxPerMachine) maxPerWorkspace = maxPerMachine;
    this.limits = { maxPerMachine, maxPerWorkspace, multiRunPerWindow: next.multiRunPerWindow };
  }

  limitsSnapshot(): ConcurrencyLimits {
    return { ...this.limits };
  }

  /** Dispatch or follow-up refused before a run row is written. The phone only sees the HTTP error. */
  noteRejected(kind: "create" | "followup", fields: {
    error: string;
    machineId?: string | null;
    workspaceRoot?: string | null;
    attachmentCount: number;
    runId?: string | null;
  }): void {
    this.audit("hub", "run.reject", fields.runId || fields.machineId || "*", {
      via: kind,
      error: fields.error,
      machineId: fields.machineId ?? null,
      workspaceRoot: fields.workspaceRoot ?? null,
      attachmentCount: fields.attachmentCount,
    });
  }

  private blobs?: BlobStore;
  private pendingFollowupPrompt = new Map<string, { prompt: string; attachmentIds: string[] }>();
  private askInFlight = new Set<string>();
  private askTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** 大图 DISPATCH_TIMEOUT 的第一次重试只把卡收回派发中，不再发 run.start。 */
  private imageDispatchWaits = new Set<string>();

  private terminal(status: string): boolean {
    return isStatus(status, ENDED_STATUSES);
  }

  private wsAttachments(ids: string[]): BlobMeta[] | undefined {
    if (!this.blobs || ids.length === 0) return undefined;
    const { items } = this.blobs.metas(ids);
    return items;
  }

  private audit(actor: string, action: string, target: string, payload?: object) {
    this.db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,?2,?3,?4,?5)")
      .run(Date.now(), actor, action, target, payload ? JSON.stringify(payload) : null);
  }

  private setStatus(id: string, status: string, extra: Record<string, unknown> = {}, actor = "hub") {
    const sets = ["status=?2"]; const vals: unknown[] = [id, status];
    for (const [k, v] of Object.entries(extra)) { sets.push(`${k}=?${vals.length + 1}`); vals.push(v); }
    if (isStatus(status, ENDED_STATUSES) && !("ended_at" in extra)) {
      sets.push(`ended_at=?${vals.length + 1}`); vals.push(Date.now());
    }
    this.db.query(`UPDATE runs SET ${sets.join(", ")} WHERE id=?1`).run(...vals as any);
    this.blobs?.syncRefsFromRuns();
    if (this.terminal(status) || status !== "running") {
      this.db.query("UPDATE runs SET pending_ask=NULL WHERE id=?1").run(id);
      this.clearAskInFlight(id);
    }
    this.audit(actor, `run.${status}`, id, extra);
    this.sse.broadcast(id, { type: "run.status", runId: id, status });
  }

  private countOccupying(machineId: string, workspaceRoot?: string): number {
    if (workspaceRoot) {
      return (this.db.query(
        `SELECT COUNT(*) AS n FROM runs WHERE machine_id=?1 AND workspace_root=?2 AND status IN (${sqlStatusIn(OCCUPYING_STATUSES)})`,
      ).get(machineId, workspaceRoot) as { n: number }).n;
    }
    return (this.db.query(
      `SELECT COUNT(*) AS n FROM runs WHERE machine_id=?1 AND status IN (${sqlStatusIn(OCCUPYING_STATUSES)})`,
    ).get(machineId) as { n: number }).n;
  }

  private injectSlotCount(machineId: string): number {
    const injectingRuns = (this.db.query(
      `SELECT COUNT(*) AS n FROM runs WHERE machine_id=?1 AND status IN (${sqlStatusIn(INJECTING_STATUSES)})`,
    ).get(machineId) as { n: number }).n;
    const injectingOutbound = (this.db.query(
      `SELECT COUNT(*) AS n FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE r.machine_id=?1 AND o.state='injecting'`,
    ).get(machineId) as { n: number }).n;
    return injectingRuns + injectingOutbound;
  }

  /** 已收下、还没打进 Composer。不占注入槽。 */
  private heldCount(machineId: string): number {
    return (this.db.query(
      `SELECT COUNT(*) AS n FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE r.machine_id=?1 AND o.state='held'`,
    ).get(machineId) as { n: number }).n;
  }

  private nextDispatchSeq(machineId: string): number {
    const runMax = (this.db.query(
      `SELECT COALESCE(MAX(dispatch_seq), 0) AS n FROM runs WHERE machine_id=?1`,
    ).get(machineId) as { n: number }).n;
    const outMax = (this.db.query(
      `SELECT COALESCE(MAX(o.enqueue_seq), 0) AS n FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE r.machine_id=?1`,
    ).get(machineId) as { n: number }).n;
    return Math.max(runMax, outMax) + 1;
  }

  private slotFreeForNewInject(machineId: string): boolean {
    return this.injectSlotCount(machineId) === 0 && this.heldCount(machineId) === 0;
  }

  private hasOutstandingOutbound(runId: string): boolean {
    return !!(this.db.query(
      `SELECT 1 AS n FROM run_outbound WHERE run_id=?1 AND state IN ('queued','steered') LIMIT 1`,
    ).get(runId) as { n: number } | null);
  }

  private unconsumedOutboundCount(runId: string): number {
    return (this.db.query(
      `SELECT COUNT(*) AS n FROM run_outbound WHERE run_id=?1 AND state IN ('injecting','queued','steered','held','sending')`,
    ).get(runId) as { n: number }).n;
  }

  private hasOutboundCollision(runId: string, prompt: string, attachmentIds: string[] = []): boolean {
    const key = normalizePrompt(prompt);
    const rows = this.db.query(
      `SELECT prompt, attachments FROM run_outbound WHERE run_id=?1 AND state IN ('injecting','queued','steered','held','sending')`,
    ).all(runId) as { prompt: string; attachments: string }[];
    if (key) return rows.some((r) => normalizePrompt(r.prompt) === key);
    if (!attachmentIds.length) return false;
    const want = [...attachmentIds].sort().join(",");
    return rows.some((r) => !normalizePrompt(r.prompt) && [...parseAttachmentIds(r.attachments)].sort().join(",") === want);
  }

  private listVisibleOutbound(runId: string): {
    id: string; prompt: string; expected_mode: string; state: string; created_at: number; attachment_ids?: string[];
  }[] {
    const rows = this.db.query(
      `SELECT id, prompt, attachments, expected_mode, state, created_at FROM run_outbound
       WHERE run_id=?1 AND state IN ('injecting','queued','steered','held') ORDER BY id ASC`,
    ).all(runId) as { id: string; prompt: string; attachments: string; expected_mode: string; state: string; created_at: number }[];
    return rows.map((r) => {
      const attachment_ids = parseAttachmentIds(r.attachments);
      return {
        id: r.id,
        prompt: r.prompt,
        expected_mode: r.expected_mode,
        state: r.state,
        created_at: r.created_at,
        ...(attachment_ids.length ? { attachment_ids } : {}),
      };
    });
  }

  /** 已消化的附图也留着，详情把缩略图盖回 transcript 用户句。失败的注入不盖。 */
  private listImageDonors(runId: string): { prompt: string; attachment_ids: string[] }[] {
    const rows = this.db.query(
      `SELECT prompt, attachments FROM run_outbound
       WHERE run_id=?1 AND state IN ('injecting','queued','steered','consumed')
       ORDER BY created_at ASC`,
    ).all(runId) as { prompt: string; attachments: string }[];
    return rows.flatMap((r) => {
      const attachment_ids = parseAttachmentIds(r.attachments);
      return attachment_ids.length ? [{ prompt: r.prompt, attachment_ids }] : [];
    });
  }

  private outboundPrompt(id: string): string {
    const row = this.db.query("SELECT prompt FROM run_outbound WHERE id=?1").get(id) as { prompt: string } | null;
    return typeof row?.prompt === "string" ? row.prompt : "";
  }

  private injectingOutbound(runId: string): {
    id: string; expected_mode: string; state: string;
  } | null {
    return (this.db.query(
      `SELECT id, expected_mode, state FROM run_outbound WHERE run_id=?1 AND state='injecting' ORDER BY id DESC LIMIT 1`,
    ).get(runId) as { id: string; expected_mode: string; state: string } | null) ?? null;
  }

  private broadcastOutbound(runId: string, row: { id: string; state: string; expected_mode: string; prompt: string }) {
    this.sse.broadcast(runId, {
      type: "run.outbound", runId, outboundId: row.id, state: row.state, expected_mode: row.expected_mode, prompt: row.prompt,
    });
  }

  private setOutboundState(id: string, state: string): void {
    const row = this.db.query(
      `SELECT id, run_id, prompt, expected_mode FROM run_outbound WHERE id=?1`,
    ).get(id) as { id: string; run_id: string; prompt: string; expected_mode: string } | null;
    if (!row) return;
    this.db.query("UPDATE run_outbound SET state=?1 WHERE id=?2").run(state, id);
    this.blobs?.syncRefsFromRuns();
    this.broadcastOutbound(row.run_id, { id: row.id, state, expected_mode: row.expected_mode, prompt: row.prompt });
  }

  private failUnconsumedOutbound(runId: string): void {
    const rows = this.db.query(
      `SELECT id FROM run_outbound WHERE run_id=?1 AND state IN ('injecting','queued','steered','held','sending')`,
    ).all(runId) as { id: string }[];
    for (const r of rows) this.setOutboundState(r.id, "failed");
  }

  private failQueuedOutbound(runId: string): void {
    const rows = this.db.query(
      `SELECT id FROM run_outbound WHERE run_id=?1 AND state IN ('queued','steered')`,
    ).all(runId) as { id: string }[];
    for (const r of rows) this.setOutboundState(r.id, "failed");
  }

  private clearDeferredStop(runId: string): void {
    this.db.query("UPDATE runs SET deferred_stop=NULL WHERE id=?1").run(runId);
  }

  private writeDeferredStop(runId: string, payload: any, live: string | null, reason?: string): void {
    const row = this.db.query("SELECT deferred_stop FROM runs WHERE id=?1").get(runId) as { deferred_stop: string | null } | null;
    let drainedAt = Date.now();
    if (row?.deferred_stop) {
      try {
        const prev = JSON.parse(row.deferred_stop);
        if (genOf(prev?.live_generation_id) === genOf(live) && typeof prev?.drained_at === "number") {
          drainedAt = prev.drained_at;
        }
      } catch { /* keep now */ }
    }
    this.db.query("UPDATE runs SET deferred_stop=?1 WHERE id=?2").run(JSON.stringify({
      payload, live_generation_id: live, drained_at: drainedAt, ...(reason ? { reason } : {}),
    }), runId);
  }

  private maybeReplayDeferredStop(runId: string, opts?: { ignoreOpenChildren?: boolean }): void {
    if (this.hasOutstandingOutbound(runId)) return;
    // Open child jsonl is the BG_DRAIN latch until QUEUE_DRAIN_MS. After that,
    // replay even if Cursor never wrote child turn_ended (r-b770619c orphan).
    if (!opts?.ignoreOpenChildren && this.hasOpenSubagentTranscript(runId)) return;
    const row = this.db.query("SELECT deferred_stop, live_generation_id FROM runs WHERE id=?1").get(runId) as {
      deferred_stop: string | null; live_generation_id: string | null;
    } | null;
    if (!row?.deferred_stop) return;
    let snap: { payload: any; live_generation_id?: string | null; reason?: string };
    try { snap = JSON.parse(row.deferred_stop); } catch {
      this.clearDeferredStop(runId);
      return;
    }
    if (genOf(row.live_generation_id) !== genOf(snap.live_generation_id)) {
      this.clearDeferredStop(runId);
      return;
    }
    this.clearDeferredStop(runId);
    this.onStopEvent(runId, snap.payload, { replayDeferred: !!opts?.ignoreOpenChildren });
  }

  claimOutbound(runId: string, promptNorm: string, eventTs: number, opts?: { imageOnly?: boolean }): void {
    if (!promptNorm && !opts?.imageOnly) return;
    const rows = this.db.query(
      `SELECT id, prompt, attachments, state, expected_mode, created_at FROM run_outbound
       WHERE run_id=?1 AND state IN ('injecting','queued','steered') ORDER BY id ASC`,
    ).all(runId) as { id: string; prompt: string; attachments: string; state: string; expected_mode: string; created_at: number }[];
    const hit = rows.find((r) => {
      if (r.created_at > eventTs) return false;
      const stored = stripImageMarkers(r.prompt);
      if (promptNorm) return stored === promptNorm;
      return !stored && parseAttachmentIds(r.attachments).length > 0;
    });
    if (!hit) return;
    const queueTurn = hit.state === "queued" || (hit.state === "injecting" && hit.expected_mode === "queue");
    const run = this.get(runId);
    if (queueTurn && run?.status === "running" && isWindowsMachineOs(this.registry.getMachine(run.machine_id)?.os)) {
      const routed = this.resolveInjectWindow(run, { requireCdp: false });
      if (!routed.ok) return;
      const windowId = routed.windowId;
      const prev = this.db.query(
        "SELECT live_generation_id, retired_generation_ids, deferred_stop FROM runs WHERE id=?1",
      ).get(runId) as { live_generation_id: string | null; retired_generation_ids: string; deferred_stop: string | null };
      const gen = this.attachHubGeneration(runId, "hub_windows");
      const sent = !!(gen && this.registry.sendTo(run.machine_id, windowId, {
        type: "run.generation", runId, generation_id: gen,
      }));
      if (!sent) {
        this.db.query("UPDATE runs SET live_generation_id=?1, retired_generation_ids=?2, deferred_stop=?3 WHERE id=?4")
          .run(prev.live_generation_id, prev.retired_generation_ids, prev.deferred_stop, runId);
        return;
      }
    }
    this.setOutboundState(hit.id, "consumed");
    if (queueTurn || hit.state === "steered") this.clearDeferredStop(runId);
  }

  private hasPromptCollision(machineId: string, workspaceRoot: string, prompt: string, attachmentIds: string[], exceptId?: string): boolean {
    const key = collisionKey(prompt, attachmentIds);
    const rows = this.db.query(
      `SELECT id, prompt, attachments FROM runs WHERE machine_id=?1 AND workspace_root=?2 AND status IN (${sqlStatusIn(OCCUPYING_STATUSES)})`,
    ).all(machineId, workspaceRoot) as { id: string; prompt: string; attachments: string }[];
    return rows.some((r) => r.id !== exceptId && collisionKey(r.prompt, parseAttachmentIds(r.attachments)) === key);
  }

  /**
   * New start = `composer.createNew` in an already-open window (Desk).
   * Do not duplicate the folder into Untitled (Workspace) (2026-09-21 v4).
   * A pending question stays on its own chat and does not hold the window.
   * Old ext / multiRunPerWindow=0 stay one-run-per-window.
   */
  private windowHasProgressing(machineId: string, windowId: string): boolean {
    return !!this.db.query(
      `SELECT id FROM runs WHERE machine_id=?1 AND window_id=?2 AND status IN (${sqlStatusIn(PROGRESSING_STATUSES)}) LIMIT 1`,
    ).get(machineId, windowId);
  }

  private windowCanAcceptStart(machineId: string, windowId: string): boolean {
    if (!this.windowHasProgressing(machineId, windowId)) return true;
    if (!this.limits.multiRunPerWindow) return false;
    return extensionSupportsMultiRunPerWindow(this.registry.windowExtensionVersion(machineId, windowId));
  }

  /** 调试口通可以派任何任务。口不通时，声明了命令提交的窗口可以派文字、文件和图片。 */
  private windowReadyToStart(machineId: string, windowId: string): boolean {
    if (this.registry.windowCdpReady(machineId, windowId) === true) return true;
    return this.registry.windowCommandSubmit(machineId, windowId);
  }

  private windowReadyToFollowup(machineId: string, windowId: string): boolean {
    if (this.registry.windowCdpReady(machineId, windowId) === true) return true;
    return this.registry.windowCommandFollowup(machineId, windowId);
  }

  private findStartWindow(machineId: string, workspaceRoot: string): string | null {
    const ready: string[] = [];
    for (const windowId of this.registry.windowsForWorkspace(machineId, workspaceRoot)) {
      if (!this.windowReadyToStart(machineId, windowId)) continue;
      if (!this.windowCanAcceptStart(machineId, windowId)) continue;
      ready.push(windowId);
    }
    const idle = ready.find((w) => !this.windowHasProgressing(machineId, w));
    return idle ?? ready[0] ?? null;
  }

  private lastOpenWindowAt = new Map<string, number>();

  private requestOpenWindow(machineId: string, workspaceRoot: string): void {
    const key = `${machineId}\n${workspaceRoot}`;
    const now = Date.now();
    if ((this.lastOpenWindowAt.get(key) ?? 0) + 2000 > now) return;
    const win = this.registry.findWindowToOpenWorkspace(machineId, workspaceRoot);
    if (!win) return;
    if (!this.registry.sendTo(machineId, win.windowId, { type: "run.openWindow", workspaceRoot })) return;
    this.lastOpenWindowAt.set(key, now);
    this.audit("hub", "run.openWindow", machineId, { workspaceRoot, windowId: win.windowId });
  }

  promoteNextQueued(machineId: string): void {
    if (this.promoting) return;
    this.promoting = true;
    const toFail: { id: string; error: string }[] = [];
    try {
      if (this.injectSlotCount(machineId) !== 0) return;
      const jobs = this.listInjectJobs(machineId);
      for (const job of jobs) {
        if (this.injectSlotCount(machineId) !== 0) break;
        if (job.kind === "held") {
          if (this.promoteHeld(job.id, machineId)) break;
          continue;
        }
        const row = this.db.query(
          "SELECT * FROM runs WHERE id=?1 AND status='queued'",
        ).get(job.id) as any;
        if (!row) continue;
        const m = this.registry.getMachine(machineId);
        const open = m ? JSON.parse(m.open_workspaces) as string[] : [];
        if (!workspacePathIn(row.workspace_root, open)) {
          const gone = this.absentWorkspace(machineId, row.workspace_root);
          if (gone === "fail") toFail.push({ id: row.id, error: "WORKSPACE_NOT_OPEN" });
          else if (gone === "open") this.requestOpenWindow(machineId, row.workspace_root);
          continue;
        }
        const startWin = this.findStartWindow(machineId, row.workspace_root);
        if (!startWin) continue;
        const now = Date.now();
        this.db.query(`UPDATE runs SET status='dispatched', queued_at=NULL, started_at=?1, window_id=?2 WHERE id=?3`)
          .run(now, startWin, row.id);
        this.audit("hub", "run.dispatched", row.id);
        this.sse.broadcast(row.id, { type: "run.status", runId: row.id, status: "dispatched" });
        this.attachHubGenerationIfWindows(row.id, machineId);
        const live = this.get(row.id);
        this.registry.sendTo(machineId, startWin, this.startMessage(live ?? row, now));
        break;
      }
    } finally {
      this.promoting = false;
    }
    for (const { id, error } of toFail) this.setStatus(id, "error", { end_reason: error });
  }

  private listInjectJobs(machineId: string): { kind: "run" | "held"; id: string; seq: number }[] {
    const runs = this.db.query(
      `SELECT id, COALESCE(dispatch_seq, 0) AS seq FROM runs WHERE machine_id=?1 AND status='queued'`,
    ).all(machineId) as { id: string; seq: number }[];
    const held = this.db.query(
      `SELECT o.id AS id, COALESCE(o.enqueue_seq, 0) AS seq FROM run_outbound o
       JOIN runs r ON r.id=o.run_id WHERE r.machine_id=?1 AND o.state='held'`,
    ).all(machineId) as { id: string; seq: number }[];
    return [
      ...runs.map((row) => ({ kind: "run" as const, id: row.id, seq: row.seq })),
      ...held.map((row) => ({ kind: "held" as const, id: row.id, seq: row.seq })),
    ].sort((a, b) => a.seq - b.seq);
  }

  /** @returns 这一条已经占上注入槽。 */
  private promoteHeld(id: string, machineId: string): boolean {
    const row = this.db.query(
      `SELECT o.id, o.run_id, o.prompt, o.attachments, o.model, o.model_params, r.status, r.machine_id, r.window_id, r.workspace_root, r.conversation_id
       FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE o.id=?1 AND o.state='held'`,
    ).get(id) as {
      id: string; run_id: string; prompt: string; attachments: string; model: string | null; model_params: string | null; status: string;
      machine_id: string; window_id: string | null; workspace_root: string; conversation_id: string | null;
    } | null;
    if (!row) return false;
    const open = JSON.parse(this.registry.getMachine(machineId)?.open_workspaces ?? "[]") as string[];
    if (!workspacePathIn(row.workspace_root, open)) {
      const gone = this.absentWorkspace(machineId, row.workspace_root);
      if (gone === "fail") this.failHeld(row, "WORKSPACE_NOT_OPEN");
      else if (gone === "open") this.requestOpenWindow(machineId, row.workspace_root);
      return false;
    }
    const routed = this.resolveInjectWindow(row, { requireCdp: false });
    if (!routed.ok) return false;
    if (!this.windowReadyToFollowup(row.machine_id, routed.windowId)) return false;
    const attachmentIds = parseAttachmentIds(row.attachments);
    if (row.status === "running") return this.sendLiveFollowup(row, routed.windowId, attachmentIds);
    if (!this.terminal(row.status) || !row.conversation_id) {
      this.failHeld(row, "INVALID_STATE");
      return false;
    }
    // sending：离开等待队列，但附图还要留到 ack。不占注入槽。
    this.setOutboundState(row.id, "sending");
    const run = this.get(row.run_id);
    if (!run) return false;
    const heldModel = cursorModelId(row.model);
    this.dispatchTerminalFollowup(run, row.prompt, attachmentIds, routed.windowId, heldModel
      ? { id: heldModel, params: paramsFromColumn(row.model_params) ?? [] }
      : null);
    return true;
  }

  private failHeld(row: { id: string; run_id: string; prompt: string }, reason: string): void {
    this.setOutboundState(row.id, "failed");
    this.recordFollowupRejection(row.run_id, reason, row.prompt);
  }

  /** 终态续聊已经开始打。删掉等待行，避免广播 failed 把输入框填回来。附图改挂在 runs 上。 */
  private dropSending(runId: string): void {
    this.db.query("DELETE FROM run_outbound WHERE run_id=?1 AND state='sending'").run(runId);
    this.blobs?.syncRefsFromRuns();
  }

  private startMessage(row: { id: string; workspace_root: string; prompt: string; attachments?: string; live_generation_id?: string | null; model?: string | null; model_params?: string | null }, now: number) {
    const attachments = this.wsAttachments(parseAttachmentIds(row.attachments));
    const gen = genOf(row.live_generation_id);
    const model = cursorModelId(row.model);
    const modelParams = paramsFromColumn(row.model_params);
    return {
      type: "run.start" as const,
      runId: row.id,
      workspaceRoot: row.workspace_root,
      prompt: row.prompt,
      dispatchedAt: now,
      ...(attachments && attachments.length ? { attachments } : {}),
      ...(gen ? { generation_id: gen } : {}),
      ...(model ? { model, ...(modelParams ? { modelParams } : {}) } : {}),
    };
  }

  /** 签发本轮 hub generation，扩展合成 stop 回显。 */
  private attachHubGeneration(runId: string, source: "hub_windows" | "hub_unarmed"): string | null {
    const run = this.get(runId);
    if (!run) return null;
    const gen = randomUUID();
    const retired = appendRetired(this.retiredState(run), run.live_generation_id);
    this.persistGeneration(runId, gen, retired);
    this.audit("hub", "GEN_ARMED", runId, { generation_id: gen, source });
    return gen;
  }

  /** Windows 无 BSP：dispatch/start 由 hub 签发。Mac 首轮仍只由 BSP 武装。 */
  private attachHubGenerationIfWindows(runId: string, machineId: string): string | null {
    const os = this.registry.getMachine(machineId)?.os;
    if (!isWindowsMachineOs(os)) return null;
    return this.attachHubGeneration(runId, "hub_windows");
  }

  private chatgptRoots = new Set<string>();

  setChatgptRoots(roots: string[]): void {
    this.chatgptRoots = new Set(roots);
  }

  /** 上一条还没在 rollout 里出现用户句时，下一条继续排队。 */
  private chatgptSendBusy(machineId: string): boolean {
    const row = this.db.query(
      `SELECT id FROM runs WHERE machine_id=?1 AND workspace_root LIKE 'chatgpt:%' AND status IN ('dispatched','binding') LIMIT 1`,
    ).get(machineId);
    return !!row;
  }

  claimChatgptSend(): { id: string; workspace_root: string; prompt: string; chatgpt_thread_id: string | null; attachmentIds: string[] } | null {
    if (this.db.query(
      `SELECT id FROM runs WHERE workspace_root LIKE 'chatgpt:%' AND status='binding' LIMIT 1`,
    ).get()) return null;
    const row = this.db.query(
      `SELECT id, workspace_root, prompt, attachments, chatgpt_thread_id, status FROM runs
       WHERE workspace_root LIKE 'chatgpt:%' AND status IN ('queued','dispatched')
       ORDER BY CASE status WHEN 'dispatched' THEN 0 ELSE 1 END, dispatch_seq ASC LIMIT 1`,
    ).get() as { id: string; workspace_root: string; prompt: string; attachments: string; chatgpt_thread_id: string | null } | null;
    if (!row) return null;
    this.setStatus(row.id, "binding", { started_at: Date.now(), queued_at: null }, "chatgpt");
    return { ...row, attachmentIds: parseAttachmentIds(row.attachments) };
  }

  failChatgpt(runId: string, reason: string): void {
    const run = this.get(runId);
    if (!run || this.terminal(run.status) || run.status === "running") return;
    this.setStatus(runId, "error", { end_reason: reason }, "chatgpt");
  }

  activeChatgptRuns(): { id: string }[] {
    return this.db.query(
      `SELECT id FROM runs WHERE workspace_root LIKE 'chatgpt:%' AND status IN ('binding','running')`,
    ).all() as { id: string }[];
  }

  private createChatgpt(machineId: string, workspaceRoot: string, prompt: string,
                         opts: { attachmentIds?: string[] }) {
    const m = this.registry.getMachine(machineId);
    if (!m || m.status !== "online") return { error: "MACHINE_OFFLINE" };
    if (!this.chatgptRoots.has(workspaceRoot)) return { error: "WORKSPACE_NOT_OPEN" };
    const attachmentIds = opts.attachmentIds ?? [];
    if (this.blobs && attachmentIds.length) {
      const checked = this.blobs.metas(attachmentIds);
      if (checked.error) return { error: checked.error, status: checked.status };
    } else if (attachmentIds.length && !this.blobs) {
      return { error: "ATTACHMENT_NOT_FOUND" };
    }
    if (!normalizePrompt(prompt) && attachmentIds.length === 0) return { error: "EMPTY_PROMPT" };
    if (this.countOccupying(machineId) >= this.limits.maxPerMachine) return { error: "RUN_LIMIT" };
    if (this.countOccupying(machineId, workspaceRoot) >= this.limits.maxPerWorkspace) return { error: "RUN_LIMIT" };
    if (this.hasPromptCollision(machineId, workspaceRoot, prompt, attachmentIds)) return { error: "PROMPT_COLLISION" };
    const nextSeq = this.nextDispatchSeq(machineId);
    const id = `r-${randomUUID()}`;
    const status = this.chatgptSendBusy(machineId) ? "queued" : "dispatched";
    const now = Date.now();
    const attachmentsJson = JSON.stringify(attachmentIds);
    this.db.query(`INSERT INTO runs (id, machine_id, window_id, workspace_root, prompt, status, conversation_id, parent_run_id, created_at, queued_at, dispatch_seq, attachments)
                   VALUES (?1,?2,NULL,?3,?4,?5,NULL,NULL,?6,?7,?8,?9)`)
      .run(id, machineId, workspaceRoot, prompt, status, now, status === "queued" ? now : null, nextSeq, attachmentsJson);
    this.blobs?.syncRefsFromRuns();
    this.audit("operator", "run.create", id, { machineId, workspaceRoot, via: "chatgpt", status });
    const queuePosition = status === "queued"
      ? (this.db.query(`SELECT COUNT(*) AS n FROM runs WHERE machine_id=?1 AND status='queued' AND dispatch_seq<=?2`).get(machineId, nextSeq) as { n: number }).n
      : 0;
    return { run: this.get(id), queuePosition };
  }

  create(machineId: string, workspaceRoot: string, prompt: string,
         opts: { parentRunId?: string; conversationId?: string; via?: "new" | "followup"; attachmentIds?: string[]; model?: string; modelParams?: CursorModelParamValue[] } = {}) {
    if (parseChatgptRoot(workspaceRoot)) return this.createChatgpt(machineId, workspaceRoot, prompt, opts);
    const m = this.registry.getMachine(machineId);
    if (!m || m.status !== "online") return { error: "MACHINE_OFFLINE" };
    if (!workspacePathIn(workspaceRoot, JSON.parse(m.open_workspaces) as string[])) return { error: "WORKSPACE_NOT_OPEN" };
    const windows = this.registry.windowsForWorkspace(machineId, workspaceRoot);
    if (windows.length === 0) return { error: "WORKSPACE_NOT_OPEN" };
    const attachmentIds = opts.attachmentIds ?? [];
    if (!windows.some((w) => this.windowReadyToStart(machineId, w))) {
      return { error: "CDP_NOT_READY" };
    }
    const startWin = this.findStartWindow(machineId, workspaceRoot);
    const win = { windowId: startWin ?? windows[0]! };

    if (this.blobs && attachmentIds.length) {
      const checked = this.blobs.metas(attachmentIds);
      if (checked.error) return { error: checked.error, status: checked.status };
    } else if (attachmentIds.length && !this.blobs) {
      return { error: "ATTACHMENT_NOT_FOUND" };
    }
    if (!normalizePrompt(prompt) && attachmentIds.length === 0) return { error: "EMPTY_PROMPT" };
    const resolved = this.resolveChosen(machineId, opts.model, opts.modelParams);
    if (resolved.error) return { error: resolved.error };
    const chosen = resolved.chosen;

    const occupying = this.countOccupying(machineId);
    if (occupying >= this.limits.maxPerMachine) return { error: "RUN_LIMIT" };
    const occupyingWs = this.countOccupying(machineId, workspaceRoot);
    if (occupyingWs >= this.limits.maxPerWorkspace) return { error: "RUN_LIMIT" };

    if (this.hasPromptCollision(machineId, workspaceRoot, prompt, attachmentIds)) return { error: "PROMPT_COLLISION" };

    if (!this.limits.multiRunPerWindow) {
      const sameWindowActive = this.db.query(
        `SELECT id FROM runs WHERE machine_id=?1 AND window_id=?2 AND status IN (${sqlStatusIn(OCCUPYING_STATUSES)}) LIMIT 1`,
      ).get(machineId, win.windowId);
      if (sameWindowActive) return { error: "WINDOW_BUSY" };
    }

    const nextSeq = this.nextDispatchSeq(machineId);

    const id = `r-${randomUUID()}`;
    const slotFree = this.slotFreeForNewInject(machineId);
    const canStartNow = slotFree && !!startWin;
    const status = canStartNow ? "dispatched" : "queued";
    const now = Date.now();
    const attachmentsJson = JSON.stringify(attachmentIds);
    this.db.query(`INSERT INTO runs (id, machine_id, window_id, workspace_root, prompt, status, conversation_id, parent_run_id, created_at, queued_at, dispatch_seq, attachments, model, model_params)
                   VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)`)
      .run(id, machineId, win.windowId, workspaceRoot, prompt, status, opts.conversationId ?? null, opts.parentRunId ?? null, now, status === "queued" ? now : null, nextSeq, attachmentsJson, chosen?.id ?? null, paramsColumn(chosen?.params));
    this.blobs?.syncRefsFromRuns();
    this.audit("operator", "run.create", id, { machineId, workspaceRoot, via: opts.via ?? "new", status });
    if (status === "dispatched") {
      this.attachHubGenerationIfWindows(id, machineId);
      this.registry.sendTo(machineId, win.windowId, this.startMessage(this.get(id), now));
      this.audit("hub", "run.dispatched", id);
    }
    const queuePosition = status === "queued"
      ? (this.db.query(`SELECT COUNT(*) AS n FROM runs WHERE machine_id=?1 AND status='queued' AND dispatch_seq<=?2`).get(machineId, nextSeq) as { n: number }).n
      : 0;
    return { run: this.get(id), queuePosition };
  }

  /** 派发其实成功、ack 在 WS 抖动里迟到:允许从 DISPATCH_TIMEOUT 误杀收回。 */
  private isFalseDispatchTimeout(run: { status: string; end_reason: string | null }): boolean {
    return run.status === "error" && run.end_reason === "DISPATCH_TIMEOUT";
  }

  private isFalseBindTimeout(run: { status: string; end_reason: string | null }): boolean {
    return run.status === "unknown" && run.end_reason === "BIND_TIMEOUT";
  }

  private denyReviveIfSlotBusy(machineId: string, runId: string): boolean {
    if (this.injectSlotCount(machineId) === 0) return false;
    this.audit("hub", "inject_slot_revive_denied", runId);
    return true;
  }

  submitPromptMatches(run: { prompt: string; attachments?: string }, hookPrompt: string): boolean {
    return this.promptCompatible(run, hookPrompt);
  }

  private promptCompatible(run: { prompt: string; attachments?: string }, hookPrompt: string): boolean {
    const a = stripImageMarkers(hookPrompt);
    const b = stripImageMarkers(run.prompt ?? "");
    const ids = parseAttachmentIds(run.attachments);
    if (a && a === b) return true;
    if (!a && ids.length > 0 && (hasImageMarkers(hookPrompt) || !b)) return true;
    return false;
  }

  /**
   * 其它窗口误转发、runId 为空时:仅当 prompt 与等待中的任务原文一致才挂靠。
   * 同工作区另一对话的闲聊不得 bind。不含 running。
   */
  findAttachableRun(machineId: string, workspaceRoots: string[], prompt?: string): any | null {
    if (typeof prompt !== "string" || workspaceRoots.length === 0) return null;
    const rows = this.db.query(
      `SELECT * FROM runs WHERE machine_id=?1 ORDER BY created_at DESC`,
    ).all(machineId) as any[];
    const hits = rows.filter((r) => {
      if (!workspacePathIn(r.workspace_root, workspaceRoots)) return false;
      if (!isStatus(r.status, INJECTING_STATUSES) && !this.isFalseBindTimeout(r) && !this.isFalseDispatchTimeout(r)) return false;
      return this.promptCompatible(r, prompt);
    });
    return hits.length === 1 ? hits[0] : null;
  }

  /**
   * 扩展贴图/注入未完成时续命 dispatched 时钟。
   * 30s 只杀「上次 progress 之后再无消息」；贴图中途不得 DISPATCH_TIMEOUT。
   */
  onRunProgress(machineId: string, msg: any) {
    const run = this.get(msg.runId);
    if (!run) return;
    const now = Date.now();
    if (run.status === "dispatched") {
      this.db.query("UPDATE runs SET started_at=?1 WHERE id=?2").run(now, run.id);
      this.audit("extension", "run.progress", run.id, { phase: msg.phase ?? null });
      return;
    }
    if (!this.isFalseDispatchTimeout(run)) return;
    if (this.denyReviveIfSlotBusy(machineId, run.id)) return;
    this.setStatus(run.id, "dispatched", { ended_at: null, end_reason: null, started_at: now }, "extension");
    this.audit("extension", "run.progress", run.id, { phase: msg.phase ?? null, revived: true });
  }

  onRunAck(machineId: string, msg: any) {
    const run = this.get(msg.runId);
    if (!run) return;
    if (this.askInFlight.has(run.id)) {
      this.onAnswerAskAck(run.id, msg);
      return;
    }
    const injecting = this.injectingOutbound(run.id);
    if (injecting) {
      if (this.terminal(run.status) || run.status === "running") {
        if (this.terminal(run.status) || msg.status !== "accepted") {
          const failedLive = run.status === "running" && msg.status !== "accepted";
          const prompt = failedLive ? this.outboundPrompt(injecting.id) : "";
          this.setOutboundState(injecting.id, "failed");
          if (failedLive) {
            this.recordFollowupRejection(run.id, msg.reason ?? "REJECTED", prompt);
            // 不落用户句，但卡片仍保留这一句，手机搜索和主文案找得到。
            if (prompt.trim()) this.noteAlertPrompt(run.id, prompt);
            this.sse.broadcast(run.id, { type: "run.status", runId: run.id, status: run.status });
          }
          if (run.status === "running") this.promoteNextQueued(machineId);
          return;
        }
        const next = injecting.expected_mode === "queue" ? "queued" : "steered";
        this.setOutboundState(injecting.id, next);
        if (next === "steered") this.maybeReplayDeferredStop(run.id);
        this.promoteNextQueued(machineId);
        return;
      }
    }
    const recoverable = this.isFalseDispatchTimeout(run);
    if (run.status !== "dispatched" && !recoverable) return;
    if (recoverable && this.denyReviveIfSlotBusy(machineId, run.id)) return;
    if (msg.status === "accepted") {
      this.followupRestore.delete(run.id);
      const pending = this.pendingFollowupPrompt.get(run.id);
      if (pending !== undefined) {
        this.pendingFollowupPrompt.delete(run.id);
        this.db.query("UPDATE runs SET prompt=?1, attachments=?2 WHERE id=?3")
          .run(pending.prompt, JSON.stringify(pending.attachmentIds), run.id);
        this.noteAlertPrompt(run.id, pending.prompt);
        this.blobs?.syncRefsFromRuns();
        this.recordFollowupPrompt(run, pending.prompt, pending.attachmentIds);
      }
      this.dropSending(run.id);
      this.imageDispatchWaits.delete(run.id);
      this.setStatus(run.id, "binding", recoverable
        ? { ended_at: null, end_reason: null, started_at: Date.now() }
        : {}, "extension");
    } else {
      const pending = this.pendingFollowupPrompt.get(run.id);
      this.pendingFollowupPrompt.delete(run.id);
      const prior = this.followupRestore.get(run.id);
      this.followupRestore.delete(run.id);
      this.dropSending(run.id);
      if (prior && run.conversation_id && this.terminal(prior.status)) {
        this.restoreFollowupAttempt(run.id, prior, msg.reason ?? "REJECTED", pending?.prompt, pending?.attachmentIds);
        this.promoteNextQueued(machineId);
        return;
      }
      this.setStatus(run.id, "error", { end_reason: publicRunError(msg.reason ?? "REJECTED") }, "extension");
      this.promoteNextQueued(machineId);
    }
  }

  onRunBound(machineId: string, msg: any) {
    const run = this.get(msg.runId);
    if (!run) return;
    const recoverable = this.isFalseDispatchTimeout(run) || this.isFalseBindTimeout(run);
    if (!isStatus(run.status, INJECTING_STATUSES) && !recoverable) return;
    if (recoverable && this.denyReviveIfSlotBusy(machineId, run.id)) return;
    const cid = typeof msg.conversationId === "string" && msg.conversationId.trim()
      ? msg.conversationId.trim()
      : null;
    if (cid) {
      const other = this.getActiveByConversation(cid);
      if (other && other.id !== run.id) {
        this.onBindAmbiguous(run.id);
        return;
      }
    }
    this.setStatus(run.id, "running", {
      conversation_id: msg.conversationId ?? null,
      transcript_path: msg.transcriptPath ?? null,
      started_at: Date.now(),
      ...(recoverable ? { ended_at: null, end_reason: null } : {}),
    }, "extension");
    this.promoteNextQueued(machineId);
  }

  onBindAmbiguous(runId: string): void {
    const run = this.get(runId);
    if (!run) return;
    if (!isStatus(run.status, INJECTING_STATUSES)) return;
    this.setStatus(run.id, "unknown", { end_reason: "BIND_AMBIGUOUS" }, "extension");
    this.promoteNextQueued(run.machine_id);
  }

  /** Bound window if still connected; else workspace first window. CDP is opt-in, not a third routing rule. */
  private resolveInjectWindow(
    run: { machine_id: string; window_id: string | null; workspace_root: string },
    opts: { requireCdp?: boolean } = {},
  ): InjectRoute {
    const windowId = run.window_id && this.registry.isConnected(run.machine_id, run.window_id)
      ? run.window_id
      : this.registry.findWindowForWorkspace(run.machine_id, run.workspace_root)?.windowId ?? null;
    if (!windowId) return { ok: false, error: "WORKSPACE_NOT_OPEN" };
    if (opts.requireCdp && this.registry.windowCdpReady(run.machine_id, windowId) !== true) {
      return { ok: false, error: "CDP_NOT_READY" };
    }
    return { ok: true, windowId };
  }

  onCancelRequested(runId: string): { error?: string } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    if (run.status === "queued") {
      this.setStatus(runId, "cancelled", { end_reason: "cancelled" }, "operator");
      this.promoteNextQueued(run.machine_id);
      return {};
    }
    if (!(ACTIVE_STATUSES as readonly string[]).includes(run.status)) return { error: "ALREADY_TERMINAL" };
    this.cancelRequested.add(runId);
    this.failUnconsumedOutbound(runId);
    this.clearDeferredStop(runId);
    this.retireLiveGeneration(runId);
    const routed = this.resolveInjectWindow(run, { requireCdp: false });
    const windowId = routed.ok ? routed.windowId : null;
    let sent = false;
    if (windowId && run.conversation_id) {
      if (windowId !== run.window_id) {
        this.db.query("UPDATE runs SET window_id=?1 WHERE id=?2").run(windowId, runId);
      }
      const ask = parsePendingAsk(run.pending_ask);
      if (ask && !isPlanAsk(ask)) {
        this.answerAsk(runId, { request_id: ask.request_id, action: "skip" });
      }
      sent = this.registry.sendTo(run.machine_id, windowId, { type: "run.cancel", runId, conversationId: run.conversation_id });
    } else if (windowId && run.status === "dispatched") {
      // 还没有对话。run.start 已在贴图，不通知的话扩展会继续回车。
      sent = this.registry.sendTo(run.machine_id, windowId, { type: "run.cancel", runId });
    }
    this.audit("operator", "run.cancel.requested", runId, { sent, windowId });
    this.setStatus(runId, "cancelled", { end_reason: "cancelled" }, "operator");
    this.promoteNextQueued(run.machine_id);
    return {};
  }

  private isUserAbort(payload: any): boolean {
    const e = String(payload?.error ?? "");
    return /user aborted/i.test(e) || e === "cancelled" || e === "canceled";
  }

  private retiredState(run: { id: string; retired_generation_ids?: string | null; live_generation_id?: string | null }): string[] {
    const parsed = parseRetiredIds(run.retired_generation_ids);
    if (parsed.parseFailed) this.audit("hub", "RETIRED_PARSE_FAIL", run.id, {});
    return parsed.ids;
  }

  private persistGeneration(runId: string, live: string | null, retired: string[]) {
    const prev = this.db.query("SELECT live_generation_id FROM runs WHERE id=?1").get(runId) as { live_generation_id: string | null } | null;
    if (prev && genOf(prev.live_generation_id) !== genOf(live)) this.clearDeferredStop(runId);
    this.db.query("UPDATE runs SET live_generation_id=?1, retired_generation_ids=?2 WHERE id=?3")
      .run(live, JSON.stringify(retired), runId);
  }

  retireLiveGeneration(runId: string): void {
    const run = this.get(runId);
    if (!run) return;
    const retired = appendRetired(this.retiredState(run), run.live_generation_id);
    this.persistGeneration(runId, null, retired);
  }

  /**
   * Hub gen minted because live was empty, and the generation it replaced has not stopped.
   * A composer BSP of that still-open id may take live back. A gen that already stopped stays retired.
   */
  private liveUnseenForArm(runId: string, live: string | null, retired: string[]): boolean {
    if (!live) return false;
    const last = retired[retired.length - 1];
    if (!last || last === live) return false;
    const seen = this.db.query(
      `SELECT 1 AS n FROM run_events WHERE run_id=?1 AND json_extract(payload, '$.generation_id')=?2 LIMIT 1`,
    ).get(runId, live) as { n: number } | null;
    if (seen) return false;
    const stopped = this.db.query(
      `SELECT 1 AS n FROM run_events WHERE run_id=?1 AND hook_event_name='stop'
       AND json_extract(payload, '$.generation_id')=?2 LIMIT 1`,
    ).get(runId, last) as { n: number } | null;
    return !stopped;
  }

  tryArmLiveGeneration(runId: string, hookEventName: string | null, payload: any, eventCid: unknown): void {
    const run = this.get(runId);
    if (!run || isStatus(run.status, TERMINAL_STATUSES)) return;
    // r-7d236cbc: shell 结束的纯 system_notification 也会进 beforeSubmitPrompt。
    // running 时若 rearm，真轮 gen 被退役，随后 composer 合成的 stop 变成 STOP_GEN_RETIRED。
    // 与 reopenForOwnerGeneration 同一条：没有 user_query 的通知不是操作员续聊。
    if (hookEventName === "beforeSubmitPrompt" && isNotificationOnlyPrompt(payload?.prompt)) {
      this.audit("hub", "GEN_ARMED_SKIP", runId, {
        reason: "notification_only",
        generation_id: payload?.generation_id ?? null,
      });
      return;
    }
    const retired = this.retiredState(run);
    const live = run.live_generation_id ?? null;
    const d = decideArm({
      hookEventName,
      generationId: payload?.generation_id,
      eventCid,
      runConversationId: run.conversation_id,
      liveGenerationId: live,
      retired,
      liveUnseen: this.liveUnseenForArm(runId, live, retired),
    });
    if (d.action === "arm") {
      this.persistGeneration(runId, d.gen, retired.filter((id) => id !== d.gen));
      this.audit("hub", "GEN_ARMED", runId, { generation_id: d.gen });
      return;
    }
    if (d.action === "rearm") {
      this.persistGeneration(runId, d.gen, retiredAfterRearm(retired, d.gen, d.retire));
      this.audit("hub", "GEN_ARMED", runId, { generation_id: d.gen, retired: d.retire });
      return;
    }
    if (d.reason === "already_armed_same") return;
    if (hookEventName === "preToolUse" && (d.reason === "cid_mismatch" || d.reason === "sidecar_gen")) return;
    this.audit("hub", "GEN_ARMED_SKIP", runId, { reason: d.reason, generation_id: payload?.generation_id ?? null });
  }

  private hasHubFollowup(runId: string): boolean {
    const row = this.db.query(
      `SELECT 1 AS n FROM run_events WHERE run_id=?1 AND source='hub' AND hook_event_name='beforeSubmitPrompt' LIMIT 1`,
    ).get(runId) as { n: number } | null;
    return !!row;
  }

  private liveTurnSettled(runId: string, live: string | null): boolean {
    if (!live) return false;
    const row = this.db.query(
      `SELECT 1 AS n FROM run_events WHERE run_id=?1 AND hook_event_name='afterAgentResponse'
       AND json_extract(payload, '$.generation_id')=?2 LIMIT 1`,
    ).get(runId, live) as { n: number } | null;
    return !!row;
  }

  private hasOpenSubagentTranscript(runId: string): boolean {
    const row = this.db.query(
      `SELECT 1 AS n FROM run_events e
       JOIN runs r ON r.id = e.run_id
       WHERE e.run_id=?1 AND e.source='subagent-transcript'
         AND json_extract(e.payload, '$.__subagent_cid') IS NOT NULL
         AND json_extract(e.payload, '$.__subagent_cid') != ''
         AND e.ts >= COALESCE(r.started_at, r.created_at)
         AND NOT EXISTS (
           SELECT 1 FROM run_events t
           WHERE t.run_id=e.run_id AND t.source='subagent-transcript'
             AND json_extract(t.payload, '$.__subagent_cid') = json_extract(e.payload, '$.__subagent_cid')
             AND json_extract(t.payload, '$.type') = 'turn_ended'
         )
       LIMIT 1`,
    ).get(runId) as { n: number } | null;
    return !!row;
  }

  private backgroundDrainHold(runId: string, live: string | null): boolean {
    if (!live) return false;
    const row = this.db.query("SELECT deferred_stop FROM runs WHERE id=?1").get(runId) as { deferred_stop: string | null } | null;
    if (!row?.deferred_stop) return false;
    try {
      const snap = JSON.parse(row.deferred_stop);
      return snap?.reason === "BG_DRAIN" && genOf(snap?.live_generation_id) === live;
    } catch {
      return false;
    }
  }

  private hasOutstandingBackground(runId: string, live: string | null): boolean {
    return this.hasOpenSubagentTranscript(runId) || this.backgroundDrainHold(runId, live);
  }

  /**
   * resume 空转把本卡打成 error 之后，Cursor 会在同一条对话里自动追问并继续跑。
   * 操作员或协议用户句一到就回到 running；内部目录和只有时间戳的空行不算追问。
   * 不在这里签发或退役 generation。
   */
  reopenAfterResumeStall(runId: string, payload: unknown): boolean {
    if (!statusUserPrompt(payload)) return false;
    const run = this.get(runId);
    if (!run || run.status !== "error" || !isResumeStallError(run.end_reason)) return false;
    this.setStatus(runId, "running", { ended_at: null, end_reason: null }, "extension");
    return true;
  }

  /**
   * 终态之后，操作员在 Cursor 里提交的新一轮（beforeSubmitPrompt）要拉回 running，
   * 否则这轮 stop 会在 onStopEvent 入口被丢掉。
   * shell 通知的 preToolUse 比协议用户句早到，不能据此复活；协议句和只有 system_notification 的气泡也不复活。
   * 操作员关闭的卡不复活。卡片标题仍是上次中台写入的 prompt。
   */
  reopenForOwnerGeneration(runId: string, hookEventName: string | null, payload: any, eventCid: unknown): boolean {
    const run = this.get(runId);
    if (!run || run.end_reason === "OPERATOR_CLOSED") return false;
    if (!isStatus(run.status, TERMINAL_STATUSES)) return false;
    if (hookEventName !== "beforeSubmitPrompt") return false;
    if (isNotificationOnlyPrompt(payload?.prompt)) return false;
    const prompt = hookSubmitPrompt(payload);
    if (prompt && isCursorProtocolUser(prompt)) return false;
    const retired = this.retiredState(run);
    const live = run.live_generation_id ?? null;
    const d = decideArm({
      hookEventName,
      generationId: payload?.generation_id,
      eventCid,
      runConversationId: run.conversation_id,
      liveGenerationId: live,
      retired,
      liveUnseen: this.liveUnseenForArm(runId, live, retired),
    });
    if (d.action !== "arm" && d.action !== "rearm") return false;
    // 同一条用户气泡再报一次 beforeSubmitPrompt 是 composer 把 chatGenerationUUID 换了，不是操作员的下一句。
    // 新的一句有新的 bubble_id，仍会拉回运行。
    const bubble = typeof payload?.bubble_id === "string" ? payload.bubble_id.trim() : "";
    if (bubble && this.bubbleAlreadySubmitted(runId, bubble)) return false;
    this.setStatus(runId, "running", { ended_at: null, end_reason: null, started_at: Date.now() }, "extension");
    return true;
  }

  private bubbleAlreadySubmitted(runId: string, bubbleId: string): boolean {
    const row = this.db.query(
      `SELECT 1 AS n FROM run_events
       WHERE run_id=?1 AND hook_event_name='beforeSubmitPrompt'
         AND json_extract(payload, '$.bubble_id')=?2
       LIMIT 1`,
    ).get(runId, bubbleId) as { n: number } | null;
    return !!row;
  }

  /**
   * 心跳超时把仍在跑的 generation 收成 unknown/MACHINE_OFFLINE 之后，
   * 同一条 live generation 还在报 composer/hook 事件，说明对端没停。
   * 拉回 running，随后的 stop 才能进 onStopEvent。不改 live generation，不改 started_at。
   * 别的 generation、这扇窗已有别的占用中任务、BIND_TIMEOUT、操作员关闭都不走这里。
   */
  reopenAfterMachineOffline(runId: string, hookEventName: string | null, payload: any, eventCid: unknown): boolean {
    const run = this.get(runId);
    if (!run || run.status !== "unknown" || run.end_reason !== "MACHINE_OFFLINE") return false;
    const live = genOf(run.live_generation_id);
    const eventGen = genOf(payload?.generation_id);
    if (!live || eventGen !== live) return false;
    const owner = typeof run.conversation_id === "string" ? run.conversation_id : "";
    const cid = typeof eventCid === "string" ? eventCid : "";
    if (owner && cid && cid !== owner && payload?.parent_conversation_id !== owner) return false;
    if (!["preToolUse", "afterAgentThought", "afterAgentResponse", "beforeSubmitPrompt", "stop"].includes(hookEventName ?? "")) {
      return false;
    }
    if (run.window_id) {
      const n = (this.db.query(
        `SELECT COUNT(*) AS n FROM runs
         WHERE machine_id=?1 AND window_id=?2 AND id!=?3 AND status IN (${sqlStatusIn(OCCUPYING_STATUSES)})`,
      ).get(run.machine_id, run.window_id, runId) as { n: number }).n;
      if (n > 0) return false;
    }
    this.setStatus(runId, "running", { ended_at: null, end_reason: null }, "extension");
    return true;
  }

  onStopEvent(runId: string, payload: any, opts?: { replayDeferred?: boolean }) {
    const run = this.get(runId);
    if (!run) return;
    // BIND_TIMEOUT / DISPATCH_TIMEOUT 误杀后真实事件仍可能到达
    const recoverable = this.isFalseBindTimeout(run) || this.isFalseDispatchTimeout(run) || this.isRecoverableResumeStall(run, payload);
    if (!(ACTIVE_STATUSES as readonly string[]).includes(run.status) && !recoverable) return;
    const retired = this.retiredState(run);
    const live = genOf(run.live_generation_id);
    const d = decideStop({
      stopCid: payload?.conversation_id,
      runConversationId: run.conversation_id,
      stopGenerationId: payload?.generation_id,
      liveGenerationId: run.live_generation_id ?? null,
      hasHubFollowup: this.hasHubFollowup(runId),
      retired,
      liveTurnSettled: this.liveTurnSettled(runId, live),
      hasOutstandingOutbound: this.hasOutstandingOutbound(runId),
      hasOutstandingBackground: opts?.replayDeferred ? false : this.hasOutstandingBackground(runId, live),
      stopStatus: payload?.status,
    });
    if (d.action === "ignore") {
      if (d.audit === "QUEUE_DRAIN") this.writeDeferredStop(runId, payload, live);
      if (d.audit === "BG_DRAIN") this.writeDeferredStop(runId, payload, live, "BG_DRAIN");
      this.audit("hub", d.audit, runId, { live: run.live_generation_id ?? null, stop: payload?.generation_id ?? null });
      return;
    }
    if (d.audit === "STOP_NO_GEN_INITIAL") this.audit("hub", "STOP_NO_GEN_INITIAL", runId, {});
    if (d.audit === "STOP_SESSION_GEN") this.audit("hub", "STOP_SESSION_GEN", runId, { live, stop: payload?.generation_id ?? null });
    const s = payload?.status;
    const abortive = s === "aborted" || s === "error" || this.cancelRequested.has(runId);
    if (abortive) {
      this.failUnconsumedOutbound(runId);
      this.clearDeferredStop(runId);
    }
    if (s === "completed" || s === "success") this.setStatus(runId, "completed", { end_reason: "completed" }, "extension");
    else if (s === "aborted") {
      const wasCancel = this.cancelRequested.has(runId);
      this.setStatus(runId, wasCancel ? "cancelled" : "aborted", { end_reason: wasCancel ? "cancelled" : "aborted" }, "extension");
    } else if (s === "error") {
      if (this.cancelRequested.has(runId)) {
        this.setStatus(runId, "cancelled", { end_reason: "cancelled" }, "extension");
      } else if (this.isUserAbort(payload)) {
        this.setStatus(runId, "aborted", { end_reason: "aborted" }, "extension");
      } else {
        this.setStatus(runId, "error", { end_reason: payload?.error ?? "error" }, "extension");
      }
    } else {
      return;
    }
    const keepLive = s === "error"
      && isResumeStallError(payload?.error)
      && !this.cancelRequested.has(runId)
      && !this.isUserAbort(payload);
    if (!keepLive) this.persistGeneration(runId, null, appendRetired(retired, run.live_generation_id));
    this.cancelRequested.delete(runId);
    this.promoteNextQueued(run.machine_id);
  }

  /** 空转已写成 error 且 live 还在。两边 generation 都非空才放行，空对空不进 STOP_NO_GEN_INITIAL。 */
  private isRecoverableResumeStall(
    run: { status: string; end_reason: string | null; live_generation_id?: string | null },
    payload: { generation_id?: unknown },
  ): boolean {
    const live = genOf(run.live_generation_id);
    if (!live || run.status !== "error" || !isResumeStallError(run.end_reason)) return false;
    return genOf(payload?.generation_id) === live;
  }

  /** 套接字刚掉线：等窗口回来。宽限过了或心跳里拿掉工作区：失败。否则请别的窗口打开。 */
  private absentWorkspace(machineId: string, workspaceRoot: string, now = Date.now()): "wait" | "fail" | "open" {
    const gap = this.registry.reloadGap(machineId, workspaceRoot, now);
    if (gap === "waiting") return "wait";
    if (gap === "expired" || this.registry.workspaceDropped(machineId, workspaceRoot)) return "fail";
    return "open";
  }

  sweepTimeouts(now = Date.now()) {
    this.failExpiredReloadHolds(now);
    // 超时锚点 = 最近一次派发时刻:续聊会把 started_at 重置。
    // 若用 created_at,老卡片 followup 后会立刻 BIND_TIMEOUT(真机:created 8:41,续聊 9:05,1s 后进未知)。
    const age = (r: { created_at: number; started_at: number | null }) => now - (r.started_at ?? r.created_at);
    const machines = new Set<string>();
    const d = this.db.query("SELECT id, machine_id, created_at, started_at, attachments FROM runs WHERE status='dispatched'").all() as any[];
    for (const r of d) if (age(r) > this.dispatchSilenceMs(r.attachments)) {
      this.dropSending(r.id);
      this.setStatus(r.id, "error", { end_reason: "DISPATCH_TIMEOUT" });
      machines.add(r.machine_id);
    }
    const b = this.db.query("SELECT id, machine_id, created_at, started_at FROM runs WHERE status='binding'").all() as any[];
    for (const r of b) {
      const os = this.registry.getMachine(r.machine_id)?.os;
      const limit = isWindowsMachineOs(os) ? WINDOWS_BIND_TIMEOUT_MS : BIND_TIMEOUT_MS;
      if (age(r) > limit) {
        this.setStatus(r.id, "unknown", { end_reason: "BIND_TIMEOUT" });
        machines.add(r.machine_id);
      }
    }
    const inj = this.db.query(
      `SELECT o.id, r.machine_id, o.attachments, o.created_at FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE o.state='injecting'`,
    ).all() as { id: string; machine_id: string; attachments: string | null; created_at: number }[];
    for (const r of inj) {
      if (now - r.created_at <= this.dispatchSilenceMs(r.attachments)) continue;
      this.setOutboundState(r.id, "failed");
      machines.add(r.machine_id);
    }
    const drained = this.db.query(
      `SELECT id, deferred_stop FROM runs WHERE deferred_stop IS NOT NULL`,
    ).all() as { id: string; deferred_stop: string }[];
    for (const r of drained) {
      let snap: { drained_at?: number; reason?: string };
      try { snap = JSON.parse(r.deferred_stop); } catch { continue; }
      if (typeof snap.drained_at !== "number" || now - snap.drained_at < QUEUE_DRAIN_MS) continue;
      this.failQueuedOutbound(r.id);
      this.maybeReplayDeferredStop(r.id, { ignoreOpenChildren: snap.reason === "BG_DRAIN" });
    }
    this.replayCursorSessionEndStops();
    this.sweepUnstartedFollowups(now);
    for (const machineId of this.sweepSilentRunning(now)) machines.add(machineId);
    for (const machineId of this.sweepPhantomRearm(now)) machines.add(machineId);
    for (const machineId of this.sweepOrphanRunning()) machines.add(machineId);
    for (const machineId of machines) this.promoteNextQueued(machineId);
  }

  /** 重载宽限过了窗口还没回来：挂起的续聊记失败，输入框可以填回原文。 */
  private failExpiredReloadHolds(now: number): void {
    const rows = this.db.query(
      `SELECT o.id, o.run_id, o.prompt, r.machine_id, r.workspace_root
       FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE o.state='held'`,
    ).all() as { id: string; run_id: string; prompt: string; machine_id: string; workspace_root: string }[];
    for (const row of rows) {
      const open = JSON.parse(this.registry.getMachine(row.machine_id)?.open_workspaces ?? "[]") as string[];
      if (workspacePathIn(row.workspace_root, open)) continue;
      if (this.registry.reloadGap(row.machine_id, row.workspace_root, now) !== "expired") continue;
      this.failHeld(row, "WORKSPACE_NOT_OPEN");
    }
  }

  /**
   * 续聊的 run.bound 先于真实提交把卡片打成 running，ack 随后被挡住。
   * 30 秒内没有新的提交或生成事件，说明 Cursor 没开始这一轮，收回上一轮。
   */
  private sweepUnstartedFollowups(now: number): void {
    const rows = this.db.query(
      `SELECT id, prompt, alert_prompt, started_at, live_generation_id, retired_generation_ids
       FROM runs WHERE status='running'`,
    ).all() as {
      id: string; prompt: string; alert_prompt: string | null; started_at: number | null;
      live_generation_id: string | null; retired_generation_ids: string | null;
    }[];
    for (const row of rows) {
      const started = row.started_at ?? 0;
      if (!started || now - started < DISPATCH_TIMEOUT_MS) continue;
      const since = started - 2_000;
      const activity = this.db.query(
        `SELECT 1 AS n FROM run_events
         WHERE run_id=?1 AND ts>=?2
           AND (hook_event_name IN ('beforeSubmitPrompt','afterAgentThought','afterAgentResponse','preToolUse','postToolUse')
                OR source='transcript')
         LIMIT 1`,
      ).get(row.id, since) as { n: number } | null;
      if (activity) {
        this.followupRestore.delete(row.id);
        this.pendingFollowupPrompt.delete(row.id);
        continue;
      }
      const prior = this.followupRestore.get(row.id);
      const pending = this.pendingFollowupPrompt.get(row.id);
      this.followupRestore.delete(row.id);
      this.pendingFollowupPrompt.delete(row.id);
      if (prior) {
        this.restoreFollowupAttempt(row.id, prior, "FOLLOWUP_NOT_STARTED", pending?.prompt ?? row.alert_prompt ?? undefined);
        continue;
      }
      const attemptGen = genOf(row.live_generation_id);
      if (attemptGen) {
        const retired = appendRetired(parseRetiredIds(row.retired_generation_ids).ids, attemptGen);
        this.db.query(
          `UPDATE runs SET live_generation_id=NULL, retired_generation_ids=?1 WHERE id=?2`,
        ).run(JSON.stringify(retired), row.id);
      }
      this.recordFollowupRejection(row.id, "FOLLOWUP_NOT_STARTED", row.alert_prompt ?? undefined);
      this.setStatus(row.id, "error", { end_reason: "FOLLOWUP_NOT_STARTED" });
    }
  }

  /**
   * 提交已经发生，之后几分钟没有思考、工具、记录或回复。
   * 不等机器离线。问询和还没消化的续发留着。
   */
  private sweepSilentRunning(now: number): string[] {
    const rows = this.db.query(
      `SELECT id, machine_id, created_at, started_at, live_generation_id, retired_generation_ids, pending_ask
       FROM runs WHERE status='running'`,
    ).all() as {
      id: string; machine_id: string; created_at: number; started_at: number | null;
      live_generation_id: string | null; retired_generation_ids: string | null; pending_ask: string | null;
    }[];
    const machines: string[] = [];
    for (const row of rows) {
      if (row.pending_ask && row.pending_ask.trim() && row.pending_ask.trim() !== "null") continue;
      if (this.unconsumedOutboundCount(row.id) > 0) continue;
      const since = (row.started_at ?? row.created_at) - 2_000;
      const bsp = this.db.query(
        `SELECT MAX(ts) AS ts FROM run_events
         WHERE run_id=?1 AND ts>=?2 AND hook_event_name='beforeSubmitPrompt'`,
      ).get(row.id, since) as { ts: number | null } | null;
      if (typeof bsp?.ts !== "number") continue;
      const progress = this.db.query(
        `SELECT MAX(ts) AS ts FROM run_events
         WHERE run_id=?1 AND ts>=?2
           AND COALESCE(hook_event_name, '') NOT IN ('beforeSubmitPrompt', 'sessionStart')`,
      ).get(row.id, since) as { ts: number | null } | null;
      const anchor = Math.max(bsp.ts, typeof progress?.ts === "number" ? progress.ts : 0);
      if (now - anchor < SILENT_RUNNING_MS) continue;
      const tools = this.db.query(
        `SELECT hook_event_name, payload FROM run_events
         WHERE run_id=?1 AND ts>=?2
           AND hook_event_name IN ('preToolUse','postToolUse','postToolUseFailure')
         ORDER BY seq ASC`,
      ).all(row.id, since) as { hook_event_name: string; payload: string }[];
      if (hasOpenToolUse(tools)) continue;
      const retired = appendRetired(parseRetiredIds(row.retired_generation_ids).ids, genOf(row.live_generation_id));
      this.db.query(
        `UPDATE runs SET live_generation_id=NULL, retired_generation_ids=?1 WHERE id=?2`,
      ).run(JSON.stringify(retired), row.id);
      this.setStatus(row.id, "unknown", { end_reason: "NO_ACTIVITY" });
      this.audit("hub", "SWEEP_NO_ACTIVITY", row.id);
      machines.push(row.machine_id);
    }
    return machines;
  }

  /**
   * 已经 stop 过的用户气泡，又被一个新的 chatGenerationUUID 拉回 running。
   * 这个生成号只有那一次提交，工具和正文仍挂在原来的 requestId 上，不会再来匹配的 stop。
   * Windows 的 preToolUse 没有 postToolUse，安静扫描会被未完成工具挡住。
   * 这条生成号安静下来之后，把卡片收回已完成。新事件还在来就继续转。
   */
  private sweepPhantomRearm(now: number): string[] {
    const rows = this.db.query(
      `SELECT id, machine_id, live_generation_id, retired_generation_ids, last_event_at
       FROM runs
       WHERE status='running' AND live_generation_id IS NOT NULL AND trim(live_generation_id)!=''`,
    ).all() as {
      id: string; machine_id: string; live_generation_id: string;
      retired_generation_ids: string | null; last_event_at: number | null;
    }[];
    const machines: string[] = [];
    for (const row of rows) {
      if (typeof row.last_event_at !== "number" || now - row.last_event_at < SILENT_RUNNING_MS) continue;
      const live = row.live_generation_id;
      const bsp = this.db.query(
        `SELECT ts, json_extract(payload, '$.bubble_id') AS bubble
         FROM run_events
         WHERE run_id=?1 AND hook_event_name='beforeSubmitPrompt'
           AND json_extract(payload, '$.generation_id')=?2
         ORDER BY ts ASC LIMIT 1`,
      ).get(row.id, live) as { ts: number; bubble: string | null } | null;
      const bubble = typeof bsp?.bubble === "string" ? bsp.bubble.trim() : "";
      if (!bubble) continue;
      const prior = this.db.query(
        `SELECT json_extract(payload, '$.generation_id') AS gen
         FROM run_events
         WHERE run_id=?1 AND hook_event_name='beforeSubmitPrompt'
           AND json_extract(payload, '$.bubble_id')=?2
           AND json_extract(payload, '$.generation_id')!=?3
           AND ts<?4
         ORDER BY ts DESC LIMIT 1`,
      ).get(row.id, bubble, live, bsp!.ts) as { gen: string | null } | null;
      const priorGen = typeof prior?.gen === "string" ? prior.gen : "";
      if (!priorGen) continue;
      const stopped = this.db.query(
        `SELECT 1 AS n FROM run_events
         WHERE run_id=?1 AND hook_event_name='stop'
           AND json_extract(payload, '$.generation_id')=?2
           AND json_extract(payload, '$.status')='completed'
         LIMIT 1`,
      ).get(row.id, priorGen) as { n: number } | null;
      if (!stopped) continue;
      const body = this.db.query(
        `SELECT 1 AS n FROM run_events
         WHERE run_id=?1 AND json_extract(payload, '$.generation_id')=?2
           AND COALESCE(hook_event_name, '')!='beforeSubmitPrompt'
         LIMIT 1`,
      ).get(row.id, live) as { n: number } | null;
      if (body) continue;
      const retired = appendRetired(parseRetiredIds(row.retired_generation_ids).ids, live);
      this.db.query(
        `UPDATE runs SET live_generation_id=NULL, retired_generation_ids=?1 WHERE id=?2`,
      ).run(JSON.stringify(retired), row.id);
      this.setStatus(row.id, "completed", { end_reason: "completed" }, "hub");
      this.audit("hub", "STOP_PHANTOM_REARM", row.id, { live, prior: priorGen, bubble_id: bubble });
      machines.push(row.machine_id);
    }
    return machines;
  }

  /**
   * live 已被空转退役、卡又被内部用户句拉回 running 时，decideStop 会 STOP_NO_GEN。
   * 这里直接收口，不进 onStopEvent。
   */
  private sweepOrphanRunning(): string[] {
    const rows = this.db.query(
      `SELECT id, machine_id FROM runs
       WHERE status='running' AND (live_generation_id IS NULL OR trim(live_generation_id)='')`,
    ).all() as { id: string; machine_id: string }[];
    const machines: string[] = [];
    for (const r of rows) {
      if (this.unconsumedOutboundCount(r.id) > 0) continue;
      const ended = this.db.query(
        `SELECT seq, payload FROM run_events
         WHERE run_id=?1 AND source='transcript' AND json_extract(payload, '$.type')='turn_ended'
         ORDER BY seq DESC LIMIT 1`,
      ).get(r.id) as { seq: number; payload: string } | null;
      if (!ended) continue;
      let body: { status?: unknown };
      try { body = JSON.parse(ended.payload); } catch { continue; }
      if (body.status !== "success") continue;
      const later = this.db.query(
        `SELECT 1 AS n FROM run_events
         WHERE run_id=?1 AND source='transcript' AND seq>?2
           AND json_extract(payload, '$.role')='user'
           AND instr(payload, '<user_query>') > 0
         LIMIT 1`,
      ).get(r.id, ended.seq) as { n: number } | null;
      if (later) continue;
      this.setStatus(r.id, "completed", { end_reason: "completed" }, "hub");
      this.audit("hub", "STOP_ORPHAN_RUNNING", r.id);
      machines.push(r.machine_id);
    }
    return machines;
  }

  /** Latest Cursor sessionEnd on a live run. `generating` stays busy; teardown maps to stop. */
  private replayCursorSessionEndStops(): void {
    const live = this.db.query(
      `SELECT id FROM runs WHERE status IN (${sqlStatusIn(PROGRESSING_STATUSES)})`,
    ).all() as { id: string }[];
    for (const r of live) {
      const row = this.db.query(
        `SELECT seq, payload FROM run_events
         WHERE run_id=?1 AND hook_event_name='sessionEnd'
         ORDER BY seq DESC LIMIT 1`,
      ).get(r.id) as { seq: number; payload: string } | null;
      if (!row) continue;
      const last = this.sessionEndReplaySeq.get(r.id);
      if (last != null && row.seq <= last) continue;
      this.sessionEndReplaySeq.set(r.id, row.seq);
      let payload: unknown;
      try { payload = JSON.parse(row.payload); } catch { continue; }
      const mapped = stopFromCursorSessionEnd(payload);
      if (mapped) this.onStopEvent(r.id, mapped);
    }
  }

  onMachineOffline(machineId: string) {
    const parked = this.db.query(
      `SELECT o.id, o.run_id, o.prompt, r.status FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE r.machine_id=?1 AND o.state='held'`,
    ).all(machineId) as { id: string; run_id: string; prompt: string; status: string }[];
    for (const row of parked) {
      if (this.terminal(row.status)) this.failHeld(row, "MACHINE_OFFLINE");
    }
    const rows = this.db.query(
      `SELECT id, status FROM runs WHERE machine_id=?1 AND status IN (${sqlStatusIn(OCCUPYING_STATUSES)})`
    ).all(machineId) as any[];
    for (const r of rows) {
      this.failUnconsumedOutbound(r.id);
      this.clearDeferredStop(r.id);
      if (r.status === "queued") this.setStatus(r.id, "cancelled", { end_reason: "MACHINE_OFFLINE" });
      else this.setStatus(r.id, "unknown", { end_reason: "MACHINE_OFFLINE" });
    }
    this.promoteNextQueued(machineId);
  }

  /** 记下最近一条操作员提示词。不改 title，也不改卡片上的 prompt。 */
  noteAlertPrompt(runId: string, raw: unknown): void {
    const text = operatorAlertPrompt(raw);
    if (!text) return;
    this.db.query("UPDATE runs SET alert_prompt=?1 WHERE id=?2 AND IFNULL(alert_prompt,'')!=?1").run(text, runId);
  }

  private latestOperatorPrompt(runId: string): string | null {
    const rows = this.db.query(
      `SELECT payload FROM run_events
       WHERE run_id=?1 AND hook_event_name='beforeSubmitPrompt'
       ORDER BY seq DESC LIMIT 24`,
    ).all(runId) as { payload: string }[];
    for (const row of rows) {
      let payload: any;
      try { payload = JSON.parse(row.payload); } catch { continue; }
      const text = operatorAlertPrompt(payload?.prompt);
      if (text) return text;
    }
    return null;
  }

  /** 旧卡片还没有 alert_prompt 时，从已经落库的用户句补上，避免下一次完成仍报第一句。 */
  private ensureAlertPrompt(row: { id: string; prompt?: string; alert_prompt?: string | null }): string | null {
    const current = typeof row.alert_prompt === "string" ? row.alert_prompt.trim() : "";
    if (current) return current;
    const found = this.latestOperatorPrompt(row.id) || (typeof row.prompt === "string" ? row.prompt.trim() : "");
    if (!found) return null;
    this.db.query("UPDATE runs SET alert_prompt=?1 WHERE id=?2 AND alert_prompt IS NULL").run(found, row.id);
    return found;
  }

  private hydrateRun(row: any): any {
    if (!row) return row;
    const alertPrompt = this.ensureAlertPrompt(row);
    const { deferred_stop: _deferred, ...rest } = row;
    const mode = this.registry.getMachine(row.machine_id)?.queue_message_default_behavior ?? null;
    return {
      ...rest,
      alert_prompt: alertPrompt,
      pending_ask: parsePendingAsk(row.pending_ask),
      outbound: this.listVisibleOutbound(row.id),
      image_donors: this.listImageDonors(row.id),
      queue_message_default_behavior: mode,
      window_connected: !!(row.window_id && this.registry.isConnected(row.machine_id, row.window_id)),
      attachment_items: this.wsAttachments(parseAttachmentIds(row.attachments)) ?? [],
    };
  }

  list(status?: string, machineId?: string, archived?: string) {
    let sql = "SELECT * FROM runs WHERE 1=1"; const args: string[] = [];
    if (status) { sql += " AND status=?"; args.push(status); }
    if (machineId) { sql += " AND machine_id=?"; args.push(machineId); }
    if (archived === "1") sql += " AND archived_at IS NOT NULL";
    else if (archived !== "all") sql += " AND archived_at IS NULL";
    return (this.db.query(sql + " ORDER BY created_at DESC").all(...args) as any[]).map((r) => this.hydrateRun(r));
  }

  /**
   * Codex 后台写完的 rollout。线程号单独存放，不写进 conversation_id。
   * 用户句先绑定；task_complete 才把全文放到这张卡片上。
   */
  noteChatgptRollout(runId: string, jsonl: string): void {
    const run = this.get(runId);
    if (!run || this.terminal(run.status)) return;
    const turns = readRollout(jsonl);
    let threadId = typeof run.chatgpt_thread_id === "string" ? run.chatgpt_thread_id : "";
    let turnId = typeof run.chatgpt_turn_id === "string" ? run.chatgpt_turn_id : "";
    if (!threadId) {
      const notBefore = Number(run.started_at ?? run.created_at ?? 0);
      const hit = matchRolloutTurn(turns, run.prompt ?? "", notBefore);
      if (!hit?.threadId || !hit.turnId) return;
      threadId = hit.threadId;
      turnId = hit.turnId;
      this.db.query("UPDATE runs SET chatgpt_thread_id=?1, chatgpt_turn_id=?2 WHERE id=?3")
        .run(threadId, turnId, runId);
    } else if (!turnId) {
      const notBefore = Number(run.started_at ?? run.created_at ?? 0);
      const hit = matchRolloutTurn(turns.filter((item) => item.threadId === threadId), run.prompt ?? "", notBefore);
      if (!hit?.turnId) return;
      turnId = hit.turnId;
      this.db.query("UPDATE runs SET chatgpt_turn_id=?1 WHERE id=?2").run(turnId, runId);
    }
    const turn = turns.find((item) => item.turnId === turnId && (item.threadId === threadId || item.threadId === ""));
    if (!turn) return;
    this.writeChatgptTranscript(run, turn);
    if (rolloutCardText(turn) != null) {
      this.setStatus(runId, "completed", { end_reason: "completed" }, "chatgpt");
      return;
    }
    if (run.status === "dispatched" || run.status === "binding" || run.status === "queued") {
      this.setStatus(runId, "running", {}, "chatgpt");
    }
  }

  private writeChatgptTranscript(run: { id: string; machine_id: string }, turn: RolloutTurn): void {
    const existing = this.db.query(
      "SELECT payload FROM run_events WHERE run_id=?1 AND source='transcript'",
    ).all(run.id) as { payload: string }[];
    const have = new Set(existing.map((row) => row.payload));
    const rows: { role: "user" | "assistant"; text: string }[] = [];
    if (turn.user) rows.push({ role: "user", text: turn.user });
    const finalText = rolloutCardText(turn);
    if (finalText) rows.push({ role: "assistant", text: finalText });
    for (const row of rows) {
      const payload = JSON.stringify({
        role: row.role,
        message: { content: [{ type: "text", text: row.text }] },
      });
      if (have.has(payload)) continue;
      this.insertTranscript(run, payload);
      have.add(payload);
    }
  }

  private insertTranscript(run: { id: string; machine_id: string }, payload: string): void {
    const maxSeq = (this.db.query("SELECT COALESCE(MAX(seq),0) AS m FROM run_events WHERE run_id=?1").get(run.id) as { m: number }).m;
    const minExt = (this.db.query("SELECT MIN(ext_seq) AS m FROM run_events WHERE machine_id=?1").get(run.machine_id) as { m: number | null }).m;
    const extSeq = minExt == null || minExt >= 0 ? -1 : minExt - 1;
    this.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1,?2,?3,?4,'transcript',NULL,?5,?6,0)`,
    ).run(run.id, maxSeq + 1, run.machine_id, extSeq, payload, Date.now());
  }

  get(id: string): any {
    return this.hydrateRun(this.db.query("SELECT * FROM runs WHERE id=?1").get(id) ?? null);
  }

  getByConversation(cid: string): any {
    return this.hydrateRun(this.db.query("SELECT * FROM runs WHERE conversation_id=?1 ORDER BY created_at DESC LIMIT 1").get(cid) ?? null);
  }

  getActiveByConversation(cid: string): any {
    return this.hydrateRun(this.db.query(
      `SELECT * FROM runs WHERE conversation_id=?1 AND status IN (${sqlStatusIn(ACTIVE_STATUSES)})
       ORDER BY created_at DESC LIMIT 1`,
    ).get(cid) ?? null);
  }

  private clearAskInFlight(id: string): void {
    this.askInFlight.delete(id);
    const t = this.askTimers.get(id);
    if (t) clearTimeout(t);
    this.askTimers.delete(id);
  }

  private onAnswerAskAck(runId: string, msg: any): void {
    this.clearAskInFlight(runId);
    if (msg.status === "accepted") return;
    this.sse.broadcast(runId, {
      type: "run.ask", runId, state: "submit_failed", error: msg.reason ?? "REJECTED",
    });
  }

  applyAskQuestion(runId: string, payload: unknown): void {
    const run = this.get(runId);
    if (!run) return;
    const incoming = parsePendingAsk(payload);
    if (!incoming) return;
    if (run.status !== "running") {
      if (!isPlanAsk(incoming) || run.status !== "completed") return;
      this.setStatus(runId, "running", { ended_at: null, end_reason: null });
    }
    const existing = parsePendingAsk(this.get(runId)?.pending_ask);
    const next = mergePendingAskRecord(existing, incoming);
    this.db.query("UPDATE runs SET pending_ask=?1 WHERE id=?2").run(JSON.stringify(next), runId);
    this.audit("extension", "run.pending_ask", runId, { request_id: next.request_id });
    this.sse.broadcast(runId, { type: "run.status", runId, status: "running" });
  }

  resolveAskQuestion(runId: string, requestId?: unknown): void {
    const run = this.get(runId);
    if (!run) return;
    const pending = parsePendingAsk(run.pending_ask);
    if (!pending) return;
    if (typeof requestId === "string" && requestId && requestId !== pending.request_id) return;
    this.clearAskInFlight(runId);
    this.db.query("UPDATE runs SET pending_ask=NULL WHERE id=?1").run(runId);
    this.sse.broadcast(runId, { type: "run.status", runId, status: run.status });
    this.promoteNextQueued(run.machine_id);
  }

  answerAsk(runId: string, body: any): { error?: string; run?: any; already?: boolean } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    const request_id = typeof body?.request_id === "string" ? body.request_id.trim() : "";
    const ask = parsePendingAsk(run.pending_ask);
    if (!ask) {
      if (request_id && this.wasAskResolved(runId, request_id)) return { already: true };
      return { error: "NO_PENDING_ASK" };
    }
    if (run.status !== "running") return { error: "NO_PENDING_ASK" };
    if (!request_id || request_id !== ask.request_id) return { error: "ASK_MISMATCH" };
    const action = body?.action === "skip" ? "skip"
      : body?.action === "continue" ? "continue"
      : body?.action === "freeform" ? "freeform"
      : "";
    if (!action) return { error: "ASK_INVALID_OPTION" };
    if ((action === "skip" || action === "freeform") && isPlanAsk(ask)) return { error: "ASK_INVALID_OPTION" };
    let answers: { question_id: string; option_ids: string[] }[] = [];
    let text: string | undefined;
    if (action === "continue") {
      if (!continueAllowed(ask)) return { error: "ASK_INVALID_OPTION" };
      const raw = Array.isArray(body?.answers) ? body.answers : [];
      const picked: { question_id: string; option_ids: string[] }[] = [];
      for (const q of ask.questions) {
        const hit = raw.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).question_id === q.id) as Record<string, unknown> | undefined
          ?? (ask.questions.length === 1 ? raw[0] as Record<string, unknown> | undefined : undefined);
        const option_ids = Array.isArray(hit?.option_ids)
          ? hit.option_ids.filter((x): x is string => typeof x === "string" && x.trim() !== "")
          : [];
        if (option_ids.length !== 1) return { error: "ASK_INVALID_OPTION" };
        const chosen = q.options.find((o) => o.id === option_ids[0]);
        const freeform = option_ids[0] === "__freeform__" || chosen?.freeform === true;
        if (!chosen && option_ids[0] !== "__freeform__") return { error: "ASK_INVALID_OPTION" };
        if (freeform) {
          const note = typeof hit?.text === "string" ? hit.text.trim() : "";
          if (!note) return { error: "ASK_TEXT_EMPTY" };
          if (note.length > ASK_TEXT_MAX) return { error: "ASK_TEXT_TOO_LONG" };
          picked.push({ question_id: q.id, option_ids, text: note });
        } else {
          if (!optionInAsk(ask, q.id, option_ids[0])) return { error: "ASK_INVALID_OPTION" };
          picked.push({ question_id: q.id, option_ids });
        }
      }
      answers = picked;
    } else if (action === "freeform") {
      if (!continueAllowed(ask) || ask.questions.length !== 1) return { error: "ASK_INVALID_OPTION" };
      const rawText = typeof body?.text === "string" ? body.text.trim() : "";
      if (!rawText) return { error: "ASK_TEXT_EMPTY" };
      if (rawText.length > ASK_TEXT_MAX) return { error: "ASK_TEXT_TOO_LONG" };
      text = rawText;
    }
    if (this.askInFlight.has(runId)) return { error: "ASK_IN_FLIGHT" };
    const routed = this.resolveInjectWindow(run, { requireCdp: false });
    if (!routed.ok) return { error: routed.error };
    const cdp = this.registry.windowCdpReady(run.machine_id, routed.windowId) === true;
    const keys = this.registry.windowCommandFollowup(run.machine_id, routed.windowId)
      || this.registry.windowCommandAnswerAsk(run.machine_id, routed.windowId);
    const blocked = ask.kind === "plan" ? !cdp : !cdp && !keys;
    if (blocked) return { error: "CDP_NOT_READY" };
    const freeform = action === "freeform"
      ? ask.questions[0]?.options.find((o) => o.freeform === true)
      : undefined;

    this.askInFlight.add(runId);
    const t = setTimeout(() => {
      if (!this.askInFlight.has(runId)) return;
      this.clearAskInFlight(runId);
      this.sse.broadcast(runId, { type: "run.ask", runId, state: "submit_failed", error: "ASK_SUBMIT_FAILED" });
    }, ASK_SUBMIT_TIMEOUT_MS);
    if (typeof (t as any).unref === "function") (t as any).unref();
    this.askTimers.set(runId, t);

    this.registry.sendTo(run.machine_id, routed.windowId, {
      type: "run.answerAsk",
      runId,
      conversationId: run.conversation_id,
      workspaceRoot: run.workspace_root,
      request_id: ask.request_id,
      action,
      answers,
      ...(text ? { text } : {}),
      ...(freeform ? { freeformLetter: freeform.id } : {}),
      ...(ask.kind === "plan" ? { kind: "plan" as const } : {}),
    });
    this.audit("operator", "run.answerAsk", runId, {
      request_id: ask.request_id, action, option_ids: answers[0]?.option_ids ?? [],
    });
    return { run: this.get(runId) };
  }

  private wasAskResolved(runId: string, requestId: string): boolean {
    const rows = this.db.query(
      `SELECT payload FROM run_events WHERE run_id=?1 AND hook_event_name='askQuestionResolved' ORDER BY seq DESC LIMIT 20`,
    ).all(runId) as { payload: string }[];
    return rows.some((r) => {
      try {
        const p = JSON.parse(r.payload);
        return p?.request_id === requestId;
      } catch { return false; }
    });
  }

  /** 拒绝没有提交这一轮。卡片进异常，不记一次新的完成。上一轮 prompt 与对话保留；alert_prompt 留下这次没发出去的句子。 */
  private restoreFollowupAttempt(runId: string, prior: {
    status: string;
    end_reason: string | null;
    prompt: string;
    attachments: string | null;
    ended_at: number | null;
    started_at: number | null;
    live_generation_id: string | null;
    retired_generation_ids: string | null;
  }, reason: string, attemptPrompt?: string, attemptAttachmentIds?: string[]): void {
    const attemptGen = genOf(this.get(runId)?.live_generation_id);
    const retiredBase = parseRetiredIds(prior.retired_generation_ids).ids;
    const retired = attemptGen && attemptGen !== genOf(prior.live_generation_id)
      ? appendRetired(retiredBase, attemptGen)
      : retiredBase;
    const endReason = publicRunError(reason);
    const endedAt = Date.now();
    this.db.query(
      `UPDATE runs SET status='error', end_reason=?1, ended_at=?2, prompt=?3, attachments=?4,
        started_at=?5, live_generation_id=?6, retired_generation_ids=?7 WHERE id=?8`,
    ).run(
      endReason, endedAt, prior.prompt, prior.attachments,
      prior.started_at, prior.live_generation_id, JSON.stringify(retired), runId,
    );
    this.blobs?.syncRefsFromRuns();
    // prompt 回到上一轮已提交的句子；alert_prompt 留下没发出去的这一句，手机看板还能搜到。
    if (typeof attemptPrompt === "string" && attemptPrompt.trim()) this.noteAlertPrompt(runId, attemptPrompt);
    else this.noteAlertPrompt(runId, prior.prompt);
    this.audit("extension", "run.followup.reject", runId, { reason, restored: "error" });
    this.audit("extension", "run.error", runId, { end_reason: endReason });
    this.recordFollowupRejection(runId, reason, attemptPrompt, attemptAttachmentIds);
    this.sse.broadcast(runId, { type: "run.status", runId, status: "error" });
  }

  /** 详情要留下这一行，刷新之后仍然看得到。prompt 给输入框填回原文。 */
  private recordFollowupRejection(runId: string, reason: string, attemptPrompt?: string, attemptAttachmentIds?: string[]): void {
    const run = this.get(runId);
    if (!run) return;
    const maxSeq = (this.db.query("SELECT COALESCE(MAX(seq),0) AS m FROM run_events WHERE run_id=?1").get(runId) as { m: number }).m;
    const minExt = (this.db.query("SELECT MIN(ext_seq) AS m FROM run_events WHERE machine_id=?1").get(run.machine_id) as { m: number | null }).m;
    const extSeq = minExt == null || minExt >= 0 ? -1 : minExt - 1;
    const ts = Date.now();
    const prompt = typeof attemptPrompt === "string" ? attemptPrompt : "";
    const attachmentIds = (attemptAttachmentIds ?? []).filter((id) => typeof id === "string" && id.trim());
    const body = {
      text: followupRejectText(reason),
      reason,
      ...(prompt.trim() ? { prompt } : {}),
      ...(attachmentIds.length ? { attachmentIds } : {}),
    };
    this.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1,?2,?3,?4,'hub','followupRejected',?5,?6,0)`,
    ).run(runId, maxSeq + 1, run.machine_id, extSeq, JSON.stringify(body), ts);
    this.sse.broadcast(runId, {
      type: "run.event", runId, seq: maxSeq + 1, hookEventName: "followupRejected", payload: body, ts,
    });
  }

  /** 续聊被接受之后才落用户句。注入失败不留下这一轮。 */
  private recordFollowupPrompt(run: { id: string; machine_id: string }, prompt: string, attachmentIds: string[] = []): void {
    const maxSeq = (this.db.query("SELECT COALESCE(MAX(seq),0) AS m FROM run_events WHERE run_id=?1").get(run.id) as { m: number }).m;
    const minExt = (this.db.query("SELECT MIN(ext_seq) AS m FROM run_events WHERE machine_id=?1").get(run.machine_id) as { m: number | null }).m;
    const extSeq = minExt == null || minExt >= 0 ? -1 : minExt - 1;
    const ts = Date.now();
    const body = attachmentIds.length ? { prompt, attachmentIds } : { prompt };
    const payload = JSON.stringify(body);
    this.db.query(
      `INSERT INTO run_events (run_id, seq, machine_id, ext_seq, source, hook_event_name, payload, ts, post_terminal)
       VALUES (?1,?2,?3,?4,'hub','beforeSubmitPrompt',?5,?6,0)`,
    ).run(run.id, maxSeq + 1, run.machine_id, extSeq, payload, ts);
    this.sse.broadcast(run.id, {
      type: "run.event", runId: run.id, seq: maxSeq + 1, hookEventName: "beforeSubmitPrompt", payload: body, ts,
    });
  }

  /**
   * Codex 续聊回到同一条线程。不写 conversation_id。旧回合号清掉，下一句用户句才算这一轮。
   */
  private followupChatgpt(
    run: { id: string; machine_id: string; status: string; chatgpt_thread_id?: string | null },
    prompt: string,
    attachmentIds: string[],
  ): { error?: string; run?: any } {
    if (!run.chatgpt_thread_id) return { error: "NO_CONVERSATION" };
    if (this.blobs && attachmentIds.length) {
      const checked = this.blobs.metas(attachmentIds);
      if (checked.error) return { error: checked.error };
    } else if (attachmentIds.length && !this.blobs) {
      return { error: "ATTACHMENT_NOT_FOUND" };
    }
    if (!normalizePrompt(prompt) && attachmentIds.length === 0) return { error: "EMPTY_PROMPT" };
    if (["dispatched", "binding", "queued", "running"].includes(run.status)) return { error: "CONVERSATION_BUSY" };
    this.db.query("UPDATE runs SET chatgpt_turn_id=NULL, prompt=?1, attachments=?2 WHERE id=?3")
      .run(prompt, JSON.stringify(attachmentIds), run.id);
    this.blobs?.syncRefsFromRuns();
    this.recordFollowupPrompt(run, prompt, attachmentIds);
    this.noteAlertPrompt(run.id, prompt);
    const status = this.chatgptSendBusy(run.machine_id) ? "queued" : "dispatched";
    const now = Date.now();
    this.setStatus(run.id, status, {
      ended_at: null,
      end_reason: null,
      started_at: status === "dispatched" ? now : null,
      queued_at: status === "queued" ? now : null,
    }, "chatgpt");
    return { run: this.get(run.id) };
  }

  /**
   * 续聊:同一张卡片回到 dispatched,事件继续追加。不新建 child run。
   * 本卡仍占用中 → CONVERSATION_BUSY。注入槽忙则先记 held，槽空再打。
   * 同工作区其它卡已在 running 不拦：注入串行、生成并行。
   */
  followup(runId: string, prompt: string, attachmentIds: string[] = [], model: string | null = null, modelParams?: CursorModelParamValue[]): { error?: string; run?: any } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    if (parseChatgptRoot(run.workspace_root)) return this.followupChatgpt(run, prompt, attachmentIds);
    const online = this.registry.getMachine(run.machine_id)?.status === "online";
    let chosen: ChosenModel | null = null;
    if (online) {
      const resolved = this.resolveChosen(run.machine_id, model, modelParams);
      if (resolved.error) return { error: resolved.error };
      chosen = resolved.chosen;
    } else if (model) {
      const id = cursorModelId(model);
      if (id) chosen = { id, params: modelParams ?? [] };
    }
    if (!run.conversation_id) return { error: "NO_CONVERSATION" };
    if (run.end_reason === "OPERATOR_CLOSED") return { error: "CLOSED" };
    if (run.status === "running") return this.followupWhileRunning(run, prompt, attachmentIds, chosen);
    if ((OCCUPYING_STATUSES as readonly string[]).includes(run.status)) return { error: "CONVERSATION_BUSY" };
    const ready = this.readyFollowup(run, prompt, attachmentIds);
    if (ready.error) return ready;
    if (ready.hold || !this.slotFreeForNewInject(run.machine_id)) {
      if (this.unconsumedOutboundCount(run.id) >= OUTBOUND_LIMIT) return { error: "OUTBOUND_LIMIT" };
      if (this.hasOutboundCollision(run.id, prompt, attachmentIds)) return { error: "PROMPT_COLLISION" };
      return this.insertHeld(run, prompt, attachmentIds, chosen);
    }
    return this.dispatchTerminalFollowup(run, prompt, attachmentIds, ready.windowId!, chosen);
  }

  private resolveChosen(
    machineId: string,
    model: string | null | undefined,
    params: CursorModelParamValue[] | undefined,
  ): { error?: string; chosen: ChosenModel | null } {
    if (!model) {
      if (params && params.length) return { error: "INVALID", chosen: null };
      return { chosen: null };
    }
    const id = cursorModelId(model);
    const found = id ? this.registry.modelsFor(machineId).find((item) => item.id === id) : undefined;
    if (!found) return { error: "INVALID", chosen: null };
    const resolved = resolveModelParams(found, params);
    if (!resolved) return { error: "INVALID", chosen: null };
    return { chosen: { id: found.id, params: resolved } };
  }

  private followupPayloadError(run: any, prompt: string, attachmentIds: string[]): string | undefined {
    if (this.blobs && attachmentIds.length) {
      const checked = this.blobs.metas(attachmentIds);
      if (checked.error) return checked.error;
    } else if (attachmentIds.length && !this.blobs) {
      return "ATTACHMENT_NOT_FOUND";
    }
    if (!normalizePrompt(prompt) && attachmentIds.length === 0) return "EMPTY_PROMPT";
    if (this.hasPromptCollision(run.machine_id, run.workspace_root, prompt, attachmentIds, run.id)) {
      return "PROMPT_COLLISION";
    }
    return undefined;
  }

  private readyFollowup(run: any, prompt: string, attachmentIds: string[]): { error?: string; windowId?: string; hold?: boolean } {
    const routed = this.resolveInjectWindow(run, { requireCdp: false });
    if (!routed.ok) {
      // 窗口 Reload：套接字先断，新 session 几秒后才 register。先挂起，不要当成工作区已关。
      if (routed.error === "WORKSPACE_NOT_OPEN" && this.registry.reloadGap(run.machine_id, run.workspace_root) === "waiting") {
        const payloadError = this.followupPayloadError(run, prompt, attachmentIds);
        if (payloadError) return { error: payloadError };
        return { hold: true };
      }
      return { error: routed.error };
    }
    if (!this.windowReadyToFollowup(run.machine_id, routed.windowId!)) {
      return { error: "CDP_NOT_READY" };
    }
    const payloadError = this.followupPayloadError(run, prompt, attachmentIds);
    if (payloadError) return { error: payloadError };
    return { windowId: routed.windowId };
  }

  // shortcut: 终态卡上的 held 没有单独的取消按钮，槽空就发出去。要取消再加一笔。
  private insertHeld(run: { id: string; machine_id: string }, prompt: string, attachmentIds: string[], chosen: ChosenModel | null = null) {
    const expected_mode = queueModeOf(this.registry.getMachine(run.machine_id)?.queue_message_default_behavior);
    const id = `o-${randomUUID()}`;
    const seq = this.nextDispatchSeq(run.machine_id);
    this.db.query(
      `INSERT INTO run_outbound (id, run_id, prompt, attachments, expected_mode, state, created_at, enqueue_seq, model, model_params)
       VALUES (?1,?2,?3,?4,?5,'held',?6,?7,?8,?9)`,
    ).run(id, run.id, prompt, JSON.stringify(attachmentIds), expected_mode, Date.now(), seq, chosen?.id ?? null, paramsColumn(chosen?.params));
    this.blobs?.syncRefsFromRuns();
    this.noteAlertPrompt(run.id, prompt);
    this.broadcastOutbound(run.id, { id, state: "held", expected_mode, prompt });
    this.audit("hub", "run.followup.held", run.id, { outboundId: id, prompt: prompt.slice(0, 80) });
    return { run: this.get(run.id) };
  }

  private dispatchTerminalFollowup(run: any, prompt: string, attachmentIds: string[], windowId: string, chosen: ChosenModel | null = null) {
    this.followupRestore.set(run.id, {
      status: run.status,
      end_reason: run.end_reason ?? null,
      prompt: run.prompt,
      attachments: run.attachments ?? null,
      ended_at: run.ended_at ?? null,
      started_at: run.started_at ?? null,
      live_generation_id: run.live_generation_id ?? null,
      retired_generation_ids: run.retired_generation_ids ?? null,
    });
    // 先记下这一句再改状态。状态快照和接口返回都会带上它，手机不用等注入成功或本轮结束。
    this.noteAlertPrompt(run.id, prompt);
    this.setStatus(run.id, "dispatched", {
      ended_at: null, end_reason: null, started_at: Date.now(), window_id: windowId,
    });
    // Mac live 非空不得退役，等 owner BSP rearm。live 已空（含完成后续聊）签发 hub gen：
    // 协议续轮若吞掉 composer BSP，synth stop 会盖上已退役 gen → STOP_GEN_RETIRED 卡死运行中。
    const os = this.registry.getMachine(run.machine_id)?.os;
    if (isWindowsMachineOs(os) || !genOf(run.live_generation_id)) {
      this.attachHubGeneration(run.id, isWindowsMachineOs(os) ? "hub_windows" : "hub_unarmed");
    }
    this.cancelRequested.delete(run.id);
    this.pendingFollowupPrompt.set(run.id, { prompt, attachmentIds });
    const live = this.get(run.id);
    const gen = genOf(live?.live_generation_id);
    this.sendFollowup(live ?? run, windowId, prompt, attachmentIds, gen, false, chosen);
    this.audit("hub", "run.followup", run.id, { prompt: prompt.slice(0, 80) });
    return { run: this.get(run.id) };
  }

  private sendFollowup(
    run: { id: string; machine_id: string; conversation_id: string | null; workspace_root: string },
    windowId: string,
    prompt: string,
    attachmentIds: string[],
    generationId?: string | null,
    live?: boolean,
    chosen?: ChosenModel | null,
  ): void {
    const attachments = this.wsAttachments(attachmentIds);
    this.registry.sendTo(run.machine_id, windowId, {
      type: "run.followup",
      runId: run.id,
      conversationId: run.conversation_id,
      workspaceRoot: run.workspace_root,
      prompt,
      ...(live ? { live: true } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(generationId ? { generation_id: generationId } : {}),
      ...(chosen ? { model: chosen.id, ...(chosen.params.length ? { modelParams: chosen.params } : {}) } : {}),
    });
  }

  private sendLiveFollowup(
    row: { id: string; run_id: string; prompt: string; machine_id: string; conversation_id: string | null; workspace_root: string; model?: string | null; model_params?: string | null },
    windowId: string,
    attachmentIds: string[],
  ): boolean {
    const expected_mode = queueModeOf(this.registry.getMachine(row.machine_id)?.queue_message_default_behavior);
    const now = Date.now();
    this.db.query(
      "UPDATE run_outbound SET state='injecting', expected_mode=?1, created_at=?2 WHERE id=?3",
    ).run(expected_mode, now, row.id);
    this.blobs?.syncRefsFromRuns();
    this.broadcastOutbound(row.run_id, { id: row.id, state: "injecting", expected_mode, prompt: row.prompt });
    this.sendFollowup(
      { id: row.run_id, machine_id: row.machine_id, conversation_id: row.conversation_id, workspace_root: row.workspace_root },
      windowId, row.prompt, attachmentIds, null, true, cursorModelId(row.model)
        ? { id: cursorModelId(row.model)!, params: paramsFromColumn(row.model_params) ?? [] }
        : null,
    );
    this.audit("hub", "run.followup.live", row.run_id, { outboundId: row.id, expected_mode, prompt: row.prompt.slice(0, 80) });
    return true;
  }

  private followupWhileRunning(run: any, prompt: string, attachmentIds: string[], chosen: ChosenModel | null = null): { error?: string; run?: any } {
    if (parsePendingAsk(run.pending_ask)) return { error: "CONVERSATION_BUSY" };
    const ready = this.readyFollowup(run, prompt, attachmentIds);
    if (ready.error) return ready;
    if (this.hasOutboundCollision(run.id, prompt, attachmentIds)) return { error: "PROMPT_COLLISION" };
    if (this.unconsumedOutboundCount(run.id) >= OUTBOUND_LIMIT) return { error: "OUTBOUND_LIMIT" };
    if (ready.hold || !this.slotFreeForNewInject(run.machine_id)) return this.insertHeld(run, prompt, attachmentIds, chosen);
    const expected_mode = queueModeOf(this.registry.getMachine(run.machine_id)?.queue_message_default_behavior);
    const id = `o-${randomUUID()}`;
    const now = Date.now();
    this.db.query(
      `INSERT INTO run_outbound (id, run_id, prompt, attachments, expected_mode, state, created_at, model, model_params)
       VALUES (?1,?2,?3,?4,?5,'injecting',?6,?7,?8)`,
    ).run(id, run.id, prompt, JSON.stringify(attachmentIds), expected_mode, now, chosen?.id ?? null, paramsColumn(chosen?.params));
    this.blobs?.syncRefsFromRuns();
    this.noteAlertPrompt(run.id, prompt);
    this.broadcastOutbound(run.id, { id, state: "injecting", expected_mode, prompt });
    this.sendFollowup(run, ready.windowId!, prompt, attachmentIds, null, true, chosen);
    this.audit("hub", "run.followup.live", run.id, { outboundId: id, expected_mode, prompt: prompt.slice(0, 80) });
    return { run: this.get(run.id) };
  }

  /** 操作员改卡片展示标题。只写 runs.title，不改 prompt / cid，不派发。 */
  rename(runId: string, title: string): { error?: string; run?: any } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    const next = title.trim();
    if (!next) return { error: "EMPTY_PROMPT" };
    this.db.query("UPDATE runs SET title=?1 WHERE id=?2").run(next, runId);
    this.audit("operator", "run.rename", runId, { title: next.slice(0, 80) });
    this.sse.broadcast(runId, { type: "run.status", runId, status: run.status });
    return { run: this.get(runId) };
  }

  /**
   * 最近一次没发出去的续聊。后面已经有用户句时不再用，避免重试盖掉已经提交的一轮。
   * 卡片 prompt 在拒绝时会退回上一轮，重试必须发这一句，不能发退回去的旧文案。
   */
  private rejectedFollowupForRetry(runId: string): { prompt: string; attachmentIds: string[] } | null {
    const rows = this.db.query(
      `SELECT source, hook_event_name, payload FROM run_events WHERE run_id=?1 ORDER BY seq DESC LIMIT 40`,
    ).all(runId) as { source: string; hook_event_name: string | null; payload: string }[];
    for (const row of rows) {
      let payload: any;
      try { payload = JSON.parse(row.payload); } catch { continue; }
      const prompt = typeof payload?.prompt === "string" ? payload.prompt : "";
      if (row.hook_event_name === "beforeSubmitPrompt" && prompt.trim()) return null;
      if (row.source === "transcript" && payload?.role === "user") return null;
      if (row.hook_event_name !== "followupRejected") continue;
      if (!prompt.trim()) return null;
      const attachmentIds = Array.isArray(payload?.attachmentIds)
        ? payload.attachmentIds.filter((id: unknown): id is string => typeof id === "string" && id.trim().length > 0)
        : [];
      return { prompt, attachmentIds };
    }
    return null;
  }

  /**
   * 失败 / 未知 / 中止：同一张卡再跑。
   * 已绑 cid → 当续聊（run.followup）；从未绑定 → 当新派发（run.start）。
   * 刚被拒绝的续聊重发那一句。没有这句时才发卡片上的 prompt。
   */
  retry(runId: string): { error?: string; run?: any } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    if (!canRetryStatus(run.status)) return { error: "INVALID_STATE" };
    const ids = parseAttachmentIds(run.attachments);
    this.audit("operator", "run.retry", runId, { via: run.conversation_id ? "followup" : "start" });
    if (run.conversation_id) {
      const rejected = this.rejectedFollowupForRetry(runId);
      return this.followup(runId, rejected?.prompt ?? run.prompt ?? "", rejected ? rejected.attachmentIds : ids);
    }
    return this.redispatchFailed(run, ids);
  }

  /** 无附件 30s。有附件 120s：大图写剪贴板期间扩展发不出进度。 */
  private dispatchSilenceMs(attachments: unknown): number {
    return parseAttachmentIds(attachments).length > 0 ? IMAGE_DISPATCH_TIMEOUT_MS : DISPATCH_TIMEOUT_MS;
  }

  /**
   * 大图 DISPATCH_TIMEOUT 时 Composer 多半还在解码。第一次重试收回同一张卡、同一代，不发第二轮 run.start。
   * 再超时后再点重试，才退役这一代并重新派发。
   */
  private waitOutImageDispatch(run: { id: string }): { run?: any } {
    const now = Date.now();
    this.imageDispatchWaits.add(run.id);
    this.setStatus(run.id, "dispatched", { ended_at: null, end_reason: null, started_at: now }, "operator");
    this.audit("operator", "run.retry.wait_image", run.id, {});
    return { run: this.get(run.id) };
  }

  private redispatchFailed(run: any, attachmentIds: string[]): { error?: string; run?: any } {
    if (
      run.end_reason === "DISPATCH_TIMEOUT"
      && attachmentIds.length > 0
      && !run.conversation_id
      && !this.imageDispatchWaits.has(run.id)
    ) {
      return this.waitOutImageDispatch(run);
    }
    this.imageDispatchWaits.delete(run.id);
    const m = this.registry.getMachine(run.machine_id);
    if (!m || m.status !== "online") return { error: "MACHINE_OFFLINE" };
    if (!workspacePathIn(run.workspace_root, JSON.parse(m.open_workspaces) as string[])) return { error: "WORKSPACE_NOT_OPEN" };
    const windows = this.registry.windowsForWorkspace(run.machine_id, run.workspace_root);
    if (windows.length === 0) return { error: "WORKSPACE_NOT_OPEN" };
    if (!windows.some((w) => this.windowReadyToStart(run.machine_id, w))) {
      return { error: "CDP_NOT_READY" };
    }
    const startWin = this.findStartWindow(run.machine_id, run.workspace_root);
    const win = { windowId: startWin ?? windows[0]! };
    if (!normalizePrompt(run.prompt ?? "") && attachmentIds.length === 0) return { error: "EMPTY_PROMPT" };
    if (this.countOccupying(run.machine_id) >= this.limits.maxPerMachine) return { error: "RUN_LIMIT" };
    if (this.countOccupying(run.machine_id, run.workspace_root) >= this.limits.maxPerWorkspace) return { error: "RUN_LIMIT" };
    if (this.hasPromptCollision(run.machine_id, run.workspace_root, run.prompt ?? "", attachmentIds, run.id)) {
      return { error: "PROMPT_COLLISION" };
    }
    if (!this.limits.multiRunPerWindow) {
      const sameWindowActive = this.db.query(
        `SELECT id FROM runs WHERE machine_id=?1 AND window_id=?2 AND status IN (${sqlStatusIn(OCCUPYING_STATUSES)}) LIMIT 1`,
      ).get(run.machine_id, win.windowId);
      if (sameWindowActive) return { error: "WINDOW_BUSY" };
    }
    const nextSeq = this.nextDispatchSeq(run.machine_id);
    const slotFree = this.slotFreeForNewInject(run.machine_id);
    const canStartNow = slotFree && !!startWin;
    const now = Date.now();
    this.cancelRequested.delete(run.id);
    this.retireLiveGeneration(run.id);
    if (canStartNow && startWin) {
      this.setStatus(run.id, "dispatched", {
        ended_at: null, end_reason: null, started_at: now, window_id: startWin,
        queued_at: null, dispatch_seq: nextSeq,
      });
      this.attachHubGenerationIfWindows(run.id, run.machine_id);
      const live = this.get(run.id);
      this.registry.sendTo(run.machine_id, startWin, this.startMessage(live ?? run, now));
    } else {
      this.setStatus(run.id, "queued", {
        ended_at: null, end_reason: null, started_at: null, window_id: win.windowId,
        queued_at: now, dispatch_seq: nextSeq,
      });
    }
    return { run: this.get(run.id) };
  }

  /** Operator close: only error/unknown → cancelled (SSE + audit via setStatus). */
  close(runId: string): { error?: string; run?: any } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    if (!["error", "unknown"].includes(run.status)) return { error: "INVALID_STATE" };
    this.setStatus(runId, "cancelled", { end_reason: "OPERATOR_CLOSED" }, "operator");
    return { run: this.get(runId) };
  }

  /** 中台隐藏卡片，不删数据、不碰 Cursor 会话。运行中不可藏。 */
  archive(runId: string): { error?: string; run?: any } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    if ((OCCUPYING_STATUSES as readonly string[]).includes(run.status)) return { error: "INVALID_STATE" };
    if (run.archived_at) return { run };
    this.db.query("UPDATE runs SET archived_at=?1 WHERE id=?2").run(Date.now(), runId);
    this.audit("operator", "run.archive", runId);
    this.sse.broadcast(runId, { type: "run.archived", runId, archived: true });
    return { run: this.get(runId) };
  }

  unarchive(runId: string): { error?: string; run?: any } {
    const run = this.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    this.db.query("UPDATE runs SET archived_at=NULL WHERE id=?1").run(runId);
    this.audit("operator", "run.unarchive", runId);
    this.sse.broadcast(runId, { type: "run.archived", runId, archived: false });
    return { run: this.get(runId) };
  }
}
