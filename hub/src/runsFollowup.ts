/**
 * 续聊（followup）：尝试快照 / 拒绝回滚 / held 排队 / 实发注入。RunService 持有一个实例并委托过来。
 * followupRestore / pendingFollowupPrompt 两张内存表归这里；状态机、窗口路由、generation 签发
 * 通过 FollowupHost 回调 RunService。
 */
import type { Database } from "bun:sqlite";
import { randomUUID } from "crypto";
import type { InjectRoute, Registry } from "./registry";
import type { SseHub } from "./sse";
import { OCCUPYING_STATUSES, normalizePrompt } from "./concurrency";
import { cursorModelId, parseModelParamValues, type CursorModelParamValue } from "../../extension/src/cursorModels";
import { workspacePathIn } from "../../extension/src/workspacePath";
import type { BlobStore, BlobMeta } from "./blobs";
import { parseAttachmentIds } from "./blobs";
import { appendRetired, parseRetiredIds, genOf, isWindowsMachineOs } from "./generationOwnership";
import { parsePendingAsk } from "./pendingAsk";
import { OUTBOUND_LIMIT, queueModeOf } from "./outboundClaim";
import type { OutboundStore } from "./runsOutbound";

export type ChosenModel = { id: string; params: CursorModelParamValue[] };

export function paramsColumn(params: CursorModelParamValue[] | null | undefined): string | null {
  return params && params.length ? JSON.stringify(params) : null;
}

export function paramsFromColumn(raw: string | null | undefined): CursorModelParamValue[] | undefined {
  if (!raw) return undefined;
  try {
    return parseModelParamValues(JSON.parse(raw)) ?? undefined;
  } catch {
    return undefined;
  }
}

