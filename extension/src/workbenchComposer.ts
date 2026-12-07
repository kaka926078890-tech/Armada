import {
  COMPOSER_CHIP_COUNT_JS,
  COMPOSER_ENTER_JS,
  COMPOSER_FOCUS_IMAGE_JS,
  COMPOSER_FOCUS_JS,
  COMPOSER_SET_TEXT_JS,
  COMPOSER_VERIFY_JS,
  PLAN_CLICK_BUILD_JS,
} from "./cdpInject";
import type { CommandAttachment } from "./commandSubmit";

function imageMime(path: string): string {
  return path.toLowerCase().endsWith(".jpg") || path.toLowerCase().endsWith(".jpeg")
    ? "image/jpeg"
    : "image/png";
}

function imageWaitMs(byteLength: number): number {
  const extra = Math.min(7000, Math.floor(Math.max(0, byteLength) / 50_000) * 400);
  return 700 + extra;
}

export type WorkbenchComposerDeps = {
  evaluate: (source: string) => Promise<string>;
  /** 优先：对本窗 webContents 用 Electron debugger 写入（不是 9222）。 */
  insertText?: (text: string) => Promise<void>;
  writeImage?: (bytes: Buffer, mime: string) => Promise<void>;
  pasteInPage?: () => Promise<void>;
  readFile?: (path: string) => Buffer;
  sleep: (ms: number) => Promise<void>;
};

function workbenchUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg === "ASK_PAGE_UNREACHABLE" || msg === "WORKBENCH_DEBUGGER_UNAVAILABLE" || /ASK_PAGE_UNREACHABLE/.test(msg);
}

function asReason(err: unknown, fallback: string): string {
  if (workbenchUnavailable(err)) return "WORKBENCH_UNAVAILABLE";
  const msg = err instanceof Error ? err.message : String(err);
  return msg || fallback;
}

/**
 * 在已经打开的目标 composer 里写入并回车。必须先由调用方按 conversationId 打开，不得 createNew。
 * 选不中本窗工作台页就失败上报。
 */
export async function submitOpenedComposerInWorkbench(
  deps: WorkbenchComposerDeps,
  input: {
    conversationId: string;
    prompt: string;
    attachments?: CommandAttachment[];
  },
): Promise<{ ok: boolean; reason?: string }> {
  const prompt = input.prompt;
  const images = (input.attachments ?? []).filter((a) => a.kind === "image");
  try {
    const focused = await deps.evaluate(`(${COMPOSER_FOCUS_JS})(${JSON.stringify(prompt)}, [])`);
    if (focused === "NO_INPUT" || focused === "NO_EDITOR") {
      return { ok: false, reason: focused };
    }
    if (focused.startsWith("NON_EMPTY")) {
      return { ok: false, reason: focused };
    }
    if (focused !== "OK" && focused !== "DRAFT" && focused !== "OWNED") {
      return { ok: false, reason: focused || "COMPOSER_FOCUS_FAILED" };
    }

    for (const image of images) {
      if (!deps.writeImage || !deps.pasteInPage || !deps.readFile) {
        return { ok: false, reason: "IMAGE_ATTACH_UNAVAILABLE" };
      }
      const beforeRaw = await deps.evaluate(`(${COMPOSER_CHIP_COUNT_JS})()`);
      const before = Number(beforeRaw);
      const bytes = deps.readFile(image.absPath);
      await deps.writeImage(bytes, imageMime(image.absPath));
      await deps.evaluate(`(${COMPOSER_FOCUS_IMAGE_JS})()`);
      await deps.pasteInPage();
      await deps.sleep(imageWaitMs(bytes.length));
      const after = Number(await deps.evaluate(`(${COMPOSER_CHIP_COUNT_JS})()`));
      if (!Number.isFinite(after) || !Number.isFinite(before) || after <= before) {
        return { ok: false, reason: "IMAGE_ATTACH_FAILED" };
      }
    }

    if (prompt) {
      if (deps.insertText) {
        await deps.insertText(prompt);
      } else {
        const set = await deps.evaluate(`(${COMPOSER_SET_TEXT_JS})(${JSON.stringify(prompt)})`);
        if (set !== "OK") return { ok: false, reason: `COMPOSER_WRITE_FAILED:${set}` };
      }
      const verified = await deps.evaluate(`(${COMPOSER_VERIFY_JS})(${JSON.stringify(prompt)})`);
      if (verified !== "OK") return { ok: false, reason: `COMPOSER_VERIFY_FAILED:${verified}` };
    }

    const entered = await deps.evaluate(`(${COMPOSER_ENTER_JS})(${JSON.stringify(prompt)})`);
    if (entered !== "OK") return { ok: false, reason: `COMPOSER_ENTER_FAILED:${entered}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: asReason(err, "WORKBENCH_UNAVAILABLE") };
  }
}

export async function clickPlanBuildInWorkbench(
  deps: { evaluate: (source: string) => Promise<string> },
): Promise<{ ok: boolean; reason?: string }> {
  try {
    const clicked = await deps.evaluate(`(${PLAN_CLICK_BUILD_JS})()`);
    if (clicked === "OK") return { ok: true };
    return { ok: false, reason: clicked === "GONE" ? "ASK_WIDGET_NOT_FOUND" : "ASK_INVALID_OPTION" };
  } catch (err) {
    return { ok: false, reason: asReason(err, "WORKBENCH_UNAVAILABLE") };
  }
}


/**
 * 锁屏优先走进程内提交。只有工作台页认不出时，才允许在能举起目标窗的情况下改走按键。
 * 其它失败必须原样上报，不得改走新建对话或乱打到别的窗。
 */
/**
 * Electron 把 BrowserWindow show/focus 成功，并不代表系统键盘已经能打进那一扇窗。
 * 锁屏时 AX 列表为空，再走按键只会把 WORKBENCH_UNAVAILABLE 改写成 FOCUS_LOST。
 * 只有举起成功且操作系统焦点已在目标窗上，才允许回退到按键。
 */
export async function canFallbackToOsKeys(opts: {
  raise: () => Promise<boolean>;
  osHasFocus: () => Promise<boolean>;
  /**
   * 扩展宿主看不到 Electron 页面时，举窗不靠 BrowserWindow。
   * 返回 true，让按键路径自己打开工作区文件并核对系统焦点；对不上由调用方改报 WORKBENCH_UNAVAILABLE。
   */
  electronPages?: number;
}): Promise<boolean> {
  if (opts.electronPages === 0) return true;
  try {
    if (!(await opts.raise())) return false;
    return await opts.osHasFocus();
  } catch {
    return false;
  }
}

/** 空页面表走上按键路径后，焦点对不上仍报工作台不可用，不改写成 FOCUS_LOST。 */
export function reasonAfterEmptyElectronKeys(reason: string | undefined): string | undefined {
  return reason === "FOCUS_LOST" ? "WORKBENCH_UNAVAILABLE" : reason;
}

export async function withWorkbenchThenKeys(
  inProcess: () => Promise<{ ok: boolean; reason?: string }>,
  keys: () => Promise<{ ok: boolean; reason?: string }>,
  allowKeys: boolean,
  /** 必须已经能精确举起目标窗，并且系统此时收得到按键。锁屏或选不中时不要再走注定失败的 AX。 */
  canSendKeys?: () => Promise<boolean>,
): Promise<{ ok: boolean; reason?: string }> {
  const first = await inProcess();
  if (first.ok || first.reason !== "WORKBENCH_UNAVAILABLE" || !allowKeys) return first;
  if (canSendKeys && !(await canSendKeys())) return first;
  return keys();
}
