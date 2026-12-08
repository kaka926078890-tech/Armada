import { LIVE_STATUSES, RETRY_STATUSES, isStatus } from "../../src/runStatus";

export interface RunRow {
  id: string; machine_id: string; window_id: string | null; workspace_root: string;
  prompt: string; title?: string | null;
  /** 最近一条已接受的操作员提示词。卡片主文案和完成提醒都用它，不用标题或第一句。 */
  alert_prompt?: string | null;
  status: string; conversation_id: string | null;
  chatgpt_thread_id?: string | null;
  transcript_path: string | null; parent_run_id: string | null;
  created_at: number; started_at: number | null; ended_at: number | null; end_reason: string | null;
  /** 最近一条事件的时间。运行中超过一分钟没更新，卡片改写「已无活动」。 */
  last_event_at?: number | null;
  archived_at?: number | null;
  attachments?: string | null;
  pending_ask?: {
    request_id: string;
    kind?: "plan";
    questions: { id: string; prompt: string; allow_multiple?: boolean; options: { id: string; label: string; text: string; freeform?: boolean }[] }[];
    detected_at?: number;
    detect_via?: string;
  } | null;
  outbound?: {
    id: string; prompt: string; expected_mode: string; state: string; created_at: number;
    attachment_ids?: string[];
  }[];
  image_donors?: { prompt: string; attachment_ids: string[] }[];
  queue_message_default_behavior?: string | null;
}

/** 改标题时存的名字。卡片上看见的主文案不走这里。 */
export function runDisplayName(run: Pick<RunRow, "title" | "prompt">): string {
  return (run.title ?? "").trim() || run.prompt.trim();
}

