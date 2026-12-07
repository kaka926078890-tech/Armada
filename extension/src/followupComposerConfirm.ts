/**
 * 已绑定续聊在按键回退路径上，确认 Cursor 已选中目标会话。
 *
 * Cursor 3.32.25（`workbench.desktop.main.js`）官方约定，已写入测试：
 * - `composer.openComposer(id)` 没有可用的确认返回值。id 为空则直接 return；
 *   本地有 handle 时 `openComposer({ type: "local", id })`，否则仍会
 *   `openComposer({ type: "background", id })`，成功路径都是 `undefined`。
 *   因此「命令没抛错」不能当成已选中绑定会话。
 * - `composer.getOrderedSelectedComposerIds` 是已注册 Action，
 *   `run()` 返回 `string[]`（当前选中的 composer id，按 pane / editor 排序）。
 *   只有这个可序列化数组里包含绑定 conversationId，才算确认选中。
 * - 不根据「查找会话」这类未证实文案做检测器。选不中或命令返回无法解析，一律失败关闭，不发系统按键。
 */
import { COMPOSER_FOCUS, COMPOSER_OPEN } from "./commandSubmit";

export const COMPOSER_GET_ORDERED_SELECTED_IDS = "composer.getOrderedSelectedComposerIds";

/** 未确认已打开绑定会话，因而没有发出按键。 */
export const FOLLOWUP_COMPOSER_UNCONFIRMED = "FOLLOWUP_COMPOSER_UNCONFIRMED";

export function summarizeCommandResult(raw: unknown): string {
  if (raw === undefined) return "undefined";
  if (raw === null) return "null";
  if (typeof raw === "boolean" || typeof raw === "number") return String(raw);
  if (typeof raw === "string") {
    return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
  }
  if (Array.isArray(raw)) {
    const ids = raw.filter((item): item is string => typeof item === "string").slice(0, 8);
    return `array(len=${raw.length}, ids=${ids.join(",")})`;
  }
  if (typeof raw === "object") {
    const keys = Object.keys(raw).slice(0, 8);
    return `object(keys=${keys.join(",") || "none"}, truthy=true)`;
  }
  return typeof raw;
}

/** 官方命令必须返回 string[]。其它形状一律视为无法确认。 */
export function parseSelectedComposerIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  if (!raw.every((item) => typeof item === "string")) return null;
  return raw;
}

export function boundComposerIsSelected(ids: string[], conversationId: string): boolean {
  const want = conversationId.trim();
  return want.length > 0 && ids.includes(want);
}

export type ConfirmBoundComposerDeps = {
  executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
  log?: (message: string) => void;
};

/**
 * 先 open / focus 绑定会话，再用官方 selected-id 数组确认。
 * 确认不了就返回 FOLLOWUP_COMPOSER_UNCONFIRMED，调用方不得发键。
 */
export async function openAndConfirmBoundComposer(
  deps: ConfirmBoundComposerDeps,
  conversationId: string,
): Promise<{ ok: true; selectedIds: string[]; openResult: unknown } | { ok: false; reason: string }> {
  const want = conversationId.trim();
  if (!want) return { ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED };

  let openResult: unknown;
  try {
    openResult = await deps.executeCommand(COMPOSER_OPEN, want);
    deps.log?.(`followup openComposer result=${summarizeCommandResult(openResult)}`);
    await deps.executeCommand(COMPOSER_FOCUS, want);
  } catch (err) {
    deps.log?.(`followup openComposer failed: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED };
  }

  let selectedRaw: unknown;
  try {
    selectedRaw = await deps.executeCommand(COMPOSER_GET_ORDERED_SELECTED_IDS);
  } catch (err) {
    deps.log?.(`followup selectedIds failed: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED };
  }
  deps.log?.(`followup selectedIds result=${summarizeCommandResult(selectedRaw)}`);

  const selectedIds = parseSelectedComposerIds(selectedRaw);
  if (!selectedIds || !boundComposerIsSelected(selectedIds, want)) {
    deps.log?.(`followup composer unconfirmed conversation=${want}`);
    return { ok: false, reason: FOLLOWUP_COMPOSER_UNCONFIRMED };
  }
  deps.log?.(`followup composer confirmed conversation=${want}`);
  return { ok: true, selectedIds, openResult };
}
