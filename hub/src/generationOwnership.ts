export function genOf(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/** Cursor Windows 扩展上报 `win32` / `win32-x64`；该平台不装 Armada hooks。 */
export function isWindowsMachineOs(os: string | null | undefined): boolean {
  return typeof os === "string" && os.toLowerCase().startsWith("win32");
}

export function parseRetiredIds(raw: unknown): { ids: string[]; parseFailed: boolean } {
  if (raw == null || raw === "") return { ids: [], parseFailed: false };
  if (Array.isArray(raw)) {
    return { ids: raw.filter((x): x is string => typeof x === "string"), parseFailed: false };
  }
  if (typeof raw !== "string") return { ids: [], parseFailed: true };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { ids: [], parseFailed: true };
    return { ids: parsed.filter((x): x is string => typeof x === "string"), parseFailed: false };
  } catch {
    return { ids: [], parseFailed: true };
  }
}

/**
 * A generation that has already run stays retired for the rest of the run.
 * Dropping old ids lets a replayed composer event arm one again and retire
 * the turn that is actually live, so that turn's stop is ignored.
 */
export function appendRetired(ids: string[], gen: string | null | undefined): string[] {
  const g = genOf(gen);
  if (!g || ids.includes(g)) return ids;
  return [...ids, g];
}

/** Live id must not stay in the retired list. `retire` is the generation this rearm replaces. */
export function retiredAfterRearm(retired: string[], live: string, retire: string): string[] {
  return appendRetired(retired.filter((id) => id !== live), retire);
}

export type ArmInput = {
  hookEventName: string | null | undefined;
  generationId: unknown;
  eventCid: unknown;
  runConversationId: string | null | undefined;
  liveGenerationId: string | null | undefined;
  retired: string[];
  /**
   * Live id was hub-issued and no composer event has carried it.
   * The caller also requires that the generation it replaced has not stopped.
   * r-72d5465a: NO_ACTIVITY retired the composer gen, retry minted an unseen hub gen,
   * and Cursor kept the composer gen. Stop of that id was STOP_GEN_RETIRED.
   */
  liveUnseen?: boolean;
};

export type ArmDecision =
  | { action: "arm"; gen: string }
  | { action: "rearm"; gen: string; retire: string }
  | { action: "skip"; reason: string };

const STANDARD_GEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isStandardGenerationId(gen: string): boolean {
  return STANDARD_GEN_RE.test(gen);
}

export function decideArm(input: ArmInput): ArmDecision {
  const hook = input.hookEventName;
  const gen = genOf(input.generationId);
  if (hook === "preToolUse") {
    if (!gen) return { action: "skip", reason: "no_gen" };
    if (!isStandardGenerationId(gen)) return { action: "skip", reason: "sidecar_gen" };
  } else if (hook !== "beforeSubmitPrompt") {
    return { action: "skip", reason: "not_bsp" };
  } else if (!gen) {
    return { action: "skip", reason: "no_gen" };
  }
  if (!gen) return { action: "skip", reason: "no_gen" };
  const cid = typeof input.eventCid === "string" ? input.eventCid : null;
  const owner = input.runConversationId ?? null;
  if (!cid || !owner || cid !== owner) return { action: "skip", reason: "cid_mismatch" };
  if (gen === cid) return { action: "skip", reason: "gen_eq_cid" };
  if (input.retired.includes(gen)) {
    const live = genOf(input.liveGenerationId);
    const last = input.retired[input.retired.length - 1];
    if (input.liveUnseen && live && live !== gen && last === gen) {
      return { action: "rearm", gen, retire: live };
    }
    return { action: "skip", reason: "retired" };
  }
  if (input.liveGenerationId && input.liveGenerationId === gen) return { action: "skip", reason: "already_armed_same" };
  if (input.liveGenerationId) return { action: "rearm", gen, retire: input.liveGenerationId };
  return { action: "arm", gen };
}

export type StopInput = {
  stopCid: unknown;
  runConversationId: string | null | undefined;
  stopGenerationId: unknown;
  liveGenerationId: string | null | undefined;
  hasHubFollowup: boolean;
  retired: string[];
  /** @deprecated v1.1 不再用于挡住 idle stop；保留字段以免调用方立刻炸。 */
  hasOutstandingOutbound?: boolean;
  /** @deprecated v1.1 不再用于挡住 idle stop。 */
  hasOutstandingBackground?: boolean;
  stopStatus?: unknown;
};

export type StopAuditCode =
  | "STOP_GEN_RETIRED"
  | "STOP_GEN_MISMATCH"
  | "STOP_UNARMED"
  | "STOP_NO_GEN"
  | "STOP_NO_GEN_INITIAL";

export type StopDecision =
  | { action: "apply"; audit?: StopAuditCode }
  | { action: "ignore"; audit: "STOP_CID_MISMATCH" | StopAuditCode };

/**
 * v1.1：composer idle 合成 stop（对得上 live / 无 live）必 apply。
 * 迟到的旧 gen（retired / 与 live 不符）仍 ignore，避免砍掉正在跑的续聊。
 * 无 gen 但还有 live：ignore（STOP_NO_GEN），等带 gen 的 idle stop。
 */
export function decideStop(input: StopInput): StopDecision {
  const owner = input.runConversationId ?? null;
  const stopCid = typeof input.stopCid === "string" && input.stopCid ? input.stopCid : null;
  if (stopCid && owner && stopCid !== owner) return { action: "ignore", audit: "STOP_CID_MISMATCH" };
  const gen = genOf(input.stopGenerationId);
  if (gen && input.retired.includes(gen)) return { action: "ignore", audit: "STOP_GEN_RETIRED" };
  const live = genOf(input.liveGenerationId);
  if (gen && live && gen === live) return { action: "apply" };
  if (gen && live && gen !== live) return { action: "ignore", audit: "STOP_GEN_MISMATCH" };
  if (gen && !live) return { action: "apply", audit: "STOP_UNARMED" };
  if (!gen && live) return { action: "ignore", audit: "STOP_NO_GEN" };
  if (!gen && !live && input.hasHubFollowup) return { action: "ignore", audit: "STOP_NO_GEN" };
  return { action: "apply", audit: "STOP_NO_GEN_INITIAL" };
}

/** Cursor 自己续轮空转后停掉当前 turn，随即会在同一条 jsonl 里追问。 */
export const RESUME_STALL_ERROR = "Agent turn stopped after repeated resume attempts made no progress";

export function isResumeStallError(reason: unknown): boolean {
  return reason === RESUME_STALL_ERROR;
}

/**
 * jsonl `turn_ended` → stop 形状。hub ingest 不再据此改卡（v1.1 序 5）；
 * 仅扩展 transcriptBind 仍用它合成 stop hook（Windows 路径，见规格 §12.B 扩展同步项）。
 */
export function stopFromJsonlTurnEnded(payload: unknown): { status: string; error?: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.type !== "turn_ended") return null;
  const s = typeof p.status === "string" ? p.status : "";
  if (s === "aborted" || s === "cancelled" || s === "canceled") return { status: "aborted" };
  if (s === "error") return { status: "error", error: typeof p.error === "string" ? p.error : "error" };
  return { status: "completed" };
}
