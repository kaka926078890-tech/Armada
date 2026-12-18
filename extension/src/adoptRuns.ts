import { composerFeedWatches } from "../../hub/src/composerDb";
import { workspacePathIn } from "./workspacePath";

export interface HubRunRow {
  id: string;
  machine_id: string;
  status: string;
  conversation_id: string | null;
  workspace_root: string;
  prompt?: string;
  live_generation_id?: string | null;
  end_reason?: string | null;
  created_at?: number | null;
  started_at?: number | null;
  window_id?: string | null;
  window_connected?: boolean;
}

export interface AdoptTarget {
  runId: string;
  conversationId: string;
  workspaceRoot: string;
  prompt: string;
  liveGenerationId?: string;
}

export type AdoptWindow = { windowId: string; openWorkspaces: string[] };

/**
 * Reload 后这扇窗要重新盯上的卡。
 * 状态用 composerFeedWatches（含终态）。机器、对话号、工作区、另一扇窗口仍在这里挡。
 * 没有对话号的 dispatched / binding 不进 watch，继续走 note + poll。
 */
export function hubRunsNeedingTranscriptFollow(machineId: string, runs: HubRunRow[], win: AdoptWindow): AdoptTarget[] {
  const out: AdoptTarget[] = [];
  for (const r of runs) {
    if (r.machine_id !== machineId) continue;
    if (!r.conversation_id) continue;
    if (!composerFeedWatches({
      status: r.status,
      conversation_id: r.conversation_id,
      end_reason: r.end_reason ?? null,
      created_at: r.created_at,
      started_at: r.started_at,
    })) continue;
    if (!r.workspace_root) continue;
    if (!workspacePathIn(r.workspace_root, win.openWorkspaces)) continue;
    // Another live Cursor window already tails this cid; Reload sets window_connected false.
    if (r.window_id && r.window_id !== win.windowId && r.window_connected === true) continue;
    out.push({
      runId: r.id,
      conversationId: r.conversation_id,
      workspaceRoot: r.workspace_root,
      prompt: r.prompt ?? "",
      liveGenerationId: typeof r.live_generation_id === "string" ? r.live_generation_id : undefined,
    });
  }
  return out;
}

/**
 * WS reconnect re-runs adopt while the live tail is still in memory.
 * Re-arming would wait for a user line that was already consumed, then drop
 * this turn's synthesized stop (card stuck 运行中).
 *
 * Fresh adopt (Reload: boundRuns empty) still arms when EOF is already
 * turn_ended, so maybeCompleteFromDisk does not close a new followup with
 * the previous turn's stop.
 */
export function shouldArmFollowupStopOnAdopt(input: {
  alreadyBound: boolean;
  lastRecordIsTurnEnded: boolean;
}): boolean {
  if (input.alreadyBound) return false;
  return input.lastRecordIsTurnEnded;
}
