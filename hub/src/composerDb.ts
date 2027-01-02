import { hasImageMarkers, stripImageMarkers } from "../../extension/src/imageMarkers";
import { stripLeadingInboxMentions, TRANSCRIPT_BIND_WINDOW_MS } from "../../extension/src/transcriptBind";
import { workspacePathsEqual } from "../../extension/src/workspacePath";
import { CHATGPT_LOCAL_MACHINE, sameHost } from "./chatgptAttach";
import { extractUserText, isCursorProtocolUser, isNotificationOnlyPrompt } from "./outboundClaim";

/** Header createdAt may land a few milliseconds around dispatch. */
export const HEADER_CREATED_SKEW_MS = 5_000;
/** createNew's header is the row written in this window. Same clock as the Windows bind timeout. */
const COMPOSER_CREATE_WINDOW_MS = 180_000;

export type HeaderCandidate = {
  composerId: string;
  createdAt: number;
  isSubagent: boolean;
  workspacePath: string;
  firstUserText: string | null;
};

export type ComposerBubble = {
  id: string;
  type: number;
  text: string;
  thinking: string;
  toolName: string;
  toolInput?: Record<string, unknown>;
  toolStatus: string;
  subagentComposerId: string;
  /** User bubble `requestId`. This is the turn's generation, not `chatGenerationUUID`. */
  requestId: string;
  /** User bubble `startedAtMs`. Used to pick the dispatch turn when a later follow-up sorts first. */
  startedAtMs?: number;
  /** Set on the step row that closes the turn. Absent while the reply is still being written. */
  turnDurationMs?: number;
  /** Cursor `errorDetails` on this bubble. Empty when the bubble has no error. */
  errorText?: string;
  /** Cursor `isSimulatedMsg`. Synthetic turns are not operator text. */
  simulated?: boolean;
  /** Cursor `simulatedMsgReason` (`agent.v1.SimulatedMsgReason`). */
  simulatedReason?: number;
  /** Cursor `simulatedMessageMetadata.title`. Finished chip text. */
  simulatedTitle?: string;
  /** Cursor `simulatedMessageMetadata.suppressUIDisplay`. */
  simulatedSuppressUi?: boolean;
  /** Cursor `context.selectedImages[].path`. */
  imagePaths?: string[];
  /** Cursor richText mention chips. */
  mentions?: ComposerMention[];
};

export type ComposerMention = {
  text: string;
  name: string;
  kind: string;
};

/** Cursor `agent.v1.TurnRunRecord` on `conversationState.lastRun` (field 52). */
export type ComposerLastRun = {
  runId: string;
  /** 1 RUNNING, 2 COMPLETED, 3 FAILED, 4 INTERRUPTED. */
  status: number;
  startedAtMs?: number;
  finishedAtMs?: number;
};

export type ComposerView = {
  cid: string;
  status: string;
  /** In-flight `chatGenerationUUID`. Empty once Cursor has cleared it. */
  generationId: string | null;
  /** `queueItems` length. Not a sidebar busy signal. */
  queueCount?: number;
  /** `latestChatGenerationUUID` after the live uuid is gone. Not a busy signal. */
  lastGenerationId?: string | null;
  /** Glass agent header: Ask / pending user decision. */
  hasBlockingPendingActions?: boolean;
  /** Glass agent header: pending plan approval. */
  hasPendingPlan?: boolean;
  /**
   * Cursor `unfinishedRunAt`. Agents Window (NAL) often keeps status `aborted`
   * while this is set — that is still busy. Idle `completed` clears it.
   */
  unfinishedRunAt?: number | null;
  /** Cursor `conversationState.lastRun`. Disk busy follows this, not notification type. */
  lastRun?: ComposerLastRun | null;
  /**
   * Cursor `abortReason`. User abort is `status==="aborted"` plus `user` or
   * `remote_control`. `error` is a failed turn. Empty means a leftover disk shell.
   */
  abortReason?: string;
  /** Composer-level `errorDetails`. A bubble may carry its own `errorText`. */
  errorText?: string;
  subagentIds: string[];
  bubbles: ComposerBubble[];
};

export type DbEvent = {
  source: "db" | "subagent-transcript";
  hook: string | null;
  conversationId: string;
  payload: Record<string, unknown>;
};

export type ChildCursor = { texts: string[]; closed: boolean };

export type ComposerCursor = {
  users: string[];
  thoughts: string[];
  tools: string[];
  assistants: string[];
  /** Last afterAgentResponse text for a bubble. A longer prefix is emitted again. */
  assistantText: Record<string, string>;
  generationId: string | null;
  /** Generation id last placed on a beforeSubmitPrompt. */
  armedGen: string | null;
  sawGeneration: boolean;
  /** Generations observed with composer status `generating` (sidebar was in progress). */
  livedGens: string[];
  /** UUID already cleared once while status was still aborted. */
  abortSeen: boolean;
  stopped: boolean;
  /** Set when an idle composer has been fully emitted. Skips per-bubble reads. */
  idleKey: string;
  /**
   * decideStop ignore / reopen 后解闩次数。超过上限不再重发 stop，避免每秒刷事件。
   * 本轮真正 lived（见过 generating）时清零。
   */
  stopResendCount: number;
  children: Record<string, ChildCursor>;
};

/** hub ignore 后允许再发 stop 的上限（约等于数秒，不是永久挂起）。 */
export const STOP_RESEND_MAX = 3;

export function emptyCursor(): ComposerCursor {
  return {
    users: [], thoughts: [], tools: [], assistants: [], assistantText: {},
    generationId: null, armedGen: null, sawGeneration: false, livedGens: [],
    abortSeen: false, stopped: false,
    idleKey: "", stopResendCount: 0, children: {},
  };
}

/** feed：ignore/reopen 后解闩；超限则保持 stopped，下一拍跳过重发。 */
export function unlatchForStopResend(
  cursor: ComposerCursor,
  liveGen: string | null,
): { cursor: ComposerCursor; allowed: boolean } {
  const next = { ...cursor };
  if (next.stopResendCount >= STOP_RESEND_MAX) {
    return { cursor: next, allowed: false };
  }
  next.stopped = false;
  next.idleKey = "";
  next.stopResendCount += 1;
  if (liveGen) next.armedGen = liveGen;
  return { cursor: next, allowed: true };
}

export function promptsMatch(runPrompt: string, bubble: string, attachmentCount = 0): boolean {
  // Cursor writes an attached file as `@.armada/inbox/<run>/<file>`.
  // Windows puts that chip in front of the prompt; Mac puts it on the next line.
  // jsonl bind already strips either place; the composer table must use the same text.
  const a = stripLeadingInboxMentions(stripImageMarkers(bubble));
  const b = stripLeadingInboxMentions(stripImageMarkers(runPrompt ?? ""));
  if (a && a === b) return true;
  if (!a && attachmentCount > 0 && (hasImageMarkers(bubble) || !b)) return true;
  return false;
}

/** Retry resets started_at. The header window follows that dispatch, not the original created_at. */
export function composerBindAnchor(run: { created_at: number; started_at?: number | null }): number {
  return run.started_at ?? run.created_at;
}

/** One connected machine on this host. Two matches is not a guess. */
export function pickLocalMachineId(
  rows: { id: string; name: string }[],
  host: string,
  connected: (id: string) => boolean,
): string | null {
  const hits = rows.filter((r) => r.id !== CHATGPT_LOCAL_MACHINE && sameHost(r.name, host) && connected(r.id));
  return hits.length === 1 ? hits[0]!.id : null;
}

/** Hub host reads its own composer table. Every other machine's extension reads locally and reports source=db. */
export function usesComposerDb(machineId: string, localId: string | null): boolean {
  return localId != null && machineId === localId;
}

/**
 * Windows jsonl never lists the user row in `fullConversationHeadersOnly`.
 * The header `createNew` writes is the one whose `createdAt` is first after
 * inject. Prompt text lives in `bubbleId:` rows, so it cannot be the key.
 */
export function matchComposerByCreatedAt(
  headers: readonly Pick<HeaderCandidate, "composerId" | "createdAt" | "isSubagent" | "workspacePath">[],
  run: { workspaceRoot: string; createdAt: number },
  bound: Set<string>,
): string | null {
  const from = run.createdAt - 1_000;
  const until = run.createdAt + COMPOSER_CREATE_WINDOW_MS;
  const hits = headers.filter((h) =>
    !h.isSubagent
    && !bound.has(h.composerId)
    && h.createdAt >= from
    && h.createdAt <= until
    && h.workspacePath
    && workspacePathsEqual(h.workspacePath, run.workspaceRoot)
  );
  if (hits.length === 0) return null;
  hits.sort((a, b) => a.createdAt - b.createdAt || a.composerId.localeCompare(b.composerId));
  return hits[0]!.composerId;
}

export function matchComposer(
  headers: HeaderCandidate[],
  run: { prompt: string; workspaceRoot: string; createdAt: number; attachmentCount?: number },
  bound: Set<string>,
): string | null {
  const hits = headers.filter((h) =>
    !h.isSubagent
    && !bound.has(h.composerId)
    && h.createdAt >= run.createdAt - HEADER_CREATED_SKEW_MS
    && h.workspacePath
    && workspacePathsEqual(h.workspacePath, run.workspaceRoot)
    && h.firstUserText != null
    && promptsMatch(run.prompt, h.firstUserText, run.attachmentCount ?? 0),
  );
  return hits.length === 1 ? hits[0]!.composerId : null;
}

function cellText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return "";
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" ? raw as Record<string, unknown> : null;
}

function thinkingText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  const o = asRecord(raw);
  return typeof o?.text === "string" ? o.text.trim() : "";
}

function toolInput(raw: unknown): Record<string, unknown> | undefined {
  const o = asRecord(raw);
  return o ?? undefined;
}

/** Cursor stores this as a string or `{ message | error | title }`. */
export function composerErrorText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  const o = asRecord(raw);
  if (!o) return "";
  if (typeof o.message === "string" && o.message.trim()) return o.message.trim();
  if (typeof o.error === "string" && o.error.trim()) return o.error.trim();
  const nested = asRecord(o.error);
  if (typeof nested?.message === "string" && nested.message.trim()) return nested.message.trim();
  if (typeof o.title === "string" && o.title.trim()) return o.title.trim();
  return "";
}

