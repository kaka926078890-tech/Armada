import { randomBytes } from "crypto";
import { join } from "path";
import { mkdirSync } from "fs";
import { Hono } from "hono";
import { openRelayDb, desktopTokenColumnReady } from "./db";
import { decodeWorkspaceId, encodeWorkspaceId, formatDesktopUri, formatOpUri, formatPairUri } from "./uri";
import { createDesktopGateway } from "./desktopGateway";
import { createApnsSender, type ApnsConfig, type ApnsEnvironment } from "./apns";
import { createFcmSender, isFcmToken, type FcmConfig } from "./fcm";
import { notifyEdges, type NotifyEdge } from "./notifyEdge";
import { canRetryStatus, followupOutcome, httpStatusForRunError, LIVE_STATUSES, sqlStatusIn } from "../../hub/src/concurrency";
import { MAX_BLOB_BYTES } from "../../hub/src/blobs";
import { resolveAdminToken } from "./adminToken";
import { applyBlobChunk, type BlobUploadSession } from "./blobUpload";
import { MAX_OPERATOR_BODY, WAF_JSON_BODY_MAX } from "./chunkUpload";
import { applyPromptChunk, isPromptChunkBody, type PromptUploadSession } from "./promptUpload";
import { cursorModelId, parseModelChoices, parseModelParamValues, type CursorModelChoice, type CursorModelParamValue } from "../../extension/src/cursorModels";

export const PROTOCOL_VERSION = 1;
const MAX_BODY = MAX_OPERATOR_BODY;
/** Live and unknown cards stay on the operator list past the recent page. */
const OPERATOR_KEEP_SQL = sqlStatusIn([...LIVE_STATUSES, "unknown"]);
const DISPATCH_TIMEOUT_MS = 15_000;
const RATE_WINDOW_MS = 5 * 60 * 1000;
const RATE_MAX = 20;
const BLOB_RATE_MAX = 256;

export type WorkspaceSnap = {
  machineId: string;
  workspaceRoot: string;
  label?: string;
  machineName?: string;
  os?: string;
  online?: boolean;
  cdpReady?: boolean;
  /** 这个工作区可以不靠调试口派文字、文件和图片。 */
  commandSubmit?: boolean;
  /** 这个工作区可以不靠调试口续聊。Mac 和 Windows 都靠这一列，和 commandSubmit 分开。 */
  commandFollowup?: boolean;
  models?: CursorModelChoice[];
  /** Composer 正在用的模型。没报上来时不带。 */
  currentModel?: string;
  currentModelParams?: CursorModelParamValue[];
};

type CursorReloadSnap = {
  pending: unknown;
  needed: boolean;
  neededMachineIds: string[];
  required?: string;
  packPresent?: boolean;
  notice: string | null;
};

function emptyCursorReload(): CursorReloadSnap {
  return { pending: null, needed: false, neededMachineIds: [], notice: null };
}

function parseCursorReloadSnap(raw: unknown): CursorReloadSnap | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const ids = Array.isArray(o.neededMachineIds)
    ? o.neededMachineIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const notice = typeof o.notice === "string" && o.notice.trim() ? o.notice.trim() : null;
  return {
    pending: o.pending ?? null,
    needed: o.needed === true,
    neededMachineIds: ids,
    required: typeof o.required === "string" && o.required.trim() ? o.required.trim() : undefined,
    packPresent: o.packPresent === true,
    notice,
  };
}

function machineLabel(m: any): string {
  const d = typeof m.display_name === "string" ? m.display_name.trim() : "";
  if (d) return d;
  if (typeof m.name === "string" && m.name.trim()) return m.name.trim();
  return String(m.id ?? m.machineId ?? "");
}

export type OutboundSnap = {
  id: string;
  prompt: string;
  expectedMode: string;
  state: string;
  createdAt: number;
};

export type RunSnap = {
  runId: string;
  machineId: string;
  workspaceRoot: string;
  prompt: string;
  title?: string | null;
  alertPrompt?: string;
  conversationId?: string | null;
  status: string;
  finalText?: string | null;
  error?: string | null;
  pendingAsk?: unknown;
  outbound?: OutboundSnap[];
  queueMessageDefaultBehavior?: string | null;
  archived?: boolean;
  canRetry?: boolean;
  attachments?: { id: string; mime: string; name: string; size: number }[];
  chatgptThreadId?: string | null;
  updatedAt?: number;
  readBasis?: number;
  activityAt?: number;
  startedAt?: number;
  endedAt?: number;
  /** 手机详情上的最近一句思考。进行中才有；结束时为 null。 */
  progress?: string | null;
};

type PromptSnippet = { id: string; title: string; body: string };
type BlobSnap = { id: string; sha256: string; mime: string; name: string; size: number };

type ChatTurnSnap = { role: "user" | "assistant"; text: string };
export type PhoneChatStep =
  | { kind: "thought"; text: string }
  | { kind: "tool"; summary: string; count?: number }
  | { kind: "file"; name: string }
  | { kind: "subagent"; title: string; status: string; text?: string };
export type PhoneChatItem =
  | { kind: "user" | "assistant" | "notice"; text: string }
  | { kind: "process"; label: string; steps: PhoneChatStep[] };

type Pending = {
  resolve: (v: { ok: boolean; error?: string; run?: RunSnap; snippets?: PromptSnippet[]; cursorReload?: unknown; blob?: BlobSnap; file?: { path: string; name: string; mime: string; text: string };   turns?: ChatTurnSnap[]; items?: PhoneChatItem[]; read?: { seq: number; readRuns: Record<string, number> } }) => void;
};

export function chatTurnsOf(raw: unknown): ChatTurnSnap[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatTurnSnap[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const text = (item as { text?: unknown }).text;
    if ((role !== "user" && role !== "assistant") || typeof text !== "string" || !text.trim()) continue;
    out.push({ role, text });
  }
  return out;
}

function phoneStepOf(raw: unknown): PhoneChatStep | null {
  if (!raw || typeof raw !== "object") return null;
  const step = raw as { kind?: unknown; text?: unknown; summary?: unknown; count?: unknown; name?: unknown; title?: unknown; status?: unknown };
  if (step.kind === "thought" && typeof step.text === "string" && step.text.trim()) return { kind: "thought", text: step.text };
  if (step.kind === "tool" && typeof step.summary === "string" && step.summary.trim()) {
    const count = typeof step.count === "number" && step.count > 1 ? Math.floor(step.count) : undefined;
    return count ? { kind: "tool", summary: step.summary, count } : { kind: "tool", summary: step.summary };
  }
  if (step.kind === "file" && typeof step.name === "string" && step.name.trim()) return { kind: "file", name: step.name };
  if (step.kind === "subagent" && typeof step.status === "string" && step.status.trim()) {
    const text = typeof step.text === "string" && step.text.trim() ? step.text : undefined;
    return {
      kind: "subagent",
      title: typeof step.title === "string" ? step.title : "",
      status: step.status,
      ...(text ? { text } : {}),
    };
  }
  return null;
}

/** 折叠思考只在点开对话时转发。缺这一列时不补，旧中台仍只回 turns。 */
export function phoneChatItemsOf(raw: unknown): PhoneChatItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PhoneChatItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as { kind?: unknown; text?: unknown; label?: unknown; steps?: unknown };
    if ((row.kind === "user" || row.kind === "assistant" || row.kind === "notice") && typeof row.text === "string" && row.text.trim()) {
      out.push({ kind: row.kind, text: row.text });
      continue;
    }
    if (row.kind !== "process" || typeof row.label !== "string" || !row.label.trim() || !Array.isArray(row.steps)) continue;
    const steps = row.steps.flatMap((step) => {
      const parsed = phoneStepOf(step);
      return parsed ? [parsed] : [];
    });
    if (steps.length === 0) continue;
    out.push({ kind: "process", label: row.label.trim(), steps });
  }
  return out;
}

function hex64(): string {
  return randomBytes(32).toString("hex");
}

