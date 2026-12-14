/**
 * 完成/异常通知常量单源。hub/web 与 relay 共用，禁止再手写第二份 ALERT_*。
 */
export const ALERT_STATUSES = ["completed", "error", "unknown", "aborted"] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

export const ALERT_TITLE: Record<AlertStatus, string> = {
  completed: "Armada 任务完成",
  error: "Armada 任务失败",
  unknown: "Armada 任务异常",
  aborted: "Armada 任务已中止",
};

export const NEED_INPUT_TITLE = "Armada 需要你处理";
export const RESUME_STALL_TITLE = "Armada 需要续聊";

export function isAlertStatus(s: string): s is AlertStatus {
  return (ALERT_STATUSES as readonly string[]).includes(s);
}

/** 操作员轮次键：alert_prompt + prompt。变了才允许同卡再弹完成类通知。 */
export function operatorNotifyKey(parts: { alertPrompt?: string | null; prompt?: string | null }): string {
  return `${parts.alertPrompt ?? ""}\n${parts.prompt ?? ""}`;
}