function generationField(o: Record<string, unknown>, key: string): string | null {
  const v = o[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

const LAST_RUN_RUNNING = 1;
const LAST_RUN_COMPLETED = 2;
const LAST_RUN_FAILED = 3;
const LAST_RUN_INTERRUPTED = 4;
const LAST_RUN_SETTLED = new Set([LAST_RUN_COMPLETED, LAST_RUN_FAILED, LAST_RUN_INTERRUPTED]);

function decodeVarint(buf: Uint8Array, i: number): { n: number; i: number } | null {
  let n = 0;
  let mul = 1;
  while (i < buf.length) {
    const b = buf[i]!;
    i += 1;
    n += (b & 0x7f) * mul;
    if ((b & 0x80) === 0) return { n, i };
    mul *= 128;
    if (mul > 2 ** 56) return null;
  }
  return null;
}

function parseProtoFields(buf: Uint8Array): { fn: number; wt: number; n?: number; bytes?: Uint8Array }[] | null {
  const out: { fn: number; wt: number; n?: number; bytes?: Uint8Array }[] = [];
  let i = 0;
  while (i < buf.length) {
    const key = decodeVarint(buf, i);
    if (!key) return null;
    i = key.i;
    const fn = key.n >> 3;
    const wt = key.n & 7;
    if (wt === 0) {
      const val = decodeVarint(buf, i);
      if (!val) return null;
      out.push({ fn, wt, n: val.n });
      i = val.i;
    } else if (wt === 1) {
      if (i + 8 > buf.length) return null;
      i += 8;
    } else if (wt === 2) {
      const ln = decodeVarint(buf, i);
      if (!ln) return null;
      i = ln.i;
      if (i + ln.n > buf.length) return null;
      out.push({ fn, wt, bytes: buf.subarray(i, i + ln.n) });
      i += ln.n;
    } else if (wt === 5) {
      if (i + 4 > buf.length) return null;
      i += 4;
    } else {
      return null;
    }
  }
  return out;
}

/** Cursor disk `conversationState` is `~` + base64(agent.v1.ConversationState). Field 52 is lastRun. */
export function parseConversationLastRun(raw: unknown): ComposerLastRun | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const t = raw.startsWith("~") ? raw.slice(1) : raw;
    const buf = Uint8Array.from(Buffer.from(t, "base64"));
    const fields = parseProtoFields(buf);
    if (!fields) return null;
    const rec = fields.find((f) => f.fn === 52 && f.bytes);
    if (!rec?.bytes) return null;
    const inner = parseProtoFields(rec.bytes);
    if (!inner) return null;
    let runId = "";
    let status = 0;
    let startedAtMs: number | undefined;
    let finishedAtMs: number | undefined;
    for (const f of inner) {
      if (f.fn === 1 && f.bytes) runId = Buffer.from(f.bytes).toString("utf8").trim();
      if (f.fn === 2 && typeof f.n === "number") status = f.n;
      if (f.fn === 3 && typeof f.n === "number") startedAtMs = f.n;
      if (f.fn === 4 && typeof f.n === "number") finishedAtMs = f.n;
    }
    if (!runId) return null;
    return {
      runId,
      status,
      ...(startedAtMs ? { startedAtMs } : {}),
      ...(finishedAtMs ? { finishedAtMs } : {}),
    };
  } catch {
    return null;
  }
}

function lastRunOf(o: Record<string, unknown>): ComposerLastRun | null {
  return parseConversationLastRun(o.conversationState);
}

function lastRunMatches(snap: { generationId?: string | null; lastRun?: ComposerLastRun | null }): boolean {
  const live = snap.generationId?.trim() || "";
  const runId = snap.lastRun?.runId?.trim() || "";
  return !!(live && runId && live === runId);
}

function lastRunBusy(snap: { generationId?: string | null; lastRun?: ComposerLastRun | null }): boolean {
  return lastRunMatches(snap) && snap.lastRun?.status === LAST_RUN_RUNNING;
}

function lastRunSettled(snap: { generationId?: string | null; lastRun?: ComposerLastRun | null }): boolean {
  return lastRunMatches(snap) && LAST_RUN_SETTLED.has(snap.lastRun?.status ?? 0);
}

export function workspacePathFromHeader(value: unknown): string {
  const o = asRecord(value);
  const ident = asRecord(o?.workspaceIdentifier);
  const uri = asRecord(ident?.uri);
  return typeof uri?.fsPath === "string" ? uri.fsPath : "";
}

function parseBubble(id: string, raw: unknown): ComposerBubble {
  const o = asRecord(raw) ?? {};
  const tf = asRecord(o.toolFormerData) ?? {};
  const ad = asRecord(tf.additionalData) ?? {};
  return {
    id,
    type: typeof o.type === "number" ? o.type : 0,
    text: typeof o.text === "string" ? o.text : "",
    thinking: thinkingText(o.thinking),
    toolName: typeof tf.name === "string" ? tf.name : "",
    toolInput: toolInput(tf.rawArgs),
    toolStatus: typeof tf.status === "string" ? tf.status : (typeof ad.status === "string" ? ad.status : ""),
    subagentComposerId: typeof ad.subagentComposerId === "string" ? ad.subagentComposerId : "",
    requestId: typeof o.requestId === "string" ? o.requestId.trim() : "",
    startedAtMs: typeof o.startedAtMs === "number" && o.startedAtMs > 0 ? o.startedAtMs : undefined,
    turnDurationMs: typeof o.turnDurationMs === "number" && o.turnDurationMs > 0 ? o.turnDurationMs : undefined,
    errorText: composerErrorText(o.errorDetails),
    ...(o.isSimulatedMsg === true ? { simulated: true } : {}),
    ...(typeof o.simulatedMsgReason === "number" ? { simulatedReason: o.simulatedMsgReason } : {}),
    ...simulatedMeta(o.simulatedMessageMetadata),
    ...bubbleMedia(o),
  };
}

function bubbleMedia(o: Record<string, unknown>): { imagePaths?: string[]; mentions?: ComposerMention[] } {
  const ctx = asRecord(o.context);
  const selected = Array.isArray(ctx?.selectedImages) ? ctx.selectedImages : [];
  const imagePaths = selected.flatMap((row) => {
    const path = asRecord(row)?.path;
    return typeof path === "string" && path.trim() ? [path.trim()] : [];
  });
  const mentions = parseRichTextMentions(o.richText);
  return {
    ...(imagePaths.length ? { imagePaths } : {}),
    ...(mentions.length ? { mentions } : {}),
  };
}

function parseRichTextMentions(raw: unknown): ComposerMention[] {
  let root: unknown = raw;
  if (typeof raw === "string" && raw.trim()) {
    try { root = JSON.parse(raw); } catch { return []; }
  }
  const out: ComposerMention[] = [];
  const walk = (node: unknown) => {
    const rec = asRecord(node);
    if (!rec) return;
    if (rec.type === "mention") {
      const text = typeof rec.text === "string" ? rec.text.trim() : "";
      const name = typeof rec.mentionName === "string" && rec.mentionName.trim()
        ? rec.mentionName.trim()
        : text.split(/[\\/]/).filter(Boolean).at(-1) ?? text;
      const kind = typeof rec.typeaheadType === "string" ? rec.typeaheadType : "file";
      if (text) out.push({ text, name, kind });
    }
    if (Array.isArray(rec.children)) for (const child of rec.children) walk(child);
    if (rec.root) walk(rec.root);
  };
  walk(root);
  return out;
}

function simulatedMeta(raw: unknown): { simulatedTitle?: string; simulatedSuppressUi?: boolean } {
  const meta = asRecord(raw);
  if (!meta) return {};
  const title = typeof meta.title === "string" ? meta.title.trim() : "";
  return {
    ...(title ? { simulatedTitle: title } : {}),
    ...(meta.suppressUIDisplay === true ? { simulatedSuppressUi: true } : {}),
  };
}

/** Dispatch prompt is the earliest user bubble. A later follow-up can sort first by bubble id. */
export function dispatchUserText(bubbles: ComposerBubble[]): string | null {
  const users = bubbles.filter((b) => b.type === 1 && b.text.trim());
  if (users.length === 0) return null;
  const timed = users.filter((b) => typeof b.startedAtMs === "number");
  if (timed.length !== users.length) return users[0]!.text;
  timed.sort((a, b) => a.startedAtMs! - b.startedAtMs! || a.id.localeCompare(b.id));
  return timed[0]!.text;
}

export function parseComposer(cid: string, raw: unknown, bubbles: ComposerBubble[]): ComposerView | null {
  const o = asRecord(raw);
  if (!o) return null;
  const ids = Array.isArray(o.subagentComposerIds)
    ? o.subagentComposerIds.filter((x): x is string => typeof x === "string" && !!x)
    : [];
  const gen = generationField(o, "chatGenerationUUID");
  const unfinishedRaw = o.unfinishedRunAt;
  const unfinishedRunAt = typeof unfinishedRaw === "number" && unfinishedRaw > 0 ? unfinishedRaw : null;
  return {
    cid,
    status: typeof o.status === "string" ? o.status : "",
    generationId: gen,
    queueCount: Array.isArray(o.queueItems) ? o.queueItems.length : 0,
    lastGenerationId: generationField(o, "latestChatGenerationUUID"),
    hasBlockingPendingActions: o.hasBlockingPendingActions === true,
    hasPendingPlan: o.hasPendingPlan === true,
    unfinishedRunAt,
    lastRun: lastRunOf(o),
    abortReason: typeof o.abortReason === "string" ? o.abortReason : "",
    errorText: composerErrorText(o.errorDetails),
    subagentIds: ids,
    bubbles,
  };
}

type Kv = { query(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown } };

export type HeaderRow = Omit<HeaderCandidate, "firstUserText">;

/** Header rows only. Adopt uses this so a completed 50MB chat is not opened every tick. */
export function readHeaderRows(db: Kv, sinceMs: number): HeaderRow[] {
  const rows = db.query(
    "SELECT composerId, createdAt, isSubagent, value FROM composerHeaders WHERE createdAt >= ?1",
  ).all(sinceMs) as { composerId: string; createdAt: number; isSubagent: number | null; value: unknown }[];
  const out: HeaderRow[] = [];
  for (const row of rows) {
    if (!row.composerId || row.isSubagent === 1) continue;
    out.push({
      composerId: row.composerId,
      createdAt: Number(row.createdAt) || 0,
      isSubagent: false,
      workspacePath: workspacePathFromHeader(cellText(row.value) || row.value),
    });
  }
  return out;
}

export function readHeaderCandidates(
  db: Kv,
  sinceMs: number,
  promptCache?: Map<string, string | null>,
): HeaderCandidate[] {
  const out: HeaderCandidate[] = [];
  for (const row of readHeaderRows(db, sinceMs)) {
    let firstUserText = promptCache?.get(row.composerId);
    if (firstUserText === undefined) {
      const view = readComposerView(db, row.composerId);
      firstUserText = view ? dispatchUserText(view.bubbles) : null;
      promptCache?.set(row.composerId, firstUserText);
    }
    out.push({ ...row, firstUserText });
  }
  return out;
}

function bubbleRest(key: string, prefix: string): string {
  return key.startsWith(prefix) ? key.slice(prefix.length) : "";
}

/** First `/` or `\` in a bubble key suffix. Tool calls use `t:call-` or `t:toolu_`; Windows text uses `s:<n>`. */
function bubbleSplit(rest: string): { parent: string; tail: string } | null {
  const slash = rest.indexOf("/");
  const back = rest.indexOf("\\");
  const cut = slash < 0 ? back : back < 0 ? slash : Math.min(slash, back);
  if (cut <= 0) return null;
  return { parent: rest.slice(0, cut), tail: rest.slice(cut + 1) };
}

/** Composer rows are `t:call-`. Claude rows are `t:toolu_` / `t:toolu_bdrk_`. Nested fragments are a second split, not this tail. */
function isToolCallTail(tail: string): boolean {
  return tail.startsWith("t:") && !tail.includes("/") && !tail.includes("\\");
}

/**
 * Header list empty: parent rows, then that parent's `/s:<n>` steps in numeric
 * order, then its `/t:` tool rows. Nested `fc_` fragments stay out.
 */
