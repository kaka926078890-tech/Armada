import { COMPOSER_OPEN } from "./commandSubmit";

export type AskPageDeps = {
  executeCommand: (command: string, ...args: unknown[]) => Promise<unknown>;
  evaluate: (source: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
};

export type AskPagePick = { index: number; letter: string; text?: string };

/**
 * 在问询卡片所在的窗口里发 keydown。卡片自己的捕获监听认字母、Tab、Esc、Enter。
 * 焦点在 Other 文本框时，Enter 要打在那个框上，框外的 Enter 会被监听直接丢掉。
 */
export function pressKeySource(key: string, shift = false): string {
  return `(() => {
    const key = ${JSON.stringify(key)};
    const shift = ${shift ? "true" : "false"};
    const ae = document.activeElement;
    const target = ae instanceof HTMLTextAreaElement ? ae : window;
    const ev = new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, shiftKey: shift,
    });
    target.dispatchEvent(ev);
    return JSON.stringify({ prevented: ev.defaultPrevented });
  })()`;
}

/** Other 被选中后焦点在文本框里。写入走 input 事件，卡片用它记下自由文本。 */
export function typeOtherSource(text: string): string {
  return `(() => {
    const text = ${JSON.stringify(text)};
    const ta = document.querySelector("textarea.composer-questionnaire-toolbar-freeform-input");
    if (!(ta instanceof HTMLTextAreaElement)) return JSON.stringify({ ok: false, reason: "ASK_WIDGET_NOT_FOUND" });
    ta.focus();
    ta.value = text;
    ta.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    return JSON.stringify({ ok: true });
  })()`;
}

function letterKey(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  return /^[A-Z]$/.test(s) ? s : null;
}

function readJson(raw: string): { prevented?: boolean; ok?: boolean; reason?: string } {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/**
 * Mac 问询。先打开对话且不把焦点放进输入框，再在窗口内按键。
 * 不调用系统键盘，也不打开调试口。Created Plan 的 Build 不走这里。
 */
export async function submitAskOnPage(
  deps: AskPageDeps,
  input: {
    conversationId: string;
    action: "continue" | "skip" | "freeform";
    picks?: AskPagePick[];
    text?: string;
    freeformLetter?: string;
    shouldAbort?: () => boolean;
  },
): Promise<{ ok: boolean; reason?: string }> {
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  const picks: AskPagePick[] = [];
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

  await deps.executeCommand(COMPOSER_OPEN, input.conversationId, { skipFocus: true });
  await deps.sleep(200);
  if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };

  const press = async (key: string, shift = false) => {
    const raw = await deps.evaluate(pressKeySource(key, shift));
    if (input.shouldAbort?.()) return { ok: false as const, reason: "CANCELLED" };
    if (!readJson(raw).prevented) return { ok: false as const, reason: "ASK_SUBMIT_FAILED" };
    return { ok: true as const };
  };

  if (input.action === "skip") return press("Escape");

  const plain = picks.filter((p) => !p.text).sort((a, b) => a.index - b.index);
  const notes = picks.filter((p) => p.text).sort((a, b) => a.index - b.index);
  let cursor = 0;
  const go = async (index: number) => {
    while (cursor < index) {
      const stepped = await press("Tab");
      if (!stepped.ok) return stepped;
      cursor += 1;
      await deps.sleep(40);
    }
    while (cursor > index) {
      const stepped = await press("Tab", true);
      if (!stepped.ok) return stepped;
      cursor -= 1;
      await deps.sleep(40);
    }
    return { ok: true as const };
  };
  for (const pick of plain) {
    const moved = await go(pick.index);
    if (!moved.ok) return moved;
    const keyed = await press(pick.letter.toLowerCase());
    if (!keyed.ok) return keyed;
    await deps.sleep(60);
  }
  for (const pick of notes) {
    const moved = await go(pick.index);
    if (!moved.ok) return moved;
    const keyed = await press(pick.letter.toLowerCase());
    if (!keyed.ok) return keyed;
    await deps.sleep(150);
    const typed = readJson(await deps.evaluate(typeOtherSource(pick.text ?? "")));
    if (typed.ok === false) return { ok: false, reason: typed.reason || "ASK_WIDGET_NOT_FOUND" };
    await deps.sleep(80);
    if (input.shouldAbort?.()) return { ok: false, reason: "CANCELLED" };
  }
  return press("Enter");
}
