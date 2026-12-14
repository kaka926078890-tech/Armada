/**
 * ChatGPT 桌面端（workspace_root = "chatgpt:*"）的 run 生命周期：
 * 创建 / 续聊 / 认领发送 / 失败 / rollout 回写。RunService 持有一个实例并委托过来。
 * 通用状态机、并发计数、碰撞检测通过 ChatgptHost 回调 RunService。
 */
import type { Database } from "bun:sqlite";
import { randomUUID } from "crypto";
import type { Registry } from "./registry";
import { BlobStore, parseAttachmentIds } from "./blobs";
import { normalizePrompt, type ConcurrencyLimits } from "./concurrency";
import { matchRolloutTurn, readRollout, rolloutCardText, type RolloutTurn } from "./chatgptDesktop";
import type { OutboundStore } from "./runsOutbound";

export interface ChatgptHost {
  get(id: string): any;
  setStatus(id: string, status: string, extra?: Record<string, unknown>, actor?: string): void;
  audit(actor: string, action: string, target: string, payload?: object): void;
  terminal(status: string): boolean;
  limits(): ConcurrencyLimits;
  countOccupying(machineId: string, workspaceRoot?: string): number;
  hasPromptCollision(machineId: string, workspaceRoot: string, prompt: string, attachmentIds: string[], exceptId?: string): boolean;
  recordFollowupPrompt(run: { id: string; machine_id: string }, prompt: string, attachmentIds?: string[]): void;
  noteAlertPrompt(runId: string, raw: unknown): void;
}

export class ChatgptCoordinator {
  private roots = new Set<string>();

  constructor(
    private db: Database,
    private registry: Registry,
    private outbound: OutboundStore,
    private host: ChatgptHost,
    private blobs?: BlobStore,
  ) {}

  setRoots(roots: string[]): void {
    this.roots = new Set(roots);
  }

  /** 上一条还没在 rollout 里出现用户句时，下一条继续排队。 */
  sendBusy(machineId: string): boolean {
    const row = this.db.query(
      `SELECT id FROM runs WHERE machine_id=?1 AND workspace_root LIKE 'chatgpt:%' AND status IN ('dispatched','binding') LIMIT 1`,
    ).get(machineId);
    return !!row;
  }

  claimSend(): { id: string; workspace_root: string; prompt: string; chatgpt_thread_id: string | null; attachmentIds: string[] } | null {
    if (this.db.query(
      `SELECT id FROM runs WHERE workspace_root LIKE 'chatgpt:%' AND status='binding' LIMIT 1`,
    ).get()) return null;
    const row = this.db.query(
      `SELECT id, workspace_root, prompt, attachments, chatgpt_thread_id, status FROM runs
       WHERE workspace_root LIKE 'chatgpt:%' AND status IN ('queued','dispatched')
       ORDER BY CASE status WHEN 'dispatched' THEN 0 ELSE 1 END, dispatch_seq ASC LIMIT 1`,
    ).get() as { id: string; workspace_root: string; prompt: string; attachments: string; chatgpt_thread_id: string | null } | null;
    if (!row) return null;
    this.host.setStatus(row.id, "binding", { started_at: Date.now(), queued_at: null }, "chatgpt");
    return { ...row, attachmentIds: parseAttachmentIds(row.attachments) };
  }

  fail(runId: string, reason: string): void {
    const run = this.host.get(runId);
    if (!run || this.host.terminal(run.status) || run.status === "running") return;
    this.host.setStatus(runId, "error", { end_reason: reason }, "chatgpt");
  }

  activeRuns(): { id: string }[] {
    return this.db.query(
      `SELECT id FROM runs WHERE workspace_root LIKE 'chatgpt:%' AND status IN ('binding','running')`,
    ).all() as { id: string }[];
  }

