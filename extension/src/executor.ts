import { spawn } from "child_process";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import type { PendingRun } from "./binding";
import { acquireCdpLock, CDP_LOCK_WAIT_MS } from "./cdpLock";
import { workspaceFolderName } from "./cdpPage";
import { workspacePathIn } from "./workspacePath";
import { pinComposerModel } from "./commandFollowup";
import { composerModelConfig, type CommandAttachment } from "./commandSubmit";
import { modelParamsForSend, readCursorModelCatalog } from "./cursorModels";
import { materializeInboxFile, uniqueInboxFilename } from "./workspaceInbox";

const CANCEL_RECORD_WINDOW_MS = 20_000;

export class CancelWatcher {
  private records = new Map<string, { cid: string; liveGen?: string; at: number; count: number }>();
  /** Our Enter has no UUID yet: the next owner BSP for this run is the injection. */
  private expectNext = new Set<string>();
  /** Hub-issued gen, or the UUID filled from that next BSP. */
  private expectedGen = new Map<string, string>();

  /** Called by Executor right after our own submit lands (CDP enter or clipboard paste). */
  noteInjection(runId: string, expectedGenerationId?: string): void {
    if (typeof expectedGenerationId === "string" && expectedGenerationId) {
      this.expectedGen.set(runId, expectedGenerationId);
      this.expectNext.delete(runId);
      return;
    }
    this.expectNext.add(runId);
  }

  /** Owner BSP landed for this run. Fills the expected-next slot even if cancel has not been recorded yet. */
  noteBsp(runId: string, generationId: string): void {
    if (!generationId || this.expectedGen.has(runId) || !this.expectNext.has(runId)) return;
    this.expectedGen.set(runId, generationId);
    this.expectNext.delete(runId);
  }

  record(runId: string, conversationId: string, liveGenerationId: string | undefined, nowMs: number): void {
    this.records.set(runId, {
      cid: conversationId,
      liveGen: liveGenerationId || undefined,
      at: nowMs,
      count: 0,
    });
  }

  shouldCancelAgain(ev: { hook: string; raw: any }, nowMs: number): string | null {
    if (ev.hook !== "beforeSubmitPrompt") return null;
    const cid = ev.raw?.conversation_id;
    const gen = typeof ev.raw?.generation_id === "string" ? ev.raw.generation_id : "";
    for (const [runId, r] of this.records) {
      if (cid !== r.cid) continue;
      if (nowMs - r.at > CANCEL_RECORD_WINDOW_MS) {
        this.records.delete(runId);
        this.expectNext.delete(runId);
        this.expectedGen.delete(runId);
        continue;
      }
      const known = this.expectedGen.get(runId);
      const waiting = this.expectNext.has(runId);
      const matchLive = !!(r.liveGen && gen === r.liveGen);
      const matchExpected = !!(gen && ((known && gen === known) || (waiting && !matchLive)));
      if (!matchExpected && !matchLive) continue;
      if (waiting && gen && !matchLive) {
        this.expectedGen.set(runId, gen);
        this.expectNext.delete(runId);
      }
      if (r.count >= 2) return null;
      r.count += 1;
      return r.cid;
    }
    return null;
  }
}

