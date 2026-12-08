import { COMPOSER_ADD_FILES, COMPOSER_FOCUS, COMPOSER_OPEN, type CommandAttachment } from "./commandSubmit";
import { FOLLOWUP_COMPOSER_UNCONFIRMED, openAndConfirmBoundComposer } from "./followupComposerConfirm";

export const SWITCH_TO_MODEL_SLUG = "cursorai.action.switchToModelSlug";
export const SWITCH_TO_MODEL = "cursorai.action.switchToModel";

/** `switchToModelSlug` 只接受 `{ modelId, params }` 的 JSON 字符串。 */
export function modelSlugArgs(
  modelId: string,
  params: { id: string; value: string }[] = [],
): { modelIdWithParams: string } {
  return { modelIdWithParams: JSON.stringify({ modelId, params }) };
}

/**
 * 把当前选中的对话换成这个模型，再把 Composer 的全局默认模型改回去。
 * 调用前要先打开目标对话，命令改的是 selected composer。
 */
export async function pinComposerModel(
  executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>,
  model: string,
  previous: string | null,
  params: { id: string; value: string }[] = [],
): Promise<void> {
  await executeCommand(SWITCH_TO_MODEL_SLUG, modelSlugArgs(model, params));
  if (previous && previous !== model) {
    await executeCommand(SWITCH_TO_MODEL, previous, "composer");
  }
}

export type FollowupDeps = {
  executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
  writeText: (text: string) => Promise<void>;
  writeImage: (bytes: Buffer, mime: string) => Promise<void>;
  readFile: (path: string) => Buffer;
  /** 打开目标 composer 之前把本窗口提到前台。生产包按键路径会先复用工作区并核对焦点。 */
  focusWindow?: () => Promise<void>;
  /** 目标窗锁定之后，全选并删掉输入框里的草稿，再贴这一次的提示词。 */
  clearDraft: () => Promise<void>;
  paste: () => Promise<void>;
  enter: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  uriFile: (path: string) => unknown;
  log?: (message: string) => void;
};

function imageMime(path: string): string {
  return path.toLowerCase().endsWith(".jpg") || path.toLowerCase().endsWith(".jpeg")
    ? "image/jpeg"
    : "image/png";
}

function imageWaitMs(byteLength: number): number {
  const extra = Math.min(7000, Math.floor(Math.max(0, byteLength) / 50_000) * 400);
  return 700 + extra;
}

function fileMentionText(files: CommandAttachment[]): string {
  return files.map((f) => `@${f.relPath.replace(/\\/g, "/")}`).join(" ");
}

/** Cursor 3.3x `addfilestocomposer` does `[...M,...T]` with no `M=[]` (folderSelections has it). */
function isMissingFileSelectionsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /is not iterable/i.test(msg);
}

async function addFilesOrMentionFallback(
  deps: {
    executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
    uriFile: (path: string) => unknown;
    log?: (message: string) => void;
  },
  files: CommandAttachment[],
): Promise<"chips" | "mentions"> {
  if (files.length === 0) return "chips";
  try {
    for (const file of files) {
      await deps.executeCommand(COMPOSER_ADD_FILES, deps.uriFile(file.absPath), { useExactResource: true });
    }
    return "chips";
  } catch (err) {
    if (!isMissingFileSelectionsError(err)) throw err;
    deps.log?.(
      `addfilestocomposer fileSelections missing (${err instanceof Error ? err.message : String(err)}); paste @mentions instead`,
    );
    return "mentions";
  }
}

/**
 * 同一条对话续聊。先把目标窗抢回键盘焦点（生产包按键路径会复用工作区），再打开绑定 composer 并确认
 * 选中的就是这个 conversationId，然后才全选删掉草稿、粘贴并回车。
 * 抢不回目标窗、或确认不了已打开绑定会话，就不清空、不粘贴、不回车。图片用系统粘贴，文件用 addfilestocomposer。不打开 9222，不新开对话。
 */