export function publicRunError(reason: string): string {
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

export type FollowupRestoreSnapshot = {
  status: string;
  end_reason: string | null;
  prompt: string;
  attachments: string | null;
  ended_at: number | null;
  started_at: number | null;
  live_generation_id: string | null;
  retired_generation_ids: string | null;
};

export interface FollowupHost {
  get(id: string): any;
  setStatus(id: string, status: string, extra?: Record<string, unknown>, actor?: string): void;
  audit(actor: string, action: string, target: string, payload?: object): void;
  noteAlertPrompt(runId: string, raw: unknown): void;
  clearCancelRequested(runId: string): void;
  attachHubGeneration(runId: string, source: "hub_windows" | "hub_unarmed"): string | null;
  resolveInjectWindow(
    run: { machine_id: string; window_id: string | null; workspace_root: string },
    opts?: { requireCdp?: boolean },
  ): InjectRoute;
  windowReadyToFollowup(machineId: string, windowId: string): boolean;
  hasPromptCollision(machineId: string, workspaceRoot: string, prompt: string, attachmentIds: string[], exceptId?: string): boolean;
  wsAttachments(ids: string[]): BlobMeta[] | undefined;
  terminal(status: string): boolean;
  absentWorkspace(machineId: string, workspaceRoot: string): "wait" | "fail" | "open";
  requestOpenWindow(machineId: string, workspaceRoot: string): void;
}

export class FollowupCoordinator {
  /**
   * 续聊在被接受之前只是一次尝试。拒绝时卡片进异常，不新写一次完成。
   * prompt 和用户句也要等接受后才落卡。
   */
  private followupRestore = new Map<string, FollowupRestoreSnapshot>();
  private pendingFollowupPrompt = new Map<string, { prompt: string; attachmentIds: string[] }>();

  constructor(
    private db: Database,
    private registry: Registry,
    private sse: SseHub,
    private outbound: OutboundStore,
    private host: FollowupHost,
    private blobs?: BlobStore,
  ) {}

  /** 续聊被接受：丢掉回滚快照，把这一句落到卡片和事件流。 */
  acceptAttempt(run: { id: string; machine_id: string }): void {
    this.followupRestore.delete(run.id);
    const pending = this.pendingFollowupPrompt.get(run.id);
    if (pending !== undefined) {
      this.pendingFollowupPrompt.delete(run.id);
      this.db.query("UPDATE runs SET prompt=?1, attachments=?2 WHERE id=?3")
        .run(pending.prompt, JSON.stringify(pending.attachmentIds), run.id);
      this.host.noteAlertPrompt(run.id, pending.prompt);
      this.blobs?.syncRefsFromRuns();
      this.recordFollowupPrompt(run, pending.prompt, pending.attachmentIds);
    }
  }

  /** 续聊被拒绝：取出并清掉这次尝试的快照和 prompt。 */
  takeRejectedAttempt(runId: string): {
    pending?: { prompt: string; attachmentIds: string[] };
    prior?: FollowupRestoreSnapshot;
  } {
    const pending = this.pendingFollowupPrompt.get(runId);
    this.pendingFollowupPrompt.delete(runId);
    const prior = this.followupRestore.get(runId);
    this.followupRestore.delete(runId);
    return { pending, prior };
  }

  /** 拒绝没有提交这一轮。卡片进异常，不记一次新的完成。上一轮 prompt 与对话保留；alert_prompt 留下这次没发出去的句子。 */
  restoreFollowupAttempt(runId: string, prior: FollowupRestoreSnapshot, reason: string, attemptPrompt?: string, attemptAttachmentIds?: string[]): void {
    const attemptGen = genOf(this.host.get(runId)?.live_generation_id);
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
    if (typeof attemptPrompt === "string" && attemptPrompt.trim()) this.host.noteAlertPrompt(runId, attemptPrompt);
    else this.host.noteAlertPrompt(runId, prior.prompt);
    this.host.audit("extension", "run.followup.reject", runId, { reason, restored: "error" });
    this.host.audit("extension", "run.error", runId, { end_reason: endReason });
    this.recordFollowupRejection(runId, reason, attemptPrompt, attemptAttachmentIds);
    this.sse.broadcast(runId, { type: "run.status", runId, status: "error" });
  }

  /** 详情要留下这一行，刷新之后仍然看得到。prompt 给输入框填回原文。 */
  recordFollowupRejection(runId: string, reason: string, attemptPrompt?: string, attemptAttachmentIds?: string[]): void {
    const run = this.host.get(runId);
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
  recordFollowupPrompt(run: { id: string; machine_id: string }, prompt: string, attachmentIds: string[] = []): void {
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
   * 续聊:同一张卡片回到 dispatched,事件继续追加。不新建 child run。
   * 本卡仍占用中 → CONVERSATION_BUSY。注入槽忙则先记 held，槽空再打。
   * 同工作区其它卡已在 running 不拦：注入串行、生成并行。
   * run / chosen 已由 RunService 取好并解析。
   */
  followup(run: any, prompt: string, attachmentIds: string[], chosen: ChosenModel | null): { error?: string; run?: any } {
    if (!run.conversation_id) return { error: "NO_CONVERSATION" };
    if (run.end_reason === "OPERATOR_CLOSED") return { error: "CLOSED" };
    if (run.status === "running") return this.followupWhileRunning(run, prompt, attachmentIds, chosen);
    if ((OCCUPYING_STATUSES as readonly string[]).includes(run.status)) return { error: "CONVERSATION_BUSY" };
    const ready = this.readyFollowup(run, prompt, attachmentIds);
    if (ready.error) return ready;
    if (ready.hold || !this.outbound.slotFreeForNewInject(run.machine_id)) {
      if (this.outbound.unconsumedCount(run.id) >= OUTBOUND_LIMIT) return { error: "OUTBOUND_LIMIT" };
      if (this.outbound.hasCollision(run.id, prompt, attachmentIds)) return { error: "PROMPT_COLLISION" };
      return this.insertHeld(run, prompt, attachmentIds, chosen);
    }
    return this.dispatchTerminalFollowup(run, prompt, attachmentIds, ready.windowId!, chosen);
  }

  /** @returns 这一条已经占上注入槽。 */
  promoteHeld(id: string, machineId: string): boolean {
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
      const gone = this.host.absentWorkspace(machineId, row.workspace_root);
      if (gone === "fail") this.failHeld(row, "WORKSPACE_NOT_OPEN");
      else if (gone === "open") this.host.requestOpenWindow(machineId, row.workspace_root);
      return false;
    }
    const routed = this.host.resolveInjectWindow(row, { requireCdp: false });
    if (!routed.ok) return false;
    if (!this.host.windowReadyToFollowup(row.machine_id, routed.windowId)) return false;
    const attachmentIds = parseAttachmentIds(row.attachments);
    if (row.status === "running") return this.sendLiveFollowup(row, routed.windowId, attachmentIds);
    if (!this.host.terminal(row.status) || !row.conversation_id) {
      this.failHeld(row, "INVALID_STATE");
      return false;
    }
    // sending：离开等待队列，但附图还要留到 ack。不占注入槽。
    this.outbound.setState(row.id, "sending");
    const run = this.host.get(row.run_id);
    if (!run) return false;
    const heldModel = cursorModelId(row.model);
    this.dispatchTerminalFollowup(run, row.prompt, attachmentIds, routed.windowId, heldModel
      ? { id: heldModel, params: paramsFromColumn(row.model_params) ?? [] }
      : null);
    return true;
  }

  failHeld(row: { id: string; run_id: string; prompt: string }, reason: string): void {
    this.outbound.setState(row.id, "failed");
    this.recordFollowupRejection(row.run_id, reason, row.prompt);
  }

  private followupPayloadError(run: any, prompt: string, attachmentIds: string[]): string | undefined {
    if (this.blobs && attachmentIds.length) {
      const checked = this.blobs.metas(attachmentIds);
      if (checked.error) return checked.error;
    } else if (attachmentIds.length && !this.blobs) {
      return "ATTACHMENT_NOT_FOUND";
    }
    if (!normalizePrompt(prompt) && attachmentIds.length === 0) return "EMPTY_PROMPT";
    if (this.host.hasPromptCollision(run.machine_id, run.workspace_root, prompt, attachmentIds, run.id)) {
      return "PROMPT_COLLISION";
    }
    return undefined;
  }

  private readyFollowup(run: any, prompt: string, attachmentIds: string[]): { error?: string; windowId?: string; hold?: boolean } {
    const routed = this.host.resolveInjectWindow(run, { requireCdp: false });
    if (!routed.ok) {
      // 窗口 Reload：套接字先断，新 session 几秒后才 register。先挂起，不要当成工作区已关。
      if (routed.error === "WORKSPACE_NOT_OPEN" && this.registry.reloadGap(run.machine_id, run.workspace_root) === "waiting") {
        const payloadError = this.followupPayloadError(run, prompt, attachmentIds);
        if (payloadError) return { error: payloadError };
        return { hold: true };
      }
      return { error: routed.error };
    }
    if (!this.host.windowReadyToFollowup(run.machine_id, routed.windowId!)) {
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
    const seq = this.outbound.nextDispatchSeq(run.machine_id);
    this.db.query(
      `INSERT INTO run_outbound (id, run_id, prompt, attachments, expected_mode, state, created_at, enqueue_seq, model, model_params)
       VALUES (?1,?2,?3,?4,?5,'held',?6,?7,?8,?9)`,
    ).run(id, run.id, prompt, JSON.stringify(attachmentIds), expected_mode, Date.now(), seq, chosen?.id ?? null, paramsColumn(chosen?.params));
    this.blobs?.syncRefsFromRuns();
    this.host.noteAlertPrompt(run.id, prompt);
    this.outbound.broadcast(run.id, { id, state: "held", expected_mode, prompt });
    this.host.audit("hub", "run.followup.held", run.id, { outboundId: id, prompt: prompt.slice(0, 80) });
    return { run: this.host.get(run.id) };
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
    this.host.noteAlertPrompt(run.id, prompt);
    this.host.setStatus(run.id, "dispatched", {
      ended_at: null, end_reason: null, started_at: Date.now(), window_id: windowId,
    });
    // Mac live 非空不得退役，等 owner BSP rearm。live 已空（含完成后续聊）签发 hub gen：
    // 协议续轮若吞掉 composer BSP，synth stop 会盖上已退役 gen → STOP_GEN_RETIRED 卡死运行中。
    const os = this.registry.getMachine(run.machine_id)?.os;
    if (isWindowsMachineOs(os) || !genOf(run.live_generation_id)) {
      this.host.attachHubGeneration(run.id, isWindowsMachineOs(os) ? "hub_windows" : "hub_unarmed");
    }
    this.host.clearCancelRequested(run.id);
    this.pendingFollowupPrompt.set(run.id, { prompt, attachmentIds });
    const live = this.host.get(run.id);
    const gen = genOf(live?.live_generation_id);
    this.sendFollowup(live ?? run, windowId, prompt, attachmentIds, gen, false, chosen);
    this.host.audit("hub", "run.followup", run.id, { prompt: prompt.slice(0, 80) });
    return { run: this.host.get(run.id) };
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
    const attachments = this.host.wsAttachments(attachmentIds);
    this.registry.sendTo(run.machine_id, windowId, {
      type: "run.followup",
      runId: run.id,
      conversationId: run.conversation_id,
      workspaceRoot: run.workspace_root,
      prompt,
      expected_mode: queueModeOf(this.registry.getMachine(run.machine_id)?.queue_message_default_behavior),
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
    this.outbound.broadcast(row.run_id, { id: row.id, state: "injecting", expected_mode, prompt: row.prompt });
    this.sendFollowup(
      { id: row.run_id, machine_id: row.machine_id, conversation_id: row.conversation_id, workspace_root: row.workspace_root },
      windowId, row.prompt, attachmentIds, null, true, cursorModelId(row.model)
        ? { id: cursorModelId(row.model)!, params: paramsFromColumn(row.model_params) ?? [] }
        : null,
    );
    this.host.audit("hub", "run.followup.live", row.run_id, { outboundId: row.id, expected_mode, prompt: row.prompt.slice(0, 80) });
    return true;
  }

  private followupWhileRunning(run: any, prompt: string, attachmentIds: string[], chosen: ChosenModel | null = null): { error?: string; run?: any } {
    if (parsePendingAsk(run.pending_ask)) return { error: "CONVERSATION_BUSY" };
    const ready = this.readyFollowup(run, prompt, attachmentIds);
    if (ready.error) return ready;
    if (this.outbound.hasCollision(run.id, prompt, attachmentIds)) return { error: "PROMPT_COLLISION" };
    if (this.outbound.unconsumedCount(run.id) >= OUTBOUND_LIMIT) return { error: "OUTBOUND_LIMIT" };
    if (ready.hold || !this.outbound.slotFreeForNewInject(run.machine_id)) return this.insertHeld(run, prompt, attachmentIds, chosen);
    const expected_mode = queueModeOf(this.registry.getMachine(run.machine_id)?.queue_message_default_behavior);
    const id = `o-${randomUUID()}`;
    const now = Date.now();
    this.db.query(
      `INSERT INTO run_outbound (id, run_id, prompt, attachments, expected_mode, state, created_at, model, model_params)
       VALUES (?1,?2,?3,?4,?5,'injecting',?6,?7,?8)`,
    ).run(id, run.id, prompt, JSON.stringify(attachmentIds), expected_mode, now, chosen?.id ?? null, paramsColumn(chosen?.params));
    this.blobs?.syncRefsFromRuns();
    this.host.noteAlertPrompt(run.id, prompt);
    this.outbound.broadcast(run.id, { id, state: "injecting", expected_mode, prompt });
    this.sendFollowup(run, ready.windowId!, prompt, attachmentIds, null, true, chosen);
    this.host.audit("hub", "run.followup.live", run.id, { outboundId: id, expected_mode, prompt: prompt.slice(0, 80) });
    return { run: this.host.get(run.id) };
  }

  /**
   * 最近一次没发出去的续聊。后面已经有用户句时不再用，避免重试盖掉已经提交的一轮。
   * 卡片 prompt 在拒绝时会退回上一轮，重试必须发这一句，不能发退回去的旧文案。
   */
  rejectedFollowupForRetry(runId: string): { prompt: string; attachmentIds: string[] } | null {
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
}