function fallbackBubbleIds(db: Kv, cid: string): string[] {
  // `LIKE 'prefix%'` cannot bound this UNIQUE index (LIKE is case-insensitive), so it
  // scans every key in cursorDiskKV. On a multi-gigabyte state.vscdb that scan blocks
  // the hub thread, and hide/list wait behind it. `:` + 1 = `;` is the exclusive end.
  const start = `bubbleId:${cid}:`;
  const end = `bubbleId:${cid};`;
  let rows: { key?: unknown }[] = [];
  try {
    rows = db.query("SELECT key FROM cursorDiskKV WHERE key >= ?1 AND key < ?2").all(start, end) as { key?: unknown }[];
  } catch {
    return [];
  }
  const prefix = start;
  const parents: string[] = [];
  const steps = new Map<string, { n: number; id: string }[]>();
  const tools = new Map<string, string[]>();
  for (const row of rows) {
    const key = typeof row.key === "string" ? row.key : "";
    const rest = bubbleRest(key, prefix);
    if (!rest) continue;
    const split = bubbleSplit(rest);
    if (!split) {
      parents.push(rest);
      continue;
    }
    const step = /^s:(\d+)$/.exec(split.tail);
    if (step) {
      const list = steps.get(split.parent) ?? [];
      list.push({ n: Number(step[1]), id: rest });
      steps.set(split.parent, list);
      continue;
    }
    if (isToolCallTail(split.tail)) {
      const list = tools.get(split.parent) ?? [];
      list.push(rest);
      tools.set(split.parent, list);
    }
  }
  const seen = new Set(parents);
  const ordered = [...parents];
  for (const parent of steps.keys()) if (!seen.has(parent)) ordered.push(parent);
  for (const parent of tools.keys()) if (!seen.has(parent) && !ordered.includes(parent)) ordered.push(parent);
  const out: string[] = [];
  for (const parent of ordered) {
    if (seen.has(parent)) out.push(parent);
    const list = steps.get(parent);
    if (list) {
      list.sort((a, b) => a.n - b.n || a.id.localeCompare(b.id));
      for (const step of list) out.push(step.id);
    }
    const calls = tools.get(parent);
    if (calls) {
      calls.sort((a, b) => a.localeCompare(b));
      for (const id of calls) out.push(id);
    }
  }
  return out;
}

export function readComposerBubbleMedia(db: Kv, cid: string, id: string): { imagePaths: string[]; mentions: ComposerMention[] } | null {
  const loaded = loadBubble(db, cid, id);
  if (!loaded) return null;
  return {
    imagePaths: loaded.bubble.imagePaths ?? [],
    mentions: loaded.bubble.mentions ?? [],
  };
}

function loadBubble(db: Kv, cid: string, id: string): { bubble: ComposerBubble; createdAt: number | null } | null {
  const bubbleCell = db.query("SELECT value FROM cursorDiskKV WHERE key=?1").get(`bubbleId:${cid}:${id}`) as { value?: unknown } | null;
  const text = cellText(bubbleCell?.value);
  if (!text) return null;
  try {
    const raw = JSON.parse(text);
    const at = asRecord(raw)?.createdAt;
    const ms = typeof at === "number" ? at : typeof at === "string" ? Date.parse(at) : NaN;
    return { bubble: parseBubble(id, raw), createdAt: Number.isFinite(ms) ? ms : null };
  } catch { return null; }
}

/**
 * Fallback ids come out in key order, which is uuid order. r-ac71f2e4: the 14:07
 * user sorted after every later turn, so it stayed the open turn and stop never fired.
 * Turns follow the parent row's createdAt; a group without one keeps its slot.
 */
function orderTurnsByCreatedAt(rows: { bubble: ComposerBubble; createdAt: number | null }[]): ComposerBubble[] {
  const groups: { parent: string; at: number | null; rows: ComposerBubble[] }[] = [];
  const byParent = new Map<string, (typeof groups)[number]>();
  for (const row of rows) {
    const parent = bubbleSplit(row.bubble.id)?.parent ?? row.bubble.id;
    let g = byParent.get(parent);
    if (!g) {
      g = { parent, at: null, rows: [] };
      byParent.set(parent, g);
      groups.push(g);
    }
    if (row.bubble.id === parent && row.createdAt != null) g.at = row.createdAt;
    else if (g.at == null && g.rows.length === 0 && row.createdAt != null) g.at = row.createdAt;
    g.rows.push(row.bubble);
  }
  let carry = -Infinity;
  const keyed = groups.map((g, i) => {
    if (g.at != null) carry = g.at;
    return { g, at: carry, i };
  });
  keyed.sort((a, b) => a.at - b.at || a.i - b.i);
  return keyed.flatMap((k) => k.g.rows);
}

/** Empty-header child row. Tool rows that already contain text stay out: noteBubble would emit them as a reply. */
function fallbackChild(id: string, bubble: ComposerBubble): ComposerBubble | null {
  const split = bubbleSplit(id);
  if (!split) return bubble;
  if (/^s:\d+$/.test(split.tail)) {
    const text = bubble.text.trim();
    if (text && bubble.toolName) return null;
    if (!text && !bubble.thinking) return null;
    if (text && !bubble.toolName && bubble.type !== 2) return { ...bubble, type: 2 };
    return bubble;
  }
  if (isToolCallTail(split.tail)) {
    if (bubble.text.trim() || !bubble.toolName) return null;
    return bubble;
  }
  return null;
}

export type ComposerReadCache = {
  lens: Map<string, number>;
  loaded: Map<string, { bubble: ComposerBubble; createdAt: number | null }>;
  /** After the first full read, later ticks only reopen the open turn and new keys. */
  primed: boolean;
  fromHeaders: boolean;
  keyCount: number;
  orderedIds: string[];
  lastParent: string;
};

export function emptyComposerReadCache(): ComposerReadCache {
  return {
    lens: new Map(), loaded: new Map(),
    primed: false, fromHeaders: false, keyCount: 0, orderedIds: [], lastParent: "",
  };
}

function bubbleRange(cid: string): { start: string; end: string } {
  return { start: `bubbleId:${cid}:`, end: `bubbleId:${cid};` };
}

function parentRange(cid: string, parent: string): { start: string; end: string } {
  return { start: `bubbleId:${cid}:${parent}`, end: `bubbleId:${cid}:${parent};` };
}

function bubbleKeyCount(db: Kv, cid: string): number {
  const { start, end } = bubbleRange(cid);
  try {
    const row = db.query("SELECT COUNT(*) AS n FROM cursorDiskKV WHERE key >= ?1 AND key < ?2").get(start, end) as { n?: unknown } | null;
    return Number(row?.n) || 0;
  } catch {
    return -1;
  }
}

function bubbleValueLengths(db: Kv, cid: string, start?: string, end?: string): Map<string, number> {
  const range = start && end ? { start, end } : bubbleRange(cid);
  const prefix = bubbleRange(cid).start;
  const out = new Map<string, number>();
  let rows: { key?: unknown; n?: unknown }[] = [];
  try {
    rows = db.query("SELECT key, length(value) AS n FROM cursorDiskKV WHERE key >= ?1 AND key < ?2").all(range.start, range.end) as { key?: unknown; n?: unknown }[];
  } catch {
    return out;
  }
  for (const row of rows) {
    const key = typeof row.key === "string" ? row.key : "";
    const rest = bubbleRest(key, prefix);
    if (rest) out.set(rest, Number(row.n) || 0);
  }
  return out;
}

function lastUserParent(bubbles: readonly ComposerBubble[]): string {
  // Empty text still opens the turn. Notification bubbles land unloaded, then
  // fill in place; watching the previous user would miss that fill.
  for (let i = bubbles.length - 1; i >= 0; i--) {
    const b = bubbles[i];
    if (b?.type === 1) return bubbleSplit(b.id)?.parent ?? b.id;
  }
  return "";
}

function parentOfId(id: string): string {
  return bubbleSplit(id)?.parent ?? id;
}

/** Parents whose rows are still missing from the cache. The open user can land unloadable. */
function unloadedParents(cache: ComposerReadCache): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of cache.orderedIds) {
    if (cache.loaded.has(id)) continue;
    const parent = parentOfId(id);
    if (seen.has(parent)) continue;
    seen.add(parent);
    out.push(parent);
  }
  return out;
}

function refreshWatchedTurns(db: Kv, cid: string, cache: ComposerReadCache): void {
  // Count can stay put while an unloadable user fills in place. Retry those
  // rows, and keep watching their parent even before lastParent can move.
  loadMissingBubbles(db, cid, cache);
  refreshParentRange(db, cid, cache.lastParent, cache);
  for (const parent of unloadedParents(cache)) {
    if (parent !== cache.lastParent) refreshParentRange(db, cid, parent, cache);
  }
}

function assembleCachedBubbles(cache: ComposerReadCache, fromHeaders: boolean): ComposerBubble[] {
  const rows: { bubble: ComposerBubble; createdAt: number | null }[] = [];
  for (const id of cache.orderedIds) {
    const loaded = cache.loaded.get(id);
    if (!loaded) continue;
    if (!fromHeaders && bubbleSplit(id)) {
      const child = fallbackChild(id, loaded.bubble);
      if (!child) continue;
      rows.push({ bubble: child, createdAt: loaded.createdAt });
      continue;
    }
    rows.push(loaded);
  }
  return fromHeaders ? rows.map((r) => r.bubble) : orderTurnsByCreatedAt(rows);
}

function rememberLoaded(
  cache: ComposerReadCache,
  id: string,
  loaded: { bubble: ComposerBubble; createdAt: number | null },
  n: number,
): void {
  cache.lens.set(id, n);
  cache.loaded.set(id, loaded);
}

function loadMissingBubbles(db: Kv, cid: string, cache: ComposerReadCache): void {
  for (const id of cache.orderedIds) {
    if (cache.loaded.has(id)) continue;
    const loaded = loadBubble(db, cid, id);
    if (!loaded) continue;
    rememberLoaded(cache, id, loaded, cache.lens.get(id) ?? 0);
  }
}

function refreshParentRange(db: Kv, cid: string, parent: string, cache: ComposerReadCache): void {
  if (!parent) return;
  const range = parentRange(cid, parent);
  const lens = bubbleValueLengths(db, cid, range.start, range.end);
  for (const [id, n] of lens) {
    const hit = cache.loaded.get(id);
    if (hit && cache.lens.get(id) === n) continue;
    const loaded = loadBubble(db, cid, id);
    if (loaded) rememberLoaded(cache, id, loaded, n);
  }
}

