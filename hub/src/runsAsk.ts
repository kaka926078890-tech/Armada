/**
 * AskUserQuestion / 计划确认：落库、解除、操作员作答。RunService 持有一个实例并委托过来。
 * in-flight 集合与超时定时器归这里；状态机、窗口路由通过 AskHost 回调 RunService。
 */
import type { Database } from "bun:sqlite";
import type { InjectRoute, Registry } from "./registry";
import type { SseHub } from "./sse";
import {
  parsePendingAsk, continueAllowed, optionInAsk, isPlanAsk, mergePendingAskRecord, ASK_TEXT_MAX, ASK_SUBMIT_TIMEOUT_MS,
} from "./pendingAsk";

export interface AskHost {
  get(id: string): any;
  setStatus(id: string, status: string, extra?: Record<string, unknown>, actor?: string): void;
  audit(actor: string, action: string, target: string, payload?: object): void;
  promoteNextQueued(machineId: string): void;
  resolveInjectWindow(
    run: { machine_id: string; window_id: string | null; workspace_root: string },
    opts?: { requireCdp?: boolean },
  ): InjectRoute;
}

export class AskCoordinator {
  private inFlight = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private db: Database,
    private registry: Registry,
    private sse: SseHub,
    private host: AskHost,
  ) {}

  hasInFlight(id: string): boolean {
    return this.inFlight.has(id);
  }

  clearInFlight(id: string): void {
    this.inFlight.delete(id);
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  onAnswerAck(runId: string, msg: any): void {
    this.clearInFlight(runId);
    if (msg.status === "accepted") return;
    this.sse.broadcast(runId, {
      type: "run.ask", runId, state: "submit_failed", error: msg.reason ?? "REJECTED",
    });
  }

  apply(runId: string, payload: unknown): void {
    const run = this.host.get(runId);
    if (!run) return;
    const incoming = parsePendingAsk(payload);
    if (!incoming) return;
    if (run.status !== "running") {
      if (!isPlanAsk(incoming) || run.status !== "completed") return;
      this.host.setStatus(runId, "running", { ended_at: null, end_reason: null });
    }
    const existing = parsePendingAsk(this.host.get(runId)?.pending_ask);
    const next = mergePendingAskRecord(existing, incoming);
    this.db.query("UPDATE runs SET pending_ask=?1 WHERE id=?2").run(JSON.stringify(next), runId);
    this.host.audit("extension", "run.pending_ask", runId, { request_id: next.request_id });
    this.sse.broadcast(runId, { type: "run.status", runId, status: "running" });
  }

  resolve(runId: string, requestId?: unknown): void {
    const run = this.host.get(runId);
    if (!run) return;
    const pending = parsePendingAsk(run.pending_ask);
    if (!pending) return;
    if (typeof requestId === "string" && requestId && requestId !== pending.request_id) return;
    this.clearInFlight(runId);
    this.db.query("UPDATE runs SET pending_ask=NULL WHERE id=?1").run(runId);
    this.sse.broadcast(runId, { type: "run.status", runId, status: run.status });
    this.host.promoteNextQueued(run.machine_id);
  }

  answer(runId: string, body: any): { error?: string; run?: any; already?: boolean } {
    const run = this.host.get(runId);
    if (!run) return { error: "NOT_FOUND" };
    const request_id = typeof body?.request_id === "string" ? body.request_id.trim() : "";
    const ask = parsePendingAsk(run.pending_ask);
    if (!ask) {
      if (request_id && this.wasResolved(runId, request_id)) return { already: true };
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
    if (this.inFlight.has(runId)) return { error: "ASK_IN_FLIGHT" };
    const routed = this.host.resolveInjectWindow(run, { requireCdp: false });
    if (!routed.ok) return { error: routed.error };
    const cdp = this.registry.windowCdpReady(run.machine_id, routed.windowId) === true;
    const keys = this.registry.windowCommandFollowup(run.machine_id, routed.windowId)
      || this.registry.windowCommandAnswerAsk(run.machine_id, routed.windowId);
    const blocked = ask.kind === "plan" ? !cdp : !cdp && !keys;
    if (blocked) return { error: "CDP_NOT_READY" };
    const freeform = action === "freeform"
      ? ask.questions[0]?.options.find((o) => o.freeform === true)
      : undefined;

    this.inFlight.add(runId);
    const t = setTimeout(() => {
      if (!this.inFlight.has(runId)) return;
      this.clearInFlight(runId);
      this.sse.broadcast(runId, { type: "run.ask", runId, state: "submit_failed", error: "ASK_SUBMIT_FAILED" });
    }, ASK_SUBMIT_TIMEOUT_MS);
    if (typeof (t as any).unref === "function") (t as any).unref();
    this.timers.set(runId, t);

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
    this.host.audit("operator", "run.answerAsk", runId, {
      request_id: ask.request_id, action, option_ids: answers[0]?.option_ids ?? [],
    });
    return { run: this.host.get(runId) };
  }

  private wasResolved(runId: string, requestId: string): boolean {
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
}
