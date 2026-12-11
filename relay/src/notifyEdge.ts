export const NEED_INPUT_TITLE = "Armada 需要你处理";

export const ALERT_STATUSES = ["completed", "error", "unknown", "aborted"] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

export const ALERT_TITLE: Record<AlertStatus, string> = {
  completed: "Armada 任务完成",
  error: "Armada 任务失败",
  unknown: "Armada 任务异常",
  aborted: "Armada 任务已中止",
};

export type NotifyKind = "ask" | AlertStatus;

export type NotifyEdge = {
  kind: NotifyKind;
  title: string;
  body: string;
};

export type NotifyPrev = {
  notifiedStatus: string | null;
  notifiedAskId: string | null;
  /** 上次通知时的操作员提示词键；变了才允许同卡再弹完成。 */
  notifiedPromptKey?: string | null;
};

export type NotifySnap = {
  runId?: string;
  prompt?: string;
  /** 最近一条操作员提示词。完成提醒用这句，没有时才退回第一次派发。 */
  alertPrompt?: string;
  status: string;
  pendingAsk?: unknown;
  archived?: boolean;
};

export function isAlertStatus(s: string): s is AlertStatus {
  return (ALERT_STATUSES as readonly string[]).includes(s);
}

export function askIdOf(pending: unknown): string | null {
  if (!pending || typeof pending !== "object") return null;
  const id = (pending as { request_id?: unknown }).request_id;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

export function clip120(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 120);
}

export function askBody(snap: NotifySnap): string {
  const pending = snap.pendingAsk;
  if (pending && typeof pending === "object") {
    const qs = (pending as { questions?: unknown }).questions;
    const first = Array.isArray(qs) ? qs[0] : null;
    const prompt = first && typeof first === "object" ? (first as { prompt?: unknown }).prompt : null;
    if (typeof prompt === "string" && prompt.trim()) return clip120(prompt);
  }
  return clip120(snap.alertPrompt || "") || clip120(snap.prompt || "");
}

/** 锁屏正文是最近一句。没有最近一句时才退回第一次派发。 */
export function terminalBody(snap: NotifySnap): string {
  return clip120(snap.alertPrompt || "") || clip120(snap.prompt || "");
}

export function operatorNotifyKey(snap: Pick<NotifySnap, "alertPrompt" | "prompt">): string {
  return `${snap.alertPrompt ?? ""}\n${snap.prompt ?? ""}`;
}

export function notifyEdges(prev: NotifyPrev, snap: NotifySnap): {
  edges: NotifyEdge[];
  notifiedStatus: string | null;
  notifiedAskId: string | null;
  notifiedPromptKey: string | null;
} {
  const nextAsk = askIdOf(snap.pendingAsk);
  const key = operatorNotifyKey(snap);
  const promptChanged = (prev.notifiedPromptKey ?? null) !== null && prev.notifiedPromptKey !== key;
  let latch = promptChanged ? null : prev.notifiedStatus;

  if (snap.archived) {
    return {
      edges: [],
      notifiedStatus: isAlertStatus(snap.status) ? (latch ?? snap.status) : latch === "completed" ? "completed" : null,
      notifiedAskId: nextAsk,
      notifiedPromptKey: key,
    };
  }
  const edges: NotifyEdge[] = [];
  if (nextAsk && nextAsk !== prev.notifiedAskId) {
    edges.push({ kind: "ask", title: NEED_INPUT_TITLE, body: askBody(snap) });
  }

  let notifiedStatus: string | null;
  if (!isAlertStatus(snap.status)) {
    // reopen → running：保留 completed 闩，避免协议再灭时二次 APNs。
    notifiedStatus = latch === "completed" ? "completed" : null;
  } else if (snap.status === "completed" && latch === "completed") {
    notifiedStatus = "completed";
  } else if (latch == null || !isAlertStatus(latch)) {
    edges.push({
      kind: snap.status,
      title: ALERT_TITLE[snap.status],
      body: terminalBody(snap),
    });
    notifiedStatus = snap.status;
  } else if (snap.status !== latch) {
    edges.push({
      kind: snap.status,
      title: ALERT_TITLE[snap.status],
      body: terminalBody(snap),
    });
    notifiedStatus = snap.status;
  } else {
    notifiedStatus = latch;
  }

  return { edges, notifiedStatus, notifiedAskId: nextAsk, notifiedPromptKey: key };
}