function refreshHeaderLens(db: Kv, cid: string, ids: readonly string[], cache: ComposerReadCache): void {
  for (const id of ids) {
    let n = 0;
    try {
      const row = db.query("SELECT length(value) AS n FROM cursorDiskKV WHERE key=?1").get(`bubbleId:${cid}:${id}`) as { n?: unknown } | null;
      n = Number(row?.n) || 0;
    } catch {
      n = 0;
    }
    const hit = cache.loaded.get(id);
    if (hit && cache.lens.get(id) === n) continue;
    const loaded = loadBubble(db, cid, id);
    if (loaded) rememberLoaded(cache, id, loaded, n);
  }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function primeComposerCache(
  cache: ComposerReadCache,
  fromHeaders: boolean,
  orderedIds: string[],
  keyCount: number,
  bubbles: readonly ComposerBubble[],
): void {
  cache.primed = true;
  cache.fromHeaders = fromHeaders;
  cache.orderedIds = orderedIds;
  cache.keyCount = keyCount;
  cache.lastParent = lastUserParent(bubbles);
}

function loadBubbleCached(
  db: Kv,
  cid: string,
  id: string,
  cache: ComposerReadCache | undefined,
  lens: Map<string, number> | null,
): { bubble: ComposerBubble; createdAt: number | null } | null {
  if (cache && lens) {
    const n = lens.get(id) ?? 0;
    const hit = cache.loaded.get(id);
    if (hit && cache.lens.get(id) === n) return hit;
    const loaded = loadBubble(db, cid, id);
    if (loaded) {
      cache.lens.set(id, n);
      cache.loaded.set(id, loaded);
    }
    return loaded;
  }
  return loadBubble(db, cid, id);
}

export function readComposerView(db: Kv, cid: string, cache?: ComposerReadCache): ComposerView | null {
  const cell = db.query("SELECT value FROM cursorDiskKV WHERE key=?1").get(`composerData:${cid}`) as { value?: unknown } | null;
  const raw = cellText(cell?.value);
  if (!raw) return null;
  let composer: unknown;
  try { composer = JSON.parse(raw); } catch { return null; }
  const headers = asRecord(composer)?.fullConversationHeadersOnly;
  const ids: string[] = [];
  if (Array.isArray(headers)) {
    for (const h of headers) {
      const id = asRecord(h)?.bubbleId;
      if (typeof id === "string" && id) ids.push(id);
    }
  }
  // PF39WTSM 2026-11-11: the header list stays empty while bubbleId rows hold the turn.
  const fromHeaders = ids.length > 0;
  if (cache?.primed && cache.fromHeaders === fromHeaders) {
    if (fromHeaders && sameIds(ids, cache.orderedIds)) {
      refreshHeaderLens(db, cid, ids, cache);
      return parseComposer(cid, composer, assembleCachedBubbles(cache, true));
    }
    if (!fromHeaders) {
      const count = bubbleKeyCount(db, cid);
      if (count === cache.keyCount) {
        refreshWatchedTurns(db, cid, cache);
        let bubbles = assembleCachedBubbles(cache, false);
        const nextParent = lastUserParent(bubbles);
        if (nextParent && nextParent !== cache.lastParent) refreshParentRange(db, cid, nextParent, cache);
        bubbles = assembleCachedBubbles(cache, false);
        cache.lastParent = lastUserParent(bubbles);
        return parseComposer(cid, composer, bubbles);
      }
      if (count >= 0) {
        const prev = cache.lastParent;
        cache.orderedIds = fallbackBubbleIds(db, cid);
        cache.keyCount = count;
        loadMissingBubbles(db, cid, cache);
        refreshParentRange(db, cid, prev, cache);
        for (const parent of unloadedParents(cache)) {
          if (parent !== prev) refreshParentRange(db, cid, parent, cache);
        }
        let bubbles = assembleCachedBubbles(cache, false);
        const nextParent = lastUserParent(bubbles);
        if (nextParent && nextParent !== prev) refreshParentRange(db, cid, nextParent, cache);
        bubbles = assembleCachedBubbles(cache, false);
        cache.lastParent = lastUserParent(bubbles);
        return parseComposer(cid, composer, bubbles);
      }
    }
  }
  const bubbleIds = fromHeaders ? ids : fallbackBubbleIds(db, cid);
  const lens = cache ? bubbleValueLengths(db, cid) : null;
  const rows: { bubble: ComposerBubble; createdAt: number | null }[] = [];
  for (const id of bubbleIds) {
    const loaded = loadBubbleCached(db, cid, id, cache, lens);
    if (!loaded) continue;
    if (!fromHeaders && bubbleSplit(id)) {
      const child = fallbackChild(id, loaded.bubble);
      if (!child) continue;
      rows.push({ bubble: child, createdAt: loaded.createdAt });
      continue;
    }
    rows.push(loaded);
  }
  const bubbles = fromHeaders ? rows.map((r) => r.bubble) : orderTurnsByCreatedAt(rows);
  if (cache) {
    primeComposerCache(
      cache,
      fromHeaders,
      bubbleIds,
      fromHeaders ? ids.length : bubbleKeyCount(db, cid),
      bubbles,
    );
  }
  return parseComposer(cid, composer, bubbles);
}

type ComposerLite = {
  status: string;
  generationId: string | null;
  unfinishedRunAt: number | null;
  lastRun: ComposerLastRun | null;
  hasBlockingPendingActions: boolean;
  hasPendingPlan: boolean;
  subagentIds: string[];
};

function readComposerLite(db: Kv, cid: string): ComposerLite | null {
  const cell = db.query("SELECT value FROM cursorDiskKV WHERE key=?1").get(`composerData:${cid}`) as { value?: unknown } | null;
  const raw = cellText(cell?.value);
  if (!raw) return null;
  try {
    const o = asRecord(JSON.parse(raw));
    if (!o) return null;
    const unfinishedRaw = o.unfinishedRunAt;
    const ids = Array.isArray(o.subagentComposerIds)
      ? o.subagentComposerIds.filter((x): x is string => typeof x === "string" && !!x)
      : [];
    return {
      status: typeof o.status === "string" ? o.status : "",
      generationId: generationField(o, "chatGenerationUUID"),
      unfinishedRunAt: typeof unfinishedRaw === "number" && unfinishedRaw > 0 ? unfinishedRaw : null,
      lastRun: lastRunOf(o),
      hasBlockingPendingActions: o.hasBlockingPendingActions === true,
      hasPendingPlan: o.hasPendingPlan === true,
      subagentIds: ids,
    };
  } catch {
    return null;
  }
}

/** Header fields only. A completed chat is idle without opening bubble rows. */
export function cheapComposerBusy(db: Kv, cid: string): boolean {
  const snap = readComposerLite(db, cid);
  if (!snap) return false;
  return composerTurnInFlight(snap);
}

export function cheapComposerTreeBusy(db: Kv, cid: string): boolean {
  const snap = readComposerLite(db, cid);
  if (!snap) return false;
  if (composerTurnInFlight(snap)) return true;
  return snap.subagentIds.some((id) => cheapComposerBusy(db, id));
}

function childOf(cursor: ComposerCursor, cid: string): ChildCursor {
  return cursor.children[cid] ?? { texts: [], closed: false };
}

function doneStatus(status: string): boolean {
  return status === "completed" || status === "success";
}

function abortReasonOf(snap: { abortReason?: string | null }): string {
  return typeof snap.abortReason === "string" ? snap.abortReason.trim() : "";
}

/** Cursor user abort: composer aborted, and abortReason is user or remote_control. */
export function isUserAbortedComposer(snap: { status?: string; abortReason?: string | null }): boolean {
  const reason = abortReasonOf(snap);
  return snap.status === "aborted" && (reason === "user" || reason === "remote_control");
}

/**
 * Idle stop kind. Follow Cursor lastRun outcome plus abortReason.
 * A leftover `status==="aborted"` shell with empty abortReason is not a user abort.
 */
export function composerIdleStopStatus(
  snap: {
    status: string;
    abortReason?: string | null;
    lastRun?: ComposerLastRun | null;
  },
  turnError?: unknown,
): "completed" | "aborted" | "error" {
  const reason = abortReasonOf(snap);
  const last = snap.lastRun?.status;
  if (turnError || snap.status === "error" || reason === "error" || last === LAST_RUN_FAILED) return "error";
  if (isUserAbortedComposer(snap)) return "aborted";
  return "completed";
}

/**
 * Cursor loading / glass busy：
 * - `generating` / Ask / plan
 * - Agents Window：status 常停在 `aborted`。忙闲跟 `conversationState.lastRun`，
 *   不跟通知显隐。`lastRun.status===RUNNING` 且 runId 等于 live uuid 才 busy
 *   （r-1b059366）。`COMPLETED`/`FAILED`/`INTERRUPTED` 即使 ura+uuid 残留也 idle
 *   （r-dc6e907a、r-f7b200f9）。
 * 不认：裸 unfinishedRunAt（旧 Task 子会粘数年）、裸 uuid、queueItems。
 * lastRun 缺失时才退回旧壳：ura+uuid，且开轮不是 Cursor 合成通知。
 */
const BACKGROUND_TASK_COMPLETION = 3;

function openTurnIsCursorSynthetic(bubbles: readonly ComposerBubble[] | undefined): boolean {
  if (!bubbles?.length) return false;
  for (let i = bubbles.length - 1; i >= 0; i--) {
    const b = bubbles[i];
    if (b?.type !== 1 || !b.text.trim()) continue;
    if (b.simulated === true && b.simulatedReason === BACKGROUND_TASK_COMPLETION) return true;
    if (isNotificationOnlyPrompt(b.text)) return true;
    return isCursorProtocolUser(extractUserText(b.text));
  }
  return false;
}

export function composerTurnInFlight(snap: {
  status: string;
  generationId?: string | null;
  queueCount?: number;
  hasBlockingPendingActions?: boolean;
  hasPendingPlan?: boolean;
  unfinishedRunAt?: number | null;
  lastRun?: ComposerLastRun | null;
  bubbles?: readonly ComposerBubble[];
}): boolean {
  if (snap.status === "generating") return true;
  if (lastRunBusy(snap)) return true;
  const ura = typeof snap.unfinishedRunAt === "number" && snap.unfinishedRunAt > 0;
  const liveGen = !!(snap.generationId && String(snap.generationId).trim());
  // lastRun 已收口：残留 ura+uuid 不当 busy。
  if (lastRunSettled(snap)) {
    if (snap.status === "aborted" || snap.status === "error") return false;
    if (snap.hasBlockingPendingActions) return true;
    if (snap.hasPendingPlan) return true;
    return false;
  }
  // NAL 直接续聊：aborted + ura + live uuid。无 uuid 的 ura 是粘滞，不当 busy。
  if (ura && liveGen && snap.status !== "completed") {
    if (!snap.lastRun) {
      if (!openTurnIsCursorSynthetic(snap.bubbles)) return true;
    } else if (!lastRunMatches(snap)) {
      // 新 uuid 已签发、lastRun 仍是上一轮：未知，保持 busy，避免提前收口。
      return true;
    }
  }
  if (snap.status === "aborted" || snap.status === "error") return false;
  if (snap.hasBlockingPendingActions) return true;
  if (snap.hasPendingPlan) return true;
  return false;
}

/** 父∪Task 子 loading 并集；feed reopen / 收口共用。 */
export function composerTreeBusy(
  parent: Parameters<typeof composerTurnInFlight>[0],
  children: readonly Parameters<typeof composerTurnInFlight>[0][],
): boolean {
  return composerTurnInFlight(parent) || children.some((c) => composerTurnInFlight(c));
}

/**
 * uuid 已空且 Cursor 未握着时，是否仍应暂缓 stop。
 * true = 挡停（新轮还没 lived，防陈旧 completed 壳误收口）；
 * false = 允许 stop（含：中途 steer 空 requestId，但 hub live 已 lived）。
 *
 * 空 openReq 只认 liveGenerationId ∈ livedGens，不认旧 armedGen，
 * 否则终态壳上新插一句空 requestId 会立刻误停。
 *
 * live 已签发但尚未 lived：即便 openReq 是上一轮已 lived 的号也要挡
 * （Windows hub 续聊刚签发、Cursor 还在上一轮 completed 壳上）。
 */
export function shouldHoldStopBeforeTurnLived(input: {
  openReq: string;
  livedGens: readonly string[];
  liveGenerationId?: string | null;
  freshWork: boolean;
  settledOk: boolean;
  turnError: boolean;
  status: string;
}): boolean {
  if (input.freshWork || input.settledOk || input.turnError) return false;
  if (input.status === "aborted" || input.status === "error") return false;
  const openReq = input.openReq.trim();
  const live = (input.liveGenerationId ?? "").trim();
  if (live && !input.livedGens.includes(live)) return true;
  if (openReq) return !input.livedGens.includes(openReq);
  if (live && input.livedGens.includes(live)) return false;
  return true;
}

function cursorHoldsThisTurn(snap: ComposerView, openReq: string, genChanged: boolean): boolean {
  if (!composerTurnInFlight(snap)) return false;
  const uuid = snap.generationId?.trim() || "";
  if (genChanged && uuid && openReq && openReq !== uuid) return false;
  return true;
}

function requestIdBefore(bubbles: ComposerBubble[], index: number): string | null {
  for (let i = index - 1; i >= 0; i--) {
    const b = bubbles[i];
    const id = b?.type === 1 ? b.requestId.trim() : "";
    if (id) return id;
  }
  return null;
}

function lastUserIndex(bubbles: ComposerBubble[]): number {
  let last = -1;
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i];
    if (b?.type === 1 && b.text.trim()) last = i;
  }
  return last;
}

