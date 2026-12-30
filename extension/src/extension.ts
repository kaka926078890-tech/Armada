import * as vscode from "vscode";
import WebSocket from "ws";
import { randomUUID } from "crypto";
import { hostname, homedir } from "os";
import { readFileSync, readdirSync, openSync, readSync, closeSync, fstatSync, existsSync, mkdirSync, writeFileSync, copyFileSync, unlinkSync, statSync } from "fs";
import { join } from "path";
import { loadConfig } from "./config";
import { WS_HEARTBEAT_MS, WsClientCore } from "./wsClient";
import { SpoolForwarder } from "./spool";
import { matchHookToPending, eventBelongsToWindow, transcriptPathBelongsToCid, isAmbiguousMatch, dropPendingRuns, type PendingRun, type BindingMatch } from "./binding";
import { TranscriptTailer } from "./transcript";
import { Executor, CancelWatcher } from "./executor";
import { createCdpSubmitter, createImagePaster, createFileMentionPaster, createComposerFinisher, createAskQuestionDriver, cdpReadyReport, probeCdpReadyForInject, type AskCdpInspect } from "./cdpInject";
import { submitAskByKeys, submitPlanBuildOnPage } from "./commandAsk";
import { execFileSync } from "child_process";
import { submitFollowupByKeys, submitFollowupInProcess } from "./commandFollowup";
import { beginComposerCreateNew } from "./commandSubmit";
import { readCursorModelCatalog } from "./cursorModels";
import { createMacKeySender, macOpenCursorWorkspaceArgs, macTargetWindowHasFocus, type MacKeyDeps } from "./macComposerKeys";
import { followupWindowTitle } from "./cdpPage";
import { claimWorkbenchForThisWindow, electronPageCount, evaluateInWorkbench, focusWorkbenchWindow, insertTextInWorkbench, pasteInWorkbench, setWorkbenchEvalLog } from "./workbenchEval";
import { submitAskOnPage } from "./askPage";
import { canFallbackToOsKeys, reasonAfterEmptyElectronKeys, submitOpenedComposerInWorkbench, withWorkbenchThenKeys } from "./workbenchComposer";
import { createOsClipboardWriter } from "./osClipboard";
import { createWinKeySender } from "./winComposerKeys";
import { retireWinResident } from "./winResident";

function createDesktopKeySender(over: Partial<MacKeyDeps> = {}) {
  if (process.platform === "win32") return createWinKeySender({ windowTitle: over.windowTitle });
  return createMacKeySender(over);
}

function retireWinKeys() {
  retireWinResident();
}

const desktopKeys = process.platform === "win32" || process.platform === "darwin";
import { mergeHooks, hooksDriftHash, spoolScriptName, shouldInstallArmadaHooks, installBundledSpoolScript } from "./hooksInstall";
import { collectTranscriptViews, collectTranscriptTails, matchTranscriptToPending, stopPayloadFromTranscriptLine, stopFromTranscriptFileContent, transcriptsDirForWorkspace, transcriptsDirsForRoots, findTranscriptForConversation, extractUserTurns, isWithinTranscriptBindWindow, bindScanMinMtime, FollowupStopGuard, listSubagentTranscripts, childCidFromSubagentPath, decideLateTranscriptAttach, transcriptJsonlPath } from "./transcriptBind";
import { waitForFollowupStart, FOLLOWUP_START_TIMEOUT_MS, followupTurnStarted } from "./followupStart";
import { normalizePrompt } from "./promptNormalize";
import { TranscriptDirWatcher, debounceLeading, watchTranscriptDir, watchFileSize, TRANSCRIPT_WATCHDOG_MS, TRANSCRIPT_WATCH_DEBOUNCE_MS } from "./transcriptWatch";
import { createExtSeq } from "./extSeq";
import { hubRunsNeedingTranscriptFollow, shouldArmFollowupStopOnAdopt, type HubRunRow } from "./adoptRuns";
import { cursorFromRunEvents, extensionReadsComposerDb } from "./remoteComposer";
import { RunTracker } from "./runTracker";
import { synthesizedStopPayload } from "./generationStamp";
import { parseAskInspect, askPollMany, askQuestionsKey, coalesceAskInspect, isAskUnknown, ASK_MISS_LIMIT } from "./askDetect";
import { closeAskReader, mergeVisibleAndStoredAsks, readStoredAsks } from "./askStore";
import { createWindowsComposerFeed, openWindowsComposerDb } from "./windowsComposerFeed";
import { readComposerTurnInFlight } from "../../hub/src/composerDb";
import { enrichPlanAsk, planDirsFor } from "./planFile";
import { PENDING_RELOAD_ATTEMPT_NAME, PENDING_RELOAD_NAME, decideReloadFire, decideWindowReload, highestInstalledArmadaAgent, highestInstalledVsix, mergeReloadAttempt, noteReloadCommandSettled, parsePendingReload, parseReloadAttempt, reloadAttemptBlocksWindow, windowHasInFlightArmadaRun, windowHasOpenComposerTurn, windowHasRecentSettle, type ReloadFireState } from "../../desktop-core/src/cursorReload";
import { readWorkspaceFile } from "./workspaceFileRead";
import { EXTENSION_VERSION } from "./extensionVersion";

