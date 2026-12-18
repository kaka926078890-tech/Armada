import { cursorFromEmitted, type ComposerCursor } from "../../hub/src/composerDb";

/**
 * 中台本机由中台进程读库。其余受控端由扩展读。
 * 还不知道是不是中台本机时，只有 Windows 先读：它没有可用的 jsonl 用户行。
 * Mac 在确认前仍走 hook / jsonl，确认不是中台本机后再切过来。
 */
export function extensionReadsComposerDb(hubLocal: boolean | null, platform = process.platform): boolean {
  if (hubLocal === true) return false;
  if (hubLocal === false) return true;
  return platform === "win32";
}

type EventRow = {
  source?: string;
  hook_event_name?: string | null;
  hook?: string | null;
  payload?: unknown;
};

/** 与 composerDbFeed.tickBody 同一批事件：db、subagent-transcript、hook 的 beforeSubmitPrompt。 */
export function composerCursorEvents(rows: readonly EventRow[]): { source: string; hook: string | null; payload: Record<string, unknown> }[] {
  const out: { source: string; hook: string | null; payload: Record<string, unknown> }[] = [];
  for (const row of rows) {
    const source = typeof row.source === "string" ? row.source : "";
    const hook = row.hook_event_name ?? row.hook ?? null;
    const keep = source === "db" || source === "subagent-transcript" || (source === "hook" && hook === "beforeSubmitPrompt");
    if (!keep) continue;
    const payload = typeof row.payload === "string"
      ? JSON.parse(row.payload) as unknown
      : row.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) continue;
    out.push({ source, hook: typeof hook === "string" ? hook : null, payload: payload as Record<string, unknown> });
  }
  return out;
}

export function cursorFromRunEvents(rows: readonly EventRow[]): ComposerCursor | undefined {
  const events = composerCursorEvents(rows);
  if (!events.length) return undefined;
  return cursorFromEmitted(events);
}