export async function submitFollowupByKeys(
  deps: FollowupDeps,
  input: {
    conversationId: string;
    prompt: string;
    attachments?: CommandAttachment[];
    shouldAbort?: () => boolean;
    model?: string;
    modelParams?: { id: string; value: string }[];
    previousModel?: string | null;
  },
): Promise<{ ok: boolean; reason?: string }> {
  const attachments = input.attachments ?? [];
  const images = attachments.filter((a) => a.kind === "image");
  const files = attachments.filter((a) => a.kind === "file");
  const prompt = input.prompt.trim();
  if (!prompt && images.length === 0 && files.length === 0) {
    return { ok: false, reason: "EMPTY_PROMPT" };
  }
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  if (deps.focusWindow) await deps.focusWindow();
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  const confirmed = await openAndConfirmBoundComposer(
    { executeCommand: deps.executeCommand, log: deps.log },
    input.conversationId,
  );
  if (!confirmed.ok) return { ok: false, reason: confirmed.reason ?? FOLLOWUP_COMPOSER_UNCONFIRMED };

  if (input.model) {
    try {
      await pinComposerModel(deps.executeCommand, input.model, input.previousModel ?? null, input.modelParams ?? []);
    } catch (err) {
      return { ok: false, reason: `MODEL_SWITCH_FAILED:${String(err)}` };
    }
  }
  await deps.sleep(200);
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  await deps.clearDraft();
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  for (const image of images) {
    const bytes = deps.readFile(image.absPath);
    await deps.executeCommand(COMPOSER_FOCUS, input.conversationId);
    await deps.writeImage(bytes, imageMime(image.absPath));
    if (deps.focusWindow) await deps.focusWindow();
    await deps.paste();
    await deps.sleep(imageWaitMs(bytes.length));
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  }

  if (prompt) {
    await deps.executeCommand(COMPOSER_FOCUS, input.conversationId);
    await deps.writeText(prompt);
    if (deps.focusWindow) await deps.focusWindow();
    await deps.paste();
    await deps.sleep(150);
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  }

  if (files.length) {
    const mode = await addFilesOrMentionFallback(deps, files);
    if (mode === "mentions") {
      const mention = fileMentionText(files);
      if (mention) {
        await deps.executeCommand(COMPOSER_FOCUS, input.conversationId);
        await deps.writeText(mention);
        if (deps.focusWindow) await deps.focusWindow();
        await deps.paste();
        await deps.sleep(150);
      }
    } else {
      await deps.executeCommand(COMPOSER_FOCUS, input.conversationId);
      await deps.sleep(150);
    }
  }
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  if (deps.focusWindow) await deps.focusWindow();
  await deps.enter();
  return { ok: true };
}


export type InProcessFollowupDeps = {
  executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  uriFile: (path: string) => unknown;
  /** 在已经打开的目标 composer 里写入并提交。不得新开对话。 */
  submitOpenedComposer: (input: {
    conversationId: string;
    prompt: string;
    attachments?: CommandAttachment[];
  }) => Promise<{ ok: boolean; reason?: string }>;
};

/**
 * 同一条对话续聊，不依赖前台焦点、AX 选窗或模拟按键。
 * 由已经跑在目标窗里的扩展打开绑定的 composer，再在进程内提交。
 * 选不中或提交失败就上报，绝不改走 composer.createNew。
 */
export async function submitFollowupInProcess(
  deps: InProcessFollowupDeps,
  input: {
    conversationId: string;
    prompt: string;
    attachments?: CommandAttachment[];
    shouldAbort?: () => boolean;
    model?: string;
    modelParams?: { id: string; value: string }[];
    previousModel?: string | null;
  },
): Promise<{ ok: boolean; reason?: string }> {
  const attachments = input.attachments ?? [];
  const images = attachments.filter((a) => a.kind === "image");
  const files = attachments.filter((a) => a.kind === "file");
  const prompt = input.prompt.trim();
  if (!prompt && images.length === 0 && files.length === 0) {
    return { ok: false, reason: "EMPTY_PROMPT" };
  }
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  await deps.executeCommand(COMPOSER_OPEN, input.conversationId, { skipFocus: true });
  if (input.model) {
    try {
      await pinComposerModel(deps.executeCommand, input.model, input.previousModel ?? null, input.modelParams ?? []);
    } catch (err) {
      return { ok: false, reason: `MODEL_SWITCH_FAILED:${String(err)}` };
    }
  }
  await deps.sleep(200);
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  let submitPrompt = prompt;
  if (files.length) {
    const mode = await addFilesOrMentionFallback(deps, files);
    if (mode === "mentions") {
      const mention = fileMentionText(files);
      submitPrompt = [prompt, mention].filter(Boolean).join("\n");
    } else {
      await deps.sleep(150);
    }
  }
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  return deps.submitOpenedComposer({
    conversationId: input.conversationId,
    prompt: submitPrompt,
    ...(attachments.length ? { attachments } : {}),
  });
}
