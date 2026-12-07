import { COMPOSER_OPEN } from "./commandSubmit";
import { clickPlanBuildInWorkbench } from "./workbenchComposer";
import type { AskKey } from "./winComposerKeys";

export type AskKeyDeps = {
  executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
  writeText: (text: string) => Promise<void>;
  /** 先把 Cursor 拉到前台。后面的字母和回车不再抢焦点。 */
  focusWindow?: () => Promise<void>;
  paste: () => Promise<void>;
  key: (token: AskKey) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
};

export type AskPick = { index: number; letter: string; text?: string };

function letterKey(raw: string): AskKey | null {
  const s = raw.trim().toUpperCase();
  return /^[A-Z]$/.test(s) ? s as AskKey : null;
}

/**
 * 问询卡片的按键。窗口捕获键盘：字母选当前题，Esc 跳过，Enter 在每题都有选择后提交。
 * Other 是多出来的那一格，选中后焦点进文本框，粘贴再回车。不打开 9222。
 * Created Plan 的 Build 不在这张卡片上。
 */
export async function submitAskByKeys(
  deps: AskKeyDeps,
  input: {
    conversationId: string;
    action: "continue" | "skip" | "freeform";
    picks?: AskPick[];
    text?: string;
    freeformLetter?: string;
    shouldAbort?: () => boolean;
  },
): Promise<{ ok: boolean; reason?: string }> {
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  const picks: AskPick[] = [];
  if (input.action === "freeform") {
    const letter = letterKey(input.freeformLetter ?? "");
    const text = (input.text ?? "").trim();
    if (!letter || !text) return { ok: false, reason: "ASK_INVALID_OPTION" };
    picks.push({ index: 0, letter, text });
  } else if (input.action === "continue") {
    for (const pick of input.picks ?? []) {
      const letter = letterKey(pick.letter);
      if (!letter || !Number.isInteger(pick.index) || pick.index < 0) {
        return { ok: false, reason: "ASK_INVALID_OPTION" };
      }
      picks.push({ index: pick.index, letter, ...(pick.text?.trim() ? { text: pick.text.trim() } : {}) });
    }
    if (picks.length === 0) return { ok: false, reason: "ASK_INVALID_OPTION" };
  }

  if (deps.focusWindow) await deps.focusWindow();
  await deps.executeCommand(COMPOSER_OPEN, input.conversationId, { skipFocus: true });
  await deps.sleep(200);
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  if (input.action === "skip") {
    await deps.key("ESC");
    return { ok: true };
  }

  const plain = picks.filter((p) => !p.text).sort((a, b) => a.index - b.index);
  const notes = picks.filter((p) => p.text).sort((a, b) => a.index - b.index);
  let cursor = 0;
  const go = async (index: number) => {
    while (cursor < index) {
      await deps.key("TAB");
      cursor += 1;
      await deps.sleep(40);
    }
    while (cursor > index) {
      await deps.key("STAB");
      cursor -= 1;
      await deps.sleep(40);
    }
  };
  for (const pick of plain) {
    await go(pick.index);
    await deps.key(letterKey(pick.letter)!);
    await deps.sleep(60);
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  }
  for (const pick of notes) {
    await go(pick.index);
    await deps.key(letterKey(pick.letter)!);
    await deps.sleep(150);
    await deps.writeText(pick.text ?? "");
    await deps.paste();
    await deps.sleep(80);
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  }
  await deps.key("ENTER");
  return { ok: true };
}



/**
 * Created Plan 的 Build：打开绑定对话后，在本窗页面上点 Build。
 * 不依赖前台焦点或系统按键，也不打开 9222。选不中就失败上报。
 */
export async function submitPlanBuildOnPage(
  deps: {
    executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
    evaluate: (source: string) => Promise<string>;
    sleep: (ms: number) => Promise<void>;
  },
  input: { conversationId: string; shouldAbort?: () => boolean },
): Promise<{ ok: boolean; reason?: string }> {
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  await deps.executeCommand(COMPOSER_OPEN, input.conversationId, { skipFocus: true });
  await deps.sleep(200);
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  return clickPlanBuildInWorkbench({ evaluate: deps.evaluate });
}