  create(machineId: string, workspaceRoot: string, prompt: string,
         opts: { attachmentIds?: string[] }) {
    const m = this.registry.getMachine(machineId);
    if (!m || m.status !== "online") return { error: "MACHINE_OFFLINE" };
    if (!this.roots.has(workspaceRoot)) return { error: "WORKSPACE_NOT_OPEN" };
    const attachmentIds = opts.attachmentIds ?? [];
    if (this.blobs && attachmentIds.length) {
      const checked = this.blobs.metas(attachmentIds);
      if (checked.error) return { error: checked.error, status: checked.status };
    } else if (attachmentIds.length && !this.blobs) {
      return { error: "ATTACHMENT_NOT_FOUND" };
    }
    if (!normalizePrompt(prompt) && attachmentIds.length === 0) return { error: "EMPTY_PROMPT" };
    const limits = this.host.limits();
    if (this.host.countOccupying(machineId) >= limits.maxPerMachine) return { error: "RUN_LIMIT" };
    if (this.host.countOccupying(machineId, workspaceRoot) >= limits.maxPerWorkspace) return { error: "RUN_LIMIT" };
    if (this.host.hasPromptCollision(machineId, workspaceRoot, prompt, attachmentIds)) return { error: "PROMPT_COLLISION" };
    const nextSeq = this.outbound.nextDispatchSeq(machineId);
    const id = `r-${randomUUID()}`;
    const status = this.sendBusy(machineId) ? "queued" : "dispatched";
    const now = Date.now();
    const attachmentsJson = JSON.stringify(attachmentIds);
    this.db.query(`INSERT INTO runs (id, machine_id, window_id, workspace_root, prompt, status, conversation_id, parent_run_id, created_at, queued_at, dispatch_seq, attachments)
                   VALUES (?1,?2,NULL,?3,?4,?5,NULL,NULL,?6,?7,?8,?9)`)
      .run(id, machineId, workspaceRoot, prompt, status, now, status === "queued" ? now : null, nextSeq, attachmentsJson);
    this.blobs?.syncRefsFromRuns();
    this.host.audit("operator", "run.create", id, { machineId, workspaceRoot, via: "chatgpt", status });
    const queuePosition = status === "queued"
      ? (this.db.query(`SELECT COUNT(*) AS n FROM runs WHERE machine_id=?1 AND status='queued' AND dispatch_seq<=?2`).get(machineId, nextSeq) as { n: number }).n
      : 0;
    return { run: this.host.get(id), queuePosition };
  }

  /**
   * Codex 续聊回到同一条线程。不写 conversation_id。旧回合号清掉，下一句用户句才算这一轮。
   */
  followup(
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
    this.host.recordFollowupPrompt(run, prompt, attachmentIds);
    this.host.noteAlertPrompt(run.id, prompt);
    const status = this.sendBusy(run.machine_id) ? "queued" : "dispatched";
    const now = Date.now();
    this.host.setStatus(run.id, status, {
      ended_at: null,
      end_reason: null,
      started_at: status === "dispatched" ? now : null,
      queued_at: status === "queued" ? now : null,
    }, "chatgpt");
    return { run: this.host.get(run.id) };
  }

  /**
   * Codex 后台写完的 rollout。线程号单独存放，不写进 conversation_id。
   * 用户句先绑定；task_complete 才把全文放到这张卡片上。
   */
  noteRollout(runId: string, jsonl: string): void {
    const run = this.host.get(runId);
    if (!run || this.host.terminal(run.status)) return;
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
    this.writeTranscript(run, turn);
    if (rolloutCardText(turn) != null) {
      this.host.setStatus(runId, "completed", { end_reason: "completed" }, "chatgpt");
      return;
    }
    if (run.status === "dispatched" || run.status === "binding" || run.status === "queued") {
      this.host.setStatus(runId, "running", {}, "chatgpt");
    }
  }

  private writeTranscript(run: { id: string; machine_id: string }, turn: RolloutTurn): void {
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
}
