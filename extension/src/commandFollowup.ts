import { COMPOSER_ADD_FILES, COMPOSER_FOCUS, COMPOSER_OPEN, type CommandAttachment } from "./commandSubmit";

export type FollowupDeps = {
  executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
  writeText: (text: string) => Promise<void>;
  writeImage: (bytes: Buffer, mime: string) => Promise<void>;
  readFile: (path: string) => Buffer;
  paste: () => Promise<void>;
  enter: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  uriFile: (path: string) => unknown;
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

/**
 * 同一条对话续聊。先聚焦这条 composer，图片用系统粘贴（会带上 paste），
 * 文件用 addfilestocomposer，最后回车提交。不打开 9222。
 */
export async function submitFollowupByKeys(
  deps: FollowupDeps,
  input: {
    conversationId: string;
    prompt: string;
    attachments?: CommandAttachment[];
    shouldAbort?: () => boolean;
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
  await deps.sleep(200);
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  for (const image of images) {
    const bytes = deps.readFile(image.absPath);
    await deps.writeImage(bytes, imageMime(image.absPath));
    await deps.paste();
    await deps.sleep(imageWaitMs(bytes.length));
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  }

  if (prompt) {
    await deps.writeText(prompt);
    await deps.paste();
    await deps.sleep(150);
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  }

  for (const file of files) {
    await deps.executeCommand(COMPOSER_ADD_FILES, deps.uriFile(file.absPath), { useExactResource: true });
  }
  if (files.length) {
    await deps.executeCommand(COMPOSER_FOCUS, input.conversationId);
    await deps.sleep(150);
  }
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  await deps.enter();
  return { ok: true };
}