let client: { dispose: () => void } | null = null;

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.commands.registerCommand("armada.configure", async () => {
    const hubUrl = await vscode.window.showInputBox({ prompt: "Armada hub host:port", placeHolder: "192.168.1.10:7380" });
    if (!hubUrl) return;
    const token = await vscode.window.showInputBox({ prompt: "Armada pairing token", password: true });
    if (!token) return;
    const cfg = vscode.workspace.getConfiguration("armada");
    await cfg.update("hubUrl", hubUrl, vscode.ConfigurationTarget.Global);
    await cfg.update("token", token, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage("Armada: saved. Reload window to connect.");
  }));

  const out = vscode.window.createOutputChannel("Armada");
  const log = (s: string) => out.appendLine(`[${new Date().toLocaleTimeString()}] ${s}`);
  setWorkbenchEvalLog(log);
  context.subscriptions.push(out);

  const config = loadConfig();
  if (!config) { log("no armada.hubUrl/token configured; dormant"); return; }
  log(`config loaded, hub=${config.hubUrl}`);
  if (process.platform === "win32") {
    void createDesktopKeySender().warm().then(
      () => log("key helper ready"),
      (e) => {
        log(`key helper warm failed: ${e instanceof Error ? e.message : String(e)}`);
        retireWinKeys();
      },
    );
  }

  let machineId = context.globalState.get<string>("armada.machineId");
  if (!machineId) {
    machineId = `m-${randomUUID()}`;
    void context.globalState.update("armada.machineId", machineId);
  }
  let hubLocal: boolean | null = null;
  const runStatus = new Map<string, { status: string; endReason: string | null }>();
  const windowId = vscode.env.sessionId;
  const workspaces = () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);

  let ws: WebSocket | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let disposed = false;

  const core = new WsClientCore(
    (msg) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); },
    () => ws?.readyState === WebSocket.OPEN,
  );

  const armadaDir = join(homedir(), ".cursor", "armada");
  const spoolDir = join(armadaDir, "spool");
  mkdirSync(spoolDir, { recursive: true });

  const pendingRuns: PendingRun[] = [];
  const runs = new RunTracker();
  const cancelWatcher = new CancelWatcher();
  const followupStopGuard = new FollowupStopGuard();

  const cdpLockPath = join(armadaDir, "cdp.lock");
  const cdpDeps = {
    port: config.cdpPort,
    log,
    windowId,
    cdpLockPath,
    windowTitle: () => followupWindowTitle({
      openFolders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      workspaceName: vscode.workspace.name,
      workspaceFile: vscode.workspace.workspaceFile?.fsPath,
    }),
  };
  const cdpSubmit = config.autoSubmit ? createCdpSubmitter(cdpDeps) : null;
  const imagePaster = createImagePaster(cdpDeps);
  const filePaster = createFileMentionPaster(cdpDeps);
  const composerFinisher = createComposerFinisher(cdpDeps);
  const askDriver = createAskQuestionDriver(cdpDeps);
  log(`autoSubmit=${config.autoSubmit} imagePaste=${config.imagePaste} cdpPort=${config.cdpPort}`);

  // transcript 事件走独立高段,避免与 spool seq 冲突。
  // 每次启动从时钟播种:不可再从 1e9 重数,否则 UNIQUE(machine_id, ext_seq) 把 stop 当重复丢掉。
  const nextExtSeq = createExtSeq();

  const tailer = new TranscriptTailer({
    readFile: (path, offset) => {
      try {
        const fd = openSync(path, "r");
        const size = fstatSync(fd).size;
        const len = Math.max(0, size - offset);
        const buf = Buffer.alloc(len);
        readSync(fd, buf, 0, len, offset);
        closeSync(fd);
        return { content: buf.toString("utf8"), size };
      } catch { return { content: "", size: offset }; }
    },
    onLine: (runId, line, meta) => {
      let payload: any = { __raw_line: line };
      try { payload = JSON.parse(line); } catch { /* 保留原始行 */ }
      const childCid = childCidFromSubagentPath(meta.path);
      if (childCid) {
        payload = { ...payload, __subagent_cid: childCid };
        core.enqueue({ type: "run.event", runId, source: "subagent-transcript", payload, ts: Date.now(), seq: nextExtSeq() });
        return;
      }
      if (payload?.role === "user") {
        followupStopGuard.onUser(runId);
        runs.reopen(runId);
      }
      core.enqueue({ type: "run.event", runId, source: "transcript", payload, ts: Date.now(), seq: nextExtSeq() });
      // jsonl turn_ended is the durable idle signal. Cursor stop/AAR hooks can miss
      // it (5s timeout, sidecar gen). Synth the hub stop contract on every OS.
      // 不 detach：续聊同一 path 才能保住 offset，避免重放旧 turn_ended 把 followup 立刻收口。
      const stop = stopPayloadFromTranscriptLine(line);
      if (!stop) return;
      emitSynthesizedStop(runId, stop);
    },
  });

  const emitSynthesizedStop = (runId: string, stop: { status: string; error?: string }): void => {
    if (!followupStopGuard.shouldEmitStop(runId)) return;
    if (runs.hasStopSent(runId)) return;
    const owner = runs.ownerOf(runId);
    const stamped = synthesizedStopPayload(stop, runs.liveGenerationOf(runId), owner?.conversationId);
    if (!stamped.ok) return;
    runs.noteGenerationClosed(runId, runs.liveGenerationOf(runId));
    runs.markStopSent(runId);
    core.enqueue({
      type: "run.event",
      runId,
      conversationId: owner?.conversationId,
      source: "hook",
      hookEventName: "stop",
      payload: stamped.payload,
      ts: Date.now(),
      seq: nextExtSeq(),
    });
    log(`stop synthesized ${runId} status=${stop.status}`);
  };

  const maybeCompleteFromDisk = (runId: string): void => {
    if (extensionReadsComposerDb(hubLocal)) return;
    if (!followupStopGuard.shouldEmitStop(runId)) return;
    const path = runs.transcriptPathOf(runId);
    if (!path) return;
    let content = "";
    try { content = readFileSync(path, "utf8"); } catch { return; }
    const stop = stopFromTranscriptFileContent(content);
    if (stop) emitSynthesizedStop(runId, stop);
    else runs.clearStopSent(runId);
  };

  const watchKey = (runId: string, path: string) => `${runId}\0${path}`;

  const ensureSizeWatch = (runId: string, path: string): void => {
    if (extensionReadsComposerDb(hubLocal)) return;
    const k = watchKey(runId, path);
    if (runs.hasSizeWatch(k)) return;
    runs.addSizeWatch(k, watchFileSize(path, () => {
      if (extensionReadsComposerDb(hubLocal)) return;
      attachSubagentTails(runId, runs.transcriptPathOf(runId));
      tailer.poll(runId);
      maybeCompleteFromDisk(runId);
    }));
  };

  const attachSubagentTails = (runId: string, parentPath: string | undefined): void => {
    if (!parentPath) return;
    for (const child of listSubagentTranscripts(parentPath)) {
      tailer.attach(runId, child);
      ensureSizeWatch(runId, child);
    }
  };

  const followBoundTranscripts = (runId: string): void => {
    if (extensionReadsComposerDb(hubLocal)) return;
    attachSubagentTails(runId, runs.transcriptPathOf(runId));
    tailer.poll(runId);
  };

  const attachMissingTranscripts = (): void => {
    if (extensionReadsComposerDb(hubLocal)) return;
    if (process.platform === "win32") return;
    for (const [runId, owner] of runs.boundRuns) {
      const root = runs.workspaceOf(runId);
      const candidate = findTranscriptForConversation(
        homedir(),
        [root, ...workspaces()].filter((x): x is string => !!x),
        owner.conversationId,
      );
      const d = decideLateTranscriptAttach({
        alreadyAttachedPath: runs.transcriptPathOf(runId),
        candidatePath: candidate,
      });
      if (d.action !== "attach") continue;
      runs.setTranscriptPath(runId, d.path);
      tailer.attach(runId, d.path, { fromEnd: d.fromEnd });
      ensureSizeWatch(runId, d.path);
      followBoundTranscripts(runId);
      maybeCompleteFromDisk(runId);
      log(`late transcript attach ${runId}`);
    }
  };

  const applyBinding = (match: BindingMatch, via: string): void => {
    const idx = pendingRuns.indexOf(match.run);
    if (idx >= 0) pendingRuns.splice(idx, 1);
    runs.markBound(match.run.runId, match.conversationId, match.run.prompt);
    runs.setWorkspace(match.run.runId, match.run.workspaceRoot);
    const path = match.transcriptPath && transcriptPathBelongsToCid(match.transcriptPath, match.conversationId)
      ? match.transcriptPath
      : null;
    const fromEnd = via === "followup";
    if (fromEnd) {
      followupStopGuard.arm(match.run.runId);
      runs.clearStopSent(match.run.runId);
      runs.onFollowupBind(match.run.runId);
    }
    core.enqueue({ type: "run.bound", runId: match.run.runId, conversationId: match.conversationId, transcriptPath: path, promptMatch: match.promptMatch });
    log(`run.bound ${match.run.runId} cid=${match.conversationId} via=${via}`);
    if (extensionReadsComposerDb(hubLocal)) {
      windowsFeed.watch(match.run.runId, match.conversationId);
      return;
    }
    watchWorkspaceTranscripts(match.run.workspaceRoot);
    if (path) {
      runs.setTranscriptPath(match.run.runId, path);
      tailer.attach(match.run.runId, path, {
        fromEnd,
        fromOffset: fromEnd ? undefined : match.attachOffset,
      });
      ensureSizeWatch(match.run.runId, path);
      followBoundTranscripts(match.run.runId);
      maybeCompleteFromDisk(match.run.runId);
    } else {
      attachMissingTranscripts();
    }
  };

  const tryBindFromTranscripts = (): void => {
    // Windows binds from state.vscdb. A second jsonl with the same prompt is BIND_AMBIGUOUS.
    if (extensionReadsComposerDb(hubLocal)) return;
    if (process.platform === "win32") return;
    if (pendingRuns.length === 0) return;
    const boundCids = runs.boundConversationIds();
    const files = [];
    const seen = new Set<string>();
    let earliest = Number.POSITIVE_INFINITY;
    for (const run of pendingRuns) {
      if (!isWithinTranscriptBindWindow(run.dispatchedAt)) continue;
      if (run.dispatchedAt < earliest) earliest = run.dispatchedAt;
    }
    for (const run of pendingRuns) {
      if (!isWithinTranscriptBindWindow(run.dispatchedAt)) continue;
      const dirs = transcriptsDirsForRoots(homedir(), [run.workspaceRoot, ...workspaces()]);
      for (const dir of dirs) {
        if (seen.has(dir)) continue;
        seen.add(dir);
        files.push(...collectTranscriptViews(dir, { minMtimeMs: bindScanMinMtime(earliest) }));
      }
    }
    const match = matchTranscriptToPending(pendingRuns, files, { boundCids });
    if (isAmbiguousMatch(match)) {
      for (const run of match.runs) {
        core.enqueue({ type: "run.note", runId: run.runId, level: "error", message: "BIND_AMBIGUOUS" });
      }
      dropPendingRuns(pendingRuns, match.runs);
      return;
    }
    if (match) applyBinding(match, "transcript");
  };

  const onTranscriptDisk = debounceLeading(() => {
    tryBindFromTranscripts();
    attachMissingTranscripts();
    for (const id of runs.boundRuns.keys()) followBoundTranscripts(id);
  }, TRANSCRIPT_WATCH_DEBOUNCE_MS);

  const dirWatch = new TranscriptDirWatcher({
    watch: watchTranscriptDir,
    onEvent: () => onTranscriptDisk(),
  });

  const watchWorkspaceTranscripts = (workspaceRoot: string): void => {
    for (const dir of transcriptsDirsForRoots(homedir(), [workspaceRoot, ...workspaces()])) {
      const n = dirWatch.watched().length;
      dirWatch.ensure(dir);
      if (dirWatch.watched().length !== n) log(`transcript watch ${dir}`);
    }
  };

  let hubRows: HubRunRow[] = [];
  // r-f98a51ac：本地 noteOwnerBsp 会把已退役的 Cursor requestId 记成 live，
  // 随后 stop 被 hub 以 STOP_GEN_RETIRED 丢掉，卡片停在运行中。
  // 与中台 feed 一样，stop 盖的是本轮 hub live_generation_id。
  const hubLive = new Map<string, string | null>();
  const rememberRuns = (rows: HubRunRow[]) => {
    hubRows = rows;
    for (const r of rows) {
      if (r.machine_id !== machineId) continue;
      runStatus.set(r.id, { status: r.status, endReason: r.end_reason ?? null });
      const live = typeof r.live_generation_id === "string" ? r.live_generation_id.trim() : "";
      hubLive.set(r.id, live || null);
    }
  };
  const ensurePlacement = async (): Promise<void> => {
    if (hubLocal !== null) return;
    try {
      const res = await fetch(`http://${config.hubUrl}/api/machines`, {
        headers: { authorization: `Bearer ${config.token}` },
      });
      if (!res.ok) return;
      const rows = await res.json() as { id?: string; local?: boolean }[];
      if (!Array.isArray(rows)) return;
      const me = rows.find((r) => r.id === machineId);
      if (me && typeof me.local === "boolean") {
        hubLocal = me.local;
        log(`composer db ${hubLocal ? "hub-local" : "extension"}`);
      }
    } catch { /* next poll */ }
  };
  const refreshHubRuns = async (): Promise<void> => {
    const res = await fetch(`http://${config.hubUrl}/api/runs?machineId=${encodeURIComponent(machineId!)}`, {
      headers: { authorization: `Bearer ${config.token}` },
    });
    if (!res.ok) return;
    const rows = await res.json() as unknown;
    if (Array.isArray(rows)) rememberRuns(rows as HubRunRow[]);
  };
  const loadCursor = async (runId: string) => {
    const all: { seq?: number; source?: string; hook_event_name?: string | null; payload?: unknown }[] = [];
    let after = 0;
    for (let i = 0; i < 50; i++) {
      const res = await fetch(`http://${config.hubUrl}/api/runs/${encodeURIComponent(runId)}/events?afterSeq=${after}&limit=2000`, {
        headers: { authorization: `Bearer ${config.token}` },
      });
      if (!res.ok) return null;
      const page = await res.json() as { seq?: number; source?: string; hook_event_name?: string | null; payload?: unknown }[];
      if (!Array.isArray(page) || page.length === 0) break;
      all.push(...page);
      const seq = Number(page[page.length - 1]?.seq);
      if (!Number.isFinite(seq) || page.length < 2000 || seq <= after) break;
      after = seq;
    }
    return { cursor: cursorFromRunEvents(all), priorEvents: all.length };
  };
  const hubFetch = (path: string, init?: RequestInit) => fetch(`http://${config.hubUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });

  const windowsFeed = createWindowsComposerFeed({
    enabled: () => extensionReadsComposerDb(hubLocal),
    open: () => openWindowsComposerDb(),
    onBind: (run, conversationId) => {
      applyBinding({
        run,
        conversationId,
        transcriptPath: null,
        promptMatch: true,
      }, "composer-db");
    },
      liveGenerationId: (runId) => (hubLive.has(runId) ? hubLive.get(runId)! : runs.liveGenerationOf(runId)),
    runState: (runId) => runStatus.get(runId) ?? null,
    reopenBusy: async (runId, generationId) => {
      const res = await hubFetch(`/api/runs/${encodeURIComponent(runId)}/reopen-db-busy`, {
        method: "POST",
        body: JSON.stringify({ generationId }),
      });
      if (!res.ok) return null;
      const body = await res.json() as { reopened?: boolean; run?: { live_generation_id?: string | null } };
      if (!body.reopened) return null;
      const live = typeof body.run?.live_generation_id === "string" ? body.run.live_generation_id : null;
      if (live) runs.noteHubGeneration(runId, live);
      runs.reopen(runId);
      runStatus.set(runId, { status: "running", endReason: null });
      return live;
    },
    adoptContext: () => {
      const bound = new Set(runs.boundConversationIds());
      const pendingWorkspaces: string[] = [];
      for (const r of hubRows) {
        if (r.machine_id !== machineId) continue;
        if (r.conversation_id) bound.add(r.conversation_id);
        else if (r.status === "dispatched" || r.status === "binding" || r.end_reason === "BIND_TIMEOUT") {
          if (r.workspace_root) pendingWorkspaces.push(r.workspace_root);
        }
      }
      return { openWorkspaces: workspaces(), boundCids: bound, pendingWorkspaces };
    },
    onAdopt: async (candidate) => {
      const res = await hubFetch("/api/runs/adopt-cursor", {
        method: "POST",
        body: JSON.stringify({
          machineId,
          workspaceRoot: candidate.workspaceRoot,
          conversationId: candidate.conversationId,
          prompt: candidate.prompt,
          generationId: candidate.generationId,
        }),
      });
      if (!res.ok) return null;
      const body = await res.json() as { run?: { id?: string; status?: string; end_reason?: string | null; live_generation_id?: string | null } };
      const run = body.run;
      if (!run?.id) return null;
      runs.markBound(run.id, candidate.conversationId, candidate.prompt);
      runs.setWorkspace(run.id, candidate.workspaceRoot);
      if (run.live_generation_id) runs.noteHubGeneration(run.id, run.live_generation_id);
      runStatus.set(run.id, { status: run.status ?? "running", endReason: run.end_reason ?? null });
      return { runId: run.id, liveGenerationId: run.live_generation_id ?? null };
    },
    onEvent: (runId, ev) => {
      if (ev.hook === "beforeSubmitPrompt") {
        const prompt = typeof (ev.payload as { prompt?: unknown } | undefined)?.prompt === "string"
          ? (ev.payload as { prompt: string }).prompt
          : "";
        runs.markFollowupStarted(runId, prompt);
      }
      // Composer rows do not pass the hook spool. Without this, the stamp stays
      // on the hub gen from run.followup after that gen is retired, and a later
      // stop is STOP_GEN_RETIRED (r-37a32bff).
      runs.noteOwnerBsp(
        runId,
        ev.hook,
        ev.payload as { generation_id?: unknown; conversation_id?: unknown },
        runs.ownerOf(runId)?.conversationId,
      );
      core.enqueue({
        type: "run.event",
        runId,
        conversationId: ev.conversationId,
        source: ev.source,
        hookEventName: ev.hook,
        payload: ev.payload,
        ts: Date.now(),
        seq: nextExtSeq(),
      });
    },
  });

  const thisWorkbenchTarget = (workspaceRoot?: string) => ({
    windowId,
    workspaceFolder: followupWindowTitle({
      workspaceRoot,
      openFolders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      workspaceName: vscode.workspace.name,
      workspaceFile: vscode.workspace.workspaceFile?.fsPath,
    }),
  });
  const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const executeCommand = (command: string, ...args: unknown[]) =>
    Promise.resolve(vscode.commands.executeCommand(command, ...args));

  const revealWorkbenchClaim = async (token: { title: string; marker: string }) => {
    const panel = vscode.window.createWebviewPanel(
      "armada.workbenchClaim",
      token.title,
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
      { enableScripts: false, retainContextWhenHidden: true },
    );
    // 不依赖 HTML 是否画出来；认窗靠 Electron 标题。
    panel.webview.html = "<!DOCTYPE html><html><body></body></html>";
    return { dispose: () => { try { panel.dispose(); } catch { /* already gone */ } } };
  };
  const claimThisWorkbench = () => claimWorkbenchForThisWindow(windowId, {
    revealClaim: revealWorkbenchClaim,
    sleep: sleepMs,
    log,
  });

  void (async () => {
    try {
      for (const delay of [120, 400, 1500]) {
        await sleepMs(delay);
        if (await claimThisWorkbench()) {
          log("workbench stamp ready");
          return;
        }
      }
      log("workbench stamp not claimed; in-process submit will retry before sending");
    } catch (e) {
      log(`workbench stamp failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  })();

  const executor = new Executor({

    cdpLockPath,
    send: (m) => { log(`=> ${JSON.stringify(m)}`); core.enqueue(m); },
    addPending: (run) => {
      pendingRuns.push(run);
      watchWorkspaceTranscripts(run.workspaceRoot);
      tryBindFromTranscripts();
      windowsFeed?.note(run);
    },
    removePending: (runId) => {
      const i = pendingRuns.findIndex((r) => r.runId === runId);
      if (i >= 0) pendingRuns.splice(i, 1);
      windowsFeed?.forget(runId);
    },
    onInjected: (runId) => cancelWatcher.noteInjection(runId),
    isCancelled: (runId) => runs.isCancelled(runId),
    releaseCancel: (runId) => runs.releaseCancel(runId),
    probeCdp: async () => {
      const probe = await probeCdpReadyForInject({ port: config.cdpPort });
      if (probe === "down") return { ok: false, reason: "CDP_UNREACHABLE" };
      return { ok: true };
    },
    commandSubmit: (prompt, opts) => {
      if (opts?.shouldAbort?.()) return Promise.resolve({ ok: false, reason: "CANCELLED" });
      const attachments = (opts?.attachments ?? []).map((a) => (
        a.kind === "file" ? { ...a, uri: vscode.Uri.file(a.absPath) } : a
      ));
      return Promise.resolve(beginComposerCreateNew(
        (command, args) => vscode.commands.executeCommand(command, args),
        prompt,
        (err) => console.error("[armada] composer.createNew failed", err),
        attachments,
        opts?.model,
        opts?.modelParams,
      ));
    },
    commandFollowup: async (conversationId, prompt, opts) => {
      const followupInput = {
        conversationId,
        prompt,
        attachments: opts?.attachments,
        shouldAbort: opts?.shouldAbort,
        ...(opts?.model ? { model: opts.model, modelParams: opts.modelParams, previousModel: readCursorModelCatalog().current } : {}),
      };
      const target = thisWorkbenchTarget(opts?.workspaceRoot);
      const writer = createOsClipboardWriter();
      const runInProcess = async () => {
        try {
          const claimed = await claimThisWorkbench();
          if (!claimed) log("followup claim did not stamp this window; submit will try pick anyway");
          const submitted = await submitFollowupInProcess({
            executeCommand,
            sleep: sleepMs,
            uriFile: (path) => vscode.Uri.file(path),
            submitOpenedComposer: (input) => submitOpenedComposerInWorkbench({
              evaluate: (source) => evaluateInWorkbench(source, target),
              insertText: (text) => insertTextInWorkbench(text, target),
              writeImage: (bytes, mime) => writer.write(bytes, mime),
              pasteInPage: () => pasteInWorkbench(target),
              readFile: (path) => readFileSync(path),
              sleep: sleepMs,
            }, input),
          }, followupInput);
          log(`followup in-process conversation=${conversationId} ok=${submitted.ok}${submitted.reason ? ` reason=${submitted.reason}` : ""}`);
          return submitted;
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          log(`followup in-process failed: ${reason}`);
          return { ok: false, reason: reason === "CANCELLED" ? reason : "WORKBENCH_UNAVAILABLE" };
        }
      };
      const runKeys = async () => {
        const windowTitle = target.workspaceFolder;
        const keys = createDesktopKeySender({
          raise: async () => {
            const ok = await focusWorkbenchWindow(windowId, windowTitle);
            log(`followup raise workbench=${ok} folder=${windowTitle}`);
            return ok;
          },
          windowTitle,
          log,
          openWorkspace: async () => {
            const openTarget = vscode.workspace.workspaceFile?.fsPath
              || opts?.workspaceRoot
              || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
              || "";
            if (!openTarget) return false;
            try {
              execFileSync("open", macOpenCursorWorkspaceArgs(openTarget), { encoding: "utf8", timeout: 8_000 });
              log(`followup raise open workspace=${openTarget}`);
              return true;
            } catch (e) {
              log(`followup raise open workspace failed: ${e instanceof Error ? e.message : String(e)}`);
              return false;
            }
          },
        });
        try {
          const submitted = await submitFollowupByKeys({
            executeCommand,
            writeText: (text) => vscode.env.clipboard.writeText(text),
            writeImage: (bytes, mime) => writer.write(bytes, mime),
            readFile: (path) => readFileSync(path),
            focusWindow: async () => {
              await keys.focusWindow();
              const info = keys.getRaiseInfo();
              log(`followup raise info openedWorkspace=${info.openedWorkspace} window=${info.focusedWindow}`);
            },
            clearDraft: () => keys.clearDraft(),
            paste: () => keys.paste(),
            enter: () => keys.enter(),
            sleep: sleepMs,
            uriFile: (path) => vscode.Uri.file(path),
            log,
          }, followupInput);
          log(`followup keys run conversation=${conversationId} ok=${submitted.ok}${submitted.reason ? ` reason=${submitted.reason}` : ""}`);
          return submitted;
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          log(`key send failed: ${reason}`);
          if (process.platform === "win32" && reason === "KEY_SEND_FAILED") retireWinKeys();
          if (reason === "FOCUS_LOST" || reason === "KEY_SEND_FAILED" || reason === "CANCELLED") {
            return { ok: false, reason };
          }
          return { ok: false, reason: "FOLLOWUP_FAILED" };
        } finally {
          if (process.platform !== "win32") await keys.close();
        }
      };
      try {
        const pages = electronPageCount();
        if (pages === 0) log("followup electron pages empty; open workspace then keys");
        const submitted = await withWorkbenchThenKeys(
          pages === 0 ? async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }) : runInProcess,
          runKeys,
          desktopKeys,
          () => canFallbackToOsKeys({
            raise: () => focusWorkbenchWindow(windowId, target.workspaceFolder),
            osHasFocus: async () => process.platform !== "darwin" || macTargetWindowHasFocus(target.workspaceFolder ?? ""),
            electronPages: pages,
          }),
        );
        if (pages === 0 && submitted.reason) {
          return { ok: submitted.ok, reason: reasonAfterEmptyElectronKeys(submitted.reason) };
        }
        return submitted;
      } finally {
        await writer.close();
      }
    },
    commandAnswerAsk: async (args) => {
      const target = thisWorkbenchTarget();
      const runInProcess = async () => {
        try {
          const claimed = await claimThisWorkbench();
          if (!claimed) log("ask/plan claim did not stamp this window; submit will try pick anyway");
          if (args.kind === "plan") {
            const submitted = await submitPlanBuildOnPage({
              executeCommand,
              evaluate: (source) => evaluateInWorkbench(source, target),
              sleep: sleepMs,
            }, args);
            log(`plan build in-process conversation=${args.conversationId} ok=${submitted.ok}${submitted.reason ? ` reason=${submitted.reason}` : ""}`);
            return submitted;
          }
          const submitted = await submitAskOnPage({
            executeCommand,
            evaluate: (source) => evaluateInWorkbench(source, target),
            sleep: sleepMs,
          }, args);
          log(`ask in-process conversation=${args.conversationId} ok=${submitted.ok}${submitted.reason ? ` reason=${submitted.reason}` : ""}`);
          return submitted;
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          log(`ask in-process failed: ${reason}`);
          return { ok: false, reason: reason === "CANCELLED" ? reason : "WORKBENCH_UNAVAILABLE" };
        }
      };
      const runKeys = async () => {
        const windowTitle = target.workspaceFolder;
        const keys = createDesktopKeySender({
          raise: async () => focusWorkbenchWindow(windowId, windowTitle),
          windowTitle,
          log,
          openWorkspace: async () => {
            const openTarget = vscode.workspace.workspaceFile?.fsPath
              || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
              || "";
            if (!openTarget) return false;
            try {
              execFileSync("open", macOpenCursorWorkspaceArgs(openTarget), { encoding: "utf8", timeout: 8_000 });
              return true;
            } catch (e) {
              log(`ask raise open workspace failed: ${e instanceof Error ? e.message : String(e)}`);
              return false;
            }
          },
        });
        try {
          return await submitAskByKeys({
            executeCommand,
            writeText: (text) => vscode.env.clipboard.writeText(text),
            focusWindow: () => keys.focusWindow(),
            paste: () => keys.paste(),
            key: (token) => keys.key(token),
            sleep: sleepMs,
          }, args);
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          log(`key send failed: ${reason}`);
          if (process.platform === "win32" && reason === "KEY_SEND_FAILED") retireWinKeys();
          if (reason === "FOCUS_LOST" || reason === "KEY_SEND_FAILED" || reason === "CANCELLED") {
            return { ok: false, reason };
          }
          return { ok: false, reason: "ASK_SUBMIT_FAILED" };
        } finally {
          if (process.platform !== "win32") await keys.close();
        }
      };
      // Created Plan Build 没有可靠的系统按键路径，认不出工作台就失败上报。
      const pages = electronPageCount();
      const allowKeys = desktopKeys && args.kind !== "plan";
      if (pages === 0 && allowKeys) log("ask electron pages empty; open workspace then keys");
      const submitted = await withWorkbenchThenKeys(
        pages === 0 ? async () => ({ ok: false, reason: "WORKBENCH_UNAVAILABLE" }) : runInProcess,
        runKeys,
        allowKeys,
        () => canFallbackToOsKeys({
          raise: () => focusWorkbenchWindow(windowId, target.workspaceFolder),
          osHasFocus: async () => process.platform !== "darwin" || macTargetWindowHasFocus(target.workspaceFolder ?? ""),
          electronPages: pages,
        }),
      );
      if (pages === 0 && submitted.reason) {
        return { ok: submitted.ok, reason: reasonAfterEmptyElectronKeys(submitted.reason) };
      }
      return submitted;
    },
    bindKnown: ({ runId, conversationId, workspaceRoot }) => {
      const run = pendingRuns.find((r) => r.runId === runId);
      if (!run) return;
      const path = findTranscriptForConversation(
        homedir(),
        [workspaceRoot, ...workspaces()],
        conversationId,
      );
      applyBinding({
        run,
        conversationId,
        transcriptPath: path,
        promptMatch: true,
      }, "followup");
    },
    resetFollowupStart: (runId) => { runs.resetFollowupStart(runId); },
    waitForFollowupStart: async (runId, opts) => {
      const roots = [opts?.workspaceRoot, ...workspaces()].filter((x): x is string => !!x);
      const cid = opts?.conversationId;
      const want = opts?.prompt ? normalizePrompt(opts.prompt) : "";
      const expectedMode = opts?.expectedMode === "queue" || opts?.expectedMode === "steer" || opts?.expectedMode === "unknown"
        ? opts.expectedMode
        : null;
      let originSize: number | null = null;
      const initialPath = cid ? findTranscriptForConversation(homedir(), roots, cid) : null;
      if (initialPath) {
        try { originSize = statSync(initialPath).size; } catch { originSize = null; }
        if (opts?.workspaceRoot) watchWorkspaceTranscripts(opts.workspaceRoot);
        else if (roots[0]) watchWorkspaceTranscripts(roots[0]);
      }
      const composerDb = cid && extensionReadsComposerDb(hubLocal) ? await openWindowsComposerDb() : null;
      const composerInFlight = (): boolean => {
        if (!composerDb || !cid) return false;
        return readComposerTurnInFlight(composerDb.db, cid);
      };
      let started: { ok: true } | { ok: false; reason: string };
      try {
        started = await waitForFollowupStart({
          timeoutMs: FOLLOWUP_START_TIMEOUT_MS,
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          shouldAbort: opts?.shouldAbort,
          hasStarted: () => {
            const hookStarted = runs.hasFollowupStarted(runId);
            const hookPrompt = runs.followupStartedPrompt(runId);
            const inFlight = composerInFlight();
            const evidence = { hookStarted, hookPrompt, want, composerInFlight: inFlight, expectedMode };
            if (!cid) return followupTurnStarted(evidence);
            const path = findTranscriptForConversation(homedir(), roots, cid);
            if (!path) return followupTurnStarted(evidence);
            try {
              const size = statSync(path).size;
              const turns = extractUserTurns(readFileSync(path, "utf8"));
              const last = turns[turns.length - 1];
              return followupTurnStarted({
                ...evidence,
                lastPrompt: last?.prompt,
                size,
                originSize,
              });
            } catch {
              return followupTurnStarted(evidence);
            }
          },
        });
      } finally {
        try { composerDb?.close(); } catch { /* already closed */ }
      }
      log(`followup start run=${runId} ok=${started.ok}${started.reason ? ` reason=${started.reason}` : ""} hook=${runs.hasFollowupStarted(runId)}`);
      return started;
    },
    autoSubmit: cdpSubmit
      ? async (workspaceRoot, prompt, opts) => {
          const r = await cdpSubmit(workspaceRoot, prompt, opts);
          if (!r.ok) log(`cdp submit failed: ${r.reason}`);
          else log("cdp submit ok");
          return r;
        }
      : undefined,
    imagePaste: config.imagePaste,
    autoEnter: config.autoSubmit,
    fetchBlob: async (id) => {
      const res = await fetch(`http://${config.hubUrl}/api/blobs/${id}`, {
        headers: { authorization: `Bearer ${config.token}` },
      });
      if (!res.ok) throw new Error(`blob ${res.status}`);
      const mime = res.headers.get("content-type") || "image/png";
      const bytes = Buffer.from(await res.arrayBuffer());
      return { bytes, mime };
    },
    autoSubmitImages: async (workspaceRoot, prompt, steps, autoSubmit, shouldAbort, onProgress) => {
      const writer = createOsClipboardWriter();
      try {
        const r = await imagePaster(workspaceRoot, prompt, steps, (b, m) => writer.write(b, m), autoSubmit, shouldAbort, onProgress);
        if (!r.ok) log(`image paste failed: ${r.reason}`);
        else log("image paste ok");
        return r;
      } finally {
        await writer.close();
      }
    },
    autoSubmitFileMentions: async (workspaceRoot, needles) => {
      const r = await filePaster(workspaceRoot, needles);
      if (!r.ok) log(`file mention failed: ${r.reason}`);
      else log("file mention ok");
      return r;
    },
    finishComposer: async (workspaceRoot, prompt, autoSubmit, shouldAbort, onProgress) => {
      const r = await composerFinisher(workspaceRoot, prompt, autoSubmit, shouldAbort, onProgress);
      if (!r.ok) log(`composer finish failed: ${r.reason}`);
      else log("composer finish ok");
      return r;
    },
    answerAskCdp: async ({ workspaceRoot, action, letter, kind, text, picks }) => {
      const r = await askDriver.submit(workspaceRoot, action, letter, kind, text, picks);
      if (!r.ok) log(`ask submit failed: ${r.reason}`);
      else log(`ask submit ok action=${action}`);
      return r;
    },
  });

  const forwarder = new SpoolForwarder({
    spoolDir, stateDir: armadaDir,
    shouldClaim: (ev) => eventBelongsToWindow(ev.raw, workspaces())
      || !!matchHookToPending(pendingRuns, { hook: ev.hook, ts: ev.ts, raw: ev.raw })
      || !!runs.runIdForHook(ev.raw?.conversation_id as string | undefined),
    send: (ev) => {
      if (extensionReadsComposerDb(hubLocal)) return;
      // 绑定判定优先于转发
      const match = matchHookToPending(pendingRuns, { hook: ev.hook, ts: ev.ts, raw: ev.raw });
      if (isAmbiguousMatch(match)) {
        for (const run of match.runs) {
          core.enqueue({ type: "run.note", runId: run.runId, level: "error", message: "BIND_AMBIGUOUS" });
        }
        dropPendingRuns(pendingRuns, match.runs);
      } else if (match) {
        applyBinding(match, "hook");
      }
      const cid = (ev.raw as any)?.conversation_id as string | undefined;
      const runId = (match && "run" in match ? match.run.runId : undefined)
        ?? runs.runIdForHook(cid);
      if (runId && ev.hook === "beforeSubmitPrompt") {
        const prompt = typeof (ev.raw as { prompt?: unknown } | undefined)?.prompt === "string"
          ? (ev.raw as { prompt: string }).prompt
          : "";
        runs.markFollowupStarted(runId, prompt);
        const gen = typeof (ev.raw as any)?.generation_id === "string" ? (ev.raw as any).generation_id : "";
        if (gen) cancelWatcher.noteBsp(runId, gen);
      }
      const reCancel = cancelWatcher.shouldCancelAgain({ hook: ev.hook, raw: ev.raw }, Date.now());
      if (reCancel) void executor.cancel(reCancel);
      runs.rememberSubagent(ev.hook, ev.raw);
      if (runId) {
        runs.noteOwnerBsp(runId, ev.hook, ev.raw as any, runs.ownerOf(runId)?.conversationId);
      }
      if (ev.hook === "stop" && runId) {
        runs.noteGenerationClosed(runId, (ev.raw as { generation_id?: unknown })?.generation_id);
        runs.forgetAskRequest(runId);
        // 绝不 unfollow：owner-cid stop 之后 background Task 仍往同一 jsonl 写。
        // Tail lifetime is the cid bind, not the first owner stop.
      }
      core.enqueue({
        type: "run.event", runId, conversationId: cid,
        source: "hook", hookEventName: ev.hook, payload: ev.raw, ts: ev.ts * 1000, seq: ev.seq,
      });
    },
  });

  // hooks 安装检查 + drift 上报
  const ensureHooks = () => {
    const hooksJsonPath = join(homedir(), ".cursor", "hooks.json");
    const hooksDir = join(homedir(), ".cursor", "hooks");
    let scriptPath = join(hooksDir, spoolScriptName());
    const bundled = join(context.extensionPath, "hooks", spoolScriptName());
    const bundledSh = join(context.extensionPath, "hooks", "armada-spool.sh");
    let installed = false;
    let drift = false;
    try {
      mkdirSync(hooksDir, { recursive: true });
      if (shouldInstallArmadaHooks(scriptPath)) {
        if (existsSync(bundled)) installBundledSpoolScript(bundled, scriptPath);
        else if (existsSync(bundledSh)) installBundledSpoolScript(bundledSh, scriptPath);
      }
      const existing = existsSync(hooksJsonPath) ? JSON.parse(readFileSync(hooksJsonPath, "utf8")) : null;
      const { merged, changed } = mergeHooks(existing, scriptPath);
      if (changed) {
        if (existsSync(hooksJsonPath)) copyFileSync(hooksJsonPath, `${hooksJsonPath}.bak.${Date.now()}`);
        writeFileSync(hooksJsonPath, JSON.stringify(merged, null, 2));
        if (!shouldInstallArmadaHooks(scriptPath)) log("windows: removed Armada hooks; bind via transcripts");
      } else {
        const expected = mergeHooks(null, scriptPath).merged;
        drift = hooksDriftHash(existing) !== hooksDriftHash(expected);
      }
      installed = shouldInstallArmadaHooks(scriptPath) ? existsSync(scriptPath) : true;
    } catch { installed = false; }
    core.enqueue({ type: "hooks.status", installed, version: "0.1.0", drift });
  };
  ensureHooks();

  const modelReport = (): { models?: ReturnType<typeof readCursorModelCatalog>["models"]; currentModel?: string | null; currentModelParams?: { id: string; value: string }[] } => {
    try {
      const catalog = readCursorModelCatalog();
      return {
        ...(catalog.models.length ? { models: catalog.models } : {}),
        currentModel: catalog.current,
        currentModelParams: catalog.currentParams,
      };
    } catch {
      return {};
    }
  };

  const sendHeartbeat = () => {
    let queueMessageDefaultBehavior: unknown;
    try {
      queueMessageDefaultBehavior = vscode.workspace.getConfiguration("cursor.composer").get("queueMessageDefaultBehavior");
    } catch { /* tests / missing config */ }
    let sent = false;
    const emit = (probe: Parameters<typeof cdpReadyReport>[0] | null) => {
      if (sent) return;
      sent = true;
      core.enqueue({
        type: "heartbeat",
        openWorkspaces: workspaces(),
        activeRunIds: runs.boundRunIds(),
        commandSubmit: true,
        commandFollowup: true,
        ...(probe ? cdpReadyReport(probe) : {}),
        ...(typeof queueMessageDefaultBehavior === "string" ? { queueMessageDefaultBehavior } : {}),
        ...modelReport(),
      });
    };
    // 探活再慢也要先心跳。中台 45 秒没收到心跳会把这台机器看成断线。
    const timer = setTimeout(() => emit(null), 8000);
    void probeCdpReadyForInject({ port: config.cdpPort }).then((probe) => {
      clearTimeout(timer);
      emit(probe);
    });
  };

  const composerWatched = new Set<string>();
  const watchComposerRuns = async (): Promise<void> => {
    if (!extensionReadsComposerDb(hubLocal)) return;
    for (const id of runs.boundRunIds()) tailer.detach(id);
    runs.disposeSizeWatches();
    const targets = hubRunsNeedingTranscriptFollow(machineId!, hubRows, {
      windowId, openWorkspaces: workspaces(),
    });
    for (const t of targets) {
      runs.setWorkspace(t.runId, t.workspaceRoot);
      if (!runs.isBound(t.runId)) {
        runs.markBound(t.runId, t.conversationId, t.prompt);
        log(`adopt ${t.runId} cid=${t.conversationId}`);
      }
      if (composerWatched.has(t.runId)) continue;
      const loaded = await loadCursor(t.runId);
      if (!loaded) continue;
      windowsFeed.watch(t.runId, t.conversationId, loaded.cursor, loaded.priorEvents);
      if (t.liveGenerationId) runs.noteHubGeneration(t.runId, t.liveGenerationId);
      composerWatched.add(t.runId);
    }
  };

  let windowsPoll = false;
  const spoolPoll = setInterval(() => {
    forwarder.poll();
    if (extensionReadsComposerDb(hubLocal)) forwarder.ack(Number.MAX_SAFE_INTEGER);
    tryBindFromTranscripts();
    if (!windowsPoll) {
      windowsPoll = true;
      void (async () => {
        try {
          await ensurePlacement();
          if (!extensionReadsComposerDb(hubLocal)) return;
          await refreshHubRuns();
          await watchComposerRuns();
          await windowsFeed.poll();
        } catch (e) {
          log(`composer poll failed: ${String(e)}`);
        } finally {
          windowsPoll = false;
        }
      })();
    }
    if (!extensionReadsComposerDb(hubLocal)) {
      for (const run of pendingRuns) watchWorkspaceTranscripts(run.workspaceRoot);
    }
  }, 1000);
  const transcriptPoll = setInterval(() => {
    if (extensionReadsComposerDb(hubLocal)) return;
    tryBindFromTranscripts();
    for (const id of runs.boundRuns.keys()) {
      followBoundTranscripts(id);
      maybeCompleteFromDisk(id);
    }
  }, TRANSCRIPT_WATCHDOG_MS);

  let askPolling = false;
  const pollAskQuestions = async (): Promise<void> => {
    if (askPolling) return;
    askPolling = true;
    try {
      if (runs.boundRuns.size === 0) return;
      const roots = workspaces();
      if (roots.length === 0) return;
      const cids = [...new Set([...runs.boundRuns.values()].map((v) => v.conversationId).filter((id) => id))];
      const storedPromise = readStoredAsks(cids);
      const hits: { root: string; inspect: AskCdpInspect }[] = [];
      for (const root of roots) {
        const hit = await askDriver.inspect(root);
        hits.push({ root, inspect: hit });
        if (hit.present) break;
      }
      const stored = await storedPromise;
      const inspectRaw: unknown = coalesceAskInspect(hits.map((h) => h.inspect));
      const inspectRoot = hits.find((h) => h.inspect.present)?.root ?? "";
      let inspect = parseAskInspect(inspectRaw);
      if (inspect.present && inspect.kind === "plan") {
        inspect = enrichPlanAsk(inspect, planDirsFor(homedir(), inspectRoot));
      }
      if (!isAskUnknown(inspect)) runs.noteAskInspect(inspect.present);
      const cdpGoneConfirmed = !isAskUnknown(inspect) && !inspect.present && runs.askMisses >= ASK_MISS_LIMIT;
      const merged = mergeVisibleAndStoredAsks(isAskUnknown(inspect) ? { present: false } : inspect, stored ?? []);
      const acts = askPollMany(
        runs.boundRuns, runs.askLastByRun, merged.presents, merged.submittedCids,
        (runId) => `ask-${runId}-${nextExtSeq()}`, Date.now(), runs.stopSent,
        runs.askPlanTextByRun, runs.cancelledRuns,
        runs.askRecent,
        cdpGoneConfirmed,
        merged.loadingCids,
      );
      for (const act of acts) {
        if (act.type === "askQuestion") {
          runs.rememberAsk(
            act.runId,
            act.payload.request_id,
            askQuestionsKey(act.payload.questions),
            act.payload.kind === "plan" ? (act.payload.questions[0]?.options[0]?.text ?? "") : undefined,
          );
          const owner = runs.ownerOf(act.runId);
          core.enqueue({
            type: "run.event", runId: act.runId, conversationId: owner?.conversationId ?? act.payload.conversation_id,
            source: "cdp", hookEventName: "askQuestion",
            payload: act.payload, ts: Date.now(), seq: nextExtSeq(),
          });
          log(`askQuestion ${act.runId} ${act.payload.request_id} cid=${act.payload.conversation_id}`);
          continue;
        }
        runs.forgetAsk(act.runId);
        const owner = runs.ownerOf(act.runId);
        core.enqueue({
          type: "run.event", runId: act.runId, conversationId: owner?.conversationId,
          source: "cdp", hookEventName: "askQuestionResolved",
          payload: { request_id: act.request_id, via: "cdp", conversation_id: owner?.conversationId }, ts: Date.now(), seq: nextExtSeq(),
        });
        log(`askQuestionResolved ${act.runId} ${act.request_id}`);
      }
    } finally {
      askPolling = false;
    }
  };
  const askPoll = setInterval(() => { void pollAskQuestions(); }, 2000);
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => sendHeartbeat()));

  const adoptFromHub = async (): Promise<void> => {
    try {
      await ensurePlacement();
      const res = await fetch(`http://${config.hubUrl}/api/runs`, {
        headers: { authorization: `Bearer ${config.token}` },
      });
      if (!res.ok) { log(`adopt runs http ${res.status}`); return; }
      const rows = await res.json() as unknown;
      if (!Array.isArray(rows)) return;
      rememberRuns(rows as HubRunRow[]);
      if (extensionReadsComposerDb(hubLocal)) {
        await watchComposerRuns();
        return;
      }
      const targets = hubRunsNeedingTranscriptFollow(machineId!, rows as HubRunRow[], {
        windowId, openWorkspaces: workspaces(),
      });
      for (const t of targets) {
        const alreadyBound = runs.isBound(t.runId);
        runs.setWorkspace(t.runId, t.workspaceRoot);
        if (!alreadyBound) {
          runs.markBound(t.runId, t.conversationId, t.prompt);
          log(`adopt ${t.runId} cid=${t.conversationId}`);
        }
        const dir = transcriptsDirForWorkspace(homedir(), t.workspaceRoot);
        const path = dir ? transcriptJsonlPath(dir, t.conversationId) : null;
        if (!path || !existsSync(path) || !transcriptPathBelongsToCid(path, t.conversationId)) continue;
        runs.setTranscriptPath(t.runId, path);
        let lastRecordIsTurnEnded = false;
        try { lastRecordIsTurnEnded = stopFromTranscriptFileContent(readFileSync(path, "utf8")) != null; } catch { /* keep false */ }
        if (shouldArmFollowupStopOnAdopt({ alreadyBound, lastRecordIsTurnEnded })) {
          followupStopGuard.arm(t.runId);
          log(`adopt arm stop-guard ${t.runId}`);
        } else if (alreadyBound) {
          log(`adopt skip re-arm ${t.runId}`);
        }
        runs.reopen(t.runId);
        runs.noteHubGeneration(t.runId, t.liveGenerationId);
        tailer.attach(t.runId, path, { fromEnd: true });
        ensureSizeWatch(t.runId, path);
        followBoundTranscripts(t.runId);
        maybeCompleteFromDisk(t.runId);
      }
    } catch (e) {
      log(`adopt runs failed: ${String(e)}`);
    }
  };

  const pendingReloadPath = join(homedir(), ".armada", PENDING_RELOAD_NAME);
  const reloadAttemptPath = join(homedir(), ".armada", PENDING_RELOAD_ATTEMPT_NAME);
  const persistReloadAttempt = (setAt: number | null) => {
    mkdirSync(join(homedir(), ".armada"), { recursive: true });
    if (setAt == null) {
      try { unlinkSync(reloadAttemptPath); } catch { /* missing */ }
      return;
    }
    let prev = null as ReturnType<typeof parseReloadAttempt>;
    try { prev = parseReloadAttempt(JSON.parse(readFileSync(reloadAttemptPath, "utf8"))); } catch { /* missing */ }
    writeFileSync(reloadAttemptPath, JSON.stringify(mergeReloadAttempt(prev, setAt, windowId)), { mode: 0o600 });
  };
  const readReloadAttempt = (): ReturnType<typeof parseReloadAttempt> => {
    try {
      return parseReloadAttempt(JSON.parse(readFileSync(reloadAttemptPath, "utf8")));
    } catch {
      return null;
    }
  };
  const persistLocalPending = (pending: ReturnType<typeof parsePendingReload>) => {
    mkdirSync(join(homedir(), ".armada"), { recursive: true });
    if (!pending) {
      try { unlinkSync(pendingReloadPath); } catch { /* missing */ }
      persistReloadAttempt(null);
      return;
    }
    writeFileSync(pendingReloadPath, JSON.stringify(pending), { mode: 0o600 });
  };
  let reloadFire: ReloadFireState = { lastFiredSetAt: null, lastDecision: null, inFlight: false };
  const installedArmadaAgent = (): string | null => {
    try {
      return highestInstalledArmadaAgent(readdirSync(join(homedir(), ".cursor", "extensions")));
    } catch {
      return null;
    }
  };
  const considerCursorReload = (pending: ReturnType<typeof parsePendingReload>) => {
    if (disposed) return;
    const live = windowHasInFlightArmadaRun({
      pendingStartCount: pendingRuns.length,
      boundRunIds: runs.boundRuns.keys(),
      stopSentRunIds: runs.stopSent,
    });
    const composerFiles: Array<{ lastLine: string; mtimeMs: number }> = [];
    for (const root of workspaces()) {
      const dir = transcriptsDirForWorkspace(homedir(), root);
      if (!dir) continue;
      for (const t of collectTranscriptTails(dir)) composerFiles.push(t);
    }
    const now = Date.now();
    const composerBusy = windowHasOpenComposerTurn({ files: composerFiles, now });
    const recentlySettled = windowHasRecentSettle({ files: composerFiles, lastStopAt: runs.lastStopAt, now });
    const diskVsix = installedArmadaAgent();
    const decision = decideWindowReload({
      pending,
      thisWindowHasLiveRun: live,
      thisWindowHasOpenComposerTurn: composerBusy,
      thisWindowRecentlySettled: recentlySettled,
      now,
      runningVsix: EXTENSION_VERSION,
      installedVsix: diskVsix,
      machineId: machineId ?? undefined,
    });
    const attemptFile = readReloadAttempt();
    const attempt = decideReloadFire(reloadFire, {
      decision,
      pendingSetAt: pending?.setAt ?? null,
      attemptedSetAt: attemptFile?.setAt ?? null,
      thisWindowAttempted: reloadAttemptBlocksWindow(attemptFile, pending?.setAt ?? null, windowId),
    });
    reloadFire = attempt.next;
    if (decision === "expired") {
      log("vsix pending-reload expired; this window still has a live Armada run or open composer turn");
      return;
    }
    if (decision === "missing" || decision === "need-pack") {
      log(`vsix pending-reload skipped; ${pending?.vsix} not installed (running ${EXTENSION_VERSION}, disk ${diskVsix ?? "none"})`);
      return;
    }
    if (!attempt.fire) {
      if (decision === "reload") log("vsix pending-reload skipped; this window already attempted this pending");
      return;
    }
    persistReloadAttempt(pending?.setAt ?? null);
    log(`vsix pending-reload: reloading window for ${pending?.vsix}`);
    void Promise.resolve(vscode.commands.executeCommand("workbench.action.reloadWindow")).then(
      () => {
        reloadFire = noteReloadCommandSettled(reloadFire);
      },
      () => {
        reloadFire = noteReloadCommandSettled(reloadFire);
      },
    );
  };
  const applyHubCursorReload = (raw: unknown) => {
    persistLocalPending(parsePendingReload(raw));
    considerCursorReload(parsePendingReload(raw));
  };

  const connect = () => {
    if (disposed) return;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
    const prev = ws;
    ws = null;
    if (prev) {
      prev.removeAllListeners();
      if (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING) {
        try { prev.close(); } catch { /* ignore */ }
      }
    }
    const sock = new WebSocket(`ws://${config.hubUrl}/ws?token=${config.token}`);
    ws = sock;
    sock.on("open", () => {
      if (ws !== sock) return;
      log("ws open, registering");
      core.onOpen();
      let sent = false;
      const send = (probe: Parameters<typeof cdpReadyReport>[0] | null) => {
        if (sent || ws !== sock) return;
        sent = true;
        core.sendRegister({
          type: "register", machineId, windowId,
          name: hostname(), os: `${process.platform}-${process.arch}`,
          cursorVersion: vscode.version, extensionVersion: EXTENSION_VERSION,
          openWorkspaces: workspaces(),
          commandSubmit: true,
          commandFollowup: true,
          ...(probe ? cdpReadyReport(probe) : {}),
          ...modelReport(),
        });
      };
      // 中台 10 秒内收不到 register 就回 4001。/json 约 3 秒，探活不能挡住注册。
      const timer = setTimeout(() => send(null), 8000);
      void probeCdpReadyForInject({ port: config.cdpPort }).then((probe) => {
        clearTimeout(timer);
        send(probe);
      });
    });
    sock.on("message", (data) => {
      if (ws !== sock) return;
      core.noteInbound();
      let msg: any;
      try { msg = JSON.parse(String(data)); } catch { return; }
      log(`<= ${msg.type} ${msg.runId ?? ""}`);
      switch (msg.type) {
        case "registered":
          core.onRegistered();
          void adoptFromHub();
          void ensurePlacement().then(() => {
            if (extensionReadsComposerDb(hubLocal)) forwarder.ack(Number.MAX_SAFE_INTEGER);
            else forwarder.resendUnacked();
          });
          if (heartbeat) clearInterval(heartbeat);
          sendHeartbeat();
          heartbeat = setInterval(() => {
            if (core.shouldReconnect()) {
              log("ws stale, reconnecting");
              core.onClose();
              connect();
              return;
            }
            sendHeartbeat();
          }, WS_HEARTBEAT_MS);
          break;
        case "run.start":
          // pendingRuns is populated inside Executor after auth + newAgentChat (not here).
          runs.noteHubGeneration(msg.runId, msg.generation_id);
          void executor.startRun(msg).catch((e) => log(`startRun error: ${String(e)}`));
          break;
        case "run.openWindow":
          void executor.openWorkspaceWindow(String(msg.workspaceRoot ?? "")).catch((e) => {
            log(`openWindow error: ${String(e)}`);
          });
          break;
        case "run.cancel": {
          const b = runs.ownerOf(msg.runId);
          const liveGen = runs.liveGenerationOf(msg.runId);
          runs.clearGeneration(msg.runId);
          runs.markCancelled(msg.runId);
          const prevAsk = runs.lastAskRequestId(msg.runId);
          if (prevAsk) {
            runs.forgetAsk(msg.runId);
            core.enqueue({
              type: "run.event", runId: msg.runId, conversationId: b?.conversationId,
              source: "cdp", hookEventName: "askQuestionResolved",
              payload: { request_id: prevAsk, via: "cancel", conversation_id: b?.conversationId },
              ts: Date.now(), seq: nextExtSeq(),
            });
          }
          const cid = msg.conversationId ?? b?.conversationId;
          if (cid) {
            cancelWatcher.record(msg.runId, cid, liveGen, Date.now());
            void executor.cancel(cid).catch((e) => log(`cancel error: ${String(e)}`));
          }
          break;
        }
        case "run.followup":
          runs.noteHubGeneration(msg.runId, msg.generation_id);
          void executor.followup(msg);
          break;
        case "run.generation":
          runs.noteHubGeneration(msg.runId, msg.generation_id);
          break;
        case "run.answerAsk":
          void executor.answerAsk(msg).catch((e) => log(`answerAsk error: ${String(e)}`));
          break;
        case "ext.cursorReload":
          applyHubCursorReload(msg.pending);
          break;
        case "workspace.readFile": {
          const result = readWorkspaceFile({
            workspaceRoot: String(msg.workspaceRoot ?? ""),
            path: String(msg.path ?? ""),
            openWorkspaces: workspaces(),
          });
          core.enqueue({ type: "workspace.file", requestId: msg.requestId, ...result });
          break;
        }
        case "event.ack":
          forwarder.ack(msg.lastSeq);
          break;
      }
    });
    sock.on("close", (code, reason) => {
      if (ws !== sock) return;
      log(`ws closed code=${code} ${reason}`);
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (!disposed) reconnectTimer = setTimeout(connect, core.onClose());
    });
    sock.on("error", (e) => {
      if (ws !== sock) return;
      log(`ws error: ${String(e)}`);
      sock.close();
    });
  };
  connect();

  const reloadPoll = setInterval(() => {
    if (disposed) return;
    if (!existsSync(pendingReloadPath)) return;
    try {
      considerCursorReload(parsePendingReload(JSON.parse(readFileSync(pendingReloadPath, "utf8"))));
    } catch {
      return;
    }
  }, 10_000);

  client = {
    dispose() {
      disposed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(reloadPoll);
      clearInterval(spoolPoll);
      clearInterval(transcriptPoll);
      clearInterval(askPoll);
      closeAskReader();
      retireWinKeys();
      dirWatch.dispose();
      runs.disposeSizeWatches();
      ws?.close();
    },
  };
}

export function deactivate(): void {
  client?.dispose();
  client = null;
}