export interface ExecutorDeps {
  send: (msg: object) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Called after inject succeeds — binding window starts here. */
  addPending?: (run: PendingRun) => void;
  /** Drop a pending entry on INJECT_FAILED after it was already added. */
  removePending?: (runId: string) => void;
  /** Our own submit landed. Next owner BSP (or this hub gen) is the injection identity. */
  onInjected?: (runId: string) => void;
  /**
   * 注入前探 9222。口不通时，新派发走 commandSubmit，续聊走 commandFollowup。
   * 这两条都不把剪贴板当成已经提交。
   */
  probeCdp?: () => Promise<{ ok: boolean; reason?: string }>;
  /**
   * 调试口不通时的新派发。composer.createNew 带上文字、文件和图片后 autoSubmit。
   * 必须在命令发出后就返回。等到对话结束才回执，中台会在 30 秒标 DISPATCH_TIMEOUT。
   * Cursor 3.32 生产包拒绝 --remote-debugging-port。续聊走 commandFollowup。
   */
  commandSubmit?: (
    prompt: string,
    opts?: { shouldAbort?: () => boolean; attachments?: CommandAttachment[]; model?: string; modelParams?: { id: string; value: string }[] },
  ) => Promise<{ ok: boolean; reason?: string }>;
  /**
   * 调试口不通时的续聊。同一条 conversationId，不新开对话。
   */
  commandFollowup?: (
    conversationId: string,
    prompt: string,
    opts?: { shouldAbort?: () => boolean; attachments?: CommandAttachment[]; model?: string; modelParams?: { id: string; value: string }[]; workspaceRoot?: string },
  ) => Promise<{ ok: boolean; reason?: string }>;
  /**
   * 全自动提交(CDP DOM 注入)。true / `{ ok:true }` 表示已写入并回车。
   * `NON_EMPTY_INPUT*`：框里是别人的草稿/引用芯片，禁止剪贴板往里贴。
   * `CDP_UNREACHABLE` / `CDP_CONNECT_FAIL*`：口不通，禁止剪贴板假 ack。
   * `WINDOW_TARGET_*` / `NO_WS_URL`：口通但选不中工作区页，同样禁止剪贴板假 ack。
   * `reclaim`：Armada 自己留下的原文(取消回灌 / 上次写入未提交)，允许整框替换。
   */
  autoSubmit?: (
    workspaceRoot: string,
    prompt: string,
    opts?: { reclaim?: string[]; shouldAbort?: () => boolean; onProgress?: () => void },
  ) => Promise<boolean | { ok: boolean; reason?: string }>;
  imagePaste?: boolean;
  fetchBlob?: (id: string) => Promise<{ bytes: Buffer; mime: string }>;
  autoSubmitImages?: (
    workspaceRoot: string,
    prompt: string,
    steps: { bytes: Buffer; mime: string }[],
    autoSubmit: boolean,
    shouldAbort?: () => boolean,
    onProgress?: () => void,
  ) => Promise<boolean | { ok: boolean; reason?: string }>;
  autoSubmitFileMentions?: (
    workspaceRoot: string,
    needles: string[],
  ) => Promise<boolean | { ok: boolean; reason?: string }>;
  finishComposer?: (
    workspaceRoot: string,
    prompt: string,
    autoSubmit: boolean,
    shouldAbort?: () => boolean,
    onProgress?: () => void,
  ) => Promise<boolean | { ok: boolean; reason?: string }>;
  materializeFile?: (workspaceRoot: string, runId: string, name: string, bytes: Buffer) => { needle: string };
  autoEnter?: boolean;
  /**
   * Called when conversation_id is already known (followup) so we do not wait for hooks.
   */
  bindKnown?: (args: { runId: string; conversationId: string; prompt: string; workspaceRoot: string }) => void;
  /**
   * 注入按键/CDP 成功后，等 Cursor 真正开轮再 ack。
   * 未提供时保持原行为（测试默认立刻 ack）。
   */
  waitForFollowupStart?: (
    runId: string,
    opts?: { shouldAbort?: () => boolean; conversationId?: string; workspaceRoot?: string; prompt?: string; expectedMode?: string | null },
  ) => Promise<{ ok: boolean; reason?: string }>;
  /** 续聊开始前清掉上一轮的 started 标记，避免把旧 beforeSubmitPrompt 当成这一轮已发出。 */
  resetFollowupStart?: (runId: string) => void;
  /** Override path of the machine-wide CDP inject lock (tests / non-default home). */
  cdpLockPath?: string;
  /** Override ~/.armada for the sidecar .code-workspace used to force a new OS window. */
  armadaHome?: string;
  cursorBin?: () => string | null;
  spawnDetached?: (command: string, args: string[]) => void;
  /** 操作员已取消、对话尚未出现时，贴图回车前停掉这次注入。 */
  isCancelled?: (runId: string) => boolean;
  /** 这次调用开始时标记已在，说明是上一轮取消。拿到锁之后清掉，同一张卡才能再注入。 */
  releaseCancel?: (runId: string) => void;
  answerAskCdp?: (args: {
    workspaceRoot: string;
    action: "continue" | "skip" | "freeform";
    letter?: string;
    kind?: "plan";
    text?: string;
    picks?: { index: number; letter: string; text?: string }[];
  }) => Promise<{ ok: boolean; reason?: string }>;
  /**
   * 调试口不通时用系统按键答问询卡片。Created Plan 的 Build 不走这里。
   */
  commandAnswerAsk?: (args: {
    conversationId: string;
    action: "continue" | "skip" | "freeform";
    picks?: { index: number; letter: string; text?: string }[];
    text?: string;
    freeformLetter?: string;
    shouldAbort?: () => boolean;
    kind?: "plan";
  }) => Promise<{ ok: boolean; reason?: string }>;
}

/** Lazy-load vscode so CancelWatcher stays bun-testable without the vscode runtime. */
function vs(): typeof import("vscode") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("vscode");
}

function envWithoutVscodeIpc(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  delete out.VSCODE_IPC_HOOK;
  delete out.VSCODE_IPC_HOOK_CLI;
  return out;
}