export function flatPrompt(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

const PENDING_OUTBOUND = new Set(["injecting", "queued", "steered", "held"]);

export type CardPromptLines = {
  /** 主文案已经是最近一句，这里留空，避免再画一行「最近」。 */
  latest: string;
  /** 和主文案不同的第一次派发 prompt。 */
  original: string;
};

/** 还在队列里的续聊优先于已经落库的 alert_prompt。 */
export function latestOperatorPrompt(run: Pick<RunRow, "alert_prompt" | "outbound">): string {
  const pending = [...(run.outbound ?? [])].reverse().find((o) => PENDING_OUTBOUND.has(o.state) && flatPrompt(o.prompt));
  return flatPrompt(pending?.prompt) || flatPrompt(run.alert_prompt);
}

/** 卡片和完成提醒认的那句。有续聊就用最近一句，否则才退回标题或第一句。 */
export function cardHeadline(run: Pick<RunRow, "title" | "prompt" | "alert_prompt" | "outbound">): string {
  return latestOperatorPrompt(run) || flatPrompt(runDisplayName(run));
}

/** 主文案之外还要露出的第一句。和主文案相同的不重复。 */
export function cardPromptLines(run: Pick<RunRow, "title" | "prompt" | "alert_prompt" | "outbound">): CardPromptLines {
  const headline = flatPrompt(cardHeadline(run));
  const originalRaw = flatPrompt(run.prompt);
  const original = originalRaw && originalRaw !== headline ? originalRaw : "";
  return { latest: "", original };
}

/** 空查询留全部。标题、最初 prompt、最近 prompt、还在队列里的句子都能命中。 */
export function runMatchesPromptQuery(run: Pick<RunRow, "title" | "prompt" | "alert_prompt" | "outbound">, query: string): boolean {
  const q = flatPrompt(query).toLowerCase();
  if (!q) return true;
  const hay = [
    runDisplayName(run),
    run.prompt,
    run.alert_prompt ?? "",
    ...(run.outbound ?? []).map((o) => o.prompt),
  ];
  return hay.some((s) => flatPrompt(s).toLowerCase().includes(q));
}

/** 五列卡片标题截取：约两行 CJK（列宽 ≥240px）。完整文案留给 hover / 详情。 */
export const CARD_TITLE_MAX_CHARS = 40;

export function clipCardTitle(text: string, max = CARD_TITLE_MAX_CHARS): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}…`;
}

/** Board EventSource: skip jsonl `run.event` floods; merge status edges. */
export const BOARD_SSE_DEBOUNCE_MS = 250;

const BOARD_SSE_REFRESH_TYPES = new Set([
  "machine.updated",
  "run.status",
  "run.archived",
  "run.ask",
  "run.outbound",
]);

export function boardSseShouldRefresh(raw: string): boolean {
  try {
    const t = (JSON.parse(raw) as { type?: unknown }).type;
    return typeof t === "string" && BOARD_SSE_REFRESH_TYPES.has(t);
  } catch {
    return false;
  }
}

export type ColumnKey = "waiting" | "running" | "completed" | "cancelled" | "error";

const COLUMN_MAP: Record<string, ColumnKey> = {
  created: "waiting", queued: "waiting", dispatched: "waiting", binding: "waiting",
  running: "running", completed: "completed",
  cancelled: "cancelled", aborted: "cancelled",
  error: "error", unknown: "error",
};

export const COLUMN_LABELS: Record<ColumnKey, string> = {
  waiting: "待开始", running: "运行中", completed: "已完成", cancelled: "已取消", error: "异常",
};

export function groupRuns(runs: RunRow[]): Record<ColumnKey, RunRow[]> {
  const g: Record<ColumnKey, RunRow[]> = { waiting: [], running: [], completed: [], cancelled: [], error: [] };
  for (const r of runs) g[COLUMN_MAP[r.status] ?? "error"].push(r);
  return g;
}

/** 运行中这么久没有新事件，就不要再显示成还在生成。 */
export const CARD_IDLE_AFTER_MS = 60_000;

function compactIdle(secs: number): string {
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  return `${Math.floor(secs / 3600)}h`;
}

/** 收口原因里操作员能直接看懂的两句。其余仍走各自的专句。 */
export function terminalReasonCopy(reason: string | null | undefined): string | null {
  if (reason === "NO_ACTIVITY") return "已经开始，但有几分钟没有新的思考、工具或回复。";
  if (reason === "COMPOSER_ERROR") return "Cursor 提交时中断了这一轮，没有生成回复。";
  return null;
}

export function cardView(run: RunRow, now: number): { title: string; elapsed: string; badge: string; quiet: boolean } {
    const ids = (() => {
      try {
        const p = JSON.parse(run.attachments || "[]");
        return Array.isArray(p) ? p : [];
      } catch { return []; }
    })();
  const named = cardHeadline(run);
  const title = named || (ids.length ? `[${ids.length} 个附件]` : named);

  const from = run.started_at ?? run.created_at;
  const secs = Math.max(0, Math.floor(((run.ended_at ?? now) - from) / 1000));
  let elapsed = secs > 60 ? `${Math.floor(secs / 60)}m${secs % 60}s` : `${secs}s`;
  const activity = run.last_event_at ?? run.started_at ?? run.created_at;
  const quiet = !run.ended_at && run.status === "running" && !run.pending_ask
    && now - activity >= CARD_IDLE_AFTER_MS;
  if (quiet) {
    const idleSecs = Math.max(0, Math.floor((now - activity) / 1000));
    elapsed = `已无活动 ${compactIdle(idleSecs)}`;
  }
  const badge = run.status === "queued" ? "排队中"
    : run.status === "binding" ? "绑定中"
    : run.status === "running" && run.pending_ask ? "待处理"
    : COLUMN_LABELS[COLUMN_MAP[run.status] ?? "error"];
  return { title, elapsed, badge, quiet };
}

export type WorkspaceSlot = {
  machineId: string;
  machineName: string;
  os: string;
  root: string;
  label?: string;
  online: boolean;
  cdpReady: boolean;
  /** 这个工作区可以不靠调试口派文字、文件和图片。 */
  commandSubmit?: boolean;
};

export function workspaceAllowsCommandSubmit(roots: string[] | undefined, root: string): boolean {
  return root.length > 0 && (roots ?? []).includes(root);
}

export function encodeWorkspaceKey(machineId: string, root: string): string {
  return JSON.stringify([machineId, root]);
}

export function decodeWorkspaceKey(raw: string | null): { machineId: string; root: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
      return { machineId: parsed[0], root: parsed[1] };
    }
  } catch { /* ignore */ }
  return null;
}

export function machineLabel(m: { name: string; display_name?: string | null }): string {
  const d = m.display_name?.trim();
  return d || m.name;
}

/** 中台当前打包的 vsix。落后的被控机看不到 Ask 归属 / Created Plan。 */
export const REQUIRED_EXTENSION_VERSION = "0.4.105";

export const CDP_NOT_READY_COPY =
  "Cursor 在线，但这个窗口不能提交。请安装最新 Armada 扩展，并在窗口空闲后 Reload。日常派发不需要调试口。Created Plan 的 Build 仍要本机已经开着的调试口；不要给 Cursor 加调试口参数。";

/** Cursor jsonl `turn_ended.error` when its own resume retries made no progress. */
export const RESUME_STALL_REASON =
  "Agent turn stopped after repeated resume attempts made no progress";

export const RESUME_STALL_COPY =
  "Cursor 反复续轮没有进展，这一轮已停。切到该对话后，本机 Resume 会自己消失，生成不会继续。请在中台或 App 发一条续聊接着跑。";

export function resumeStallCopy(endReason: string | null | undefined): string | null {
  return endReason === RESUME_STALL_REASON ? RESUME_STALL_COPY : null;
}

function parseExtVersion(raw: string | null | undefined): [number, number, number] | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function extensionLagNotice(
  installed: string | null | undefined,
  required = REQUIRED_EXTENSION_VERSION,
): string | null {
  const got = parseExtVersion(installed);
  const need = parseExtVersion(required);
  if (!got || !need) return null;
  for (let i = 0; i < 3; i++) {
    if (got[i] > need[i]) return null;
    if (got[i] < need[i]) return `扩展 ${got.join(".")}，需 ${need.join(".")}（Ask / Build）`;
  }
  return null;
}

export type CursorReloadPendingView = {
  action: "now" | "when-idle";
  machineId?: string;
};

/** Pending chrome follows the scoped machine; fleet-wide pending only on machines that still need Reload. */
export function reloadPendingForMachine(
  pending: CursorReloadPendingView | null | undefined,
  machineId: string,
  needed: boolean,
): "now" | "when-idle" | null {
  if (!pending) return null;
  if (pending.machineId && pending.machineId !== machineId) return null;
  if (!needed) return null;
  return pending.action;
}

export function listWorkspaceSlots(machines: Array<{
  id: string; name: string; os: string; status: string; open_workspaces: string; display_name?: string | null;
  cdp_ready?: boolean | null;
  command_submit_workspaces?: string[];
  chatgpt_workspaces?: { root: string; label: string; ready: boolean }[];
}>): WorkspaceSlot[] {
  const out: WorkspaceSlot[] = [];
  for (const m of machines) {
    let roots: string[] = [];
    try {
      const parsed = JSON.parse(m.open_workspaces || "[]");
      if (Array.isArray(parsed)) roots = parsed.filter((x): x is string => typeof x === "string");
    } catch { /* 这一台的 Cursor 列表坏了，ChatGPT 列仍要留 */ }
    for (const root of roots) {
      out.push({
        machineId: m.id, machineName: machineLabel(m), os: m.os, root,
        online: m.status === "online",
        cdpReady: m.cdp_ready === true,
        commandSubmit: workspaceAllowsCommandSubmit(m.command_submit_workspaces, root),
      });
    }
    for (const item of m.chatgpt_workspaces ?? []) {
      if (!item || typeof item.root !== "string") continue;
      out.push({
        machineId: m.id, machineName: machineLabel(m), os: m.os, root: item.root,
        label: item.label, online: true, cdpReady: item.ready === true,
      });
    }
  }
  return out;
}

export type MachineGroup = {
  machineId: string;
  machineName: string;
  os: string;
  online: boolean;
  workspaces: WorkspaceSlot[];
};

export function groupSlotsByMachine(slots: WorkspaceSlot[]): MachineGroup[] {
  const order: string[] = [];
  const map = new Map<string, MachineGroup>();
  for (const s of slots) {
    let g = map.get(s.machineId);
    if (!g) {
      g = { machineId: s.machineId, machineName: s.machineName, os: s.os, online: s.online, workspaces: [] };
      map.set(s.machineId, g);
      order.push(s.machineId);
    }
    g.workspaces.push(s);
    if (s.online) g.online = true;
  }
  return order.map((id) => map.get(id)!);
}

export function resolveSelectedWorkspace(
  slots: WorkspaceSlot[],
  selectedWs: string | null,
  selectedRun: { machine_id: string; workspace_root: string } | null,
): string | null {
  if (selectedWs && slots.some((s) => encodeWorkspaceKey(s.machineId, s.root) === selectedWs)) {
    return selectedWs;
  }
  if (
    selectedWs &&
    selectedRun &&
    encodeWorkspaceKey(selectedRun.machine_id, selectedRun.workspace_root) === selectedWs
  ) {
    return selectedWs;
  }
  const first = slots.find((s) => s.online) ?? slots[0];
  return first ? encodeWorkspaceKey(first.machineId, first.root) : null;
}

export function filterRunsByWorkspace(runs: RunRow[], machineId: string, root: string): RunRow[] {
  return runs.filter((r) => r.machine_id === machineId && r.workspace_root === root);
}

const LIVE = new Set<string>(LIVE_STATUSES);

/** 工作区展示名：路径最后一段。Windows `\` 与 POSIX `/` 都认。 */
export function workspaceFolderName(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, "");
  if (!trimmed) return root;
  const sep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return (sep >= 0 ? trimmed.slice(sep + 1) : trimmed) || root;
}

export function workspaceHasLiveRun(runs: RunRow[]): boolean {
  return runs.some((r) => LIVE.has(r.status));
}

export function sortConversations(runs: RunRow[]): RunRow[] {
  return runs.toSorted((a, b) => {
    const live = Number(LIVE.has(b.status)) - Number(LIVE.has(a.status));
    if (live !== 0) return live;
    return b.created_at - a.created_at;
  });
}

/**
 * 已完成列：未读在前。未读之间按还没看过的活动时间从新到旧
 * （ended_at，否则 started_at，否则 created_at）。已读保持传入顺序。
 */
export function sortCompletedCards(runs: RunRow[], readMap: Record<string, number>): RunRow[] {
  const unread: RunRow[] = [];
  const read: RunRow[] = [];
  for (const run of runs) {
    if (isUnreadCompleted(run, readMap[run.id])) unread.push(run);
    else read.push(run);
  }
  unread.sort((a, b) => {
    const byEvent = runActivityTs(b) - runActivityTs(a);
    if (byEvent !== 0) return byEvent;
    if (b.created_at !== a.created_at) return b.created_at - a.created_at;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return unread.concat(read);
}

export function runActivityTs(run: RunRow): number {
  return run.ended_at ?? run.started_at ?? run.created_at;
}

/** 有未读消息（进行中/完成/异常，且上次打开早于最近活动） */
export function isUnreadMessage(run: RunRow, readAt: number | undefined): boolean {
  if (["cancelled", "aborted"].includes(run.status)) return false;
  return readAt == null || runActivityTs(run) > readAt;
}

export function isUnreadNeedInput(run: RunRow, readAt: number | undefined): boolean {
  if (!run.pending_ask) return false;
  const at = run.pending_ask.detected_at ?? 0;
  return readAt == null || at > readAt;
}

export function isUnreadAlert(run: RunRow, readAt: number | undefined): boolean {
  if (!["completed", "error", "unknown", "aborted"].includes(run.status)) return false;
  return readAt == null || runActivityTs(run) > readAt;
}

export function isUnreadCompleted(run: RunRow, readAt: number | undefined): boolean {
  return run.status === "completed" && isUnreadAlert(run, readAt);
}

export type CardChrome = "need" | "done" | "fail" | "none";

/** 待操作红条一直在；完成绿条 / 异常红条只给未读。 */
export function cardChromeOf(
  run: Pick<RunRow, "status" | "pending_ask" | "ended_at" | "started_at" | "created_at">,
  readAt?: number,
): CardChrome {
  if (run.pending_ask) return "need";
  if (run.status === "completed" && (readAt == null || runActivityTs(run as RunRow) > readAt)) return "done";
  if (["error", "unknown", "aborted"].includes(run.status) && (readAt == null || runActivityTs(run as RunRow) > readAt)) {
    return "fail";
  }
  return "none";
}

export function cardChromeClass(chrome: CardChrome, selected: boolean): string {
  const box = "border bg-card shadow-sm";
  const edge = selected ? "border-primary/80" : "border-border";
  if (chrome === "need" || chrome === "fail") {
    return `${box} ${edge} border-l-[3px] border-l-red-400`;
  }
  if (chrome === "done") {
    return `${box} ${edge} border-l-[3px] border-l-emerald-400`;
  }
  return `${box} ${edge}`;
}

/** 列上的红点：该列有待答 Ask 或未读失败/中止。已完成未读走绿条，不算问题点。 */
export function columnHasAlert(runs: RunRow[], column: ColumnKey, readMap: Record<string, number>): boolean {
  return runs.some((r) => {
    if ((COLUMN_MAP[r.status] ?? "error") !== column) return false;
    const chrome = cardChromeOf(r, readMap[r.id]);
    return chrome === "need" || chrome === "fail";
  });
}

/** 侧栏未读数：终态未读（完成/失败/异常/中止）。进行中不计入。 */
export function workspaceUnreadCount(runs: RunRow[], readMap: Record<string, number>): number {
  let n = 0;
  for (const r of runs) {
    if (isUnreadAlert(r, readMap[r.id]) || isUnreadNeedInput(r, readMap[r.id])) n++;
  }
  return n;
}

export function formatUnreadCount(n: number): string {
  if (n <= 0) return "";
  return n > 99 ? "99+" : String(n);
}

export function workspaceHasUnread(runs: RunRow[], readMap: Record<string, number>): boolean {
  return workspaceUnreadCount(runs, readMap) > 0;
}

/** 侧栏角标和卡片红点共用的未读：终态未读，或 Ask 检出时间晚于已读戳。 */
export function isBoardUnread(run: RunRow, readAt: number | undefined): boolean {
  return isUnreadAlert(run, readAt) || isUnreadNeedInput(run, readAt);
}

/**
 * 只有换了一张卡才盖已读。同一张卡的 ended_at 变化（续发把结束时间清掉、完成再写上）
 * 不算看过新结果，否则绿条会在详情还开着时自己消失。
 */
export function shouldStampSelectedRun(prevId: string | null, nextId: string | null): nextId is string {
  return nextId != null && nextId !== prevId;
}

/** 盖已读时不能早于活动时间或 Ask 检出时间，否则红点会立刻回来。 */
export function unreadWatermark(run: RunRow): number {
  return Math.max(runActivityTs(run), run.pending_ask?.detected_at ?? 0);
}

export function applyMarkAllRead(
  readAt: Record<string, number>,
  runs: RunRow[],
  nowMs: number,
): { readAt: Record<string, number>; stampedIds: string[] } {
  let next: Record<string, number> | null = null;
  const stampedIds: string[] = [];
  for (const run of runs) {
    if (!isBoardUnread(run, readAt[run.id])) continue;
    const watermark = unreadWatermark(run);
    const seen = (next ?? readAt)[run.id];
    if (seen != null && !(watermark > seen)) continue;
    if (!next) next = { ...readAt };
    next[run.id] = Math.max(nowMs, watermark);
    stampedIds.push(run.id);
  }
  if (!next) return { readAt, stampedIds: [] };
  return { readAt: next, stampedIds };
}

/** 免打扰只改红点颜色。已完成未读仍是绿点。 */
export function unreadAlertDotClass(quiet: boolean): string {
  return quiet ? "bg-zinc-400" : "bg-red-400";
}

export function unreadBadgeClass(quiet: boolean): string {
  return quiet ? "bg-zinc-400 text-zinc-950" : "bg-red-500 text-white";
}

export function isHubArchived(run: Pick<RunRow, "archived_at">): boolean {
  return run.archived_at != null && run.archived_at > 0;
}

export function canArchiveRun(run: Pick<RunRow, "status">): boolean {
  return !LIVE.has(run.status);
}

/**
 * `wait`: the operator hid the card; a list fetched before the archive commits must not put it back.
 * `seen`: the archive succeeded; drop the ticket once a list no longer contains the id.
 */
export type HideTicket = "wait" | "seen";

export function applyHideTickets<T extends { id: string }>(
  rows: T[],
  tickets: ReadonlyMap<string, HideTicket>,
): { rows: T[]; tickets: Map<string, HideTicket> } {
  if (tickets.size === 0) return { rows, tickets: new Map() };
  const next = new Map(tickets);
  const kept = rows.filter((row) => !next.has(row.id));
  for (const [id, ticket] of next) {
    if (ticket === "seen" && !rows.some((row) => row.id === id)) next.delete(id);
  }
  return { rows: kept, tickets: next };
}

/** 失败 / 未知 / 中止：同一张卡再派发或续上原对话。已取消、已完成不重试。 */
export function canRetryRun(run: Pick<RunRow, "status">): boolean {
  return isStatus(run.status, RETRY_STATUSES);
}
