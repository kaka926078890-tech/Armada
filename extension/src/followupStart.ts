import { normalizePrompt } from "./promptNormalize";

/**
 * 注入成功不等于 Cursor 已经开轮。等 beforeSubmitPrompt 或 transcript 新用户句
 * 再上报 running；超时则让调用方拒绝，避免假 running 以及失败后粘滞重试。
 */
export const FOLLOWUP_START_TIMEOUT_MS = 20_000;

export type FollowupStartEvidence = {
  /** 本轮续聊开始之后才记下的 hook（beforeSubmitPrompt 等）。上一轮遗留的不算。 */
  hookStarted?: boolean;
  /** 本轮 reset 之后那条 beforeSubmitPrompt 的提示词。必须和 want 对上。 */
  hookPrompt?: string | null;
  /** 当前 transcript 最后一句用户提示词。 */
  lastPrompt?: string | null;
  /** 当前 transcript 字节数。找不到文件时不要当成 0 去和旧文件比大小。 */
  size?: number | null;
  /** 续聊开始时的 transcript 大小。文件当时不存在则为 null。 */
  originSize?: number | null;
  /** 这一轮要发出去的提示词。 */
  want?: string | null;
  /** Cursor 仍把这个 composer 当成在途：generating、生成号还在、或队列没空。 */
  composerInFlight?: boolean;
  /** queue 才允许用在途当「已进队列」。steer 必须看到这一句自己落地。 */
  expectedMode?: "queue" | "steer" | "unknown" | null;
};

/**
 * 只有这一轮真的开始了才算 started。
 * 不能把上一轮的 hook 标记、或后来找到的旧 transcript（例如「你好」）当成「天气？」已经发出去。
 */
export function followupTurnStarted(ev: FollowupStartEvidence): boolean {
  const want = ev.want ? normalizePrompt(ev.want) : "";
  const last = ev.lastPrompt ? normalizePrompt(ev.lastPrompt) : "";
  const grew = ev.originSize != null && ev.size != null && ev.size > ev.originSize;
  // 同文重试时，上一轮的最后一句也会和 want 相同，必须再看到文件变大。
  if (want && last && last === want && grew) return true;
  // hookStarted 必须是本轮 reset 之后、且正文就是这一句的 beforeSubmitPrompt。
  if (ev.hookStarted) {
    const hooked = ev.hookPrompt ? normalizePrompt(ev.hookPrompt) : "";
    if (!want || (hooked && hooked === want)) return true;
  }
  // 上一轮还在 generating 只说明 composer 忙，不能证明这一句 steer 已经发出去。
  // queue 进托盘时往往还没有新用户句，才允许用在途当已提交。
  if (ev.composerInFlight && (!want || ev.expectedMode === "queue")) return true;
  if (want) return false;
  // 没有文字（只有附件）时，才用「文件变大且已有用户句」兜底。
  return grew && !!last;
}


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