/** Warm cursor: keep the last seen user and everything after it. Cold cursor still sees the full chat. */
export function composerTickView(snap: ComposerView, cursor: ComposerCursor): ComposerView {
  if (!cursor.users.length) return snap;
  const seen = new Set(cursor.users);
  let start = -1;
  for (let i = 0; i < snap.bubbles.length; i++) {
    const b = snap.bubbles[i];
    if (b?.type === 1 && b.text.trim() && seen.has(b.id)) start = i;
  }
  if (start <= 0) return snap;
  return { ...snap, bubbles: snap.bubbles.slice(start) };
}

/** The user turn that contains this bubble. `chatGenerationUUID` belongs only to the open turn. */
function generationOwning(bubbles: ComposerBubble[], index: number, openGen: string | null): string | null {
  const last = lastUserIndex(bubbles);
  let gen: string | null = null;
  let open = false;
  for (let i = 0; i <= index; i++) {
    const b = bubbles[i];
    if (b?.type === 1 && b.text.trim()) {
      gen = b.requestId || null;
      open = i === last;
    }
  }
  if (gen) return gen;
  return open ? openGen : null;
}

function bubbleIsBody(b: ComposerBubble): boolean {
  return !!(b.thinking || b.toolName || (b.type === 2 && b.text.trim()));
}

/** Body the feed already emitted on an earlier tick. A later bubble order must not count it again. */
function bodyAlreadyEmitted(b: ComposerBubble, cursor: ComposerCursor): boolean {
  if (!bubbleIsBody(b)) return false;
  if (b.thinking && !cursor.thoughts.includes(`${b.id}\0${b.thinking}`)) return false;
  if (b.toolName && !cursor.tools.includes(b.id)) return false;
  if (b.type === 2 && b.text.trim() && !b.toolName && !cursor.assistants.includes(b.id)) return false;
  return true;
}

/** Bubbles after the user that owns `gen`, and before the next user. */
function turnSlice(bubbles: ComposerBubble[], gen: string | null): { owner: number; slice: ComposerBubble[] } {
  let owner = -1;
  if (gen) {
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      if (b?.type === 1 && b.text.trim() && b.requestId === gen) {
        owner = i;
        break;
      }
    }
  }
  if (owner < 0) owner = lastUserIndex(bubbles);
  if (owner < 0) return { owner: -1, slice: bubbles };
  let end = bubbles.length;
  for (let i = owner + 1; i < bubbles.length; i++) {
    const b = bubbles[i];
    if (b?.type === 1 && b.text.trim()) {
      end = i;
      break;
    }
  }
  return { owner, slice: bubbles.slice(owner + 1, end) };
}

function textTurnSettled(b: ComposerBubble): boolean {
  return b.type === 2 && !!b.text.trim() && !b.toolName && (b.turnDurationMs ?? 0) > 0;
}

/** `/s:<n>` belongs to its parent bubble. A step of another parent is not this turn. */
function stepParent(id: string): string | null {
  const split = bubbleSplit(id);
  if (!split || !/^s:\d+$/.test(split.tail)) return null;
  return split.parent;
}

/**
 * r-4900ac33: the reply step carries `turnDurationMs` while `chatGenerationUUID` stays
 * set, so the uuid-cleared stop never runs and the card keeps spinning. A swap onto
 * another generation must not treat the previous turn's duration as this turn finishing.
 */
function settledOpenTurn(snap: ComposerView, gen: string | null): { ok: boolean; owner: number; slice: ComposerBubble[] } {
  const owned = turnSlice(snap.bubbles, gen);
  const user = owned.owner >= 0 ? snap.bubbles[owned.owner] : undefined;
  if (gen && user?.requestId && user.requestId !== gen) return { ok: false, owner: owned.owner, slice: owned.slice };
  // v1.1: toolStillRunning 不再否决收口；busy 只认 composerTurnInFlight。
  const userId = user?.id ?? "";
  // r-7a755f88: an older /s:n with turnDurationMs sorts after the new user when
  // the header list is empty. That duration belongs to its own parent.
  const settles = owned.slice.some((b) => {
    if (!textTurnSettled(b)) return false;
    const parent = stepParent(b.id);
    return !parent || parent === userId;
  });
  return { ok: settles, owner: owned.owner, slice: owned.slice };
}

/** Error on the open turn. A composer-level error does not belong to a later user. */
function openTurnError(snap: ComposerView, gen: string | null): string {
  const owned = turnSlice(snap.bubbles, gen);
  for (const b of owned.slice) {
    const text = (b.errorText ?? "").trim();
    if (text) return text;
  }
  const root = (snap.errorText ?? "").trim();
  if (!root || (snap.status !== "aborted" && snap.status !== "error")) return "";
  const earlierUser = owned.owner > 0 && snap.bubbles.slice(0, owned.owner).some((b) => b.type === 1 && !!b.text.trim());
  return earlierUser ? "" : root;
}

/** This user's own `/s:n` has finished. A parentless duration can belong to the previous turn. */
function ownStepSettled(snap: ComposerView, req: string): { ok: true; owner: number; slice: ComposerBubble[] } | null {
  if (!req) return null;
  const byRequest = settledOpenTurn(snap, req);
  if (!byRequest.ok) return null;
  const userId = snap.bubbles[byRequest.owner]?.id ?? "";
  const own = byRequest.slice.some((b) => textTurnSettled(b) && stepParent(b.id) === userId);
  return own ? { ok: true, owner: byRequest.owner, slice: byRequest.slice } : null;
}

function bsp(snap: ComposerView, bubble: ComposerBubble, generationId?: string | null): DbEvent {
  const gen = generationId === undefined ? snap.generationId : generationId;
  return {
    source: "db",
    hook: "beforeSubmitPrompt",
    conversationId: snap.cid,
    payload: {
      prompt: bubble.text,
      conversation_id: snap.cid,
      bubble_id: bubble.id,
      ...(gen ? { generation_id: gen } : {}),
      ...(bubble.simulated ? {
        simulated: true,
        ...(typeof bubble.simulatedReason === "number" ? { simulated_reason: bubble.simulatedReason } : {}),
        ...(bubble.simulatedTitle ? { simulated_title: bubble.simulatedTitle } : {}),
        ...(bubble.simulatedSuppressUi ? { simulated_suppress_ui: true } : {}),
      } : {}),
      ...(bubble.imagePaths?.length ? { image_paths: bubble.imagePaths } : {}),
      ...(bubble.mentions?.length ? { mentions: bubble.mentions } : {}),
    },
  };
}

type UnseenGroup = { start: number; end: number; gen: string | null };

/** Unseen user bubbles, grouped when they share a requestId (one generation). */
function unseenTurnGroups(bubbles: ComposerBubble[], seenUsers: string[]): UnseenGroup[] {
  const idxs: number[] = [];
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i];
    if (b?.type === 1 && b.text.trim() && !seenUsers.includes(b.id)) idxs.push(i);
  }
  const groups: UnseenGroup[] = [];
  for (let n = 0; n < idxs.length; n++) {
    const i = idxs[n]!;
    const gen = bubbles[i]!.requestId.trim() || null;
    const end = n + 1 < idxs.length ? idxs[n + 1]! : bubbles.length;
    const prev = groups[groups.length - 1];
    if (prev && gen && prev.gen === gen) {
      prev.end = end;
      continue;
    }
    groups.push({ start: i, end, gen });
  }
  return groups;
}

/** Terminal cards stay on the table feed so a Cursor-typed turn can reopen them. */
export function composerFeedWatches(run: {
  status: string;
  conversation_id: string | null;
  end_reason?: string | null;
  created_at?: number | null;
  started_at?: number | null;
}, now = Date.now()): boolean {
  if (run.status === "dispatched" || run.status === "binding" || run.status === "running") return true;
  if (run.end_reason === "OPERATOR_CLOSED") return false;
  if (run.status === "unknown" && run.end_reason === "BIND_TIMEOUT" && !run.conversation_id?.trim()) {
    const anchor = run.started_at ?? run.created_at;
    return typeof anchor === "number" && now - anchor < TRANSCRIPT_BIND_WINDOW_MS;
  }
  if (!run.conversation_id?.trim()) return false;
  return run.status === "completed" || run.status === "error" || run.status === "aborted" || run.status === "cancelled";
}

export function composerIdleKey(
  status: string,
  generationId: string | null,
  bubbleIds: readonly string[],
  lastRun?: ComposerLastRun | null,
): string {
  const run = lastRun ? `${lastRun.runId}:${lastRun.status}:${lastRun.finishedAtMs ?? ""}` : "";
  return `${status}\n${generationId ?? ""}\n${run}\n${bubbleIds.join("\n")}`;
}

/** Header list empty: the turn lives in bubble rows. Lengths change when `/s:n` text arrives. */
function bubbleRowFingerprint(db: Kv, cid: string): string[] {
  const start = `bubbleId:${cid}:`;
  const end = `bubbleId:${cid};`;
  let rows: { key?: unknown; n?: unknown }[] = [];
  try {
    rows = db.query("SELECT key, length(value) AS n FROM cursorDiskKV WHERE key >= ?1 AND key < ?2").all(start, end) as { key?: unknown; n?: unknown }[];
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const row of rows) {
    const key = typeof row.key === "string" ? row.key : "";
    const rest = bubbleRest(key, start);
    if (!rest) continue;
    out.push(`${rest}#${Number(row.n) || 0}`);
  }
  out.sort();
  return out;
}

