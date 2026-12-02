import { COMPOSER_FOCUS, COMPOSER_OPEN, type CommandAttachment } from "./commandSubmit";
import { mentionTypeText } from "./winComposerKeys";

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
  /** 打开目标 composer 之后、粘贴和回车之前，把本窗口提到前台。 */
  focusWindow?: () => Promise<void>;
  /** 目标窗锁定之后，全选并删掉输入框里的草稿，再贴这一次的提示词。 */
  clearDraft: () => Promise<void>;
  paste: () => Promise<void>;
  enter: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  uriFile: (path: string) => unknown;
  /** 逐字输入 `@文件名`。粘贴不会打开 @ 菜单。 */
  typeText?: (text: string) => Promise<void>;
  tab?: () => Promise<void>;
  escape?: () => Promise<void>;
  /** 读 `.mentions-menu` 的可见文本。菜单没开时返回空字符串。 */
  readMentionMenu?: () => Promise<string>;
};

/** 工作台页面里 @ 菜单的可见文本。菜单节点不在时返回空字符串。 */
export const MENTION_MENU_EXPRESSION =
  '(()=>{const menu=document.querySelector(".mentions-menu");return menu?(menu.innerText||""):"";})()';

/**
 * 菜单里文件名出现的次数。
 * 一行正好是文件名，或一行以「文件名 + 空格」开头（名字和目录写在同一行）都算一次。
 * 精确行优先，避免同一项被算两次。
 */
export function mentionMenuHits(menuText: string, fileName: string): number {
  const lines = menuText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const exact = lines.filter((line) => line === fileName).length;
  if (exact > 0) return exact;
  return lines.filter((line) => line.startsWith(`${fileName} `)).length;
}

function imageMime(path: string): string {
  return path.toLowerCase().endsWith(".jpg") || path.toLowerCase().endsWith(".jpeg")
    ? "image/jpeg"
    : "image/png";
}

function imageWaitMs(byteLength: number): number {
  const extra = Math.min(7000, Math.floor(Math.max(0, byteLength) / 50_000) * 400);
  return 700 + extra;
}

const KEY_REASONS = new Set(["FOCUS_LOST", "KEY_SEND_FAILED", "CANCELLED"]);

/** 按键续聊抛错时保留异常 message。焦点、按键和取消仍用原来的原因。 */
export function followupKeyFailureReason(err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  if (KEY_REASONS.has(reason)) return reason;
  return `FOLLOWUP_FAILED:${reason}`;
}

async function attachFileByMention(
  deps: FollowupDeps,
  conversationId: string,
  file: CommandAttachment,
  shouldAbort?: () => boolean,
): Promise<{ ok: boolean; reason?: string }> {
  const name = (file.relPath || file.absPath).split(/[/\\]/).filter(Boolean).pop() ?? "";
  let query: string;
  try {
    query = mentionTypeText(name);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (KEY_REASONS.has(reason)) throw err;
    return { ok: false, reason: "FILE_MENTION_FAILED" };
  }
  if (!deps.typeText || !deps.tab || !deps.escape || !deps.readMentionMenu) {
    return { ok: false, reason: "FILE_MENTION_FAILED" };
  }
  await deps.executeCommand(COMPOSER_FOCUS, conversationId);
  if (deps.focusWindow) await deps.focusWindow();
  await deps.typeText(query);
  if (shouldAbort?.()) {
    await deps.escape();
    return { ok: false, reason: "CANCELLED" };
  }
  await deps.sleep(400);
  let menu = await deps.readMentionMenu();
  if (mentionMenuHits(menu, name) !== 1) {
    await deps.sleep(400);
    menu = await deps.readMentionMenu();
  }
  if (mentionMenuHits(menu, name) !== 1) {
    await deps.escape();
    return { ok: false, reason: "FILE_MENTION_FAILED" };
  }
  await deps.tab();
  await deps.sleep(200);
  const still = await deps.readMentionMenu();
  if (mentionMenuHits(still, name) > 0) {
    await deps.escape();
    return { ok: false, reason: "FILE_MENTION_FAILED" };
  }
  return { ok: true };
}

/**
 * 同一条对话续聊。先聚焦这条 composer，把目标窗抢回键盘焦点，全选删掉上次没发出去的草稿，再粘贴并回车。
 * 抢不回目标窗就不清空、不粘贴、不回车。图片用系统粘贴。
 * 非图片文件走输入框的 @ 菜单：逐字输入文件名，菜单里这个名字只出现一次才按 Tab。
 * 菜单没有、名字重复，或 Tab 之后菜单还在，就按 Esc，不回车。不调用 addfilestocomposer，不打开 9222，不新开对话。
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

  await deps.executeCommand(COMPOSER_OPEN, input.conversationId);
  await deps.executeCommand(COMPOSER_FOCUS, input.conversationId);
  if (input.model) {
    try {
      await pinComposerModel(deps.executeCommand, input.model, input.previousModel ?? null, input.modelParams ?? []);
    } catch (err) {
      return { ok: false, reason: `MODEL_SWITCH_FAILED:${String(err)}` };
    }
  }
  await deps.sleep(200);
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  if (deps.focusWindow) await deps.focusWindow();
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

  for (const file of files) {
    const attached = await attachFileByMention(deps, input.conversationId, file, input.shouldAbort);
    if (!attached.ok) return attached;
  }
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  if (deps.focusWindow) await deps.focusWindow();
  await deps.enter();
  return { ok: true };
}
