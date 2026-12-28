import { eventsToChat, splitChatTurns } from "../web/src/chatView";
import type { RunEvent } from "../web/src/types";

export const DETAIL_OPEN_TURNS = 1;
export const DETAIL_MORE_TURNS = 5;

const BODY_HOOKS = new Set([
  "beforeSubmitPrompt",
  "afterAgentResponse",
  "stop",
  "followupRejected",
]);

/** `foldNotificationGroups` needs tools to decide which post-notice assistant stays visible. Detail still paints body only. */
const FOLD_HOOKS = new Set([
  "preToolUse",
  "afterFileEdit",
  "subagentStart",
  "subagentStop",
]);

type EventDb = {
  query(sql: string): { all(...args: unknown[]): unknown[] };
};

function isBodyEvent(ev: RunEvent): boolean {
  if (ev.source === "transcript") return true;
  return !!ev.hook_event_name && (BODY_HOOKS.has(ev.hook_event_name) || FOLD_HOOKS.has(ev.hook_event_name));
}

export function parseTurnLimit(raw: string | undefined, fallback = DETAIL_OPEN_TURNS): number | "all" {
  if (raw === "all") return "all";
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), 50);
}

/** Last N operator turns of body events. Thoughts stay in sqlite; tools stay so notification fold can match Cursor. */
export function readThreadPage(
  db: EventDb,
  runId: string,
  opts: { turns?: number | "all"; beforeSeq?: number } = {},
): { events: RunEvent[]; hasOlder: boolean; oldestSeq: number | null } {
  const before = typeof opts.beforeSeq === "number" && opts.beforeSeq > 0 ? opts.beforeSeq : null;
  const rows = (before
    ? db.query("SELECT * FROM run_events WHERE run_id=?1 AND seq<?2 ORDER BY seq").all(runId, before)
    : db.query("SELECT * FROM run_events WHERE run_id=?1 ORDER BY seq").all(runId)
  ) as RunEvent[];
  const body = rows.filter(isBodyEvent);
  if (opts.turns === "all" || body.length === 0) {
    return { events: body, hasOlder: false, oldestSeq: body[0]?.seq ?? null };
  }
  const want = typeof opts.turns === "number" ? opts.turns : DETAIL_OPEN_TURNS;
  const turns = splitChatTurns(eventsToChat(body));
  if (turns.length <= want) {
    return {
      events: body,
      hasOlder: false,
      oldestSeq: body[0]?.seq ?? null,
    };
  }
  const kept = turns.slice(-want).flat();
  const minSeq = kept[0]?.seq ?? body[0]?.seq ?? 0;
  const events = body.filter((ev) => ev.seq >= minSeq);
  return {
    events,
    hasOlder: true,
    oldestSeq: events[0]?.seq ?? null,
  };
}