export function readComposerHead(
  db: Kv,
  cid: string,
  cache?: ComposerReadCache,
): { generationId: string | null; idleKey: string } | null {
  const cell = db.query("SELECT value FROM cursorDiskKV WHERE key=?1").get(`composerData:${cid}`) as { value?: unknown } | null;
  const raw = cellText(cell?.value);
  if (!raw) return null;
  let composer: unknown;
  try { composer = JSON.parse(raw); } catch { return null; }
  const o = asRecord(composer);
  if (!o) return null;
  const gen = typeof o.chatGenerationUUID === "string" && o.chatGenerationUUID.trim() ? o.chatGenerationUUID.trim() : null;
  const status = typeof o.status === "string" ? o.status : "";
  const ids: string[] = [];
  if (Array.isArray(o.fullConversationHeadersOnly)) {
    for (const h of o.fullConversationHeadersOnly) {
      const id = asRecord(h)?.bubbleId;
      if (typeof id === "string" && id) ids.push(id);
    }
  }
  // An empty header never changes when step text lands in bubbleId rows.
  // After the first full read, watch the key count and the open turn only.
  let watch: string[];
  if (ids.length > 0) watch = ids;
  else if (cache?.primed && !cache.fromHeaders && cache.lastParent) {
    const parents = new Set<string>([cache.lastParent, ...unloadedParents(cache)]);
    const tail = new Map<string, number>();
    for (const parent of parents) {
      const range = parentRange(cid, parent);
      for (const [id, n] of bubbleValueLengths(db, cid, range.start, range.end)) tail.set(id, n);
    }
    watch = [`count:${bubbleKeyCount(db, cid)}`, ...[...tail.entries()].map(([id, n]) => `${id}#${n}`).sort()];
  } else watch = bubbleRowFingerprint(db, cid);
  return { generationId: gen, idleKey: composerIdleKey(status, gen, watch, lastRunOf(o)) };
}

/** One composer row. Follow-up wait uses this so it does not scan bubbles. */
export function readComposerTurnInFlight(db: Kv, cid: string): boolean {
  if (!cid) return false;
  try {
    const cell = db.query("SELECT value FROM cursorDiskKV WHERE key=?1").get(`composerData:${cid}`) as { value?: unknown } | null;
    const raw = cellText(cell?.value);
    if (!raw) return false;
    const o = asRecord(JSON.parse(raw));
    if (!o) return false;
    const status = typeof o.status === "string" ? o.status : "";
    const unfinishedRaw = o.unfinishedRunAt;
    const unfinishedRunAt = typeof unfinishedRaw === "number" && unfinishedRaw > 0 ? unfinishedRaw : null;
    const gen = typeof o.chatGenerationUUID === "string" && o.chatGenerationUUID.trim()
      ? o.chatGenerationUUID.trim()
      : null;
    const lastRun = lastRunOf(o);
    const cheap = composerTurnInFlight({
      status,
      generationId: gen,
      hasBlockingPendingActions: o.hasBlockingPendingActions === true,
      hasPendingPlan: o.hasPendingPlan === true,
      unfinishedRunAt,
      lastRun,
    });
    if (!cheap) return false;
    if (status === "generating" || o.hasBlockingPendingActions === true || o.hasPendingPlan === true) {
      return true;
    }
    if (lastRunBusy({ generationId: gen, lastRun }) || lastRunSettled({ generationId: gen, lastRun })) {
      return cheap;
    }
    // lastRun 缺失时 ura+uuid 可能是纯通知轮残留。读开轮用户句，避免 ingest probe 把终态卡拉回。
    const view = readComposerView(db, cid);
    return view ? composerTurnInFlight(view) : cheap;
  } catch {
    return false;
  }
}

/**
 * r-ac71f2e4: a blocked subagent keeps chatGenerationUUID and status "none" forever.
 * The parent tool row is already error or completed, so that leftover uuid is not work.
 */
function childReleaseStatus(parent: ComposerView, cid: string): "error" | "success" | null {
  const tool = parent.bubbles.find((b) =>
    b.subagentComposerId === cid && (b.toolStatus === "completed" || b.toolStatus === "error"));
  if (!tool) return null;
  return tool.toolStatus === "error" ? "error" : "success";
}

/**
 * Events the hub already understands. Busy follows the glass sidebar (generating /
 * Ask / plan), not a lingering chatGenerationUUID.
 * `liveGenerationId` is the hub-issued gen for this follow-up. A steer with no
 * requestId must stop on that gen. The previous user requestId is already retired,
 * and decideStop would leave the card running.
 */