const HEX64 = /^[a-f0-9]{64}$/;
const PAIR_TTL_MS = 24 * 60 * 60 * 1000;

function fleetId(): string {
  return `fleet-${randomBytes(6).toString("hex")}`;
}

function labelOf(root: string): string {
  const parts = root.replace(/\/+$/, "").split(/[/\\]/);
  return parts[parts.length - 1] || root;
}

function stringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function bearer(c: { req: { header: (n: string) => string | undefined } }): string | null {
  const h = c.req.header("authorization") ?? "";
  const m = /^Bearer (.+)$/.exec(h);
  return m ? m[1].trim() : null;
}

export interface RelayServer {
  port: number;
  publicBase: string;
  adminToken: string;
  stop: () => void;
  flushApns: () => Promise<void>;
  createFleet: () => {
    fleet: string;
    pairUri: string;
    opUri: string;
    hubSecret: string;
    operatorToken: string;
    desktopToken?: string;
    desktopUri?: string;
  };
}

export function createRelayServer(opts: {
  port?: number;
  hostname?: string;
  home?: string;
  publicBase: string;
  adminToken?: string;
  apns?: ApnsConfig | null;
  fcm?: FcmConfig | null;
  ssePingMs?: number;
  deskIdleMs?: number;
}): RelayServer {
  const home = opts.home ?? join(process.env.HOME!, ".armada-relay");
  mkdirSync(home, { recursive: true });
  const db = openRelayDb(home);
  const adminToken = opts.adminToken?.trim()
    ? opts.adminToken.trim()
    : resolveAdminToken(home).token;
  const publicBase = opts.publicBase.replace(/\/+$/, "");
  const pending = new Map<string, Pending>();
  const hubSockets = new Map<string, { send: (s: string) => void; ws: unknown }>();
  const cursorReloadByFleet = new Map<string, CursorReloadSnap>();
  const rate = new Map<string, number[]>();
  const blobRate = new Map<string, number[]>();
  const blobUploads = new Map<string, BlobUploadSession>();
  const promptUploads = new Map<string, PromptUploadSession>();
  let reqSeq = 0;
  const apnsSender = createApnsSender(opts.apns ?? null);
  if (!apnsSender.enabled) console.warn("armada-relay APNS_DISABLED");
  const fcmSender = createFcmSender(opts.fcm ?? null);
  if (!fcmSender.enabled) console.warn("armada-relay FCM_DISABLED");
  const runSend = new Map<string, Promise<void>>();
  let fleetInflight = 0;
  const ssePingMs = Math.max(20, opts.ssePingMs ?? 25_000);
  type SseClient = { send: (s: string) => void; close: () => void };
  const sseClients = new Map<string, Set<SseClient>>();

  function sseEvent(obj: object): string {
    return `data: ${JSON.stringify(obj)}\n\n`;
  }

  function sseBroadcast(fleetId: string, chunk: string) {
    for (const client of sseClients.get(fleetId) ?? []) {
      try { client.send(chunk); } catch { /* closed */ }
    }
  }

  function sseAdd(fleetId: string, client: SseClient) {
    if (!sseClients.has(fleetId)) sseClients.set(fleetId, new Set());
    sseClients.get(fleetId)!.add(client);
  }

  function sseRemove(fleetId: string, client: SseClient) {
    sseClients.get(fleetId)?.delete(client);
  }

  function sseCloseAll() {
    for (const set of sseClients.values()) {
      for (const client of set) {
        try { client.close(); } catch { /* closed */ }
      }
    }
    sseClients.clear();
  }

  function audit(actor: string, action: string, target?: string, payload?: object) {
    db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,?2,?3,?4,?5)")
      .run(Date.now(), actor, action, target ?? null, payload ? JSON.stringify(payload) : null);
  }

  function enqueueRun(runId: string, fn: () => Promise<void>) {
    const next = (runSend.get(runId) ?? Promise.resolve()).then(fn, fn);
    runSend.set(runId, next.catch(() => {}));
  }

  /** TestFlight receipts are sandboxReceipt but APNs is production. Try production first for sandbox-labeled tokens; keep Debug on sandbox when production rejects. */
  async function sendApnsEdge(
    token: string,
    runId: string,
    edge: NotifyEdge,
    labeled: ApnsEnvironment,
  ): Promise<{ result: "ok" | "unregistered" | "fail" | "too_large" | "disabled"; stored: ApnsEnvironment }> {
    const send = (environment: ApnsEnvironment) => apnsSender.send(token, runId, edge, environment);
    if (labeled === "production") {
      return { result: await send("production"), stored: "production" };
    }
    const prod = await send("production");
    if (prod === "ok") return { result: "ok", stored: "production" };
    const sand = await send("sandbox");
    if (sand === "ok") return { result: "ok", stored: "sandbox" };
    if (prod === "too_large" || sand === "too_large") return { result: "too_large", stored: labeled };
    if (prod === "unregistered" && sand === "unregistered") return { result: "unregistered", stored: labeled };
    if (sand === "unregistered") return { result: "unregistered", stored: labeled };
    return { result: "fail", stored: labeled };
  }

  function dispatchEdges(fleetId: string, runId: string, edges: NotifyEdge[]) {
    if (edges.length === 0) return;
    if (!apnsSender.enabled && !fcmSender.enabled) return;
    const tokens = db.query("SELECT token, platform, environment FROM push_tokens WHERE fleet_id=?1").all(fleetId) as { token: string; platform?: string; environment?: string }[];
    if (tokens.length === 0) return;
    enqueueRun(runId, async () => {
      for (const edge of edges) {
        for (const row of tokens) {
          const platform = row.platform === "fcm" ? "fcm" : "apns";
          if (platform === "apns" && !apnsSender.enabled) continue;
          if (platform === "fcm" && !fcmSender.enabled) continue;
          while (fleetInflight >= 20) await new Promise((r) => setTimeout(r, 20));
          fleetInflight++;
          try {
            const labeled: ApnsEnvironment = row.environment === "sandbox" ? "sandbox" : "production";
            const sent = platform === "fcm"
              ? { result: await fcmSender.send(row.token, runId, edge), stored: labeled }
              : await sendApnsEdge(row.token, runId, edge, labeled);
            const result = sent.result;
            const tail = row.token.slice(-8);
            const kind = platform === "fcm" ? "fcm" : "apns";
            if (result === "ok") {
              if (platform === "apns" && sent.stored !== labeled) {
                db.query("UPDATE push_tokens SET environment=?3 WHERE fleet_id=?1 AND token=?2").run(fleetId, row.token, sent.stored);
                row.environment = sent.stored;
              }
              audit("relay", `${kind}.ok`, runId, { token: tail, kind: edge.kind, environment: sent.stored });
            } else if (result === "unregistered") {
              db.query("DELETE FROM push_tokens WHERE fleet_id=?1 AND token=?2").run(fleetId, row.token);
              audit("relay", `${kind}.unregistered`, runId, { token: tail });
            } else if (result === "too_large") audit("relay", `${kind}.payload_too_large`, runId, { token: tail, kind: edge.kind });
            else if (result === "fail") audit("relay", `${kind}.fail`, runId, { token: tail, kind: edge.kind });
          } finally {
            fleetInflight--;
          }
        }
      }
    });
  }

  function getFleetByOp(token: string) {
    return db.query("SELECT * FROM fleets WHERE operator_token=?1").get(token) as
      | { id: string; hub_secret: string; operator_token: string; hub_online: number; workspaces: string }
      | undefined;
  }
  function getFleetBySecret(secret: string) {
    return db.query("SELECT * FROM fleets WHERE hub_secret=?1").get(secret) as
      | { id: string; hub_secret: string; operator_token: string; hub_online: number; workspaces: string }
      | undefined;
  }
  function getFleet(id: string) {
    return db.query("SELECT * FROM fleets WHERE id=?1").get(id) as
      | { id: string; hub_secret: string; operator_token: string; hub_online: number; workspaces: string }
      | undefined;
  }

  function getFleetByDesktop(token: string) {
    if (!desktopTokenColumnReady()) return undefined;
    return db.query("SELECT id, hub_online FROM fleets WHERE desktop_token=?1").get(token) as
      | { id: string; hub_online: number }
      | undefined;
  }
  function createFleet() {
    const id = fleetId();
    const hubSecret = hex64();
    const operatorToken = hex64();
    const desktopToken = hex64();
    const pairCode = hex64();
    const now = Date.now();
    if (desktopTokenColumnReady()) {
      db.query("INSERT INTO fleets (id, hub_secret, operator_token, desktop_token, hub_online, workspaces, created_at) VALUES (?1,?2,?3,?4,0,'[]',?5)")
        .run(id, hubSecret, operatorToken, desktopToken, now);
    } else {
      db.query("INSERT INTO fleets (id, hub_secret, operator_token, hub_online, workspaces, created_at) VALUES (?1,?2,?3,0,'[]',?4)")
        .run(id, hubSecret, operatorToken, now);
    }
    db.query("INSERT INTO pair_codes (code, fleet_id, expires_at, used_at) VALUES (?1,?2,?3,NULL)")
      .run(pairCode, id, now + PAIR_TTL_MS);
    audit("admin", "fleet.create", id);
    return {
      fleet: id,
      hubSecret,
      operatorToken,
      pairUri: formatPairUri(publicBase, id, pairCode),
      opUri: formatOpUri(publicBase, id, operatorToken),
      ...(desktopTokenColumnReady()
        ? { desktopToken, desktopUri: formatDesktopUri(publicBase, id, desktopToken) }
        : {}),
    };
  }

  function runContentFp(input: {
    status: string;
    prompt: string;
    finalText: string | null;
    error: string | null;
    pendingAsk: unknown;
    outbound: unknown;
    archived: boolean;
    canRetry: boolean;
    title: string;
    conversationId: string;
    chatgptThreadId: string;
    attachments: unknown;
    readBasis: number | null;
    alertPrompt: string;
    activityAt: number | null;
    startedAt: number | null;
    endedAt: number | null;
    progress: string | null;
  }): string {
    return JSON.stringify({
      status: input.status,
      prompt: input.prompt ?? "",
      finalText: input.finalText ?? null,
      error: input.error ?? null,
      pendingAsk: input.pendingAsk ?? null,
      outbound: input.outbound ?? [],
      archived: input.archived,
      canRetry: input.canRetry,
      title: input.title,
      conversationId: input.conversationId,
      chatgptThreadId: input.chatgptThreadId,
      attachments: input.attachments ?? [],
      readBasis: input.readBasis,
      alertPrompt: input.alertPrompt,
      activityAt: input.activityAt,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      progress: input.progress,
    });
  }

  function applyRunSnap(fleetId: string, snap: RunSnap) {
    const status = snap.status;
    const error = snap.error ?? null;
    const now = Date.now();
    const pendingAsk = snap.pendingAsk == null ? null : JSON.stringify(snap.pendingAsk);
    const outbound = Array.isArray(snap.outbound) ? JSON.stringify(snap.outbound) : null;
    const queueMode = typeof snap.queueMessageDefaultBehavior === "string" ? snap.queueMessageDefaultBehavior : null;
    const title = typeof snap.title === "string" ? snap.title : null;
    const conversationId = typeof snap.conversationId === "string" && snap.conversationId.trim()
      ? snap.conversationId.trim()
      : null;
    const chatgptThreadId = typeof snap.chatgptThreadId === "string" && snap.chatgptThreadId.trim()
      ? snap.chatgptThreadId.trim()
      : null;
    const existing = db.query("SELECT * FROM runs WHERE id=?1 AND fleet_id=?2").get(snap.runId, fleetId) as
      | {
        id: string;
        fleet_id?: string;
        status?: string;
        prompt?: string;
        title?: string | null;
        conversation_id?: string | null;
        chatgpt_thread_id?: string | null;
        final_text?: string | null;
        error?: string | null;
        pending_ask?: string | null;
        outbound?: string | null;
        archived_at?: number | null;
        notified_status?: string | null;
        notified_ask_id?: string | null;
        notified_prompt_key?: string | null;
        attachments?: string | null;
        alert_prompt?: string | null;
      }
      | undefined;
    if (!existing) {
      const foreign = db.query("SELECT fleet_id FROM runs WHERE id=?1").get(snap.runId) as { fleet_id?: string } | undefined;
      if (foreign) return;
    }
    // A status-first snap omits finalText so the column can move before the transcript scan.
    // Explicit null still clears the stored body.
    const finalText = Object.prototype.hasOwnProperty.call(snap, "finalText")
      ? (snap.finalText ?? null)
      : (existing?.final_text ?? null);
    const existingArchived = existing?.archived_at && Number(existing.archived_at) > 0 ? Number(existing.archived_at) : null;
    const archivedAt = snap.archived === true
      ? (existingArchived ?? Date.now())
      : snap.archived === false
        ? null
        : existingArchived;
    const canRetry = typeof snap.canRetry === "boolean" ? snap.canRetry : canRetryStatus(String(status ?? ""));
    const attachmentsJson = Array.isArray(snap.attachments)
      ? JSON.stringify(snap.attachments)
      : (existing?.attachments ?? null);
    const attachmentsFp = attachmentsJson ? JSON.parse(attachmentsJson) : [];
    const readBasis = typeof snap.readBasis === "number" && Number.isFinite(snap.readBasis) ? snap.readBasis : null;
    const incomingAlert = typeof snap.alertPrompt === "string" ? snap.alertPrompt.trim() : "";
    const alertPrompt = incomingAlert || (typeof existing?.alert_prompt === "string" ? existing.alert_prompt : "") || null;
    const incomingActivity = typeof snap.activityAt === "number" && Number.isFinite(snap.activityAt) && snap.activityAt > 0
      ? snap.activityAt : null;
    const storedActivity = (existing as { activity_at?: number | null } | undefined)?.activity_at;
    const activityAt = incomingActivity ?? (typeof storedActivity === "number" && storedActivity > 0 ? storedActivity : null);
    const clockMs = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
    const live = (LIVE_STATUSES as readonly string[]).includes(String(status ?? ""));
    const startedAt = clockMs(snap.startedAt) ?? clockMs((existing as { started_at?: number | null } | undefined)?.started_at);
    const endedAt = clockMs(snap.endedAt) ?? (live ? null : clockMs((existing as { ended_at?: number | null } | undefined)?.ended_at));
    const storedProgress = (existing as { progress?: string | null } | undefined)?.progress;
    const incomingProgress = typeof snap.progress === "string"
      ? (() => {
        const text = snap.progress.replace(/\s+/g, " ").trim();
        if (text.length <= 72) return text;
        return `…${text.slice(-71)}`;
      })()
      : "";
    const progress = !live
      ? null
      : (Object.prototype.hasOwnProperty.call(snap, "progress")
        ? (incomingProgress || null)
        : (typeof storedProgress === "string" && storedProgress.trim() ? storedProgress : null));
    const nextFp = runContentFp({
      status,
      prompt: snap.prompt,
      finalText,
      error,
      pendingAsk: snap.pendingAsk ?? null,
      outbound: Array.isArray(snap.outbound) ? snap.outbound : [],
      archived: archivedAt != null,
      canRetry,
      title: title ?? "",
      conversationId: conversationId ?? "",
      chatgptThreadId: chatgptThreadId ?? "",
      attachments: attachmentsFp,
      readBasis,
      alertPrompt: alertPrompt ?? "",
      activityAt,
      startedAt,
      endedAt,
      progress,
    });
    if (existing) {
      const prevFp = runContentFp({
        status: String(existing.status ?? ""),
        prompt: existing.prompt ?? "",
        finalText: existing.final_text ?? null,
        error: existing.error ?? null,
        pendingAsk: existing.pending_ask ? JSON.parse(existing.pending_ask) : null,
        outbound: existing.outbound ? JSON.parse(existing.outbound) : [],
        archived: existingArchived != null,
        canRetry: canRetryStatus(String(existing.status ?? "")),
        title: existing.title ?? "",
        conversationId: existing.conversation_id ?? "",
        chatgptThreadId: existing.chatgpt_thread_id ?? "",
        attachments: existing.attachments ? JSON.parse(existing.attachments) : [],
        readBasis: (existing as { read_basis?: number | null }).read_basis ?? null,
        alertPrompt: existing.alert_prompt ?? "",
        activityAt: typeof (existing as { activity_at?: number | null }).activity_at === "number"
          ? (existing as { activity_at?: number | null }).activity_at!
          : null,
        startedAt: clockMs((existing as { started_at?: number | null }).started_at),
        endedAt: clockMs((existing as { ended_at?: number | null }).ended_at),
        progress: typeof (existing as { progress?: string | null }).progress === "string"
          ? (existing as { progress?: string | null }).progress!
          : null,
      });
      if (prevFp === nextFp) return existing;
    }
    const prev = {
      notifiedStatus: existing?.notified_status ?? null,
      notifiedAskId: existing?.notified_ask_id ?? null,
      notifiedPromptKey: existing?.notified_prompt_key ?? null,
    };
    if (existing) {
      db.query(`UPDATE runs SET machine_id=?3, workspace_root=?4, prompt=?5, status=?6,
        final_text=?7, error=?8, pending_ask=?9, outbound=?11, queue_message_default_behavior=?12, archived_at=?13, updated_at=?10, title=?14, conversation_id=?15, chatgpt_thread_id=?16, attachments=?17, read_basis=?18, alert_prompt=?19, activity_at=?20, started_at=?21, ended_at=?22, progress=?23 WHERE id=?1 AND fleet_id=?2`)
        .run(snap.runId, fleetId, snap.machineId, snap.workspaceRoot, snap.prompt, status, finalText, error, pendingAsk, now, outbound, queueMode, archivedAt, title, conversationId, chatgptThreadId, attachmentsJson, readBasis, alertPrompt, activityAt, startedAt, endedAt, progress);
    } else {
      db.query(`INSERT INTO runs (id, fleet_id, machine_id, workspace_root, prompt, status, final_text, error, pending_ask, outbound, queue_message_default_behavior, archived_at, updated_at, created_at, title, conversation_id, chatgpt_thread_id, attachments, read_basis, alert_prompt, activity_at, started_at, ended_at, progress)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?11,?12,?13,?10,?10,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)`)
        .run(snap.runId, fleetId, snap.machineId, snap.workspaceRoot, snap.prompt, status, finalText, error, pendingAsk, now, outbound, queueMode, archivedAt, title, conversationId, chatgptThreadId, attachmentsJson, readBasis, alertPrompt, activityAt, startedAt, endedAt, progress);
    }
    const decided = notifyEdges(prev, {
      prompt: snap.prompt,
      alertPrompt: alertPrompt ?? undefined,
      status,
      pendingAsk: snap.pendingAsk,
      archived: archivedAt != null,
    });
    db.query("UPDATE runs SET notified_status=?2, notified_ask_id=?3, notified_prompt_key=?5 WHERE id=?1 AND fleet_id=?4")
      .run(snap.runId, decided.notifiedStatus, decided.notifiedAskId, fleetId, decided.notifiedPromptKey);
    dispatchEdges(fleetId, snap.runId, decided.edges);
    const row = db.query("SELECT * FROM runs WHERE id=?1 AND fleet_id=?2").get(snap.runId, fleetId);
    sseBroadcast(fleetId, sseEvent({ type: "run", run: runToJson(row, true) }));
    return row;
  }

  function runToJson(row: any, forList = false) {
    return {
      runId: row.id,
      machineId: row.machine_id,
      workspaceRoot: row.workspace_root,
      prompt: row.prompt,
      title: row.title ?? null,
      conversationId: row.conversation_id ?? null,
      chatgptThreadId: row.chatgpt_thread_id ?? null,
      status: row.status,
      finalText: forList ? null : row.final_text,
      hasFinalText: typeof row.final_text === "string" && row.final_text.trim().length > 0,
      error: row.error,
      pendingAsk: row.pending_ask ? JSON.parse(row.pending_ask) : null,
      outbound: row.outbound ? JSON.parse(row.outbound) : [],
      queueMessageDefaultBehavior: row.queue_message_default_behavior ?? null,
      canRetry: canRetryStatus(String(row.status ?? "")),
      archived: Number(row.archived_at) > 0,
      attachments: row.attachments ? JSON.parse(row.attachments) : [],
      updatedAt: row.updated_at,
      ...(typeof row.activity_at === "number" && row.activity_at > 0 ? { activityAt: row.activity_at } : {}),
      ...(typeof row.started_at === "number" && row.started_at > 0 ? { startedAt: row.started_at } : {}),
      ...(typeof row.ended_at === "number" && row.ended_at > 0 ? { endedAt: row.ended_at } : {}),
      ...(typeof row.progress === "string" && row.progress.trim() ? { progress: row.progress.trim() } : {}),
      ...(typeof row.read_basis === "number" ? { readBasis: row.read_basis } : {}),
      ...(typeof row.alert_prompt === "string" && row.alert_prompt.trim() ? { alertPrompt: row.alert_prompt.trim() } : {}),
    };
  }

  function storedAttachmentCap(fleetId: string): number | undefined {
    const row = db.query("SELECT max_attachments FROM fleets WHERE id=?1").get(fleetId) as { max_attachments: number | null } | undefined;
    const n = row?.max_attachments;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 256) return undefined;
    return n;
  }

  function workspacesPayload(fleetId: string): {
    type: "workspaces";
    hubOffline: boolean;
    maxAttachments?: number;
    workspaces: {
      workspaceId: string;
      machineId: string;
      workspaceRoot: string;
      label: string;
      machineName: string;
      os: string;
      online: boolean;
      cdpReady: boolean;
      commandSubmit: boolean;
      commandFollowup: boolean;
      models: CursorModelChoice[];
      currentModel?: string;
      currentModelParams?: CursorModelParamValue[];
    }[];
    cursorReload?: CursorReloadSnap;
  } {
    const fleet = getFleet(fleetId);
    const hubOffline = !fleet || fleet.hub_online !== 1;
    const raw = hubOffline ? [] : JSON.parse(fleet.workspaces || "[]") as WorkspaceSnap[];
    const workspaces = raw.map((w) => ({
      workspaceId: encodeWorkspaceId(w.machineId, w.workspaceRoot),
      machineId: w.machineId,
      workspaceRoot: w.workspaceRoot,
      label: w.label || labelOf(w.workspaceRoot),
      machineName: w.machineName || "",
      os: w.os || "",
      online: w.online !== false,
      cdpReady: w.cdpReady === true,
      commandSubmit: w.commandSubmit === true,
      commandFollowup: w.commandFollowup === true,
      models: w.models ?? [],
      ...(w.currentModel ? { currentModel: w.currentModel } : {}),
      ...(w.currentModelParams?.length ? { currentModelParams: w.currentModelParams } : {}),
    }));
    const maxAttachments = storedAttachmentCap(fleetId);
    const cap = maxAttachments ? { maxAttachments } : {};
    if (hubOffline) return { type: "workspaces", hubOffline, workspaces, cursorReload: emptyCursorReload(), ...cap };
    const cursorReload = cursorReloadByFleet.get(fleetId);
    return cursorReload
      ? { type: "workspaces", hubOffline, workspaces, cursorReload, ...cap }
      : { type: "workspaces", hubOffline, workspaces, ...cap };
  }

  /** Phone SSE stays small. The catalog stays on GET /mobile/workspaces. */
  function workspacesForPhone(fleetId: string) {
    const full = workspacesPayload(fleetId);
    return {
      ...full,
      workspaces: full.workspaces.map(({ models: _models, ...slot }) => slot),
    };
  }

  function emitWorkspaces(fleetId: string) {
    sseBroadcast(fleetId, sseEvent(workspacesForPhone(fleetId)));
  }

  function listOperatorRuns(fleetId: string, hidden: boolean, limit: number): any[] {
    const archived = hidden ? "archived_at IS NOT NULL" : "archived_at IS NULL";
    const keep = db.query(
      `SELECT * FROM runs WHERE fleet_id=?1 AND ${archived} AND status IN (${OPERATOR_KEEP_SQL}) ORDER BY updated_at DESC`,
    ).all(fleetId) as any[];
    const rest = db.query(
      `SELECT * FROM runs WHERE fleet_id=?1 AND ${archived} AND status NOT IN (${OPERATOR_KEEP_SQL}) ORDER BY updated_at DESC LIMIT ?2`,
    ).all(fleetId, limit) as any[];
    return [...keep, ...rest];
  }

  function streamRuns(fleetId: string): object[] {
    return [
      ...listOperatorRuns(fleetId, false, 50),
      ...listOperatorRuns(fleetId, true, 50),
    ].map((row) => runToJson(row, true));
  }

  function sendHub(fleetId: string, msg: object): boolean {
    const sock = hubSockets.get(fleetId);
    if (!sock) return false;
    sock.send(JSON.stringify(msg));
    return true;
  }

  function waitHub(requestId: string): Promise<{ ok: boolean; error?: string; run?: RunSnap; snippets?: PromptSnippet[]; cursorReload?: unknown; blob?: BlobSnap; file?: { path: string; name: string; mime: string; text: string }; turns?: ChatTurnSnap[]; items?: PhoneChatItem[]; read?: { seq: number; readRuns: Record<string, number> } }> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        pending.delete(requestId);
        resolve({ ok: false, error: "HUB_TIMEOUT" });
      }, DISPATCH_TIMEOUT_MS);
      pending.set(requestId, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
      });
    });
  }

  function hubCmdStatus(err: string): 400 | 404 | 409 | 413 | 429 | 500 | 502 | 503 {
    if (err === "HUB_OFFLINE" || err === "READ_FAIL") return 503;
    if (err === "HUB_TIMEOUT" || err === "FILE_READ_TIMEOUT") return 502;
    if (err === "WRITE_FAIL") return 500;
    if (err === "PACK_MISSING") return 409;
    return httpStatusForRunError(err);
  }

  function checkRate(token: string): boolean {
    return takeRate(rate, token);
  }

  function checkBlobRate(token: string): boolean {
    return takeRate(blobRate, token, BLOB_RATE_MAX);
  }

  function takeRate(map: Map<string, number[]>, token: string, max = RATE_MAX): boolean {
    const now = Date.now();
    const arr = (map.get(token) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
    if (arr.length >= max) { map.set(token, arr); return false; }
    arr.push(now);
    map.set(token, arr);
    return true;
  }

  function parseMobileAttachmentIds(raw: unknown): { ids?: string[]; error?: string } {
    if (raw == null) return { ids: [] };
    if (!Array.isArray(raw)) return { error: "INVALID" };
    const ids: string[] = [];
    for (const x of raw) {
      if (typeof x !== "string" || !HEX64.test(x)) return { error: "INVALID" };
      ids.push(x);
    }
    return { ids };
  }

  type PromptBody =
    | { error: string; status: number }
    | { pending: true }
    | { prompt: string; workspaceId?: string; attachmentIds?: unknown; model?: string; modelParams?: CursorModelParamValue[] };

  function readPromptBody(tok: string, body: unknown, contentLength: number): PromptBody {
    if (isPromptChunkBody(body)) {
      if (contentLength > WAF_JSON_BODY_MAX) return { error: "INVALID", status: 400 };
      const stepped = applyPromptChunk(promptUploads, tok, body);
      if ("error" in stepped) return { error: stepped.error, status: stepped.status };
      if ("pending" in stepped) return { pending: true };
      const chunkModel = modelField(stepped.extra.model);
      if (chunkModel.error) return { error: chunkModel.error, status: 400 };
      const chunkParams = modelParamsField(stepped.extra.modelParams);
      if (chunkParams.error) return { error: chunkParams.error, status: 400 };
      return {
        prompt: stepped.complete,
        workspaceId: stepped.extra.workspaceId,
        attachmentIds: stepped.extra.attachmentIds,
        ...(chunkModel.model ? { model: chunkModel.model } : {}),
        ...(chunkParams.modelParams ? { modelParams: chunkParams.modelParams } : {}),
      };
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "INVALID", status: 400 };
    const o = body as Record<string, unknown>;
    if (typeof o.prompt !== "string") return { error: "INVALID", status: 400 };
    const picked = modelField(o.model);
    if (picked.error) return { error: picked.error, status: 400 };
    const params = modelParamsField(o.modelParams);
    if (params.error) return { error: params.error, status: 400 };
    return {
      prompt: o.prompt,
      workspaceId: typeof o.workspaceId === "string" ? o.workspaceId : undefined,
      attachmentIds: o.attachmentIds,
      ...(picked.model ? { model: picked.model } : {}),
      ...(params.modelParams ? { modelParams: params.modelParams } : {}),
    };
  }

  function modelParamsField(raw: unknown): { modelParams?: CursorModelParamValue[]; error?: string } {
    if (raw == null) return {};
    const modelParams = parseModelParamValues(raw);
    return modelParams ? { modelParams } : { error: "INVALID" };
  }

  function modelField(raw: unknown): { model?: string; error?: string } {
    if (raw == null || raw === "") return {};
    const model = cursorModelId(raw);
    return model ? { model } : { error: "INVALID" };
  }

  const app = new Hono();
  function rejectPayload(c: { req: { header: (n: string) => string | undefined }; json: (v: unknown, s: 400 | 413) => Response }): Response | undefined {
    const raw = c.req.header("content-length");
    if (raw == null || raw === "") return c.json({ error: "INVALID" }, 400);
    const len = Number(raw);
    if (!Number.isFinite(len) || len < 0) return c.json({ error: "INVALID" }, 400);
    if (len > MAX_BODY) return c.json({ error: "PAYLOAD_TOO_LARGE" }, 413);
    return undefined;
  }

  app.get("/health", (c) => c.json({ ok: true, name: "armada-relay", protocolVersion: PROTOCOL_VERSION }));

  app.post("/pair", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { fleet?: string; code?: string };
    const fleet = typeof body.fleet === "string" ? body.fleet.trim() : "";
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!HEX64.test(code) || !fleet) return c.json({ error: "unauthorized" }, 401);
    const row = db.query("SELECT fleet_id, expires_at, used_at FROM pair_codes WHERE code=?1 AND fleet_id=?2")
      .get(code, fleet) as { fleet_id: string; expires_at: number; used_at: number | null } | undefined;
    if (!row) return c.json({ error: "unauthorized" }, 401);
    if (row.used_at) return c.json({ error: "PAIR_USED" }, 410);
    if (row.expires_at < Date.now()) return c.json({ error: "PAIR_EXPIRED" }, 410);
    const fleetRow = getFleet(row.fleet_id);
    if (!fleetRow) return c.json({ error: "unauthorized" }, 401);
    db.query("UPDATE pair_codes SET used_at=?2 WHERE code=?1").run(code, Date.now());
    audit("hub", "pair.redeem", fleetRow.id);
    return c.json({ relay: publicBase, fleet: fleetRow.id, secret: fleetRow.hub_secret });
  });

  app.post("/admin/fleets", async (c) => {
    if (c.req.header("x-relay-admin") !== adminToken) return c.json({ error: "unauthorized" }, 401);
    return c.json(createFleet(), 201);
  });

  app.use("/mobile/*", async (c, next) => {
    const tok = bearer(c);
    if (!tok) return c.json({ error: "unauthorized" }, 401);
    const fleet = getFleetByOp(tok);
    if (!fleet) {
      if (getFleetBySecret(tok) || getFleetByDesktop(tok)) return c.json({ error: "OPERATOR_REQUIRED" }, 403);
      return c.json({ error: "unauthorized" }, 401);
    }
    (c as any).set("fleet", fleet);
    (c as any).set("opToken", tok);
    await next();
  });

  app.get("/mobile/workspaces", (c) => {
    const fleet = (c as any).get("fleet") as { id: string };
    const { hubOffline, workspaces, cursorReload, maxAttachments } = workspacesPayload(fleet.id);
    return c.json({
      hubOffline,
      workspaces,
      ...(cursorReload ? { cursorReload } : {}),
      ...(maxAttachments ? { maxAttachments } : {}),
    });
  });

  app.get("/mobile/prompt-snippets", async (c) => {
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const requestId = `r${++reqSeq}`;
    if (!sendHub(fleet.id, { type: "cmd.promptSnippetsGet", requestId })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    return c.json({ snippets: result.snippets ?? [] });
  });

  app.put("/mobile/prompt-snippets", async (c) => {
    const blocked = rejectPayload(c);
    if (blocked) return blocked;
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (!checkRate(tok)) return c.json({ error: "RATE_LIMIT" }, 429);
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const body = await c.req.json().catch(() => ({})) as { snippets?: unknown };
    const requestId = `r${++reqSeq}`;
    if (!sendHub(fleet.id, { type: "cmd.promptSnippetsPut", requestId, snippets: body.snippets })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    return c.json({ snippets: result.snippets ?? [] });
  });

  app.get("/mobile/read-runs", async (c) => {
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const requestId = `r${++reqSeq}`;
    if (!sendHub(fleet.id, { type: "cmd.readRunsGet", requestId })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    return c.json(result.read ?? { seq: 0, readRuns: {} });
  });

  app.post("/mobile/read-runs", async (c) => {
    const blocked = rejectPayload(c);
    if (blocked) return blocked;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const body = await c.req.json().catch(() => ({})) as { baseSeq?: unknown; ops?: unknown };
    const requestId = `r${++reqSeq}`;
    if (!sendHub(fleet.id, { type: "cmd.readRunsPost", requestId, baseSeq: body.baseSeq, ops: body.ops })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    return c.json(result.read ?? { seq: 0, readRuns: {} });
  });

  app.get("/mobile/cursor-reload", async (c) => {
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const requestId = `r${++reqSeq}`;
    if (!sendHub(fleet.id, { type: "cmd.cursorReloadGet", requestId })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    return c.json(result.cursorReload ?? { pending: null, needed: false });
  });

  app.post("/mobile/cursor-reload", async (c) => {
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (!checkRate(tok)) return c.json({ error: "RATE_LIMIT" }, 429);
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const body = await c.req.json().catch(() => ({})) as { action?: unknown; vsix?: unknown; notBefore?: unknown; machineId?: unknown };
    const requestId = `r${++reqSeq}`;
    if (!sendHub(fleet.id, {
      type: "cmd.cursorReloadPost",
      requestId,
      action: body.action,
      vsix: body.vsix,
      notBefore: body.notBefore,
      machineId: body.machineId,
    })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    return c.json(result.cursorReload ?? { pending: null, needed: false });
  });

  const TOKEN_HEX = /^[a-fA-F0-9]{64}$/;

  app.post("/mobile/push-token", async (c) => {
    const fleet = (c as any).get("fleet") as { id: string };
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.token !== "string") return c.json({ error: "INVALID" }, 400);
    if (body.environment !== "production" && body.environment !== "sandbox") return c.json({ error: "INVALID" }, 400);
    const platform = body.platform == null || body.platform === "" ? "apns" : body.platform;
    if (platform !== "apns" && platform !== "fcm") return c.json({ error: "INVALID" }, 400);
    if (platform === "apns" && !TOKEN_HEX.test(body.token)) return c.json({ error: "INVALID" }, 400);
    if (platform === "fcm" && !isFcmToken(body.token)) return c.json({ error: "INVALID" }, 400);
    db.query(`INSERT INTO push_tokens (token, fleet_id, environment, platform, updated_at) VALUES (?1,?2,?3,?4,?5)
      ON CONFLICT(fleet_id, token) DO UPDATE SET updated_at=excluded.updated_at, platform=excluded.platform, environment=excluded.environment`)
      .run(body.token, fleet.id, body.environment, platform, Date.now());
    const extra = db.query("SELECT token FROM push_tokens WHERE fleet_id=?1 ORDER BY updated_at ASC").all(fleet.id) as { token: string }[];
    if (extra.length > 20) {
      for (const row of extra.slice(0, extra.length - 20)) {
        db.query("DELETE FROM push_tokens WHERE fleet_id=?1 AND token=?2").run(fleet.id, row.token);
      }
    }
    audit("operator", "push.register", fleet.id, { token: body.token.slice(-8), platform, environment: body.environment });
    return c.body(null, 204);
  });

  app.delete("/mobile/push-token", async (c) => {
    const fleet = (c as any).get("fleet") as { id: string };
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.token !== "string" || !(TOKEN_HEX.test(body.token) || isFcmToken(body.token))) {
      return c.json({ error: "INVALID" }, 400);
    }
    db.query("DELETE FROM push_tokens WHERE fleet_id=?1 AND token=?2").run(fleet.id, body.token);
    audit("operator", "push.delete", fleet.id, { token: body.token.slice(-8) });
    return c.body(null, 204);
  });

  app.get("/mobile/stream", (c) => {
    const fleet = (c as any).get("fleet") as { id: string };
    const signal = c.req.raw.signal;
    const encoder = new TextEncoder();
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let client: SseClient | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (chunk: string) => {
          try { controller.enqueue(encoder.encode(chunk)); } catch { /* closed */ }
        };
        const close = () => {
          if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
          if (client) { sseRemove(fleet.id, client); client = null; }
          try { controller.close(); } catch { /* closed */ }
        };
        client = { send, close };
        sseAdd(fleet.id, client);
        send(sseEvent(workspacesForPhone(fleet.id)));
        for (const run of streamRuns(fleet.id)) send(sseEvent({ type: "run", run }));
        pingTimer = setInterval(() => send(": ping\n\n"), ssePingMs);
        const onAbort = () => close();
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      },
      cancel() {
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        if (client) { sseRemove(fleet.id, client); client = null; }
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  async function putBlobToHub(fleetId: string, name: string, mime: string, bytes: Buffer) {
    const requestId = `r${++reqSeq}`;
    const sent = sendHub(fleetId, {
      type: "cmd.blobPut",
      requestId,
      name: name || "image.jpg",
      mime: mime || "",
      bytesBase64: bytes.toString("base64"),
    });
    if (!sent) return { error: "HUB_OFFLINE" as const };
    const result = await waitHub(requestId);
    if (!result.ok || !result.blob) return { error: result.error ?? "HUB_TIMEOUT" };
    audit("operator", "blob.put", result.blob.id, { size: result.blob.size });
    return { blob: result.blob };
  }

  app.post("/mobile/blobs", async (c) => {
    const raw = c.req.header("content-length");
    if (raw == null || raw === "") return c.json({ error: "INVALID" }, 400);
    const len = Number(raw);
    if (!Number.isFinite(len) || len <= 0) return c.json({ error: "INVALID" }, 400);
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    const ct = c.req.header("content-type") ?? "";
    if (ct.includes("application/json")) {
      if (len > WAF_JSON_BODY_MAX) return c.json({ error: "INVALID" }, 400);
      if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
      const json = await c.req.json().catch(() => null);
      const stepped = applyBlobChunk(blobUploads, tok, json);
      if ("error" in stepped) return c.json({ error: stepped.error }, stepped.status as 400);
      if ("pending" in stepped) return c.json({ ok: true }, 202);
      if (!checkBlobRate(tok)) return c.json({ error: "RATE_LIMIT" }, 429);
      if (stepped.complete.length > MAX_BLOB_BYTES) return c.json({ error: "ATTACHMENT_TOO_LARGE" }, 413);
      const put = await putBlobToHub(fleet.id, stepped.name, stepped.mime, stepped.complete);
      if (put.error) return c.json({ error: put.error }, hubCmdStatus(put.error) as 400);
      return c.json({ blob: put.blob }, 201);
    }
    if (len > MAX_BLOB_BYTES) return c.json({ error: "ATTACHMENT_TOO_LARGE" }, 413);
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    if (!checkBlobRate(tok)) return c.json({ error: "RATE_LIMIT" }, 429);
    const body = await c.req.parseBody();
    const file = body["file"];
    if (!(file instanceof File)) return c.json({ error: "INVALID" }, 400);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length > MAX_BLOB_BYTES) return c.json({ error: "ATTACHMENT_TOO_LARGE" }, 413);
    const put = await putBlobToHub(fleet.id, file.name || "image.jpg", file.type || "", bytes);
    if (put.error) return c.json({ error: put.error }, hubCmdStatus(put.error) as 400);
    return c.json({ blob: put.blob }, 201);
  });

  app.post("/mobile/runs", async (c) => {
    const blocked = rejectPayload(c);
    if (blocked) return blocked;
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const len = Number(c.req.header("content-length"));
    const body = await c.req.json().catch(() => null);
    const read = readPromptBody(tok, body, len);
    if ("error" in read) return c.json({ error: read.error }, read.status as 400);
    if ("pending" in read) return c.json({ ok: true }, 202);
    if (!checkRate(tok)) {
      audit("operator", "run.rate_limit", fleet.id);
      return c.json({ error: "RATE_LIMIT" }, 429);
    }
    if (typeof read.workspaceId !== "string") return c.json({ error: "INVALID" }, 400);
    const decoded = decodeWorkspaceId(read.workspaceId);
    if (!decoded) return c.json({ error: "INVALID" }, 400);
    const ids = parseMobileAttachmentIds(read.attachmentIds);
    if (ids.error) return c.json({ error: ids.error }, 400);
    const requestId = `r${++reqSeq}`;
    const cmd: Record<string, unknown> = {
      type: "cmd.dispatch",
      requestId,
      workspaceId: read.workspaceId,
      prompt: read.prompt,
    };
    if (ids.ids && ids.ids.length) cmd.attachmentIds = ids.ids;
    if (read.model) cmd.model = read.model;
    if (read.modelParams) cmd.modelParams = read.modelParams;
    const sent = sendHub(fleet.id, cmd);
    if (!sent) return c.json({ error: "HUB_OFFLINE" }, 503);
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      const status = hubCmdStatus(err);
      return c.json({ error: err }, status as 400);
    }
    const run = result.run!;
    applyRunSnap(fleet.id, run);
    audit("operator", "run.dispatch", run.runId, { fleet: fleet.id });
    return c.json({ run: runToJson(db.query("SELECT * FROM runs WHERE id=?1").get(run.runId)) }, 201);
  });

  app.get("/mobile/runs", (c) => {
    const fleet = (c as any).get("fleet") as { id: string };
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 50);
    const hidden = c.req.query("view") === "hidden" || c.req.query("archived") === "1";
    const rows = listOperatorRuns(fleet.id, hidden, limit);
    return c.json({ runs: rows.map((row) => runToJson(row, true)) });
  });

  app.get("/mobile/runs/:id/file", async (c) => {
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (!checkRate(tok)) return c.json({ error: "RATE_LIMIT" }, 429);
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const runId = c.req.param("id");
    const row = db.query("SELECT id FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    const path = c.req.query("path") ?? "";
    const requestId = `r${++reqSeq}`;
    if (!sendHub(fleet.id, { type: "cmd.workspaceFileGet", requestId, runId, path })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    return c.json(result.file ?? { path: "", name: "", mime: "text/plain", text: "" });
  });

  app.get("/mobile/runs/:id/chat", async (c) => {
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const runId = c.req.param("id");
    const row = db.query("SELECT id FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    const requestId = `r${++reqSeq}`;
    const turns = c.req.query("turns") ?? "1";
    const beforeSeq = c.req.query("beforeSeq");
    if (!sendHub(fleet.id, { type: "cmd.chatGet", requestId, runId, turns, ...(beforeSeq ? { beforeSeq } : {}) })) {
      return c.json({ error: "HUB_OFFLINE" }, 503);
    }
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    const items = phoneChatItemsOf(result.items);
    return c.json({ turns: result.turns ?? [], ...(items ? { items } : {}) });
  });

  app.get("/mobile/runs/:id", (c) => {
    const fleet = (c as any).get("fleet") as { id: string };
    const row = db.query("SELECT * FROM runs WHERE id=?1 AND fleet_id=?2").get(c.req.param("id"), fleet.id);
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    return c.json(runToJson(row));
  });

  app.post("/mobile/runs/:id/followup", async (c) => {
    const blocked = rejectPayload(c);
    if (blocked) return blocked;
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const len = Number(c.req.header("content-length"));
    const body = await c.req.json().catch(() => null);
    const read = readPromptBody(tok, body, len);
    if ("error" in read) return c.json({ error: read.error }, read.status as 400);
    if ("pending" in read) return c.json({ ok: true }, 202);
    if (!checkRate(tok)) {
      audit("operator", "run.rate_limit", fleet.id);
      return c.json({ error: "RATE_LIMIT" }, 429);
    }
    const runId = c.req.param("id");
    const row = db.query("SELECT id FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id) as
      | { id: string }
      | undefined;
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    const ids = parseMobileAttachmentIds(read.attachmentIds);
    if (ids.error) return c.json({ error: ids.error }, 400);
    const requestId = `r${++reqSeq}`;
    const cmd: Record<string, unknown> = { type: "cmd.followup", requestId, runId, prompt: read.prompt };
    if (ids.ids && ids.ids.length) cmd.attachmentIds = ids.ids;
    if (read.model) cmd.model = read.model;
    if (read.modelParams) cmd.modelParams = read.modelParams;
    const sent = sendHub(fleet.id, cmd);
    if (!sent) return c.json({ error: "HUB_OFFLINE" }, 503);
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    if (result.run) applyRunSnap(fleet.id, result.run);
    audit("operator", "run.followup", runId, { fleet: fleet.id });
    const next = db.query("SELECT * FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id) as { status?: string } | undefined;
    const outcome = followupOutcome(String(next?.status ?? ""));
    return c.json({ run: runToJson(next), outcome }, outcome === "queued" ? 201 : 200);
  });

  app.post("/mobile/runs/:id/retry", async (c) => {
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (!checkRate(tok)) {
      audit("operator", "run.rate_limit", fleet.id);
      return c.json({ error: "RATE_LIMIT" }, 429);
    }
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const runId = c.req.param("id");
    const row = db.query("SELECT id FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    const requestId = `r${++reqSeq}`;
    const sent = sendHub(fleet.id, { type: "cmd.retry", requestId, runId });
    if (!sent) return c.json({ error: "HUB_OFFLINE" }, 503);
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    if (result.run) applyRunSnap(fleet.id, result.run);
    audit("operator", "run.retry", runId, { fleet: fleet.id });
    const next = db.query("SELECT * FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    return c.json({ run: runToJson(next) }, 200);
  });

  app.post("/mobile/runs/:id/answer", async (c) => {
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (!checkRate(tok)) {
      audit("operator", "run.rate_limit", fleet.id);
      return c.json({ error: "RATE_LIMIT" }, 429);
    }
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const runId = c.req.param("id");
    const row = db.query("SELECT id FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const requestId = `r${++reqSeq}`;
    const sent = sendHub(fleet.id, { type: "cmd.answer", requestId, runId, body });
    if (!sent) return c.json({ error: "HUB_OFFLINE" }, 503);
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    if (result.run) applyRunSnap(fleet.id, result.run);
    return c.json({ ok: true }, 202);
  });

  app.post("/mobile/runs/:id/cancel", async (c) => {
    const tok = (c as any).get("opToken") as string;
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (!checkRate(tok)) {
      audit("operator", "run.rate_limit", fleet.id);
      return c.json({ error: "RATE_LIMIT" }, 429);
    }
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const runId = c.req.param("id");
    const row = db.query("SELECT id FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    const requestId = `r${++reqSeq}`;
    const sent = sendHub(fleet.id, { type: "cmd.cancel", requestId, runId });
    if (!sent) return c.json({ error: "HUB_OFFLINE" }, 503);
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    if (result.run) applyRunSnap(fleet.id, result.run);
    return c.json({ ok: true });
  });

  async function archiveAction(c: any, action: "archive" | "unarchive") {
    const fleet = (c as any).get("fleet") as { id: string; hub_online: number };
    if (fleet.hub_online !== 1) return c.json({ error: "HUB_OFFLINE" }, 503);
    const runId = c.req.param("id");
    const row = db.query("SELECT id FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    if (!row) return c.json({ error: "NOT_FOUND" }, 404);
    const requestId = `r${++reqSeq}`;
    const sent = sendHub(fleet.id, { type: action === "archive" ? "cmd.archive" : "cmd.unarchive", requestId, runId });
    if (!sent) return c.json({ error: "HUB_OFFLINE" }, 503);
    const result = await waitHub(requestId);
    if (!result.ok) {
      const err = result.error ?? "HUB_TIMEOUT";
      return c.json({ error: err }, hubCmdStatus(err) as 400);
    }
    if (result.run) applyRunSnap(fleet.id, result.run);
    audit("operator", `run.${action}`, runId, { fleet: fleet.id });
    const next = db.query("SELECT * FROM runs WHERE id=?1 AND fleet_id=?2").get(runId, fleet.id);
    return c.json({ run: runToJson(next) }, 200);
  }

  app.post("/mobile/runs/:id/archive", (c) => archiveAction(c, "archive"));
  app.post("/mobile/runs/:id/unarchive", (c) => archiveAction(c, "unarchive"));

  const desktop = createDesktopGateway({
    protocolVersion: PROTOCOL_VERSION,
    idleMs: opts.deskIdleMs,
    getFleetByDesktop,
    getFleetByOp,
    getFleetBySecret,
    sendHub,
    audit,
  });

  const server = Bun.serve<{ fleetId?: string; role?: string; streamId?: string }>({
    port: opts.port ?? 8780,
    hostname: opts.hostname ?? "127.0.0.1",
    // Bun's default idleTimeout is 10s and SSE writes do not reset it.
    // The phone then treats the stream as down and refetches the transcript.
    idleTimeout: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/hub") {
        const fleet = url.searchParams.get("fleet") ?? "";
        const secret = url.searchParams.get("secret") ?? "";
        const row = getFleet(fleet);
        if (!row || row.hub_secret !== secret) {
          if (getFleetByOp(secret)) return new Response(JSON.stringify({ error: "HUB_REQUIRED" }), { status: 403 });
          return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
        }
        if (srv.upgrade(req, { data: { fleetId: fleet, role: "hub" } })) return;
        return new Response("upgrade failed", { status: 400 });
      }
      if (url.pathname.startsWith("/desktop")) {
        const handled = desktop.handle(req);
        if (handled instanceof Promise) return handled;
        if (handled instanceof Response) return handled;
        if (srv.upgrade(req, { data: { role: "desktop", fleetId: handled.upgrade.fleetId, streamId: handled.upgrade.streamId } })) return;
        return new Response("upgrade failed", { status: 400 });
      }
      return app.fetch(req);
    },
    websocket: {
      open(ws) {
        if (ws.data.role === "desktop") {
          desktop.onDesktopOpen(ws);
          return;
        }
        const id = ws.data.fleetId!;
        hubSockets.set(id, { send: (s) => ws.send(s), ws });
        db.query("UPDATE fleets SET hub_online=1 WHERE id=?1").run(id);
        emitWorkspaces(id);
      },
      message(ws, data) {
        if (ws.data.role === "desktop") {
          desktop.onDesktopMessage(ws, data);
          return;
        }
        const fleetId = ws.data.fleetId!;
        let msg: any;
        try { msg = JSON.parse(String(data)); } catch { return; }
        if (typeof msg?.type === "string" && msg.type.startsWith("desk.")) {
          desktop.onHubFrame(msg);
          return;
        }
        if (msg.type === "snap.workspaces") {
          const machines = Array.isArray(msg.machines) ? msg.machines : [];
          const slots: WorkspaceSnap[] = [];
          for (const m of machines) {
            const roots = typeof m.open_workspaces === "string" ? JSON.parse(m.open_workspaces) : (m.openWorkspaces ?? m.open_workspaces ?? []);
            const submitRoots = stringList(m.command_submit_workspaces);
            const followRoots = stringList(m.command_followup_workspaces);
          for (const root of roots) {
            if (typeof root === "string") {
              const currentModel = cursorModelId(m.current_model);
              const currentModelParams = currentModel ? parseModelParamValues(m.current_model_params) ?? [] : [];
              slots.push({
                machineId: m.id ?? m.machineId,
                workspaceRoot: root,
                label: labelOf(root),
                machineName: machineLabel(m),
                os: typeof m.os === "string" ? m.os : "",
                online: m.status !== "offline",
                cdpReady: m.cdp_ready === true,
                commandSubmit: submitRoots.includes(root),
                commandFollowup: followRoots.includes(root),
                models: parseModelChoices(m.models),
                ...(currentModel ? { currentModel } : {}),
                ...(currentModelParams.length ? { currentModelParams } : {}),
              });
            }
          }
          const gpt = Array.isArray(m.chatgpt_workspaces) ? m.chatgpt_workspaces : [];
          for (const item of gpt) {
            if (!item || typeof item.root !== "string" || item.root === "chatgpt:monitor") continue;
            slots.push({
              machineId: m.id ?? m.machineId,
              workspaceRoot: item.root,
              label: typeof item.label === "string" && item.label ? item.label : labelOf(item.root),
              machineName: machineLabel(m),
              os: typeof m.os === "string" ? m.os : "",
              online: item.ready === true || m.status !== "offline",
              cdpReady: item.ready === true,
            });
          }
          }
          db.query("UPDATE fleets SET workspaces=?1 WHERE id=?2").run(JSON.stringify(slots), fleetId);
          const cap = Math.trunc(Number(msg.maxAttachments));
          if (cap >= 1 && cap <= 256) {
            db.query("UPDATE fleets SET max_attachments=?1 WHERE id=?2").run(cap, fleetId);
          }
          const reload = parseCursorReloadSnap(msg.cursorReload);
          if (reload) cursorReloadByFleet.set(fleetId, reload);
          emitWorkspaces(fleetId);
        } else if (msg.type === "snap.run" && msg.run) {
          applyRunSnap(fleetId, msg.run);
        } else if (msg.type === "read.updated" && typeof msg.seq === "number") {
          sseBroadcast(fleetId, sseEvent({ type: "read", seq: msg.seq }));
        } else if (msg.type === "cmd.result" && msg.requestId) {
          const p = pending.get(msg.requestId);
          if (p) {
            pending.delete(msg.requestId);
            p.resolve({ ok: !!msg.ok, error: msg.error, run: msg.run, snippets: msg.snippets, cursorReload: msg.cursorReload, blob: msg.blob, file: msg.file, turns: chatTurnsOf(msg.turns), items: phoneChatItemsOf(msg.items), read: msg.read });
          }
        }
      },
      close(ws) {
        if (ws.data.role === "desktop") {
          desktop.onDesktopClose(ws);
          return;
        }
        const id = ws.data.fleetId;
        if (!id) return;
        const cur = hubSockets.get(id);
        if (cur?.ws !== ws) return;
        hubSockets.delete(id);
        db.query("UPDATE fleets SET hub_online=0 WHERE id=?1").run(id);
        cursorReloadByFleet.delete(id);
        emitWorkspaces(id);
      },
    },
  });

  return {
    port: server.port!,
    publicBase,
    adminToken,
    createFleet,
    async flushApns() { await Promise.all([...runSend.values()]); },
    stop() {
      sseCloseAll();
      server.stop(true);
      db.close();
    },
  };
}
