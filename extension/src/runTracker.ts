import { claimConversation, runIdForHook, rememberSubagent } from "./binding";
import { noteRunReopened } from "./runCancel";
import {
  clearGeneration,
  noteGenerationClosed,
  noteHubGeneration,
  noteOwnerBsp,
  onFollowupBindGeneration,
} from "./generationStamp";

/**
 * Per-run in-memory state owned by one extension host (one window).
 *
 * Extracted from `activate()` with no behavior change. The raw collections stay
 * `readonly` public because pure helpers (`askPollMany`, `windowHasInFlightArmadaRun`, ...)
 * take them by reference. All other callers go through the small methods.
 */
export class RunTracker {
  readonly boundRuns = new Map<string, { conversationId: string; prompt: string }>();
  readonly lastGenerationId = new Map<string, string>();
  readonly boundPaths = new Map<string, string>();
  readonly boundWorkspaces = new Map<string, string>();
  readonly stopSent = new Set<string>();
  readonly cancelledRuns = new Set<string>();
  readonly childConversations = new Map<string, string>();
  readonly sizeWatches = new Map<string, () => void>();
  readonly followupStarted = new Map<string, string>();
  readonly askLastByRun = new Map<string, string>();
  readonly askRecent = new Map<string, { requestId: string; key: string }>();
  readonly askPlanTextByRun = new Map<string, string>();

  lastStopAt: number | null = null;
  askMisses = 0;

  // ── binding ────────────────────────────────────────────────────────────
  markBound(runId: string, conversationId: string, prompt: string): void {
    claimConversation(this.boundRuns, runId, conversationId, prompt);
  }
  isBound(runId: string): boolean { return this.boundRuns.has(runId); }
  ownerOf(runId: string): { conversationId: string; prompt: string } | undefined { return this.boundRuns.get(runId); }
  boundRunIds(): string[] { return [...this.boundRuns.keys()]; }
  boundConversationIds(): Set<string> { return new Set([...this.boundRuns.values()].map((v) => v.conversationId)); }
  runIdForHook(conversationId: string | undefined): string | undefined {
    return runIdForHook(this.boundRuns, this.childConversations, conversationId);
  }
  rememberSubagent(hook: string, raw: Record<string, unknown> | undefined): void {
    rememberSubagent(this.childConversations, this.boundRuns, hook, raw);
  }

  setWorkspace(runId: string, root: string): void { this.boundWorkspaces.set(runId, root); }
  workspaceOf(runId: string): string | undefined { return this.boundWorkspaces.get(runId); }
  setTranscriptPath(runId: string, path: string): void { this.boundPaths.set(runId, path); }
  transcriptPathOf(runId: string): string | undefined { return this.boundPaths.get(runId); }

  // ── stop / cancel ──────────────────────────────────────────────────────
  hasStopSent(runId: string): boolean { return this.stopSent.has(runId); }
  markStopSent(runId: string, now: number = Date.now()): void {
    this.stopSent.add(runId);
    this.lastStopAt = now;
  }
  clearStopSent(runId: string): void { this.stopSent.delete(runId); }

  markCancelled(runId: string): void { this.cancelledRuns.add(runId); }
  isCancelled(runId: string): boolean { return this.cancelledRuns.has(runId); }
  releaseCancel(runId: string): void { noteRunReopened(this.cancelledRuns, runId); }
  /** New user turn on a run: allow a new stop and drop the cancel latch. */
  reopen(runId: string): void {
    this.clearStopSent(runId);
    this.releaseCancel(runId);
  }

  // ── generation stamps ──────────────────────────────────────────────────
  liveGenerationOf(runId: string): string | undefined { return this.lastGenerationId.get(runId); }
  noteHubGeneration(runId: string, generationId: unknown): void {
    noteHubGeneration(this.lastGenerationId, runId, generationId);
  }
  noteGenerationClosed(runId: string, generationId: unknown): void {
    noteGenerationClosed(this.lastGenerationId, runId, generationId);
  }
  clearGeneration(runId: string): void { clearGeneration(this.lastGenerationId, runId); }
  onFollowupBind(runId: string): void { onFollowupBindGeneration(this.lastGenerationId, runId); }
  noteOwnerBsp(
    runId: string,
    hook: string,
    payload: { generation_id?: unknown; conversation_id?: unknown },
    ownerConversationId: string | undefined,
  ): void {
    noteOwnerBsp(this.lastGenerationId, runId, hook, payload, ownerConversationId);
  }

  // ── followup start ─────────────────────────────────────────────────────
  markFollowupStarted(runId: string, prompt?: string | null): void {
    this.followupStarted.set(runId, typeof prompt === "string" ? prompt : "");
  }
  hasFollowupStarted(runId: string): boolean { return this.followupStarted.has(runId); }
  followupStartedPrompt(runId: string): string | null {
    return this.followupStarted.has(runId) ? (this.followupStarted.get(runId) ?? "") : null;
  }
  resetFollowupStart(runId: string): void { this.followupStarted.delete(runId); }

  // ── ask ────────────────────────────────────────────────────────────────
  /** Track consecutive CDP polls that saw no ask. Call only when the inspect result is known. */
  noteAskInspect(present: boolean): void {
    if (present) this.askMisses = 0;
    else this.askMisses += 1;
  }
  rememberAsk(runId: string, requestId: string, key: string, planText?: string): void {
    this.askLastByRun.set(runId, requestId);
    this.askRecent.set(runId, { requestId, key });
    if (planText !== undefined) this.askPlanTextByRun.set(runId, planText);
  }
  /** Ask resolved: forget the last request id and plan text. `askRecent` is kept on purpose. */
  forgetAsk(runId: string): void {
    this.askLastByRun.delete(runId);
    this.askPlanTextByRun.delete(runId);
  }
  /** Only drops the last-request id (hook path). */
  forgetAskRequest(runId: string): void { this.askLastByRun.delete(runId); }
  lastAskRequestId(runId: string): string | undefined { return this.askLastByRun.get(runId); }

  // ── subagent size watches ──────────────────────────────────────────────
  hasSizeWatch(key: string): boolean { return this.sizeWatches.has(key); }
  addSizeWatch(key: string, stop: () => void): void { this.sizeWatches.set(key, stop); }
  disposeSizeWatches(): void {
    for (const stop of this.sizeWatches.values()) stop();
    this.sizeWatches.clear();
  }
}