export function planComposerTick(
  snap: ComposerView,
  children: ComposerView[],
  cursor: ComposerCursor,
  liveGenerationId?: string | null,
): { events: DbEvent[]; cursor: ComposerCursor } {
  const next = structuredClone(cursor);
  if (!Array.isArray(next.livedGens)) next.livedGens = [];
  if (typeof next.stopResendCount !== "number") next.stopResendCount = 0;
  const events: DbEvent[] = [];
  const emit = (ev: DbEvent) => events.push(ev);
  const flushedNow = new Set<string>();
  const seenUsers = new Set(next.users);
  const seenThoughts = new Set(next.thoughts);
  const seenTools = new Set(next.tools);
  const seenAssistants = new Set(next.assistants);
  const priorUsers = new Set(cursor.users);
  const priorAssistants = new Set(cursor.assistants);
  const rememberUser = (id: string) => {
    if (seenUsers.has(id)) return;
    seenUsers.add(id);
    next.users.push(id);
  };
  const rememberAssistant = (id: string) => {
    if (seenAssistants.has(id)) return;
    seenAssistants.add(id);
    next.assistants.push(id);
  };
  // livedGens：本 feed 见过 generating。uuid 清空收口要求本轮 lived（防陈旧壳误停）；
  // 最终 aborted 闸在 uuidGone || lived。注释勿写成「收口完全不看 lived」。
  if (snap.status === "generating") {
    const live = snap.generationId?.trim();
    if (live && !next.livedGens.includes(live)) next.livedGens.push(live);
    next.stopResendCount = 0;
  }
  const flushText = (b: ComposerBubble, gen: string | null): boolean => {
    const text = b.text.trim();
    if (b.type !== 2 || !text || b.toolName) return false;
    const prev = next.assistantText[b.id];
    if (prev === text) return false;
    // r-af47f349 s:29: the first snapshot ended at "0.4." and the same step
    // later grew. A different string is not this bubble filling in.
    if (prev && !(text.startsWith(prev) && text.length > prev.length)) return false;
    if (!prev && seenAssistants.has(b.id)) {
      next.assistantText[b.id] = text;
      return false;
    }
    next.assistantText[b.id] = text;
    rememberAssistant(b.id);
    flushedNow.add(b.id);
    emit({
      source: "db",
      hook: "afterAgentResponse",
      conversationId: snap.cid,
      payload: {
        text,
        conversation_id: snap.cid,
        bubble_id: b.id,
        ...(gen ? { generation_id: gen } : {}),
      },
    });
    return true;
  };
  const noteBubble = (b: ComposerBubble, gen: string | null, armGen: string | null) => {
    if (b.thinking) {
      const key = `${b.id}\0${b.thinking}`;
      if (!seenThoughts.has(key)) {
        seenThoughts.add(key);
        next.thoughts.push(key);
        emit({
          source: "db",
          hook: "afterAgentThought",
          conversationId: snap.cid,
          payload: { text: b.thinking, conversation_id: snap.cid, bubble_id: b.id, ...(gen ? { generation_id: gen } : {}) },
        });
      }
    }
    if (b.toolName && !seenTools.has(b.id)) {
      seenTools.add(b.id);
      next.tools.push(b.id);
      emit({
        source: "db",
        hook: "preToolUse",
        conversationId: snap.cid,
        payload: {
          tool_name: b.toolName,
          tool_input: b.toolInput,
          conversation_id: snap.cid,
          bubble_id: b.id,
          // Closed turns are history. Their generation must not arm, or a replay
          // steals live from the open turn and the real stop is ignored.
          ...(armGen ? { generation_id: armGen } : {}),
        },
      });
    }
    if (b.subagentComposerId && !next.children[b.subagentComposerId]) {
      const desc = typeof b.toolInput?.description === "string" ? b.toolInput.description
        : typeof b.toolInput?.prompt === "string" ? b.toolInput.prompt : "";
      next.children[b.subagentComposerId] = { texts: [], closed: false };
      emit({
        source: "db",
        hook: "subagentStart",
        conversationId: b.subagentComposerId,
        payload: {
          conversation_id: b.subagentComposerId,
          parent_conversation_id: snap.cid,
          subagent_id: b.subagentComposerId,
          description: desc || "子代理",
          task: desc,
          bubble_id: b.id,
        },
      });
    }
    const toolDone = b.toolName && (b.toolStatus === "completed" || b.toolStatus === "error");
    if (b.type === 2 && b.text.trim() && toolDone && !seenAssistants.has(b.id)) {
      rememberAssistant(b.id);
      emit({
        source: "db",
        hook: "afterAgentResponse",
        conversationId: snap.cid,
        payload: { text: b.text, conversation_id: snap.cid, bubble_id: b.id },
      });
    }
  };

  // A stopped turn can still receive `/s:n` text. Write that body before any
  // newer user, or it lands on the next prompt.
  if (cursor.stopped) {
    for (const b of snap.bubbles) {
      const parent = stepParent(b.id);
      if (!parent || !priorUsers.has(parent)) continue;
      const owner = snap.bubbles.find((u) => u.type === 1 && u.id === parent);
      flushText(b, owner?.requestId.trim() || null);
    }
  }

  // r-97b7ca05: the feed already emitted later users and moved on, so the
  // turn-boundary flush never saw these text bubbles. Closed turns still owe
  // their bodies. The open turn (bubbles after the last user) stays unflushed.
  const closedThrough = lastUserIndex(snap.bubbles);
  if (closedThrough > 0) {
    let owner = -1;
    for (let i = 0; i < closedThrough; i++) {
      const b = snap.bubbles[i];
      if (!b) continue;
      if (b.type === 1 && b.text.trim()) owner = i;
      if (owner < 0) continue;
      let boundary = -1;
      for (let j = i + 1; j <= closedThrough; j++) {
        const n = snap.bubbles[j];
        if (n?.type === 1 && n.text.trim()) { boundary = j; break; }
      }
      if (boundary < 0 || !seenUsers.has(snap.bubbles[boundary]!.id)) continue;
      flushText(b, snap.bubbles[owner]!.requestId.trim() || null);
    }
  }

  // A finished composer turn often never shows uuid=null: the next user bubble
  // replaces chatGenerationUUID first. Flush the text-only answer and stop the
  // previous generation before that user is emitted, or the body is skipped and
  // the card stays running. A uuid swap with no new user is a resume — leave it.
  const newUserAt = snap.bubbles.findIndex((b) => b.type === 1 && b.text.trim() && !seenUsers.has(b.id));
  const priorGen = next.generationId;
  const genChanged = !!(snap.generationId && priorGen && snap.generationId !== priorGen);
  const uuidGone = !snap.generationId && next.sawGeneration;
  const turnMoved = genChanged || uuidGone || next.abortSeen;
  let cut = -1;
  if (newUserAt > 0 && turnMoved) cut = newUserAt;
  else if (genChanged && next.sawGeneration && !next.stopped) {
    let lastKnown = -1;
    for (let i = 0; i < snap.bubbles.length; i++) {
      const b = snap.bubbles[i];
      if (b?.type === 1 && b.text.trim() && seenUsers.has(b.id)) lastKnown = i;
    }
    if (lastKnown > 0) cut = lastKnown;
  }
  // r-6ddc3f97: uuid already moved on an earlier tick, so genChanged is false when
  // the protocol user shows up. Flush the text sitting in front of that user.
  // Do not stop — that sentence is still this card's turn.
  if (
    newUserAt > 0 && !turnMoved && !next.stopped && next.sawGeneration
    && snap.generationId && next.armedGen === snap.generationId
  ) {
    const prevGen = requestIdBefore(snap.bubbles, newUserAt);
    if (prevGen && prevGen !== snap.generationId) {
      for (const b of snap.bubbles.slice(0, newUserAt)) flushText(b, prevGen);
    }
  }
  if (cut > 0 && next.sawGeneration && !next.stopped && turnMoved) {
    let flushed = false;
    for (const b of snap.bubbles.slice(0, cut)) {
      if (flushText(b, priorGen) || flushedNow.has(b.id)) flushed = true;
    }
    const stopForNewUser = newUserAt > 0;
    // busy = 父∪Task 子 composerTurnInFlight（loading 并集）。不认 closed 粘滞、不 reopen 兜底。
    // 新用户切轮时 closeGen 若已是未 lived 的 open uuid，会把续聊当场收成 aborted。
    // 上一拍 cursor 已 stopped：新用户只是开新轮，禁止再给旧 closeGen 发 stop
    // （uuid 仍挂旧 gen 时会误 completed / STOP_GEN_RETIRED）。
    const childBusy = children.some((c) => composerTurnInFlight(c));
    if ((stopForNewUser || flushed) && !composerTurnInFlight(snap) && !childBusy && !(cursor.stopped && stopForNewUser)) {
      const closeGen = next.armedGen || priorGen;
      const openGen = (snap.generationId || "").trim();
      const freshOpen = !!(openGen && closeGen === openGen && !next.livedGens.includes(openGen)
        && (snap.status === "aborted" || snap.status === "error"));
      if (!freshOpen) {
        const stopStatus = composerIdleStopStatus(snap);
        next.stopped = true;
        emit({
          source: "db",
          hook: "stop",
          conversationId: snap.cid,
          payload: {
            status: stopStatus,
            conversation_id: snap.cid,
            ...(closeGen ? { generation_id: closeGen } : {}),
            ...(stopStatus === "error" ? { error: "COMPOSER_ERROR" } : {}),
          },
        });
      }
    }
  }

  // Card was already stopped, so the feed was not watching. A Cursor-typed turn
  // is a new user whose requestId is that turn's generation. Flush its body
  // before any later live user, or the prompt lands and the answer never does.
  if (next.stopped && newUserAt >= 0) {
    const groups = unseenTurnGroups(snap.bubbles, next.users);
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g]!;
      const isLast = g === groups.length - 1;
      const live = isLast && !!snap.generationId && (!group.gen || group.gen === snap.generationId);
      const gen = group.gen || (live ? snap.generationId : null);
      const slice = snap.bubbles.slice(group.start, group.end);
      next.stopped = false;
      for (const b of slice) {
        if (b.type === 1 && b.text.trim() && !seenUsers.has(b.id)) {
          emit(bsp(snap, b, gen));
          rememberUser(b.id);
          if (gen) next.armedGen = gen;
        }
        noteBubble(b, gen, live ? gen : null);
        if (!live) flushText(b, gen);
      }
      const hold = isLast && !live && !snap.generationId && snap.status === "aborted" && !next.abortSeen;
      if (gen) {
        next.generationId = gen;
        next.sawGeneration = true;
      }
      if (live || hold) continue;
      {
        const freshText = slice.some((b) => b.type === 2 && !!b.text.trim() && !b.toolName && !priorAssistants.has(b.id));
        // r-5d82dd7b / r-7a755f88: status is still the previous turn's completed
        // or aborted, and a step row already emitted sits after the new user.
        // That is not this turn's reply. Cursor leaves status at aborted after
        // a normal turn, so completed/success alone does not cover it.
        if (isLast && !freshText && (doneStatus(snap.status) || snap.status === "aborted")) continue;
        // Sidebar busy: generating / Ask / plan — not uuid alone.
        if (isLast && cursorHoldsThisTurn(snap, group.gen || "", genChanged)) continue;
        next.stopped = true;
        const closeGen = gen || liveGenerationId || next.armedGen;
        const stopStatus = composerIdleStopStatus(snap);
        emit({
          source: "db",
          hook: "stop",
          conversationId: snap.cid,
          payload: {
            status: stopStatus,
            conversation_id: snap.cid,
            ...(closeGen ? { generation_id: closeGen } : {}),
            ...(stopStatus === "error" ? { error: "COMPOSER_ERROR" } : {}),
          },
        });
      }
    }
  }

  const openAt = lastUserIndex(snap.bubbles);
  const openReq = openAt >= 0 ? (snap.bubbles[openAt]?.requestId.trim() || "") : "";
  if (snap.generationId) {
    // requestId 和 chatGenerationUUID 可以整轮都不是同一个。已用 requestId 收口时不要解开。
    const armedIsThisTurn = next.armedGen === snap.generationId || (openReq !== "" && next.armedGen === openReq);
    if (next.stopped && !armedIsThisTurn) next.stopped = false;
    next.generationId = snap.generationId;
    next.sawGeneration = true;
  }

  for (let i = 0; i < snap.bubbles.length; i++) {
    const b = snap.bubbles[i]!;
    if (b.type !== 1 || !b.text.trim() || seenUsers.has(b.id)) continue;
    const owning = generationOwning(snap.bubbles, i, snap.generationId);
    emit(bsp(snap, b, owning));
    rememberUser(b.id);
    // 提交已经落库。生成号此刻可能已经空了，收口仍要认这一轮开始过。
    next.sawGeneration = true;
    // 用户 requestId 才是中台 live。chatGenerationUUID 写进 armedGen 后，
    // stop 对不上，decideStop 记 STOP_GEN_MISMATCH，卡片一直转圈（r-17a94c8c）。
    if (i === openAt && owning) next.armedGen = owning;
  }
  const lastUser = openAt >= 0 ? snap.bubbles[openAt] : undefined;
  // 这一轮自己的 /s:n 已经写完。uuid 换成另一个值也要收口，不能再武装成新的一轮。
  const finishedOnSwap = genChanged && ownStepSettled(snap, openReq) != null;
  // 还没收口时，uuid 中途换成另一轮才改 armedGen。开局就和 requestId 不同的 uuid 不能盖掉 requestId。
  // 这条用户自己的 requestId 已经收过口，uuid 再换一次不是新的一轮。
  // r-37a32bff / r-2e0fb47d: 再提交一次会把已经结束的卡片拉回运行，
  // 后面的工具和 stop 仍带着原来的 requestId，中台对不上，卡片一直转。
  // 没有 requestId 的协议句（r-ac71f2e4）仍要跟着新的 uuid 武装。
  const stoppedOnThisUser = cursor.stopped && openReq !== "" && next.armedGen === openReq;
  if (
    !stoppedOnThisUser && !finishedOnSwap && lastUser && snap.generationId && genChanged
    && next.armedGen !== snap.generationId
  ) {
    emit(bsp(snap, lastUser));
    next.armedGen = snap.generationId;
  }

  for (let i = 0; i < snap.bubbles.length; i++) {
    const owning = generationOwning(snap.bubbles, i, snap.generationId);
    const closedTurn = openAt >= 0 && i < openAt;
    noteBubble(snap.bubbles[i]!, owning, closedTurn ? null : owning);
  }

  for (const id of snap.subagentIds) {
    if (!next.children[id]) {
      next.children[id] = { texts: [], closed: false };
      emit({
        source: "db",
        hook: "subagentStart",
        conversationId: id,
        payload: {
          conversation_id: id,
          parent_conversation_id: snap.cid,
          subagent_id: id,
          description: "子代理",
          task: "",
        },
      });
    }
  }

  // 子代理仍写入详情。父卡 stop 只看子 composerTurnInFlight（与 Cursor loading 同源），
  // 不认 closed 粘滞，不用 transcript reopen。
  for (const child of children) {
    const cur = childOf(next, child.cid);
    const released = childReleaseStatus(snap, child.cid);
    let grew = false;
    for (const b of child.bubbles) {
      if (b.type !== 2 || !b.text.trim() || cur.texts.includes(b.text)) continue;
      grew = true;
      cur.texts.push(b.text);
      emit({
        source: "subagent-transcript",
        hook: null,
        conversationId: child.cid,
        payload: {
          __subagent_cid: child.cid,
          parent_conversation_id: snap.cid,
          role: "assistant",
          message: { content: [{ type: "text", text: b.text }] },
        },
      });
    }
    const sawWork = cur.texts.length > 0 || !!child.generationId;
    // 本拍还在长正文：不算结束。idle 且 aborted/completed/error（uuid 可残留）才闭（仅详情 turn_ended）。
    const selfDone = sawWork && !grew && !composerTurnInFlight(child) && (
      doneStatus(child.status)
      || child.status === "aborted"
      || child.status === "error"
      || !child.generationId
    );
    if (!cur.closed && (released || selfDone)) {
      cur.closed = true;
      emit({
        source: "subagent-transcript",
        hook: null,
        conversationId: child.cid,
        payload: {
          __subagent_cid: child.cid,
          parent_conversation_id: snap.cid,
          type: "turn_ended",
          status: released ?? (doneStatus(child.status) ? "success" : child.status),
        },
      });
    }
    next.children[child.cid] = cur;
  }
  const childBusy = children.some((c) => composerTurnInFlight(c));

  // An already-flushed step can still be growing. Emit the longer text on this
  // tick, including after the card has stopped, so the detail is not stuck on
  // the first snapshot.
  for (let i = 0; i < snap.bubbles.length; i++) {
    const b = snap.bubbles[i]!;
    if (!next.assistantText[b.id]) continue;
    flushText(b, generationOwning(snap.bubbles, i, snap.generationId));
  }

  const turnError = openTurnError(snap, next.generationId || openReq || null);
  // 第一次读到时 uuid 已经空了。不把「这一轮开始过」记上，uuidCleared 永远为假，空错误气泡就收不了口。
  if (
    !next.sawGeneration && !snap.generationId
    && (snap.status === "aborted" || snap.status === "error" || !!turnError)
  ) {
    next.sawGeneration = true;
    if (!next.armedGen) next.armedGen = openReq || snap.lastGenerationId || null;
  }
  const uuidCleared = !snap.generationId && (next.sawGeneration || doneStatus(snap.status));
  const heldByCursor = cursorHoldsThisTurn(snap, openReq, genChanged);
  if (snap.generationId) next.abortSeen = false;
  else if (uuidCleared && snap.status === "aborted") next.abortSeen = true;
  // idle 且 Cursor 未握着则收口；Task 子仍 inFlight 则挡（loading 并集）。
  if (uuidCleared && !heldByCursor && !next.stopped && !childBusy) {
    // 结算开着的这一轮（最后一条用户）。游标上的 generationId 常还是上一轮 requestId；
    // 空 requestId 的插话会被切在那一刀外面，自己的 turnDurationMs 永远不算 settled。
    // 没有自己的回复时，completed 仍是上一轮的壳，继续挡（不看 livedGens）。
    const openOwned = turnSlice(snap.bubbles, openReq || null);
    const freshWork = openOwned.slice.some((b) => bubbleIsBody(b) && !bodyAlreadyEmitted(b, cursor));
    const settled = settledOpenTurn(snap, openReq || null);
    const idleBeforeStart = shouldHoldStopBeforeTurnLived({
      openReq,
      livedGens: next.livedGens,
      liveGenerationId,
      freshWork,
      settledOk: settled.ok,
      turnError: !!turnError,
      status: snap.status,
    });
    if (!idleBeforeStart) {
      for (const b of openOwned.slice) flushText(b, liveGenerationId || next.generationId);
      // Terminal kind follows lastRun outcome and abortReason, not leftover
      // disk aborted and not whether this slice has assistant text.
      const stopStatus = composerIdleStopStatus(snap, turnError);
      if (!next.armedGen) next.armedGen = openReq || liveGenerationId || snap.lastGenerationId || null;
      // uuid 已空：决定权在 hub live（decideStop 对 live）。openReq/armedGen 若已 retire，
      // 盖上它们会 STOP_GEN_RETIRED，卡片停在运行中（r-6fcfec37）。
      const live = (liveGenerationId ?? "").trim() || null;
      const closeGen = live
        || (openReq ? (next.armedGen || next.generationId) : null)
        || next.armedGen
        || next.generationId;
      next.stopped = true;
      emit({
        source: "db",
        hook: "stop",
        conversationId: snap.cid,
        payload: {
          status: stopStatus,
          conversation_id: snap.cid,
          // r-ac71f2e4: a later thought can carry an older turn's requestId.
          // The armed submit is the generation decideStop compares to live.
          ...(closeGen ? { generation_id: closeGen } : {}),
          ...(stopStatus === "error" ? { error: "COMPOSER_ERROR" } : {}),
        },
      });
    }
  }
  if (!next.stopped) {
    const gen = snap.generationId ?? next.generationId;
    let settled = settledOpenTurn(snap, gen);
    const req = lastUser?.requestId.trim() || "";
    // uuid 从这一轮开始就和 requestId 不是同一个。不能等 uuid 清空。
    // uuid 换成另一个值、又没有新用户气泡：没有 /s:n 父气泡的时长仍是续跑。
    // 这一轮自己的 /s:n 已经写完时要收口，否则正文要等下一条用户消息（r-87f1e2cc）。
    if (!settled.ok && req && req !== gen) {
      if (!genChanged) settled = settledOpenTurn(snap, req);
      else {
        const own = ownStepSettled(snap, req);
        if (own) settled = own;
      }
    }
    if (settled.ok) {
      const ownerGen = snap.bubbles[settled.owner]?.requestId || gen;
      const stopGen = snap.generationId ? ownerGen : (next.armedGen || ownerGen);
      // 新用户已落库、uuid 仍挂旧轮：不得用旧轮 settled 再发 stop（续聊假 completed）。
      const staleUuidNewUser = !!(openReq && snap.generationId
        && openReq !== snap.generationId.trim()
        && openReq !== (typeof ownerGen === "string" ? ownerGen : "")
        && !next.livedGens.includes(openReq));
      for (const b of settled.slice) flushText(b, ownerGen);
      // 正文可以先出来。Cursor 还握着这一轮时不收口，等它自己清掉生成号或队列。
      if (heldByCursor || staleUuidNewUser || childBusy) {
        if (staleUuidNewUser || childBusy) { /* keep next.stopped false */ }
        else return { events, cursor: next };
      } else {
        next.stopped = true;
        emit({
          source: "db",
          hook: "stop",
          conversationId: snap.cid,
          payload: {
            status: "completed",
            conversation_id: snap.cid,
            ...(stopGen ? { generation_id: stopGen } : {}),
          },
        });
      }
    }
  }
  // r-7d236cbc: mid-turn abort 留着 chatGenerationUUID，侧栏字段已是 aborted。
  // 续聊刚写入的新 gen 常仍是 aborted 壳、尚未 generating：不得当拍 stop，
  // 否则卡进「已取消」而 Cursor 还在开轮（r-02f61132）。
  // livedGens = 本 feed 见过该 gen 为 generating；uuid 已空则不靠 lived。
  if (
    !next.stopped && next.sawGeneration
    && !composerTurnInFlight(snap)
    && !childBusy
    && (snap.status === "aborted" || snap.status === "error")
  ) {
    const gen = snap.generationId ?? next.generationId;
    const g = gen?.trim() || "";
    const uuidGone = !snap.generationId;
    const lived = !!(g && next.livedGens.includes(g));
    // Agents Window 通知/协议轮常不写 generating，livedGens 为空，uuid 又清不掉。
    // busy 已灭时按 idle 收口，否则卡会钉在运行中（r-dc6e907a、r-f7b200f9）。
    const hungNotification = !snap.lastRun
      && openTurnIsCursorSynthetic(snap.bubbles)
      && typeof snap.unfinishedRunAt === "number" && snap.unfinishedRunAt > 0
      && !!g;
    if (uuidGone || lived || hungNotification || lastRunSettled(snap)) {
      const owned = turnSlice(snap.bubbles, gen);
      for (const b of owned.slice) flushText(b, gen);
      const stopStatus = composerIdleStopStatus(snap, turnError);
      if (!next.armedGen) next.armedGen = openReq || liveGenerationId || snap.lastGenerationId || null;
      const closeGen = liveGenerationId || next.armedGen || gen;
      next.stopped = true;
      emit({
        source: "db",
        hook: "stop",
        conversationId: snap.cid,
        payload: {
          status: stopStatus,
          conversation_id: snap.cid,
          ...(closeGen ? { generation_id: closeGen } : {}),
          ...(stopStatus === "error" ? { error: "COMPOSER_ERROR" } : {}),
        },
      });
    }
  }
  // The follow-up was already closed before its /s:n row existed (r-7a755f88).
  // Emit that step once it arrives. A step of any other parent stays out.
  if (cursor.stopped) {
    for (const b of snap.bubbles) {
      const parent = stepParent(b.id);
      if (!parent || !priorUsers.has(parent)) continue;
      const owner = snap.bubbles.find((u) => u.type === 1 && u.id === parent);
      flushText(b, owner?.requestId.trim() || null);
    }
  }
  return { events, cursor: next };
}