function defaultCursorBin(): string | null {
  try {
    const appRoot = vs().env?.appRoot;
    const name = process.platform === "win32" ? "cursor.cmd" : "cursor";
    if (typeof appRoot === "string" && appRoot) {
      const p = join(appRoot, "bin", name);
      if (existsSync(p)) return p;
    }
  } catch {
    // tests / no vscode
  }
  return null;
}

export function writeOpenWorkspaceFile(root: string, armadaHome: string): string {
  const folder = workspaceFolderName(root);
  const dir = join(armadaHome, "open-windows");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${folder}.code-workspace`);
  writeFileSync(file, JSON.stringify({ folders: [{ path: root }] }, null, 2));
  return file;
}

function spawnCursorDetached(command: string, args: string[]): void {
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    env: envWithoutVscodeIpc(),
  });
  child.unref();
}

function autoSubmitOutcome(r: boolean | { ok: boolean; reason?: string }): { ok: boolean; reason?: string } {
  if (typeof r === "boolean") return { ok: r };
  return { ok: !!r.ok, reason: r.reason };
}

function keepInjectReason(reason: string | undefined, fallback: string): string {
  if (reason === "CANCELLED" || isCdpHardFail(reason)) return reason ?? fallback;
  return fallback;
}

function isDirtyComposer(reason?: string): boolean {
  return typeof reason === "string" && reason.startsWith("NON_EMPTY_INPUT");
}

function isCdpDown(reason?: string): boolean {
  return reason === "CDP_UNREACHABLE" || (typeof reason === "string" && reason.startsWith("CDP_CONNECT_FAIL"));
}

function isPasteDetail(reason?: string): boolean {
  return reason === "CLIPBOARD_TIMEOUT"
    || (typeof reason === "string" && (
      reason.startsWith("CHIP_COUNT")
      || reason.startsWith("VERIFY_FAIL")
      || reason.startsWith("MENTION_CLICK")
      || reason.startsWith("FILE_MENTION_COUNT")
    ));
}

/** 自动提交时这些失败不能降级成剪贴板 accepted。 */
function isCdpHardFail(reason?: string): boolean {
  return isCdpDown(reason)
    || reason === "WINDOW_TARGET_NOT_FOUND"
    || reason === "WINDOW_TARGET_AMBIGUOUS"
    || reason === "NO_WS_URL"
    || isPasteDetail(reason);
}

export class Executor {
  private sleep: (ms: number) => Promise<void>;
  /** 上次成功提交的原文。取消后 Cursor 可能回灌到框里，仅 followup 可认领。 */
  private lastSubmittedPrompt: string | null = null;
  /** 上次 insertText 后校验/回车失败，框里可能仍是这句。start 与 followup 都可认领。 */
  private lastFailedWrite: string | null = null;
  constructor(private deps: ExecutorDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private reclaimFor(kind: "start" | "followup"): string[] {
    const out: string[] = [];
    if (this.lastFailedWrite) out.push(this.lastFailedWrite);
    if (kind === "followup" && this.lastSubmittedPrompt) out.push(this.lastSubmittedPrompt);
    return out;
  }

  private noteInjectResult(prompt: string, submitted: boolean, reason?: string): void {
    if (submitted) {
      this.lastSubmittedPrompt = prompt;
      this.lastFailedWrite = null;
      return;
    }
    if (reason && (reason.startsWith("VERIFY_FAIL") || reason.startsWith("ENTER_FAIL"))) {
      this.lastFailedWrite = prompt;
    }
  }

  private acquireInjectLock() {
    return acquireCdpLock({
      lockPath: this.deps.cdpLockPath ?? join(homedir(), ".cursor", "armada", "cdp.lock"),
      timeoutMs: CDP_LOCK_WAIT_MS,
      sleep: this.sleep,
      now: this.deps.now,
    });
  }

  /** 本窗已经打开该文件夹时什么都不做。同仓再派由 hub 在原窗 createNew，不要再复制出 Untitled。 */
  async openWorkspaceWindow(workspaceRoot: string): Promise<void> {
    const root = String(workspaceRoot ?? "").trim();
    if (!root) return;
    const vscode = vs();
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    if (workspacePathIn(root, folders)) return;
    const bin = this.deps.cursorBin?.() ?? defaultCursorBin();
    const file = writeOpenWorkspaceFile(root, this.deps.armadaHome ?? join(homedir(), ".armada"));
    if (bin) {
      (this.deps.spawnDetached ?? spawnCursorDetached)(bin, ["--new-window", file]);
      return;
    }
    await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(root), { forceNewWindow: true });
  }

  async startRun(msg: {
    runId: string; workspaceRoot: string; prompt: string; dispatchedAt?: number;
    model?: string;
    modelParams?: { id: string; value: string }[];
    attachments?: { id?: string; sha256?: string; mime?: string; size?: number; name?: string }[];
  }): Promise<void> {
    const vscode = vs();
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
    // 过期派发守卫:无图 30s、有图 120s，与 hub 的静默上限一致。
    // 允许框搁过这个时长才点，注入会污染绑定。大图解码发生在通过这道检查之后，靠 run.progress 续命。
    const staleMs = attachments.some(isImageAtt) ? 120_000 : 30_000;
    if (typeof msg.dispatchedAt === "number" && Date.now() - msg.dispatchedAt > staleMs) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "STALE_DISPATCH" });
      return;
    }
    if (attachments.some(isImageAtt) && this.deps.imagePaste === false) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "IMAGE_PASTE_DISABLED" });
      return;
    }
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    if (!workspacePathIn(msg.workspaceRoot, folders)) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "WRONG_WINDOW" });
      return;
    }
    const priorCancel = this.injectCancelled(msg.runId);
    const lock = await this.acquireInjectLock();
    if (!lock.ok) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "CDP_LOCK_TIMEOUT" });
      return;
    }
    let pendingAdded = false;
    try {
      const stop = this.openAttempt(msg.runId, priorCancel);
      if (stop()) {
        this.rejectCancelled(msg.runId);
        return;
      }
      const down = await this.cdpDownReason();
      if (down && this.deps.commandSubmit) {
        if (stop()) {
          this.rejectCancelled(msg.runId);
          return;
        }
        const prepared = await this.prepareCommandAttachments(msg.runId, msg.workspaceRoot, attachments, stop);
        if (!prepared.ok) {
          this.deps.send({
            type: "run.ack", runId: msg.runId, status: "rejected", reason: prepared.reason,
          });
          return;
        }
        const anchorAt = Date.now();
        const submitted = await this.deps.commandSubmit(msg.prompt, {
          shouldAbort: stop,
          attachments: prepared.attachments,
          ...(msg.model ? { model: msg.model, modelParams: modelParamsForSend(msg.model, msg.modelParams, readCursorModelCatalog().models) } : {}),
        });
        if (stop()) {
          this.rejectCancelled(msg.runId);
          return;
        }
        if (!submitted.ok) {
          this.deps.send({
            type: "run.ack", runId: msg.runId, status: "rejected", reason: submitted.reason ?? "INJECT_FAILED",
          });
          return;
        }
        this.deps.addPending?.({
          runId: msg.runId,
          workspaceRoot: msg.workspaceRoot,
          prompt: msg.prompt,
          dispatchedAt: Date.now(),
          anchorAt,
          attachmentIds: attachments.map((a) => a.sha256 || a.id).filter((x): x is string => !!x),
        });
        pendingAdded = true;
        this.deps.onInjected?.(msg.runId);
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "accepted" });
        return;
      }
      if (down) {
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: down });
        return;
      }
      if (stop()) {
        this.rejectCancelled(msg.runId);
        return;
      }
      // createNew = 空对话。newAgentChat 会把活动编辑器做成引用芯片（真机
      // NON_EMPTY_INPUT:windows-packaging-self-hosted-）；其前再 focus 编辑器组会把用户挪开的焦点抢回去。
      const anchorAt = Date.now();
      if (msg.model) {
        await vscode.commands.executeCommand("composer.createNew", {
          partialState: {
            modelConfig: composerModelConfig(msg.model, modelParamsForSend(msg.model, msg.modelParams, readCursorModelCatalog().models)),
          },
        });
      } else {
        await vscode.commands.executeCommand("composer.createNew");
      }
      this.noteProgress(msg.runId, "inject");
      if (stop()) {
        this.rejectCancelled(msg.runId);
        return;
      }
      if (attachments.length) {
        const inj = await this.injectAttachments(msg.runId, msg.workspaceRoot, msg.prompt, attachments, stop);
        if (!inj.ok) {
          this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: inj.reason ?? "IMAGE_PASTE_FAILED" });
          return;
        }
      } else {
        const inj = await this.injectPrompt(msg.runId, msg.workspaceRoot, msg.prompt, 1500, this.reclaimFor("start"), stop);
        this.noteInjectResult(msg.prompt, inj.submitted, inj.reason);
        if (!inj.submitted) {
          this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: inj.reason ?? "INJECT_FAILED" });
          return;
        }
      }
      // Binding window starts after inject so multi-image paste cannot expire the jsonl scan.
      this.deps.addPending?.({
        runId: msg.runId,
        workspaceRoot: msg.workspaceRoot,
        prompt: msg.prompt,
        dispatchedAt: Date.now(),
        anchorAt,
        attachmentIds: attachments.map((a) => a.sha256 || a.id).filter((x): x is string => !!x),
      });
      pendingAdded = true;
      this.deps.onInjected?.(msg.runId);
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "accepted" });
    } catch (e) {
      if (pendingAdded) this.deps.removePending?.(msg.runId);
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: `INJECT_FAILED:${String(e)}` });
    } finally {
      lock.release();
    }
  }

  private noteProgress(runId: string, phase: string): void {
    this.deps.send({ type: "run.progress", runId, phase });
  }

  /** 下载或贴图可能超过 30s。每 5 秒续一次，调用方必须在结束时停掉。 */
  private pulse(runId: string, phase: string): () => void {
    this.noteProgress(runId, phase);
    const timer = setInterval(() => this.noteProgress(runId, phase), 5_000);
    return () => clearInterval(timer);
  }

  private injectCancelled(runId: string): boolean {
    return this.deps.isCancelled?.(runId) === true;
  }

  /**
   * `prior` 为真：标记是这次调用之前留下的，拿到锁后清掉。
   * 调用开始之后才出现的取消留在闭包里，后面的 release 抹不掉这一次。
   */
  private openAttempt(runId: string, prior: boolean): () => boolean {
    if (prior) this.deps.releaseCancel?.(runId);
    let latched = false;
    return () => {
      if (this.injectCancelled(runId)) latched = true;
      return latched;
    };
  }

  private rejectCancelled(runId: string): void {
    this.deps.send({ type: "run.ack", runId, status: "rejected", reason: "CANCELLED" });
  }

  private async prepareCommandAttachments(
    runId: string,
    workspaceRoot: string,
    attachments: { id?: string; sha256?: string; mime?: string; name?: string }[],
    stop: () => boolean,
  ): Promise<{ ok: true; attachments: CommandAttachment[] } | { ok: false; reason: string }> {
    if (attachments.length === 0) return { ok: true, attachments: [] };
    if (!this.deps.fetchBlob) {
      return { ok: false, reason: attachments.some(isImageAtt) ? "IMAGE_PASTE_FAILED" : "FILE_MENTION_FAILED" };
    }
    const stopBlobs = this.pulse(runId, "blobs");
    try {
      const out: CommandAttachment[] = [];
      for (const a of attachments) {
        if (stop()) return { ok: false, reason: "CANCELLED" };
        const id = a.sha256 || a.id;
        if (!id) return { ok: false, reason: isImageAtt(a) ? "IMAGE_PASTE_FAILED" : "FILE_MENTION_FAILED" };
        const blob = await this.deps.fetchBlob(id);
        const image = isImageAtt(a) || isImageAtt(blob);
        const fallback = image
          ? (blob.mime === "image/jpeg" || a.mime === "image/jpeg" ? "image.jpg" : "image.png")
          : "file";
        const name = uniqueInboxFilename(id, runId, a.name || fallback);
        const written = materializeInboxFile(workspaceRoot, runId, name, blob.bytes);
        out.push({
          kind: image ? "image" : "file",
          absPath: written.absPath,
          relPath: written.relPath,
        });
      }
      return { ok: true, attachments: out };
    } catch {
      return { ok: false, reason: attachments.some(isImageAtt) ? "IMAGE_PASTE_FAILED" : "FILE_MENTION_FAILED" };
    } finally {
      stopBlobs();
    }
  }

  private async cdpDownReason(): Promise<string | null> {
    if (!this.deps.probeCdp) return null;
    const r = await this.deps.probeCdp();
    if (r.ok) return null;
    return r.reason ?? "CDP_UNREACHABLE";
  }

  private async injectAttachments(
    runId: string,
    workspaceRoot: string,
    prompt: string,
    attachments: { id?: string; sha256?: string; mime?: string; name?: string }[],
    stop: () => boolean,
  ): Promise<{ ok: boolean; reason?: string }> {
    const images = attachments.filter(isImageAtt);
    const files = attachments.filter((a) => !isImageAtt(a));
    try {
      if (stop()) return { ok: false, reason: "CANCELLED" };
      if (images.length) {
        if (!this.deps.fetchBlob || !this.deps.autoSubmitImages) {
          return { ok: false, reason: "IMAGE_PASTE_FAILED" };
        }
        const stopBlobs = this.pulse(runId, "blobs");
        let steps: { bytes: Buffer; mime: string }[];
        try {
          steps = await Promise.all(images.map(async (a) => {
            const id = a.sha256 || a.id;
            if (!id) throw new Error("ATTACHMENT_ID");
            const blob = await this.deps.fetchBlob!(id);
            return { bytes: blob.bytes, mime: blob.mime || a.mime || "image/png" };
          }));
        } finally {
          stopBlobs();
        }
        if (stop()) return { ok: false, reason: "CANCELLED" };
        const skipFinish = files.length > 0;
        this.noteProgress(runId, "paste");
        const img = autoSubmitOutcome(await this.deps.autoSubmitImages(
          workspaceRoot,
          skipFinish ? "" : prompt,
          steps,
          skipFinish ? false : this.deps.autoEnter !== false,
          stop,
          () => this.noteProgress(runId, "paste"),
        ));
        if (!img.ok) {
          return { ok: false, reason: keepInjectReason(img.reason, "IMAGE_PASTE_FAILED") };
        }
      }
      if (files.length) {
        if (!this.deps.fetchBlob || !this.deps.autoSubmitFileMentions) {
          return { ok: false, reason: "FILE_MENTION_FAILED" };
        }
        this.noteProgress(runId, "blobs");
        const fetched = await Promise.all(files.map(async (a) => {
          const id = a.sha256 || a.id;
          if (!id) throw new Error("ATTACHMENT_ID");
          const blob = await this.deps.fetchBlob!(id);
          return { id, blob, name: a.name };
        }));
        const needles: string[] = [];
        const write = this.deps.materializeFile
          ?? ((ws: string, rid: string, filename: string, bytes: Buffer) => {
            materializeInboxFile(ws, rid, filename, bytes);
            return { needle: filename };
          });
        for (const item of fetched) {
          const name = uniqueInboxFilename(item.id, runId, item.name || "file");
          needles.push(write(workspaceRoot, runId, name, item.blob.bytes).needle);
        }
        if (stop()) return { ok: false, reason: "CANCELLED" };
        this.noteProgress(runId, "paste");
        const file = autoSubmitOutcome(await this.deps.autoSubmitFileMentions(workspaceRoot, needles));
        if (!file.ok) {
          return { ok: false, reason: keepInjectReason(file.reason, "FILE_MENTION_FAILED") };
        }
        if (stop()) return { ok: false, reason: "CANCELLED" };
        if (!this.deps.finishComposer) return { ok: false, reason: "FILE_MENTION_FAILED" };
        const fin = autoSubmitOutcome(await this.deps.finishComposer(
          workspaceRoot, prompt, this.deps.autoEnter !== false, stop,
          () => this.noteProgress(runId, "text"),
        ));
        if (!fin.ok) {
          return { ok: false, reason: keepInjectReason(fin.reason, "FILE_MENTION_FAILED") };
        }
      }
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "CLIPBOARD_TIMEOUT" || msg.endsWith("CLIPBOARD_TIMEOUT")) {
        return { ok: false, reason: "CLIPBOARD_TIMEOUT" };
      }
      return { ok: false, reason: files.length ? "FILE_MENTION_FAILED" : "IMAGE_PASTE_FAILED" };
    }
  }

  private async injectPrompt(
    runId: string,
    workspaceRoot: string,
    prompt: string,
    pasteWaitMs: number,
    reclaim: string[] = [],
    shouldAbort?: () => boolean,
  ): Promise<{ submitted: boolean; reason?: string }> {
    const vscode = vs();
    if (shouldAbort?.()) return { submitted: false, reason: "CANCELLED" };
    if (this.deps.autoSubmit) {
      try {
        const first = autoSubmitOutcome(await this.deps.autoSubmit(workspaceRoot, prompt, {
          reclaim,
          shouldAbort,
          onProgress: () => this.noteProgress(runId, "text"),
        }));
        if (first.ok) return { submitted: true };
        if (first.reason === "CANCELLED") return { submitted: false, reason: "CANCELLED" };
        if (isDirtyComposer(first.reason)) return { submitted: false, reason: "NON_EMPTY_INPUT" };
        if (isCdpHardFail(first.reason)) return { submitted: false, reason: first.reason ?? "CDP_UNREACHABLE" };
        return { submitted: false, reason: first.reason ?? "INJECT_FAILED" };
      } catch {
        return { submitted: false, reason: "INJECT_FAILED" };
      }
    }
    if (shouldAbort?.()) return { submitted: false, reason: "CANCELLED" };
    await this.sleep(pasteWaitMs);
    if (shouldAbort?.()) return { submitted: false, reason: "CANCELLED" };
    await vscode.env.clipboard.writeText(prompt);
    await vscode.commands.executeCommand("editor.action.clipboardPasteAction");
    return { submitted: true };
  }

  async cancel(conversationId: string): Promise<void> {
    try {
      await vs().commands.executeCommand("composer.cancelChat", conversationId);
    } catch (e) {
      console.error(`[armada] cancelChat failed cid=${conversationId}`, e);
    }
  }

  private async confirmFollowupStart(
    runId: string,
    shouldAbort: (() => boolean) | undefined,
    msg: { conversationId: string; workspaceRoot: string; prompt: string; expected_mode?: string | null },
  ): Promise<{ ok: boolean; reason?: string }> {
    if (!this.deps.waitForFollowupStart) return { ok: true };
    return this.deps.waitForFollowupStart(runId, {
      shouldAbort,
      conversationId: msg.conversationId,
      workspaceRoot: msg.workspaceRoot,
      prompt: msg.prompt,
      expectedMode: msg.expected_mode,
    });
  }

  private async acceptFollowupAfterStart(
    msg: {
      runId: string;
      conversationId: string;
      workspaceRoot: string;
      prompt: string;
      attachments?: { id?: string; sha256?: string; mime?: string }[];
      live?: boolean;
    },
    stop: () => boolean,
  ): Promise<void> {
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
    if (!msg.live) {
      this.deps.addPending?.({
        runId: msg.runId,
        workspaceRoot: msg.workspaceRoot,
        prompt: msg.prompt,
        dispatchedAt: Date.now(),
        attachmentIds: attachments.map((a) => a.sha256 || a.id).filter((x): x is string => !!x),
      });
    }
    const started = await this.confirmFollowupStart(msg.runId, stop, msg);
    if (!started.ok) {
      this.deps.removePending?.(msg.runId);
      this.deps.send({
        type: "run.ack", runId: msg.runId, status: "rejected",
        reason: started.reason ?? "FOLLOWUP_NOT_STARTED",
      });
      return;
    }
    this.deps.onInjected?.(msg.runId);
    if (!msg.live) {
      this.deps.bindKnown?.({
        runId: msg.runId,
        conversationId: msg.conversationId,
        prompt: msg.prompt,
        workspaceRoot: msg.workspaceRoot,
      });
    }
    this.deps.send({ type: "run.ack", runId: msg.runId, status: "accepted" });
  }

  async followup(msg: {
    runId: string;
    conversationId: string;
    prompt: string;
    workspaceRoot: string;
    attachments?: { id?: string; sha256?: string; mime?: string }[];
    live?: boolean;
    expected_mode?: string | null;
    model?: string;
    modelParams?: { id: string; value: string }[];
  }): Promise<void> {
    const vscode = vs();
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
    if (attachments.some(isImageAtt) && this.deps.imagePaste === false) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "IMAGE_PASTE_DISABLED" });
      return;
    }
    const priorCancel = this.injectCancelled(msg.runId);
    const lock = await this.acquireInjectLock();
    if (!lock.ok) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "CDP_LOCK_TIMEOUT" });
      return;
    }
    try {
      const down = await this.cdpDownReason();
      const stop = this.openAttempt(msg.runId, priorCancel);
      this.deps.resetFollowupStart?.(msg.runId);
      if (down && this.deps.commandFollowup) {
        if (stop()) {
          this.rejectCancelled(msg.runId);
          return;
        }
        const prepared = await this.prepareCommandAttachments(msg.runId, msg.workspaceRoot, attachments, stop);
        if (!prepared.ok) {
          this.deps.send({
            type: "run.ack", runId: msg.runId, status: "rejected", reason: prepared.reason,
          });
          return;
        }
        const submitted = await this.deps.commandFollowup(msg.conversationId, msg.prompt, {
          shouldAbort: stop,
          attachments: prepared.attachments,
          workspaceRoot: msg.workspaceRoot,
          ...(msg.model ? { model: msg.model, modelParams: modelParamsForSend(msg.model, msg.modelParams, readCursorModelCatalog().models) } : {}),
        });
        if (!submitted.ok) {
          this.deps.send({
            type: "run.ack", runId: msg.runId, status: "rejected", reason: submitted.reason ?? "FOLLOWUP_FAILED",
          });
          return;
        }
        await this.acceptFollowupAfterStart(msg, stop);
        return;
      }
      if (down) {
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: down });
        return;
      }
      if (stop()) {
        this.rejectCancelled(msg.runId);
        return;
      }
      this.noteProgress(msg.runId, "inject");
      await vscode.commands.executeCommand("composer.openComposer", msg.conversationId);
      if (msg.model) {
        try {
          const catalog = readCursorModelCatalog();
          await pinComposerModel(
            (command, ...args) => Promise.resolve(vscode.commands.executeCommand(command, ...args)),
            msg.model,
            catalog.current,
            modelParamsForSend(msg.model, msg.modelParams, catalog.models),
          );
        } catch (err) {
          this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: `MODEL_SWITCH_FAILED:${String(err)}` });
          return;
        }
      }
      if (attachments.length) {
        const inj = await this.injectAttachments(msg.runId, msg.workspaceRoot, msg.prompt, attachments, stop);
        if (!inj.ok) {
          this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: inj.reason ?? "IMAGE_PASTE_FAILED" });
          return;
        }
      } else {
        const inj = await this.injectPrompt(
          msg.runId, msg.workspaceRoot, msg.prompt, 800, this.reclaimFor("followup"), stop,
        );
        this.noteInjectResult(msg.prompt, inj.submitted, inj.reason);
        if (!inj.submitted) {
          this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: inj.reason ?? "INJECT_FAILED" });
          return;
        }
      }
      await this.acceptFollowupAfterStart(msg, stop);
    } catch (e) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: `FOLLOWUP_FAILED:${String(e)}` });
    } finally {
      lock.release();
    }
  }

  async answerAsk(msg: {
    runId: string;
    conversationId: string;
    workspaceRoot: string;
    request_id: string;
    action: "continue" | "skip" | "freeform";
    answers?: { question_id: string; option_ids: string[]; text?: string }[];
    kind?: "plan";
    text?: string;
    freeformLetter?: string;
  }): Promise<void> {
    const vscode = vs();
    const priorCancel = this.injectCancelled(msg.runId);
    const lock = await this.acquireInjectLock();
    if (!lock.ok) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "CDP_LOCK_TIMEOUT" });
      return;
    }
    try {
      const down = await this.cdpDownReason();
      const stop = this.openAttempt(msg.runId, priorCancel);
      if (down && this.deps.commandAnswerAsk) {
        const picks = (msg.answers ?? []).map((a, i) => {
          const m = /^q(\d+)$/.exec(a.question_id);
          const text = typeof a.text === "string" ? a.text.trim() : "";
          return { index: m ? Number(m[1]) : i, letter: a.option_ids?.[0] ?? "", ...(text ? { text } : {}) };
        }).filter((p) => p.letter);
        const submitted = await this.deps.commandAnswerAsk({
          conversationId: msg.conversationId,
          action: msg.action,
          picks: msg.action === "continue" ? picks : undefined,
          text: msg.text,
          freeformLetter: msg.freeformLetter,
          shouldAbort: stop,
          ...(msg.kind === "plan" ? { kind: "plan" as const } : {}),
        });
        this.deps.send({
          type: "run.ack", runId: msg.runId,
          status: submitted.ok ? "accepted" : "rejected",
          ...(!submitted.ok ? { reason: submitted.reason ?? "ASK_SUBMIT_FAILED" } : {}),
        });
        return;
      }
      if (down) {
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: down });
        return;
      }
      await vscode.commands.executeCommand("composer.openComposer", msg.conversationId);
      const picks = (msg.answers ?? []).map((a, i) => {
        const m = /^q(\d+)$/.exec(a.question_id);
        const text = typeof a.text === "string" ? a.text.trim() : "";
        return { index: m ? Number(m[1]) : i, letter: a.option_ids?.[0] ?? "", ...(text ? { text } : {}) };
      }).filter((p) => p.letter);
      const letter = msg.action === "continue" ? picks[0]?.letter : undefined;
      if (msg.action === "continue" && !letter) {
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "ASK_INVALID_OPTION" });
        return;
      }
      if (msg.action === "freeform" && !String(msg.text ?? "").trim()) {
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "ASK_TEXT_EMPTY" });
        return;
      }
      if (!this.deps.answerAskCdp) {
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: "ASK_WIDGET_NOT_FOUND" });
        return;
      }
      const r = await this.deps.answerAskCdp({
        workspaceRoot: msg.workspaceRoot,
        action: msg.action,
        letter,
        text: msg.text,
        picks: msg.action === "continue" ? picks : undefined,
        ...(msg.kind === "plan" ? { kind: "plan" as const } : {}),
      });
      if (!r.ok) {
        this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: r.reason ?? "ASK_SUBMIT_FAILED" });
        return;
      }
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "accepted" });
    } catch (e) {
      this.deps.send({ type: "run.ack", runId: msg.runId, status: "rejected", reason: `ASK_SUBMIT_FAILED:${String(e)}` });
    } finally {
      lock.release();
    }
  }
}

function isImageAtt(a: { mime?: string }): boolean {
  return a.mime === "image/png" || a.mime === "image/jpeg";
}
