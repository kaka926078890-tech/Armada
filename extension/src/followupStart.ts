/**
 * 注入成功不等于 Cursor 已经开轮。等 beforeSubmitPrompt 或 transcript 新用户句
 * 再上报 running；超时则让调用方拒绝，避免假 running 以及失败后粘滞重试。
 */
export const FOLLOWUP_START_TIMEOUT_MS = 20_000;

export async function waitForFollowupStart(input: {
  timeoutMs?: number;
  now?: () => number;
  sleep: (ms: number) => Promise<void>;
  hasStarted: () => boolean;
  shouldAbort?: () => boolean;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const timeoutMs = input.timeoutMs ?? FOLLOWUP_START_TIMEOUT_MS;
  const now = input.now ?? Date.now;
  const deadline = now() + timeoutMs;
  if (input.hasStarted()) return { ok: true };
  while (now() < deadline) {
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
    if (input.hasStarted()) return { ok: true };
    const wait = Math.min(100, Math.max(0, deadline - now()));
    if (wait <= 0) break;
    await input.sleep(wait);
  }
  if (input.hasStarted()) return { ok: true };
  return { ok: false, reason: "FOLLOWUP_NOT_STARTED" };
}