export function seedCursor(snap: ComposerView, children: ComposerView[], priorEvents: number): ComposerCursor {
  const c = emptyCursor();
  if (priorEvents <= 0) return c;
  for (const b of snap.bubbles) {
    if (b.type === 1) c.users.push(b.id);
    if (b.thinking) c.thoughts.push(`${b.id}\0${b.thinking}`);
    if (b.toolName) c.tools.push(b.id);
    if (b.type === 2 && b.text.trim() && b.toolName) c.assistants.push(b.id);
  }
  if (snap.generationId) {
    c.generationId = snap.generationId;
    c.sawGeneration = true;
  } else if (doneStatus(snap.status) || snap.status === "aborted" || snap.status === "error" || (snap.errorText ?? "").trim()) {
    // 钩子已经写过提交，表里的生成号却先被清掉。不置这一位，空错误气泡永远等不到收口。
    c.sawGeneration = true;
    const openAt = lastUserIndex(snap.bubbles);
    const openReq = openAt >= 0 ? (snap.bubbles[openAt]?.requestId.trim() || "") : "";
    c.armedGen = openReq || snap.lastGenerationId || null;
  }
  for (const child of children) {
    c.children[child.cid] = {
      texts: child.bubbles.filter((b) => b.type === 2 && b.text.trim()).map((b) => b.text),
      closed: !child.generationId && doneStatus(child.status),
    };
  }
  for (const id of snap.subagentIds) {
    if (!c.children[id]) c.children[id] = { texts: [], closed: false };
  }
  return c;
}

type Emitted = { source: string; hook: string | null; payload: Record<string, unknown> };

export function cursorFromEmitted(events: Emitted[]): ComposerCursor {
  const c = emptyCursor();
  let stoppedGen: string | null = null;
  for (const ev of events) {
    const p = ev.payload ?? {};
    const bubble = typeof p.bubble_id === "string" ? p.bubble_id : "";
    const gen = typeof p.generation_id === "string" && p.generation_id ? p.generation_id : null;
    if (gen) {
      c.generationId = gen;
      c.sawGeneration = true;
    }
    if (ev.hook === "beforeSubmitPrompt") {
      // 有提交就说明这一轮开始过，哪怕 payload 里还没有 generation_id。
      c.sawGeneration = true;
      if (bubble && !c.users.includes(bubble)) c.users.push(bubble);
      if (gen) c.armedGen = gen;
      // A later submit is a new turn. The previous stop must not stay latched
      // after the hub rebuilds this cursor (r-2aadbcbc overlay restart).
      if (c.stopped && gen && stoppedGen && gen !== stoppedGen) c.stopped = false;
    }
    if (ev.hook === "afterAgentThought" && bubble && typeof p.text === "string") {
      const key = `${bubble}\0${p.text}`;
      if (!c.thoughts.includes(key)) c.thoughts.push(key);
      // hub 重启后从事件恢复 livedGens，避免 aborted+uuid 因「未见 generating」永转。
      if (gen && !c.livedGens.includes(gen)) c.livedGens.push(gen);
    }
    if (ev.hook === "preToolUse" && bubble && !c.tools.includes(bubble)) {
      c.tools.push(bubble);
      if (gen && !c.livedGens.includes(gen)) c.livedGens.push(gen);
    }
    if (ev.hook === "afterAgentResponse" && bubble && typeof p.text === "string") {
      const text = p.text.trim();
      if (text) {
        const prev = c.assistantText[bubble];
        if (!prev || (text.startsWith(prev) && text.length > prev.length)) c.assistantText[bubble] = text;
        if (!c.assistants.includes(bubble)) c.assistants.push(bubble);
      }
      if (gen && !c.livedGens.includes(gen)) c.livedGens.push(gen);
    }
    if (ev.hook === "subagentStart" && typeof p.conversation_id === "string") {
      if (!c.children[p.conversation_id]) c.children[p.conversation_id] = { texts: [], closed: false };
    }
    if (ev.hook === "stop") {
      c.stopped = true;
      stoppedGen = gen ?? c.generationId;
    }
    if (ev.source === "subagent-transcript") {
      const cid = typeof p.__subagent_cid === "string" ? p.__subagent_cid : "";
      if (!cid) continue;
      const child = c.children[cid] ?? { texts: [], closed: false };
      if (p.type === "turn_ended") child.closed = true;
      const parts = (p.message as { content?: { type?: string; text?: string }[] } | undefined)?.content;
      const text = Array.isArray(parts) ? parts.filter((x) => x?.type === "text").map((x) => x.text ?? "").join("\n") : "";
      if (text && !child.texts.includes(text)) child.texts.push(text);
      c.children[cid] = child;
    }
  }
  return c;
}
