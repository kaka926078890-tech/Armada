import { decideArm, retiredAfterRearm } from "../../hub/src/generationOwnership";

/** Retired gens for a live-stamp map. Same decideArm retired list hub persists. */
const retiredByLiveMap = new WeakMap<Map<string, string>, Map<string, string[]>>();
const unseenByLiveMap = new WeakMap<Map<string, string>, Map<string, string>>();
const closedByLiveMap = new WeakMap<Map<string, string>, Map<string, string>>();

function retiredStore(live: Map<string, string>): Map<string, string[]> {
  let byRun = retiredByLiveMap.get(live);
  if (!byRun) {
    byRun = new Map();
    retiredByLiveMap.set(live, byRun);
  }
  return byRun;
}

function retiredIds(live: Map<string, string>, runId: string): string[] {
  return retiredStore(live).get(runId) ?? [];
}

function sideStore(
  owner: WeakMap<Map<string, string>, Map<string, string>>,
  live: Map<string, string>,
): Map<string, string> {
  let byRun = owner.get(live);
  if (!byRun) {
    byRun = new Map();
    owner.set(live, byRun);
  }
  return byRun;
}

function setLive(map: Map<string, string>, runId: string, gen: string, retire?: string): void {
  const base = retiredIds(map, runId).filter((id) => id !== gen);
  const retired = retire ? retiredAfterRearm(retiredIds(map, runId), gen, retire) : base;
  retiredStore(map).set(runId, retired);
  map.set(runId, gen);
}

/**
 * Mirror hub `decideArm` into the synth-stop stamp.
 * BSP and owner-cid UUID `preToolUse` arm/rearm; sidecar / thought / child cid skip.
 */
export function noteOwnerBsp(
  map: Map<string, string>,
  runId: string,
  hook: string,
  payload: { generation_id?: unknown; conversation_id?: unknown },
  ownerCid: string | undefined,
): void {
  const live = map.get(runId) ?? null;
  const d = decideArm({
    hookEventName: hook,
    generationId: payload.generation_id,
    eventCid: payload.conversation_id,
    runConversationId: ownerCid,
    liveGenerationId: live,
    retired: retiredIds(map, runId),
    liveUnseen: live != null && sideStore(unseenByLiveMap, map).get(runId) === live,
  });
  if (d.action === "arm" || d.action === "rearm") {
    setLive(map, runId, d.gen, d.action === "rearm" ? d.retire : undefined);
    sideStore(unseenByLiveMap, map).delete(runId);
    return;
  }
  if (d.reason === "already_armed_same") sideStore(unseenByLiveMap, map).delete(runId);
}

export function clearGeneration(map: Map<string, string>, runId: string): void {
  map.delete(runId);
  retiredStore(map).delete(runId);
  sideStore(unseenByLiveMap, map).delete(runId);
  sideStore(closedByLiveMap, map).delete(runId);
}

/** Owner stop for the stamped generation. A later hub gen must not yield this id back. */
export function noteGenerationClosed(map: Map<string, string>, runId: string, generationId: unknown): void {
  const live = map.get(runId);
  const gen = typeof generationId === "string" ? generationId : "";
  if (live && gen === live) sideStore(closedByLiveMap, map).set(runId, live);
}

/**
 * Followup attach fromEnd. Keep the hub-issued gen already stamped by run.followup.
 * Do not clear it and do not reset the unseen flag.
 */
export function onFollowupBindGeneration(map: Map<string, string>, runId: string): void {
  const keep = map.get(runId);
  if (keep) map.set(runId, keep);
}

/** Hub-issued gen for platforms without beforeSubmitPrompt (Windows). Empty is ignored. */
export function noteHubGeneration(map: Map<string, string>, runId: string, generationId: unknown): void {
  const gen = typeof generationId === "string" ? generationId : "";
  if (!gen) return;
  const retiring = map.get(runId);
  if (retiring === gen) return;
  if (retiring && retiring !== gen) setLive(map, runId, gen, retiring);
  else map.set(runId, gen);
  if (retiring && sideStore(closedByLiveMap, map).get(runId) === retiring) {
    sideStore(unseenByLiveMap, map).delete(runId);
  } else {
    sideStore(unseenByLiveMap, map).set(runId, gen);
  }
}

/** jsonl `turn_ended` is the durable idle signal. Hooks can miss it on every OS. */

export function synthesizedStopPayload(
  stop: { status: string; error?: string },
  lastGenerationId: string | undefined,
  conversationId: string | undefined,
): { ok: true; payload: Record<string, unknown> } | { ok: false } {
  if (!lastGenerationId) return { ok: false };
  return {
    ok: true,
    payload: { ...stop, generation_id: lastGenerationId, conversation_id: conversationId },
  };
}
