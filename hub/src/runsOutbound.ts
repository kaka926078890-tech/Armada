/**
 * run_outbound 表的读写与广播。RunService 持有一个实例并委托过来。
 * 这里只碰 run_outbound（以及统计注入槽时 JOIN runs 的只读查询）。
 * 状态机、窗口路由、generation 都留在 RunService。
 */
import type { Database } from "bun:sqlite";
import type { SseHub } from "./sse";
import type { BlobStore } from "./blobs";
import { parseAttachmentIds } from "./blobs";
import { INJECTING_STATUSES, normalizePrompt, sqlStatusIn } from "./concurrency";
import { stripImageMarkers } from "../../extension/src/imageMarkers";

/** 已收下但还没被 Cursor 消化的出站状态。 */
const UNCONSUMED_STATES = `'injecting','queued','steered','held','sending'`;

export type OutboundClaimRow = {
  id: string; prompt: string; attachments: string; state: string; expected_mode: string; created_at: number;
};

export class OutboundStore {
  constructor(
    private db: Database,
    private sse: SseHub,
    private blobs?: BlobStore,
  ) {}

  injectSlotCount(machineId: string): number {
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
  heldCount(machineId: string): number {
    return (this.db.query(
      `SELECT COUNT(*) AS n FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE r.machine_id=?1 AND o.state='held'`,
    ).get(machineId) as { n: number }).n;
  }

  nextDispatchSeq(machineId: string): number {
    const runMax = (this.db.query(
      `SELECT COALESCE(MAX(dispatch_seq), 0) AS n FROM runs WHERE machine_id=?1`,
    ).get(machineId) as { n: number }).n;
    const outMax = (this.db.query(
      `SELECT COALESCE(MAX(o.enqueue_seq), 0) AS n FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE r.machine_id=?1`,
    ).get(machineId) as { n: number }).n;
    return Math.max(runMax, outMax) + 1;
  }

  slotFreeForNewInject(machineId: string): boolean {
    return this.injectSlotCount(machineId) === 0 && this.heldCount(machineId) === 0;
  }

  unconsumedCount(runId: string): number {
    return (this.db.query(
      `SELECT COUNT(*) AS n FROM run_outbound WHERE run_id=?1 AND state IN (${UNCONSUMED_STATES})`,
    ).get(runId) as { n: number }).n;
  }

  hasCollision(runId: string, prompt: string, attachmentIds: string[] = []): boolean {
    const key = normalizePrompt(prompt);
    const rows = this.db.query(
      `SELECT prompt, attachments FROM run_outbound WHERE run_id=?1 AND state IN (${UNCONSUMED_STATES})`,
    ).all(runId) as { prompt: string; attachments: string }[];
    if (key) return rows.some((r) => normalizePrompt(r.prompt) === key);
    if (!attachmentIds.length) return false;
    const want = [...attachmentIds].sort().join(",");
    return rows.some((r) => !normalizePrompt(r.prompt) && [...parseAttachmentIds(r.attachments)].sort().join(",") === want);
  }

  listVisible(runId: string): {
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
  listImageDonors(runId: string): { prompt: string; attachment_ids: string[] }[] {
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

  prompt(id: string): string {
    const row = this.db.query("SELECT prompt FROM run_outbound WHERE id=?1").get(id) as { prompt: string } | null;
    return typeof row?.prompt === "string" ? row.prompt : "";
  }

  injecting(runId: string): {
    id: string; expected_mode: string; state: string;
  } | null {
    return (this.db.query(
      `SELECT id, expected_mode, state FROM run_outbound WHERE run_id=?1 AND state='injecting' ORDER BY id DESC LIMIT 1`,
    ).get(runId) as { id: string; expected_mode: string; state: string } | null) ?? null;
  }

  broadcast(runId: string, row: { id: string; state: string; expected_mode: string; prompt: string }) {
    this.sse.broadcast(runId, {
      type: "run.outbound", runId, outboundId: row.id, state: row.state, expected_mode: row.expected_mode, prompt: row.prompt,
    });
  }

  setState(id: string, state: string): void {
    const row = this.db.query(
      `SELECT id, run_id, prompt, expected_mode FROM run_outbound WHERE id=?1`,
    ).get(id) as { id: string; run_id: string; prompt: string; expected_mode: string } | null;
    if (!row) return;
    this.db.query("UPDATE run_outbound SET state=?1 WHERE id=?2").run(state, id);
    this.blobs?.syncRefsFromRuns();
    this.broadcast(row.run_id, { id: row.id, state, expected_mode: row.expected_mode, prompt: row.prompt });
  }

  failUnconsumed(runId: string): void {
    const rows = this.db.query(
      `SELECT id FROM run_outbound WHERE run_id=?1 AND state IN (${UNCONSUMED_STATES})`,
    ).all(runId) as { id: string }[];
    for (const r of rows) this.setState(r.id, "failed");
  }

  failQueued(runId: string): void {
    const rows = this.db.query(
      `SELECT id FROM run_outbound WHERE run_id=?1 AND state IN ('queued','steered')`,
    ).all(runId) as { id: string }[];
    for (const r of rows) this.setState(r.id, "failed");
  }

  /** 清历史库里可能残留的 deferred_stop；v1.1 不再写入、不再 replay。 */
  clearDeferredStop(runId: string): void {
    this.db.query("UPDATE runs SET deferred_stop=NULL WHERE id=?1").run(runId);
  }

  /**
   * 后面一句操作员话已经落地时，更早却从未出现的 steer/queue 视为丢失。
   * r-fcfa0548：steer ACK 成 steered，Cursor 没有这句，后一句进了 transcript，详情一直挂着假用户气泡。
   */
  failSuperseded(runId: string, claimedId: string, promptNorm: string, eventTs: number): void {
    const rows = this.db.query(
      `SELECT id, prompt, attachments, created_at FROM run_outbound
       WHERE run_id=?1 AND state IN ('injecting','queued','steered') ORDER BY id ASC`,
    ).all(runId) as { id: string; prompt: string; attachments: string; created_at: number }[];
    for (const row of rows) {
      if (row.id === claimedId) continue;
      if (row.created_at > eventTs) continue;
      const stored = stripImageMarkers(row.prompt);
      if (promptNorm && stored === promptNorm) continue;
      this.setState(row.id, "failed");
    }
  }

  /** 卡片已经 completed 时，从未落地的 steer 不能再当乐观用户句。queued 仍留给稍后认领。 */
  failUnclaimedSteered(runId: string): void {
    const rows = this.db.query(
      `SELECT id FROM run_outbound WHERE run_id=?1 AND state='steered'`,
    ).all(runId) as { id: string }[];
    for (const r of rows) this.setState(r.id, "failed");
  }

  /** 终态卡片上残留的 steered：hub 重启后详情不能再画那句假用户话。 */
  failTerminalSteered(): void {
    const rows = this.db.query(
      `SELECT o.id FROM run_outbound o JOIN runs r ON r.id=o.run_id
       WHERE o.state='steered' AND r.status IN ('completed','cancelled','aborted','error','unknown')`,
    ).all() as { id: string }[];
    for (const r of rows) this.setState(r.id, "failed");
  }

  /** 用户句出现在 transcript 里时，找对应的已注入出站行。只读，不改状态。 */
  findClaimable(runId: string, promptNorm: string, eventTs: number): OutboundClaimRow | undefined {
    const rows = this.db.query(
      `SELECT id, prompt, attachments, state, expected_mode, created_at FROM run_outbound
       WHERE run_id=?1 AND state IN ('injecting','queued','steered') ORDER BY id ASC`,
    ).all(runId) as OutboundClaimRow[];
    return rows.find((r) => {
      if (r.created_at > eventTs) return false;
      const stored = stripImageMarkers(r.prompt);
      if (promptNorm) return stored === promptNorm;
      return !stored && parseAttachmentIds(r.attachments).length > 0;
    });
  }
}
