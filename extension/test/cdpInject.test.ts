import { describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { mkdtempSync, readFileSync } from "fs";
import { createServer } from "net";
import { tmpdir } from "os";
import { join } from "path";
import { askPollMany, parsePlanInspect, planInspectToAsk } from "../src/askDetect";
import { acquireCdpLock } from "../src/cdpLock";
import {
  createCdpSubmitter,
  createImagePaster,
  createFileMentionPaster,
  createComposerFinisher,
  createAskQuestionDriver,
  cdpReadyReport,
  probeCdpReady,
  probeCdpReadyForInject,
  cdpMessageText,
  COMPOSER_FOCUS_JS,
  COMPOSER_FOCUS_IMAGE_JS,
  COMPOSER_CHIP_COUNT_JS,
  COMPOSER_VERIFY_JS,
  COMPOSER_ENTER_JS,
  COMPOSER_CLICK_FILE_MENTION_JS,
  ASK_INSPECT_JS,
  ASK_CLICK_LETTER_JS,
  ASK_FOCUS_FREEFORM_JS,
  ASK_CLICK_SKIP_JS,
  PLAN_INSPECT_JS,
  PLAN_CLICK_BUILD_JS,
  type CdpSession,
} from "../src/cdpInject";

const PAGE = { type: "page", title: "hello.txt — armada-test-ws", webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/1" };

type CallLog = { method: string; params?: Record<string, unknown> };

/** 用脚本化的 Runtime.evaluate 返回值构造 mock session;insertText/Enter 默认成功 */
function mockSession(evalResults: unknown[], log: CallLog[] = []): CdpSession {
  let i = 0;
  return {
    async call(method, params) {
      log.push({ method, params });
      if (method === "Runtime.evaluate") {
        const v = evalResults[Math.min(i++, evalResults.length - 1)];
        return { result: { value: v } };
      }
      return {};
    },
    close() {},
  };
}

function deps(over: Partial<Parameters<typeof createCdpSubmitter>[0]> = {}) {
  return {
    port: 9222,
    fetchJson: async () => [PAGE],
    connect: async () => mockSession(["OK", "OK", "OK"]),
    sleep: async () => {},
    ...over,
  };
}

/** P1 真机：芯片在 .ai-input-full-input-box 内、输入框 8 层祖先之外；composer-bar 上另有 transcript 药丸不得计入。 */
/** 2026-09-28 真机：Lexical 根下每段一个 paragraph，空段就是空行。 */
function lexicalEditor(text: string) {
  const lines = text.split("\n");
  const children = lines.map((line) => ({
    type: "paragraph",
    children: line ? [{ type: "text", text: line }] : [],
  }));
  return {
    getEditorState() {
      return { toJSON: () => ({ root: { type: "root", children } }) };
    },
  };
}

const FILE_MENTION_SEL = 'span.mention[data-typeahead-type="file"]';
function mockDoc(texts: string[], pillCounts: number[] = [], shareBox = false, fileMentions: number[] = []) {
  const strayTranscriptPills = [{}, {}, {}];
  const makeBox = (pills: object[], mentions: object[]) => ({
    className: "ai-input-full-input-box full-input-box ",
    offsetHeight: 113,
    parentElement: {
      className: "composer-bar editor",
      offsetHeight: 800,
      querySelectorAll(sel: string) {
        if (sel === ".context-pill-image") return strayTranscriptPills;
        return [];
      },
    },
    querySelectorAll(sel: string) {
      if (sel === ".context-pill-image") return pills;
      if (sel === FILE_MENTION_SEL) return mentions;
      return [];
    },
  });
  const sharedPills = shareBox
    ? Array.from({ length: pillCounts[0] ?? 0 }, () => ({ className: "context-pill-image" }))
    : null;
  const sharedMentions = shareBox
    ? Array.from({ length: fileMentions[0] ?? 0 }, () => ({ className: "mention" }))
    : null;
  const sharedBox = shareBox ? makeBox(sharedPills!, sharedMentions!) : null;
  const els = texts.map((innerText, i) => {
    const el: {
      innerText: string;
      offsetWidth: number;
      offsetHeight: number;
      className: string;
      focused: boolean;
      parentElement: object | undefined;
      focus: () => void;
      dispatchEvent: () => boolean;
      querySelectorAll: (sel: string) => object[];
      __lexicalEditor: ReturnType<typeof lexicalEditor>;
    } = {
      innerText,
      offsetWidth: 100,
      offsetHeight: 24,
      className: "aislash-editor-input",
      focused: false,
      parentElement: undefined,
      __lexicalEditor: lexicalEditor(innerText),
      focus() { this.focused = true; },
      dispatchEvent() { return true; },
      querySelectorAll() { return []; },
    };
    let node: { parentElement?: object } = el;
    for (let w = 0; w < 8; w++) {
      const wrap = { className: "", offsetHeight: 22, parentElement: undefined as object | undefined, querySelectorAll() { return []; } };
      node.parentElement = wrap;
      node = wrap;
    }
    const pills = sharedPills ?? Array.from({ length: pillCounts[i] ?? 0 }, () => ({ className: "context-pill-image" }));
    const mentions = sharedMentions ?? Array.from({ length: fileMentions[i] ?? 0 }, () => ({ className: "mention" }));
    node.parentElement = sharedBox ?? makeBox(pills, mentions);
    return el;
  });
  return {
    els,
    querySelectorAll() { return els; },
  };
}

function runJs(
  src: string,
  texts: string[],
  prompt: string,
  imgCounts?: number[],
  reclaim?: string[],
  layouts?: string[],
): { result: string; els: ReturnType<typeof mockDoc>["els"] } {
  const document = mockDoc(texts, imgCounts);
  if (layouts) {
    for (let i = 0; i < layouts.length; i++) {
      if (layouts[i] != null && document.els[i]) document.els[i].innerText = layouts[i]!;
    }
  }
  const KeyboardEvent = class {
    constructor(public type: string, public init?: unknown) {}
  };
  const fn = new Function("document", "KeyboardEvent", `return (${src});`)(document, KeyboardEvent);
  return { result: String(fn(prompt, reclaim)), els: document.els };
}

function runJs0(src: string, texts: string[], pillCounts?: number[], shareBox = false, fileMentions?: number[]): { result: string; els: ReturnType<typeof mockDoc>["els"] } {
  const document = mockDoc(texts, pillCounts, shareBox, fileMentions);
  const KeyboardEvent = class {
    constructor(public type: string, public init?: unknown) {}
  };
  const fn = new Function("document", "KeyboardEvent", `return (${src});`)(document, KeyboardEvent);
  return { result: String(fn()), els: document.els };
}

describe("composer picker JS", () => {
  test("同窗已有非空对话时优先空框", () => {
    const { result, els } = runJs(COMPOSER_FOCUS_JS, ["当前长对话内容", ""], "你好");
    expect(result).toBe("OK");
    expect(els[0].focused).toBe(false);
    expect(els[1].focused).toBe(true);
  });

  test("无空框但草稿前缀匹配 → DRAFT", () => {
    const { result, els } = runJs(COMPOSER_FOCUS_JS, ["别的对话", "你好"], "你好");
    expect(result).toBe("DRAFT");
    expect(els[1].focused).toBe(true);
  });

  test("只有无关非空框 → NON_EMPTY", () => {
    expect(runJs(COMPOSER_FOCUS_JS, ["当前长对话内容"], "你好").result).toBe("NON_EMPTY:当前长对话内容");
  });

  // 2026-09-03 10:49 真机：续聊 prompt 对不上框里已有的半截字，剪贴板追加后仍按「必须开头匹配」拒回车。
  const leftover = "帮我重新启动并";
  const followup = "为什么ACP不吃这份改动，是原先限定了这部分内容对么？";
  const pasted = leftover + followup;

  test("10:49 残留半截字且不含 prompt → 仍 NON_EMPTY（不误打进旧草稿）", () => {
    expect(runJs(COMPOSER_FOCUS_JS, [leftover], followup).result).toBe(`NON_EMPTY:${leftover}`);
  });

  test("10:49 剪贴板追加后 prompt 在框中部 → DRAFT（应回车）", () => {
    const { result, els } = runJs(COMPOSER_FOCUS_JS, [pasted], followup);
    expect(result).toBe("DRAFT");
    expect(els[0].focused).toBe(true);
  });

  test("他框中部含 16 字片段不得 DRAFT；完整 prompt 在末尾的框才命中", () => {
    const fragment = followup.slice(0, 16);
    const other = `请看这段：${fragment}，不是本轮。`;
    const { result, els } = runJs(COMPOSER_FOCUS_JS, [other, pasted], followup);
    expect(result).toBe("DRAFT");
    expect(els[0].focused).toBe(false);
    expect(els[1].focused).toBe(true);
  });

  test("短句「继续」不把仅中部提及的旧框当草稿", () => {
    expect(runJs(COMPOSER_FOCUS_JS, ["请继续之前的方案讨论"], "继续").result)
      .toBe("NON_EMPTY:请继续之前的方案讨论");
    const { result, els } = runJs(COMPOSER_FOCUS_JS, ["请继续之前的方案讨论", "残留继续"], "继续");
    expect(result).toBe("DRAFT");
    expect(els[1].focused).toBe(true);
  });

  // 2026-09-18 14:33 真机：cancel 后原文回灌，followup 被 NON_EMPTY_INPUT 拒掉。
  const cancelled = "findesk feat/in-app-browser-skill 45079948d feat(browser)";
  const nextFollowup = "帮我进行一下codereview";

  test("取消回灌原文且 reclaim 命中 → OWNED", () => {
    const { result, els } = runJs(COMPOSER_FOCUS_JS, [cancelled], nextFollowup, undefined, [cancelled]);
    expect(result).toBe("OWNED");
    expect(els[0].focused).toBe(true);
  });

  test("空框优先于 reclaim 残留，不误打进旧对话", () => {
    const { result, els } = runJs(COMPOSER_FOCUS_JS, [cancelled, ""], nextFollowup, undefined, [cancelled]);
    expect(result).toBe("OK");
    expect(els[0].focused).toBe(false);
    expect(els[1].focused).toBe(true);
  });

  test("外人草稿不因无关 reclaim 变成 OWNED", () => {
    expect(runJs(COMPOSER_FOCUS_JS, ["用户自己打的半截"], nextFollowup, undefined, [cancelled]).result)
      .toBe("NON_EMPTY:用户自己打的半截");
  });

  test("reclaim 空白折叠：innerText 制表符对得上空格原文", () => {
    const tabbed = cancelled.replace(" ", "\t");
    expect(runJs(COMPOSER_FOCUS_JS, [tabbed], nextFollowup, undefined, [cancelled]).result).toBe("OWNED");
  });

  test("本枪 prompt 相等仍 DRAFT，优先于 OWNED", () => {
    const { result, els } = runJs(COMPOSER_FOCUS_JS, [nextFollowup], nextFollowup, undefined, [cancelled]);
    expect(result).toBe("DRAFT");
    expect(els[0].focused).toBe(true);
  });

  test("10:49 追加后 ENTER 打在含 prompt 的框，即使不是以 prompt 开头", () => {
    const { result, els } = runJs(COMPOSER_ENTER_JS, ["旧对话", pasted], followup);
    expect(result).toBe("OK");
    expect(els[0].focused).toBe(false);
    expect(els[1].focused).toBe(true);
  });

  test("VERIFY 在多框中找匹配 prompt 的那一个", () => {
    expect(runJs(COMPOSER_VERIFY_JS, ["当前长对话", "你好世界"], "你好世界").result).toBe("OK");
  });

  test("VERIFY 把 CR 折成 LF 后认多行草稿", () => {
    expect(runJs(COMPOSER_VERIFY_JS, ["第一行\n第二行"], "第一行\r\n第二行").result).toBe("OK");
  });

  // 2026-09-28 真机：文档是一行空行，innerText 画成五个换行。核对认文档。
  const livePrompt = "已经有了。分支 `feat` 的提交\n\n第二行";
  const liveLayout = "已经有了。分支 `feat` 的提交\n\n\n\n\n第二行";
  const winReview = "列一下剩下的pr，然后\n假如你作为另一个独立视角的 reviewer，请重新仔";
  const winClaw = "#开发测试环境\nssh ubuntu@192.168.0.210\n0x000";
  const winClawLayout = "#开发测试环境\n\nssh ubuntu@192.168.0.210\n\n0x000";

  test("innerText 把空行画长时，Lexical 文档仍 VERIFY 通过", () => {
    expect(runJs(COMPOSER_VERIFY_JS, [livePrompt], livePrompt, undefined, undefined, [liveLayout]).result).toBe("OK");
  });

  test("没有 Lexical 时 TipTap getText 同样核对通过", () => {
    const document = mockDoc([livePrompt]);
    const el = document.els[0] as { __lexicalEditor?: unknown; editor?: { getText: () => string }; innerText: string };
    el.__lexicalEditor = undefined;
    el.editor = { getText: () => livePrompt };
    el.innerText = liveLayout;
    const KeyboardEvent = class { constructor(public type: string, public init?: unknown) {} };
    const fn = new Function("document", "KeyboardEvent", `return (${COMPOSER_VERIFY_JS});`)(document, KeyboardEvent);
    expect(String(fn(livePrompt))).toBe("OK");
  });

  test("文档少一段时 MISMATCH 带行号，不看 innerText", () => {
    const got = "已经有了。分支 `feat` 的提交\n第二行";
    const reason = runJs(COMPOSER_VERIFY_JS, [got], livePrompt, undefined, undefined, [liveLayout]).result;
    expect(reason).toContain("MISMATCH:L2");
  });

  test("没有编辑器实例时 VERIFY 返回 NO_EDITOR", () => {
    const document = mockDoc([livePrompt]);
    (document.els[0] as { __lexicalEditor?: unknown }).__lexicalEditor = undefined;
    const KeyboardEvent = class { constructor(public type: string, public init?: unknown) {} };
    const fn = new Function("document", "KeyboardEvent", `return (${COMPOSER_VERIFY_JS});`)(document, KeyboardEvent);
    expect(String(fn(livePrompt))).toBe("NO_EDITOR");
  });

  test("文档里的空行按空行核对", () => {
    expect(runJs(COMPOSER_VERIFY_JS, ["第一行\n\n第二行"], "第一行\n\n第二行").result).toBe("OK");
    expect(runJs(COMPOSER_VERIFY_JS, ["第一行\n第二行"], "第一行\n\n第二行").result).toContain("MISMATCH");
  });

  test("文档里多出来的空段仍然 MISMATCH", () => {
    expect(runJs(COMPOSER_VERIFY_JS, ["第一行\n\n\n\n第二行"], "第一行\n第二行").result).toContain("MISMATCH");
  });

  test("后文被截断时，段落空行也不能 VERIFY 通过", () => {
    expect(runJs(COMPOSER_VERIFY_JS, ["列一下剩下的pr，然后\n\n假如你"], winReview).result).toContain("MISMATCH");
  });

  test("innerText 被画长的框仍按文档认成 DRAFT，回车打在这一框", () => {
    const { result, els } = runJs(COMPOSER_FOCUS_JS, ["当前长对话", winClaw], winClaw, undefined, undefined, ["当前长对话", winClawLayout]);
    expect(result).toBe("DRAFT");
    expect(els[1].focused).toBe(true);
    const entered = runJs(COMPOSER_ENTER_JS, ["当前长对话", winReview], winReview, undefined, undefined, ["当前长对话", liveLayout]);
    expect(entered.result).toBe("OK");
    expect(entered.els[1].focused).toBe(true);
  });

  test("ENTER 打在匹配草稿的框而不是 els[0]", () => {
    const { result, els } = runJs(COMPOSER_ENTER_JS, ["当前长对话", "你好"], "你好");
    expect(result).toBe("OK");
    expect(els[1].focused).toBe(true);
  });

  test("只附图 ENTER 打在带芯片的框", () => {
    const { result, els } = runJs(COMPOSER_ENTER_JS, ["旧对话", "chip"], "", [0, 2]);
    expect(result).toBe("OK");
    expect(els[1].focused).toBe(true);
  });

  test("CHIP_COUNT 只计 FOCUS_IMAGE 会选的目标框，邻框有图不算", () => {
    expect(runJs0(COMPOSER_CHIP_COUNT_JS, ["旧对话带图", ""], [2, 0]).result).toBe("0");
  });

  test("CHIP_COUNT 无空框时计带芯片的目标框", () => {
    expect(runJs0(COMPOSER_CHIP_COUNT_JS, ["chip"], [2]).result).toBe("2");
  });

  test("CHIP_COUNT 不把 8 层内的空祖先当根，且不计 composer-bar 上的 transcript 药丸", () => {
    expect(runJs0(COMPOSER_CHIP_COUNT_JS, [""], [1]).result).toBe("1");
  });

  test("CHIP_COUNT 同输入框两个 editor 不重复计药丸", () => {
    expect(runJs0(COMPOSER_CHIP_COUNT_JS, ["", ""], [1], true).result).toBe("1");
  });

  test("FOCUS_IMAGE 优先空且无芯片的框", () => {
    const { els } = runJs0(COMPOSER_FOCUS_IMAGE_JS, ["旧对话", ""], [0, 0]);
    expect(els[1].focused).toBe(true);
  });

  // 2026-09-22：文件药丸占前一框，图已经贴进后一空框。计数若把文件框当空框，CHIP_COUNT 一直是 0。
  test("文件药丸框不是空框：CHIP_COUNT 与 FOCUS_IMAGE 打在同一框", () => {
    const texts = ["", ""];
    const pills = [0, 1];
    const files = [1, 0];
    const focus = runJs0(COMPOSER_FOCUS_IMAGE_JS, texts, pills, false, files);
    expect(focus.els[0].focused).toBe(false);
    expect(focus.els[1].focused).toBe(true);
    expect(runJs0(COMPOSER_CHIP_COUNT_JS, texts, pills, false, files).result).toBe("1");
  });
});

describe("probeCdpReady", () => {
  test("2xx array is ready; throw or non-array is not", async () => {
    expect(await probeCdpReady({ port: 9222, fetchJson: async () => [{ type: "page" }] })).toBe(true);
    expect(await probeCdpReady({ port: 9222, fetchJson: async () => { throw new Error("ECONNREFUSED"); } })).toBe(false);
    expect(await probeCdpReady({ port: 9222, fetchJson: async () => ({ error: "not array" }) as never })).toBe(false);
  });
});

describe("probeCdpReadyForInject", () => {
  test("second try after ECONNREFUSED is ready", async () => {
    let n = 0;
    expect(await probeCdpReadyForInject({
      port: 9222,
      sleep: async () => {},
      fetchJson: async () => {
        n += 1;
        if (n < 2) throw new Error("ECONNREFUSED");
        return [{ type: "page" }];
      },
    })).toBe("ready");
    expect(n).toBe(2);
  });

  test("three connection refusals stay down", async () => {
    let n = 0;
    expect(await probeCdpReadyForInject({
      port: 9222,
      sleep: async () => {},
      fetchJson: async () => {
        n += 1;
        throw new Error("ECONNREFUSED");
      },
    })).toBe("down");
    expect(n).toBe(3);
  });

  test("a timeout stays unknown so the heartbeat can keep the previous ready bit", async () => {
    expect(await probeCdpReadyForInject({
      port: 9222,
      sleep: async () => {},
      fetchJson: async () => { throw new Error("CDP_PROBE_TIMEOUT"); },
    })).toBe("unknown");
    expect(cdpReadyReport("unknown")).toEqual({});
    expect(cdpReadyReport("ready")).toEqual({ cdpReady: true });
    expect(cdpReadyReport("down")).toEqual({ cdpReady: false });
  });

  test("a silent debug port times out on a fresh socket", async () => {
    const sockets: import("net").Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const started = Date.now();
      expect(await probeCdpReadyForInject({ port, timeoutMs: 80, sleep: async () => {} })).toBe("unknown");
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      for (const s of sockets) s.destroy();
      server.close();
    }
  });
});

describe("createCdpSubmitter", () => {
  test("CDP 不可达 → CDP_UNREACHABLE", async () => {
    const submit = createCdpSubmitter(deps({ fetchJson: async () => { throw new Error("ECONNREFUSED"); } }));
    expect(await submit("/Users/x/armada-test-ws", "hi")).toEqual({ ok: false, reason: "CDP_UNREACHABLE" });
  });

  test("a stalled /json list is a probe timeout, not a dead port", async () => {
    const submit = createCdpSubmitter(deps({ fetchJson: async () => { throw new Error("CDP_PROBE_TIMEOUT"); } }));
    expect(await submit("/Users/x/armada-test-ws", "hi")).toEqual({ ok: false, reason: "CDP_PROBE_TIMEOUT" });
  });

  test("无匹配窗口标题 → WINDOW_TARGET_NOT_FOUND", async () => {
    const submit = createCdpSubmitter(deps({ fetchJson: async () => [{ ...PAGE, title: "other-ws" }] }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.reason).toBe("WINDOW_TARGET_NOT_FOUND");
  });

  test("sibling folder title does not steal inject via includes()", async () => {
    let used = "";
    const submit = createCdpSubmitter(deps({
      fetchJson: async () => [
        { type: "page", title: "b.ts — armada-test-ws", webSocketDebuggerUrl: "ws://wrong" },
        { type: "page", title: "a.ts — armada", webSocketDebuggerUrl: "ws://right" },
      ],
      connect: async (wsUrl) => {
        used = wsUrl;
        return mockSession(["OK", "OK", "OK"]);
      },
    }));
    expect((await submit("/Users/x/armada", "hi")).ok).toBe(true);
    expect(used).toBe("ws://right");
  });

  test("two windows of the same folder → WINDOW_TARGET_AMBIGUOUS", async () => {
    let connected = 0;
    const submit = createCdpSubmitter(deps({
      fetchJson: async () => [
        { type: "page", title: "a.ts — armada", webSocketDebuggerUrl: "ws://one" },
        { type: "page", title: "b.ts — armada", webSocketDebuggerUrl: "ws://two" },
      ],
      connect: async () => {
        connected += 1;
        return mockSession(["OK", "OK", "OK"]);
      },
    }));
    expect(await submit("/Users/x/armada", "hi")).toEqual({ ok: false, reason: "WINDOW_TARGET_AMBIGUOUS" });
    expect(connected).toBe(0);
  });

  test("happy path:focus → Input.insertText → 读回校验 → Enter", async () => {
    const log: CallLog[] = [];
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["OK", "OK", "OK"], log) }));
    const r = await submit("/Users/x/armada-test-ws", "你好");
    expect(r.ok).toBe(true);
    const insert = log.find((c) => c.method === "Input.insertText");
    expect(insert?.params?.text).toBe("你好");
    expect(log.map((c) => c.method)).toEqual(["Runtime.evaluate", "Input.insertText", "Runtime.evaluate", "Runtime.evaluate"]);
  });

  test("多行提示词按行 insertText，行间 Shift+Enter，不把换行交给 insertText", async () => {
    const log: CallLog[] = [];
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["OK", "OK", "OK"], log) }));
    const r = await submit("/Users/x/armada-test-ws", "帮我开一个Worktree来创建一个插件，根据这个文档来生成一个插件\n约束：");
    expect(r.ok).toBe(true);
    const inserts = log.filter((c) => c.method === "Input.insertText").map((c) => c.params?.text);
    expect(inserts).toEqual(["帮我开一个Worktree来创建一个插件，根据这个文档来生成一个插件", "约束："]);
    const breaks = log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter");
    expect(breaks).toHaveLength(2);
    expect(breaks.every((c) => c.params?.modifiers === 8)).toBe(true);
    expect(log.some((c) => c.method === "Input.insertText" && String(c.params?.text).includes("\n"))).toBe(false);
  });

  test("多行写入每一行都续命，焦点重试也续命", async () => {
    const beats: string[] = [];
    const submit = createCdpSubmitter(deps({
      connect: async () => mockSession(["NO_INPUT", "OK", "OK", "OK"]),
    }));
    const r = await submit("/Users/x/armada-test-ws", "第一行\n第二行", {
      onProgress: () => { beats.push("beat"); },
    });
    expect(r.ok).toBe(true);
    expect(beats.length).toBeGreaterThanOrEqual(4);
  });

  test("NO_INPUT 重试后成功", async () => {
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["NO_INPUT", "NO_INPUT", "OK", "OK", "OK"]) }));
    expect((await submit("/Users/x/armada-test-ws", "hi")).ok).toBe(true);
  });

  test("NO_INPUT 重试耗尽 → NO_INPUT_AFTER_RETRY", async () => {
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["NO_INPUT"]) }));
    expect(await submit("/Users/x/armada-test-ws", "hi")).toEqual({ ok: false, reason: "NO_INPUT_AFTER_RETRY" });
  });

  test("NON_EMPTY 重试后仍非空 → NON_EMPTY_INPUT(不注入)", async () => {
    const log: CallLog[] = [];
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["NON_EMPTY:别的草稿"], log) }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("NON_EMPTY_INPUT");
    expect(log.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("先 NON_EMPTY(旧对话)后出现空框 → 注入并提交", async () => {
    const log: CallLog[] = [];
    const submit = createCdpSubmitter(deps({
      connect: async () => mockSession(["NON_EMPTY:当前长对话", "OK", "OK", "OK"], log),
    }));
    expect((await submit("/Users/x/armada-test-ws", "hi")).ok).toBe(true);
    expect(log.some((c) => c.method === "Input.insertText")).toBe(true);
  });

  test("DRAFT 匹配 → 直接提交不注入", async () => {
    const log: CallLog[] = [];
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["DRAFT", "OK"], log) }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.ok).toBe(true);
    expect(log.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("NON_EMPTY 但内容等于 prompt(重载恢复草稿)→ 直接提交不注入", async () => {
    const log: CallLog[] = [];
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["NON_EMPTY:hi", "OK"], log) }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.ok).toBe(true);
    expect(log.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("读回校验失败 → VERIFY_FAIL", async () => {
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["OK", "MISMATCH:garbage"]) }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("VERIFY_FAIL");
  });

  test("OWNED 残留 → Cmd/Ctrl+A 再 insertText 新 prompt，不 reject", async () => {
    const log: CallLog[] = [];
    const submit = createCdpSubmitter(deps({ connect: async () => mockSession(["OWNED", "OK", "OK"], log) }));
    const r = await submit("/Users/x/armada-test-ws", "续发", { reclaim: ["首轮原文"] });
    expect(r.ok).toBe(true);
    const keys = log.filter((c) => c.method === "Input.dispatchKeyEvent");
    expect(keys).toHaveLength(2);
    expect(keys[0]?.params?.code).toBe("KeyA");
    expect(keys[0]?.params?.modifiers).toBe(process.platform === "win32" ? 2 : 4);
    expect(log.find((c) => c.method === "Input.insertText")?.params?.text).toBe("续发");
  });

  test("NON_EMPTY 且 reclaim 命中（空白折叠）→ 全选替换", async () => {
    const log: CallLog[] = [];
    const leftover = "findesk\tfeat/in-app-browser-skill";
    const submit = createCdpSubmitter(deps({
      connect: async () => mockSession([`NON_EMPTY:${leftover}`, "OK", "OK"], log),
    }));
    const r = await submit("/Users/x/armada-test-ws", "续发", {
      reclaim: ["findesk feat/in-app-browser-skill"],
    });
    expect(r.ok).toBe(true);
    expect(log.some((c) => c.method === "Input.insertText")).toBe(true);
    expect(log.filter((c) => c.method === "Input.dispatchKeyEvent")).toHaveLength(2);
  });

  test("stamp-read timeout is not logged as a composer timeout", async () => {
    const lines: string[] = [];
    const submit = createCdpSubmitter(deps({
      windowId: "win-a",
      callTimeoutMs: 40,
      log: (s) => lines.push(s),
      connect: async () => ({
        call() { return new Promise(() => {}); },
        close() {},
      }),
    }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r).toEqual({ ok: false, reason: "CDP_CALL_TIMEOUT" });
    expect(lines).toContain("cdp phase: stamp-read CDP_CALL_TIMEOUT");
    expect(lines.some((s) => s.includes("composer"))).toBe(false);
  });

  test("stamp-write timeout is not logged as a composer timeout", async () => {
    const lines: string[] = [];
    const submit = createCdpSubmitter(deps({
      windowId: "win-a",
      callTimeoutMs: 40,
      log: (s) => lines.push(s),
      connect: async () => ({
        async call(_method, params) {
          const expr = String(params?.expression ?? "");
          if (expr.includes("setAttribute")) return new Promise(() => {});
          if (expr.includes("getAttribute")) return { result: { value: null } };
          return { result: { value: "OK" } };
        },
        close() {},
      }),
    }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r).toEqual({ ok: false, reason: "CDP_CALL_TIMEOUT" });
    expect(lines).toContain("cdp phase: stamp-write CDP_CALL_TIMEOUT");
    expect(lines.some((s) => s.includes("composer"))).toBe(false);
  });

  test("WS 连接失败 → CDP_CONNECT_FAIL", async () => {
    const submit = createCdpSubmitter(deps({ connect: async () => { throw new Error("boom"); } }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("CDP_CONNECT_FAIL");
  });

  test("有窗口章时连不上调试页 → CDP_CONNECT_FAIL，不是找不到窗口", async () => {
    const submit = createCdpSubmitter(deps({
      windowId: "sess-win-1",
      connect: async () => { throw new Error("CDP_CONNECT_TIMEOUT"); },
    }));
    const r = await submit("C:\\Users\\PC\\Desktop\\work", "hi");
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("CDP_CONNECT_FAIL");
    expect(r.reason).not.toBe("WINDOW_TARGET_NOT_FOUND");
  });

  test("握手超时先拆掉套接字再连一次，时限盖住 Windows 上约 3 秒的升级", async () => {
    const timeouts: number[] = [];
    let n = 0;
    const submit = createCdpSubmitter(deps({
      connect: async (_url, timeoutMs) => {
        timeouts.push(timeoutMs);
        n += 1;
        if (n === 1) throw new Error("CDP_CONNECT_TIMEOUT");
        return mockSession(["OK", "OK", "OK"]);
      },
    }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.ok).toBe(true);
    expect(n).toBe(2);
    expect(timeouts).toEqual([4500, 4500]);
  });

  test("连续两次握手超时仍是 CDP_CONNECT_FAIL，其它错误不重试", async () => {
    let timeouts = 0;
    const timed = createCdpSubmitter(deps({
      connect: async () => {
        timeouts += 1;
        throw new Error("CDP_CONNECT_TIMEOUT");
      },
    }));
    const timedResult = await timed("/Users/x/armada-test-ws", "hi");
    expect(timedResult.reason).toBe("CDP_CONNECT_FAIL:CDP_CONNECT_TIMEOUT");
    expect(timeouts).toBe(2);

    let others = 0;
    const other = createCdpSubmitter(deps({
      connect: async () => {
        others += 1;
        throw new Error("boom");
      },
    }));
    const otherResult = await other("/Users/x/armada-test-ws", "hi");
    expect(otherResult.reason).toContain("CDP_CONNECT_FAIL:boom");
    expect(others).toBe(1);
  });

  test("调试页地址改写到 127.0.0.1，避免 Windows 上 localhost 走 IPv6 把握手挂满", async () => {
    const urls: string[] = [];
    const submit = createCdpSubmitter(deps({
      fetchJson: async () => [{
        type: "page",
        title: "hello.txt — armada-test-ws",
        webSocketDebuggerUrl: "ws://localhost:9222/devtools/page/abc",
      }],
      connect: async (url) => {
        urls.push(url);
        return mockSession(["OK", "OK", "OK"]);
      },
    }));
    const r = await submit("/Users/x/armada-test-ws", "hi");
    expect(r.ok).toBe(true);
    expect(urls).toEqual(["ws://127.0.0.1:9222/devtools/page/abc"]);
  });

  test("CDP websocket does not use the shared HTTP agent", () => {
    const src = readFileSync(join(import.meta.dir, "../src/cdpInject.ts"), "utf8");
    expect(src).toMatch(/new WebSocket\(wsUrl,\s*\{[^}]*agent:\s*false/);
  });

  test("Uint8Array CDP frame decodes as JSON text, not comma-separated bytes", () => {
    const frame = new Uint8Array(Buffer.from('{"id":1,"result":{"result":{"type":"string","value":"stamp"}}}'));
    expect(cdpMessageText(frame)).toContain('"value":"stamp"');
    expect(cdpMessageText(frame)).not.toBe(String(frame));
  });

  test("a hung evaluate resets the socket when the peer ignores the close handshake", async () => {
    const sockets: import("net").Socket[] = [];
    let ended = 0;
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on("close", () => { ended += 1; });
      let buf = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (accepted) return;
        buf = Buffer.concat([buf, chunk]);
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const text = buf.subarray(0, end).toString("utf8");
        const key = /Sec-WebSocket-Key:\s*(.+)/i.exec(text)?.[1]?.trim();
        if (!key) return;
        const accept = createHash("sha1")
          .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest("base64");
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        accepted = true;
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const lines: string[] = [];
      const submit = createCdpSubmitter({
        port,
        callTimeoutMs: 80,
        sleep: async () => {},
        log: (s) => lines.push(s),
        fetchJson: async () => [{
          type: "page",
          title: "hello.txt — armada-test-ws",
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/1`,
        }],
      });
      const started = Date.now();
      const r = await submit("/Users/x/armada-test-ws", "hi");
      expect(r).toEqual({ ok: false, reason: "CDP_CALL_TIMEOUT" });
      expect(lines).toContain("cdp phase: composer CDP_CALL_TIMEOUT");
      expect(lines.some((s) => s.startsWith("cdp phase: stamp-"))).toBe(false);
      expect(Date.now() - started).toBeLessThan(1000);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(ended).toBeGreaterThan(0);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

const STAMP_ATTR = "data-armada-window-id";

function stampSession(opts: {
  stamp?: string | null;
  evalResults?: unknown[];
  log?: CallLog[];
  closed?: { n: number };
}): CdpSession {
  let i = 0;
  const evalResults = opts.evalResults ?? ["OK", "OK", "OK"];
  const log = opts.log ?? [];
  return {
    async call(method, params) {
      log.push({ method, params });
      if (method === "Runtime.evaluate") {
        const expr = String(params?.expression ?? "");
        if (expr.includes(STAMP_ATTR)) {
          if (/setAttribute/.test(expr)) return { result: { value: undefined } };
          return { result: { value: opts.stamp ?? null } };
        }
        const v = evalResults[Math.min(i++, evalResults.length - 1)];
        return { result: { value: v } };
      }
      return {};
    },
    close() { if (opts.closed) opts.closed.n += 1; },
  };
}

describe("connectWorkspacePage window stamp", () => {
  const workRoot = "C:\\Users\\PC\\Desktop\\work";
  const WID = "sess-win-1";

  test("a hung page is detached before the next target is opened", async () => {
    const order: string[] = [];
    const submit = createCdpSubmitter(deps({
      windowId: WID,
      callTimeoutMs: 40,
      fetchJson: async () => [
        { type: "page", title: "Cursor Settings — other", webSocketDebuggerUrl: "ws://hung" },
        { type: "page", title: "unrelated - Cursor - Modified", webSocketDebuggerUrl: "ws://stamped" },
      ],
      connect: async (wsUrl) => {
        order.push(`open:${wsUrl}`);
        if (wsUrl === "ws://hung") {
          return {
            call() { return new Promise(() => {}); },
            close() { order.push("close:hung"); },
          };
        }
        if (!order.includes("close:hung")) throw new Error("hung debugger still attached");
        return stampSession({ stamp: WID });
      },
    }));
    const started = Date.now();
    expect((await submit(workRoot, "hi")).ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(order[0]).toBe("open:ws://hung");
    expect(order).toContain("close:hung");
  });

  test("stamp hit wins even when title has no folder (priority over v1)", async () => {
    const logs = new Map<string, CallLog[]>();
    const submit = createCdpSubmitter(deps({
      windowId: WID,
      fetchJson: async () => [
        { type: "page", title: "Cursor Agents", webSocketDebuggerUrl: "ws://agents" },
        { type: "page", title: "unrelated - Cursor - Modified", webSocketDebuggerUrl: "ws://stamped" },
      ],
      connect: async (wsUrl) => {
        const log: CallLog[] = [];
        logs.set(wsUrl, log);
        return stampSession({
          stamp: wsUrl === "ws://stamped" ? WID : null,
          log,
        });
      },
    }));
    expect((await submit(workRoot, "hi")).ok).toBe(true);
    expect(logs.get("ws://stamped")?.some((c) => c.method === "Input.insertText")).toBe(true);
    expect(logs.get("ws://agents")?.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("two pages with the same stamp → WINDOW_TARGET_AMBIGUOUS and no inject", async () => {
    const logs: CallLog[] = [];
    let connected = 0;
    const submit = createCdpSubmitter(deps({
      windowId: WID,
      fetchJson: async () => [
        { type: "page", title: "Cursor Agents", webSocketDebuggerUrl: "ws://one" },
        { type: "page", title: "unrelated - Cursor - Modified", webSocketDebuggerUrl: "ws://two" },
      ],
      connect: async () => {
        connected += 1;
        return stampSession({ stamp: WID, log: logs });
      },
    }));
    expect(await submit(workRoot, "hi")).toEqual({ ok: false, reason: "WINDOW_TARGET_AMBIGUOUS" });
    expect(connected).toBe(2);
    expect(logs.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("title-unique page already stamped by another window is not stolen", async () => {
    const logs = new Map<string, CallLog[]>();
    const submit = createCdpSubmitter(deps({
      windowId: "sess-new",
      fetchJson: async () => [
        { type: "page", title: "Cursor Settings — desk", webSocketDebuggerUrl: "ws://busy" },
        { type: "page", title: "armada-open-desk (Workspace)", webSocketDebuggerUrl: "ws://new" },
      ],
      connect: async (wsUrl) => {
        const log: CallLog[] = [];
        logs.set(wsUrl, log);
        return stampSession({
          stamp: wsUrl === "ws://busy" ? "sess-busy" : null,
          evalResults: ["OK", "OK", "OK"],
          log,
        });
      },
    }));
    const r = await submit("/Users/apple/Desktop/desk", "测试你好：v2");
    expect(r).toEqual({ ok: false, reason: "WINDOW_TARGET_NOT_FOUND" });
    expect(logs.get("ws://busy")?.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("two same-folder pages: inject the unstamped one, not the already-stamped sibling", async () => {
    const logs = new Map<string, CallLog[]>();
    const submit = createCdpSubmitter(deps({
      windowId: "sess-new",
      fetchJson: async () => [
        { type: "page", title: "a.ts — desk", webSocketDebuggerUrl: "ws://busy" },
        { type: "page", title: "b.ts — desk", webSocketDebuggerUrl: "ws://new" },
      ],
      connect: async (wsUrl) => {
        const log: CallLog[] = [];
        logs.set(wsUrl, log);
        return stampSession({
          stamp: wsUrl === "ws://busy" ? "sess-busy" : null,
          evalResults: ["OK", "OK", "OK"],
          log,
        });
      },
    }));
    expect((await submit("/Users/apple/Desktop/desk", "v2")).ok).toBe(true);
    expect(logs.get("ws://new")?.some((c) => c.method === "Input.insertText")).toBe(true);
    expect(logs.get("ws://busy")?.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("Untitled (Workspace) is not an inject target", async () => {
    const logs = new Map<string, CallLog[]>();
    const submit = createCdpSubmitter(deps({
      windowId: "0e3307cd-72b5-4412-aa9f-ddd58f410ef81789978151988",
      fetchJson: async () => [
        { type: "page", title: "Cursor Settings — desk", webSocketDebuggerUrl: "ws://busy" },
        { type: "page", title: "Untitled (Workspace)", webSocketDebuggerUrl: "ws://dup" },
      ],
      connect: async (wsUrl) => {
        const log: CallLog[] = [];
        logs.set(wsUrl, log);
        return stampSession({
          stamp: wsUrl === "ws://busy" ? "7fa4d650-4f1d-45f6-8ee6-ea5bc6a2afe31789978034875" : null,
          evalResults: ["OK", "OK", "OK"],
          log,
        });
      },
    }));
    expect(await submit("/Users/apple/Desktop/desk", "测试：10s后回复我，v2")).toEqual({
      ok: false, reason: "WINDOW_TARGET_NOT_FOUND",
    });
    expect(logs.get("ws://dup")?.some((c) => c.method === "Input.insertText")).toBeFalsy();
    expect(logs.get("ws://busy")?.some((c) => c.method === "Input.insertText")).toBeFalsy();
  });

  test("Untitled (Workspace) pages are ignored", async () => {
    const submit = createCdpSubmitter(deps({
      windowId: "sess-new",
      fetchJson: async () => [
        { type: "page", title: "Untitled (Workspace)", webSocketDebuggerUrl: "ws://a" },
        { type: "page", title: "Untitled (Workspace)", webSocketDebuggerUrl: "ws://b" },
      ],
      connect: async () => stampSession({ stamp: null, evalResults: ["OK", "OK", "OK"] }),
    }));
    expect(await submit("/Users/apple/Desktop/desk", "v2")).toEqual({
      ok: false, reason: "WINDOW_TARGET_NOT_FOUND",
    });
  });

  test("unstamped desk (Workspace) page is used when the folder window is already stamped", async () => {
    const logs = new Map<string, CallLog[]>();
    const submit = createCdpSubmitter(deps({
      windowId: "sess-new",
      fetchJson: async () => [
        { type: "page", title: "Cursor Settings — desk", webSocketDebuggerUrl: "ws://busy" },
        { type: "page", title: "desk (Workspace)", webSocketDebuggerUrl: "ws://new" },
      ],
      connect: async (wsUrl) => {
        const log: CallLog[] = [];
        logs.set(wsUrl, log);
        return stampSession({
          stamp: wsUrl === "ws://busy" ? "sess-busy" : null,
          evalResults: ["OK", "OK", "OK"],
          log,
        });
      },
    }));
    expect((await submit("/Users/apple/Desktop/desk", "v2")).ok).toBe(true);
    expect(logs.get("ws://new")?.some((c) => c.method === "Input.insertText")).toBe(true);
    expect(logs.get("ws://busy")?.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("windowId set, no stamp, dirty title still v1-matches and writes stamp", async () => {
    const log: CallLog[] = [];
    const closed = { n: 0 };
    let connects = 0;
    const submit = createCdpSubmitter(deps({
      windowId: WID,
      fetchJson: async () => [{
        type: "page",
        title: "SKILL.md - work - Cursor - Modified",
        webSocketDebuggerUrl: "ws://work",
      }],
      connect: async () => {
        connects += 1;
        return stampSession({ stamp: null, evalResults: ["OK", "OK", "OK"], log, closed });
      },
    }));
    expect((await submit(workRoot, "hi")).ok).toBe(true);
    const writes = log.filter((c) =>
      c.method === "Runtime.evaluate" && /setAttribute/.test(String(c.params?.expression ?? ""))
      && String(c.params?.expression ?? "").includes(STAMP_ATTR));
    expect(writes.length).toBeGreaterThan(0);
    expect(connects).toBeGreaterThanOrEqual(1);
  });

  test("no windowId, Untracked title is v1 title-match not stamp", async () => {
    const log: CallLog[] = [];
    let connected = 0;
    const submit = createCdpSubmitter(deps({
      fetchJson: async () => [{
        type: "page",
        title: "SKILL.md - work - Cursor - Untracked",
        webSocketDebuggerUrl: "ws://work",
      }],
      connect: async () => {
        connected += 1;
        return mockSession(["OK", "OK", "OK"], log);
      },
    }));
    expect((await submit(workRoot, "hi")).ok).toBe(true);
    expect(connected).toBe(1);
    expect(log.some((c) => String(c.params?.expression ?? "").includes(STAMP_ATTR))).toBe(false);
  });
});

describe("createImagePaster", () => {
  test("clipboard throw is CLIPBOARD_TIMEOUT not CDP_EVAL_FAIL", async () => {
    const paste = createImagePaster(deps({ connect: async () => mockSession(["OK"], []) }));
    const r = await paste(
      "/Users/x/armada-test-ws",
      "hi",
      [{ bytes: Buffer.from("x"), mime: "image/png" }],
      async () => { throw new Error("CLIPBOARD_TIMEOUT"); },
      true,
    );
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("CLIPBOARD_TIMEOUT");
  });

  test("chip count never reaches N → CHIP_COUNT and no Enter", async () => {
    const log: CallLog[] = [];
    const paste = createImagePaster(deps({ connect: async () => mockSession(["OK", "0"], log) }));
    const r = await paste("/Users/x/armada-test-ws", "hi", [{ bytes: Buffer.from("x"), mime: "image/png" }], () => {}, true);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("CHIP_COUNT");
    expect(log.some((c) => c.method === "Input.insertText")).toBe(false);
  });

  test("already counted chips skip extra Cmd+V", async () => {
    const log: CallLog[] = [];
    const paste = createImagePaster(deps({
      connect: async () => mockSession(["OK", "1", "OK", "OK"], log),
    }));
    const r = await paste("/Users/x/armada-test-ws", "看图", [{ bytes: Buffer.from("x"), mime: "image/png" }], () => {}, true);
    expect(r.ok).toBe(true);
    expect(log.filter((c) => c.method === "Input.dispatchKeyEvent")).toHaveLength(0);
    expect(log.find((c) => c.method === "Input.insertText")?.params?.text).toBe("看图");
  });

  test("chips then prompt then Enter; paste uses dispatchKeyEvent not insertText for the image", async () => {
    const log: CallLog[] = [];
    const paste = createImagePaster(deps({
      connect: async () => mockSession(["OK", "0", "OK", "1", "OK", "OK"], log),
    }));
    const r = await paste("/Users/x/armada-test-ws", "看图", [{ bytes: Buffer.from("x"), mime: "image/png" }], () => {}, true);
    expect(r.ok).toBe(true);
    expect(log.filter((c) => c.method === "Input.dispatchKeyEvent")).toHaveLength(2);
    const pasteDown = log.find((c) => c.method === "Input.dispatchKeyEvent" && c.params?.type === "keyDown" && c.params?.key === "v");
    expect(pasteDown?.params?.commands).toEqual(["paste"]);
    const insert = log.find((c) => c.method === "Input.insertText");
    expect(insert?.params?.text).toBe("看图");
  });

  test("cancel during image paste returns CANCELLED and does not Enter", async () => {
    const log: CallLog[] = [];
    const paste = createImagePaster(deps({
      connect: async () => mockSession(["OK", "0", "OK", "1", "OK", "OK"], log),
    }));
    const r = await paste(
      "/Users/x/armada-test-ws",
      "看图",
      [{ bytes: Buffer.from("x"), mime: "image/png" }],
      () => {},
      true,
      () => log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "v"),
    );
    expect(r).toEqual({ ok: false, reason: "CANCELLED" });
    expect(log.find((c) => c.method === "Input.insertText")).toBeUndefined();
  });

  test("附图后的多行提示词同样按行写入", async () => {
    const log: CallLog[] = [];
    const paste = createImagePaster(deps({
      connect: async () => mockSession(["OK", "1", "OK", "OK"], log),
    }));
    const r = await paste("/Users/x/armada-test-ws", "第一行\n第二行", [{ bytes: Buffer.from("x"), mime: "image/png" }], () => {}, false);
    expect(r.ok).toBe(true);
    expect(log.filter((c) => c.method === "Input.insertText").map((c) => c.params?.text)).toEqual(["第一行", "第二行"]);
    expect(log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter" && c.params?.modifiers === 8)).toHaveLength(2);
  });
});

describe("createComposerFinisher", () => {
  test("文件芯片之后的多行提示词按行写入再校验", async () => {
    const log: CallLog[] = [];
    const finish = createComposerFinisher(deps({ connect: async () => mockSession(["OK", "OK", "OK"], log) }));
    const r = await finish("/Users/x/armada-test-ws", "生成一个插件\n约束：", true);
    expect(r.ok).toBe(true);
    expect(log.filter((c) => c.method === "Input.insertText").map((c) => c.params?.text)).toEqual(["生成一个插件", "约束："]);
    expect(log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.modifiers === 8)).toHaveLength(2);
  });
});

describe("createFileMentionPaster", () => {
  test("NO_MENU then OK still mentions (Windows typeahead is slow)", async () => {
    const paste = createFileMentionPaster(deps({
      connect: async () => mockSession(["OK", "NO_MENU", "NO_MENU", "OK", 1]),
    }));
    const r = await paste("/Users/x/armada-test-ws", ["eb022972-2026-09-17.aioncore.log"]);
    expect(r).toEqual({ ok: true });
  });

  test("menu never appears → MENTION_CLICK:NO_MENU", async () => {
    const paste = createFileMentionPaster(deps({
      connect: async () => mockSession(["OK", "NO_MENU"]),
    }));
    const r = await paste("/Users/x/armada-test-ws", ["notes.txt"]);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("MENTION_CLICK:NO_MENU");
  });

  test("NO_MENU for a full poll then OK on retype still mentions", async () => {
    const log: CallLog[] = [];
    const paste = createFileMentionPaster(deps({
      connect: async () => mockSession(["OK", ...Array(8).fill("NO_MENU"), "OK", "OK", 1], log),
    }));
    const r = await paste("/Users/x/armada-test-ws", ["notes.txt"]);
    expect(r).toEqual({ ok: true });
    const inserted = log.filter((c) => c.method === "Input.insertText").map((c) => c.params?.text);
    expect(inserted).toEqual(["@", "notes.txt", "@", "notes.txt"]);
    const backs = log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Backspace");
    expect(backs).toHaveLength(0);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "a")).toBe(false);
  });

  test("chip count stays 0 for one poll then 1 after the single wait", async () => {
    const sleeps: number[] = [];
    const paste = createFileMentionPaster(deps({
      connect: async () => mockSession(["OK", "OK", 0, 0, 0, 0, 0, 1]),
      sleep: async (ms: number) => { sleeps.push(ms); },
    }));
    const r = await paste("/Users/x/armada-test-ws", ["notes.txt"]);
    expect(r).toEqual({ ok: true });
    expect(sleeps.filter((ms) => ms === 10_000)).toHaveLength(1);
  });

  test("retype clears with Ctrl+A after bare backspace leaves the query", async () => {
    // 2026-09-28 PF39WTSM：Escape 后焦点在 xterm-helper-textarea。
    // 即使焦点回到 composer，25 次裸 Backspace 仍留下 "@armada-idx-1790575201525"。
    // Ctrl+A（modifiers 2）加一次 Backspace 才清空。选择器返回 NO_QUERY 时走这条。
    const log: CallLog[] = [];
    const paste = createFileMentionPaster(deps({
      connect: async () => mockSession(["OK", ...Array(8).fill("NO_MENU"), "NO_QUERY", "OK", 1], log),
    }));
    const r = await paste("/Users/x/armada-test-ws", ["notes.txt"]);
    expect(r).toEqual({ ok: true });
    const meta = process.platform === "win32" ? 2 : 4;
    const selectAll = log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "a" && c.params?.modifiers === meta);
    expect(selectAll).toHaveLength(2);
    const backs = log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Backspace");
    expect(backs).toHaveLength(2);
    expect(log.filter((c) => c.method === "Input.insertText").map((c) => c.params?.text)).toEqual(["@", "notes.txt", "@", "notes.txt"]);
  });

  test("two menu rows for one filename fail closed and do not retype", async () => {
    const log: CallLog[] = [];
    const sleeps: number[] = [];
    const paste = createFileMentionPaster(deps({
      connect: async () => mockSession(["OK", "AMBIGUOUS"], log),
      sleep: async (ms: number) => { sleeps.push(ms); },
    }));
    const r = await paste("/Users/x/armada-test-ws", ["notes.txt"]);
    expect(r).toEqual({ ok: false, reason: "MENTION_CLICK:AMBIGUOUS" });
    expect(log.filter((c) => c.method === "Input.insertText").map((c) => c.params?.text)).toEqual(["@", "notes.txt"]);
    expect(sleeps.filter((ms) => ms === 10_000)).toHaveLength(0);
    const meta = process.platform === "win32" ? 2 : 4;
    const selectAll = log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "a" && c.params?.modifiers === meta);
    expect(selectAll).toHaveLength(2);
    const backs = log.filter((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Backspace");
    expect(backs).toHaveLength(2);
  });
});

function mentionMenu(rows: string[]) {
  const items = rows.map((text) => ({
    innerText: text,
    clicked: false,
    click() { this.clicked = true; },
    dispatchEvent() { return true; },
  }));
  const menu = {
    querySelectorAll(sel: string) {
      if (sel === "[class*='menu-item'], [role='option']") return items;
      return [];
    },
  };
  return {
    items,
    querySelector(sel: string) {
      if (sel === ".mentions-menu") return menu;
      return null;
    },
  };
}

function clickMention(rows: string[], needle: string) {
  const document = mentionMenu(rows);
  const MouseEvent = class {
    constructor(public type: string, public init?: unknown) {}
  };
  const fn = new Function("document", "MouseEvent", `return (${COMPOSER_CLICK_FILE_MENTION_JS});`)(document, MouseEvent);
  return { result: String(fn(needle)), items: document.items };
}

describe("file mention menu click", () => {
  test("path basename matches and a longer name that only contains the needle does not", () => {
    const { result, items } = clickMention(
      ["other-notes.txt", ".armada/inbox/run/notes.txt"],
      "notes.txt",
    );
    expect(result).toBe("OK");
    expect(items[0].clicked).toBe(false);
    expect(items[1].clicked).toBe(true);
  });

  test("two rows with the same filename do not click", () => {
    const { result, items } = clickMention(
      ["notes.txt", "docs/notes.txt"],
      "notes.txt",
    );
    expect(result).toBe("AMBIGUOUS");
    expect(items.every((item) => item.clicked === false)).toBe(true);
  });

  test("Windows typeahead-item is the click target and the side preview is not", () => {
    // 2026-09-28 PF39WTSM 菜单开着时的 DOM。点 #typeahead-item-0 后出现
    // span.mention[data-typeahead-type=file]。侧栏 .clickable 是反斜杠路径，不能当第二项。
    const needle = "dc3baa26-2026-09-21.aioncore.log";
    const item = {
      id: "typeahead-item-0",
      innerText: `${needle}\n.armada/inbox/r-92c93860-4fba-4ca3-acb3-06d54f5142f0`,
      clicked: false,
      click() { this.clicked = true; },
      dispatchEvent() { return true; },
    };
    const preview = {
      className: "clickable",
      innerText: `.armada\\inbox\\r-92c93860-4fba-4ca3-acb3-06d54f5142f0\\${needle}`,
      clicked: false,
      click() { this.clicked = true; },
      dispatchEvent() { return true; },
    };
    const menu = {
      className: " typeahead-popover mentions-menu",
      querySelectorAll(sel: string) {
        if (sel === "[id^='typeahead-item']") return [item];
        if (sel === "[class*='menu-item'], [role='option']") return [];
        return [];
      },
    };
    const anchor = {
      id: "typeahead-menu",
      className: "lookahead-anchor-element",
      querySelectorAll(sel: string) {
        if (sel === "[id^='typeahead-item']") return [item];
        return [];
      },
    };
    const document = {
      querySelector(sel: string) {
        if (sel === ".mentions-menu") return menu;
        if (sel === "#typeahead-menu") return anchor;
        return null;
      },
    };
    const MouseEvent = class {
      constructor(public type: string, public init?: unknown) {}
    };
    const fn = new Function("document", "MouseEvent", `return (${COMPOSER_CLICK_FILE_MENTION_JS});`)(document, MouseEvent);
    expect(String(fn(needle))).toBe("OK");
    expect(item.clicked).toBe(true);
    expect(preview.clicked).toBe(false);
  });
});

const FIXTURE_TEXT = "Questions 1 of 1 1. 这是本机验证用的 Questions 框。请任选一项并点 Continue；后台正在用 CDP 抓 DOM。 A 选项 A（验证单选） B 选项 B C Skip 也行，只要框出现过 D Skip Esc Continue ⏎";

function mockAskDoc(letters: string[], selected?: string, innerText = FIXTURE_TEXT, composerId?: string, ariaByLetter: Record<string, string> = {}) {
  const btns = letters.map((L) => ({
    innerText: L,
    className: L === selected
      ? "composer-questionnaire-toolbar-option-letter composer-questionnaire-toolbar-option-letter-selected"
      : "composer-questionnaire-toolbar-option-letter",
    focused: false,
    clicked: false,
    focus() { this.focused = true; },
    click() { this.clicked = true; },
    getAttribute(name: string) {
      if (name === "aria-label") return ariaByLetter[L] ?? null;
      return null;
    },
  }));
  const bar: {
    className: string;
    innerText: string;
    parentElement: { getAttribute: (name: string) => string | null; parentElement: null } | null;
    querySelectorAll: (sel: string) => typeof btns | [];
    scrollIntoView: () => void;
  } = {
    className: "composer-questionnaire-toolbar",
    innerText,
    parentElement: composerId
      ? {
        getAttribute(name: string) { return name === "data-composer-id" ? composerId : null; },
        parentElement: null,
      }
      : null,
    querySelector(sel: string) {
      if (sel === "button.composer-questionnaire-toolbar-option-letter") return btns[0] ?? null;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "button.composer-questionnaire-toolbar-option-letter") return btns;
      return [];
    },
    scrollIntoView() {},
  };
  return {
    btns,
    querySelector(sel: string) {
      if (sel === ".composer-questionnaire-toolbar") return bar;
      return null;
    },
    querySelectorAll() { return []; },
  };
}

function runAskInspect(letters: string[], composerId?: string, ariaByLetter?: Record<string, string>) {
  const document = mockAskDoc(letters, "A", FIXTURE_TEXT, composerId, ariaByLetter);
  const fn = new Function("document", `return (${ASK_INSPECT_JS});`)(document);
  return { result: fn() as { present: boolean; prompt: string; conversation_id?: string; options: { id: string; label: string; text: string }[]; skip_unidentified?: boolean }, btns: document.btns };
}

function runAskClick(letters: string[], letter: string) {
  const document = mockAskDoc(letters);
  const fn = new Function("document", `return (${ASK_CLICK_LETTER_JS});`)(document);
  return { result: String(fn(letter)), btns: document.btns };
}

/** Cursor workbench: Skip is `.composer-skip-button`; Other is letter + textarea, not the last Skip letter. */
function currentCursorAskDoc() {
  const skip = { className: "composer-skip-button", innerText: "Skip" };
  const letters = ["A", "B", "C", "D"].map((L, i) => {
    const freeform = i === 3;
    const parent = {
      className: freeform
        ? "composer-questionnaire-toolbar-option composer-questionnaire-toolbar-option-freeform"
        : "composer-questionnaire-toolbar-option",
      parentElement: null as { className: string; parentElement: null } | null,
    };
    const btn = {
      innerText: L,
      className: "composer-questionnaire-toolbar-option-letter",
      parentElement: parent,
      focused: false,
      clicked: false,
      focus() { this.focused = true; },
      click() { this.clicked = true; },
      getAttribute() { return null; },
    };
    return btn;
  });
  const textarea = {
    className: "composer-questionnaire-toolbar-freeform-input",
    placeholder: "Other...",
    focused: false,
    focus() { this.focused = true; },
    parentElement: letters[3]!.parentElement,
  };
  (letters[3]!.parentElement as { querySelector?: (sel: string) => unknown }).querySelector = (sel: string) => {
    if (sel === "button.composer-questionnaire-toolbar-option-letter") return letters[3];
    if (sel === "textarea.composer-questionnaire-toolbar-freeform-input") return textarea;
    return null;
  };
  const bar = {
    className: "composer-questionnaire-toolbar",
    innerText: "Questions 1 of 1 1. 你接受哪条？ A 合同 B spawn-plan C 再讲清楚 D Other... Skip Esc Continue",
    parentElement: null,
    querySelector(sel: string) {
      if (sel === ".composer-skip-button") return skip;
      if (sel === "textarea.composer-questionnaire-toolbar-freeform-input") return textarea;
      if (sel === "button.composer-questionnaire-toolbar-option-letter") return letters[0];
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "button.composer-questionnaire-toolbar-option-letter") return letters;
      return [];
    },
    scrollIntoView() {},
  };
  return {
    btns: letters,
    textarea,
    querySelector(sel: string) {
      if (sel === ".composer-questionnaire-toolbar") return bar;
      return null;
    },
    querySelectorAll() { return []; },
  };
}

function runCurrentCursorAskInspect() {
  const document = currentCursorAskDoc();
  const fn = new Function("document", `return (${ASK_INSPECT_JS});`)(document);
  return {
    result: fn() as {
      present: boolean;
      options: { id: string; label: string; text: string; freeform?: boolean }[];
      skip_unidentified?: boolean;
    },
    btns: document.btns,
  };
}

function runAskClickOnDoc(document: ReturnType<typeof currentCursorAskDoc>, letter: string) {
  const fn = new Function("document", `return (${ASK_CLICK_LETTER_JS});`)(document);
  return { result: String(fn(letter)), btns: document.btns };
}

describe("AskQuestion toolbar JS", () => {
  test("repeated letters split into one question each and the second A is clickable", () => {
    const text = "Questions 1. 第一题 A 甲 B 乙 2. 第二题 A 丙 B 丁 Skip Esc Continue";
    const document = mockAskDoc(["A", "B", "A", "B", "Skip"], undefined, text);
    const inspect = (new Function("document", `return (${ASK_INSPECT_JS});`)(document) as () => {
      questions: { id: string; prompt: string; options: { id: string; text: string }[] }[];
    })();
    expect(inspect.questions).toHaveLength(2);
    expect(inspect.questions[0]?.options.map((o) => o.id)).toEqual(["a", "b"]);
    expect(inspect.questions[0]?.options[0]?.text).toBe("甲");
    expect(inspect.questions[0]?.options[1]?.text).toBe("乙");
    expect(inspect.questions[1]?.options.map((o) => o.text)).toEqual(["丙", "丁"]);
    expect(inspect.questions[0]?.prompt).toContain("第一题");
    expect(inspect.questions[1]?.prompt).toContain("第二题");
    const click = new Function("document", `return (${ASK_CLICK_LETTER_JS});`)(document) as (letter: string, index: number) => string;
    expect(click("A", 1)).toBe("OK");
    expect(document.btns[0]?.clicked).toBe(false);
    expect(document.btns[2]?.clicked).toBe(true);
  });

  test("multi-question Other is not the next prompt or Skip chrome", () => {
    const text = "Questions 1 of 2 1. Cursor 或 ChatGPT 没开着的时候，中台要做什么？ A 中台负责拉起 B 只读已经打开 C 列表里两边都留着 D 2. 带 Codex 前缀的一行，里面是什么？ A 最近项目 B 模式写进名字 C 只列项目 D Skip Esc Continue";
    const skip = { className: "composer-skip-button", innerText: "Skip" };
    const letters = ["A", "B", "C", "D", "A", "B", "C", "D"].map((L, i) => {
      const freeform = i === 3 || i === 7;
      const parent = {
        className: freeform
          ? "composer-questionnaire-toolbar-option composer-questionnaire-toolbar-option-freeform"
          : "composer-questionnaire-toolbar-option",
        parentElement: null as { className: string; querySelector: (sel: string) => unknown; parentElement: null } | null,
        querySelector(sel: string) { return sel.includes("freeform-input") ? null : null; },
      };
      return {
        innerText: L,
        className: "composer-questionnaire-toolbar-option-letter",
        parentElement: parent,
        click() {},
        getAttribute() { return null; },
      };
    });
    const areas = [3, 7].map((i) => {
      const area = { className: "composer-questionnaire-toolbar-freeform-input", focused: false, focus() { this.focused = true; } };
      const parent = letters[i]!.parentElement as { querySelector: (sel: string) => unknown };
      parent.querySelector = (sel: string) => sel.includes("freeform-input") ? area : null;
      return area;
    });
    const bar = {
      className: "composer-questionnaire-toolbar",
      innerText: text,
      parentElement: null,
      querySelector(sel: string) {
        if (sel === ".composer-skip-button") return skip;
        if (sel === "textarea.composer-questionnaire-toolbar-freeform-input") return areas[0];
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "button.composer-questionnaire-toolbar-option-letter") return letters;
        return [];
      },
    };
    const document = {
      querySelector(sel: string) {
        if (sel === ".composer-questionnaire-toolbar") return bar;
        return null;
      },
      querySelectorAll() { return []; },
    };
    const inspect = (new Function("document", `return (${ASK_INSPECT_JS});`)(document) as () => {
      questions: { prompt: string; options: { id: string; text: string; freeform?: boolean }[] }[];
    })();
    expect(inspect.questions).toHaveLength(2);
    expect(inspect.questions[0]?.prompt).toContain("没开着");
    expect(inspect.questions[0]?.options.map((o) => o.text)).toEqual(["中台负责拉起", "只读已经打开", "列表里两边都留着", "Other..."]);
    expect(inspect.questions[0]?.options[3]?.freeform).toBe(true);
    expect(inspect.questions[1]?.prompt).toContain("带 Codex");
    expect(inspect.questions[1]?.prompt).not.toBe("Question 2");
    expect(inspect.questions[1]?.options.map((o) => o.text)).toEqual(["最近项目", "模式写进名字", "只列项目", "Other..."]);
    expect(inspect.questions[1]?.options[3]?.freeform).toBe(true);
    const focus = new Function("document", `return (${ASK_FOCUS_FREEFORM_JS});`)(document) as (index: number) => string;
    expect(focus(1)).toBe("OK");
    expect(areas[0]?.focused).toBe(false);
    expect(areas[1]?.focused).toBe(true);
  });

  test("inspect drops the Skip letter and keeps A/B/C from the CDP fixture", () => {
    const { result } = runAskInspect(["A", "B", "C", "Skip"]);
    expect(result.present).toBe(true);
    expect(result.options.map((o) => o.id)).toEqual(["a", "b", "c"]);
    expect(result.skip_unidentified).toBeFalsy();
    expect(result.prompt).toContain("这是本机验证用的 Questions 框");
    expect(result.options[0]?.text).toContain("选项 A");
  });

  test("inspect with one letter button keeps that option", () => {
    const { result } = runAskInspect(["A"]);
    expect(result.present).toBe(true);
    expect(result.options.map((o) => o.id)).toEqual(["a"]);
    expect(result.skip_unidentified).toBeFalsy();
  });

  test("inspect identifies Skip by aria-label when innerText is not Skip", () => {
    const { result } = runAskInspect(["A", "B", "C"], undefined, { B: "Skip this question" });
    expect(result.options.map((o) => o.id)).toEqual(["a", "c"]);
    expect(result.skip_unidentified).toBeFalsy();
  });

  test("inspect without skip button or Skip text drops the last letter", () => {
    const { result } = runAskInspect(["A", "B"]);
    expect(result.options.map((o) => o.id)).toEqual(["a"]);
    expect(result.skip_unidentified).toBeFalsy();
  });

  test("inspect returns data-composer-id from the owning composer-bar", () => {
    const { result } = runAskInspect(["A", "B", "C", "D"], "15eba46c-1011-44b3-9535-f00596728279");
    expect(result.present).toBe(true);
    expect(result.conversation_id).toBe("15eba46c-1011-44b3-9535-f00596728279");
  });

  test("Windows portal toolbar: cid comes from the unique visible composer input", () => {
    const cid = "ca3d4388-990d-44cc-bb43-b472bee8812c";
    const bar = {
      className: "composer-questionnaire-toolbar",
      innerText: "Questions 1 of 1 1. 这批修复你更想先落地哪一层？ A x B y C z D w Skip Esc Continue",
      parentElement: { getAttribute: () => null, parentElement: null },
      querySelectorAll(sel: string) {
        if (sel === "button.composer-questionnaire-toolbar-option-letter") {
          return ["A", "B", "C", "D", "Skip"].map((L) => ({ innerText: L }));
        }
        return [];
      },
    };
    const input = {
      innerText: "",
      offsetWidth: 120,
      offsetHeight: 40,
      parentElement: {
        getAttribute(name: string) { return name === "data-composer-id" ? cid : null; },
        parentElement: null,
      },
    };
    const document = {
      querySelector(sel: string) {
        if (sel === ".composer-questionnaire-toolbar") return bar;
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "[data-composer-id]") return [input.parentElement];
        if (sel.includes("tiptap") || sel.includes("aislash-editor-input")) return [input];
        return [];
      },
    };
    (input.parentElement as { contains?: (n: unknown) => boolean }).contains = () => false;
    const fn = new Function("document", `return (${ASK_INSPECT_JS});`)(document);
    const result = fn() as { present: boolean; conversation_id: string; options: { id: string }[] };
    expect(result.present).toBe(true);
    expect(result.conversation_id).toBe(cid);
  });

  test("two visible composer cids with a portaled toolbar stay empty (no last-key)", () => {
    const mkInput = (cid: string) => {
      const parent = {
        getAttribute(name: string) { return name === "data-composer-id" ? cid : null; },
        parentElement: null,
        contains: () => false,
      };
      return {
        innerText: "hi",
        offsetWidth: 100,
        offsetHeight: 20,
        parentElement: parent,
      };
    };
    const a = mkInput("cid-a");
    const b = mkInput("cid-b");
    const bar = {
      innerText: "Questions 1 of 1 1. q A x B y Skip Esc Continue",
      parentElement: null,
      querySelectorAll(sel: string) {
        if (sel === "button.composer-questionnaire-toolbar-option-letter") return [{ innerText: "A" }, { innerText: "B" }, { innerText: "Skip" }];
        return [];
      },
    };
    const document = {
      querySelector(sel: string) {
        if (sel === ".composer-questionnaire-toolbar") return bar;
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "[data-composer-id]") return [a.parentElement, b.parentElement];
        if (sel.includes("tiptap") || sel.includes("aislash-editor-input")) return [a, b];
        return [];
      },
    };
    const fn = new Function("document", `return (${ASK_INSPECT_JS});`)(document);
    const result = fn() as { conversation_id: string };
    expect(result.conversation_id).toBe("");
  });

  test("click B hits B; D is Skip and must not be clicked", () => {
    const b = runAskClick(["A", "B", "C", "D"], "B");
    expect(b.result).toBe("OK");
    expect(b.btns[1]?.clicked).toBe(true);
    const d = runAskClick(["A", "B", "C", "D"], "D");
    expect(d.result).toBe("NO_LETTER");
    expect(d.btns[3]?.clicked).toBe(false);
  });

  test("current Cursor: Skip is composer-skip-button; D freeform letter is a real option", () => {
    const { result, btns } = runCurrentCursorAskInspect();
    expect(result.present).toBe(true);
    expect(result.options.map((o) => o.id)).toEqual(["a", "b", "c", "d"]);
    expect(result.options[3]).toMatchObject({ id: "d", label: "D", freeform: true });
    expect(result.options.slice(0, 3).every((o) => o.freeform !== true)).toBe(true);
    expect(result.skip_unidentified).toBeFalsy();
    const clickD = runAskClickOnDoc(currentCursorAskDoc(), "D");
    expect(clickD.result).toBe("OK");
    expect(btns[3]?.clicked || clickD.btns[3]?.clicked).toBe(true);
  });
});

describe("AskQuestion CDP driver", () => {
  test("inspect: fetchJson throw is unknown not absent", async () => {
    const driver = createAskQuestionDriver(deps({
      fetchJson: async () => { throw new Error("ECONNREFUSED"); },
    }));
    expect(await driver.inspect("/Users/x/armada-test-ws")).toEqual({
      unknown: true, reason: "CDP_UNREACHABLE",
    });
  });

  test("inspect: connect throw is unknown not absent", async () => {
    const driver = createAskQuestionDriver(deps({
      connect: async () => { throw new Error("boom"); },
    }));
    const hit = await driver.inspect("/Users/x/armada-test-ws");
    expect(hit).toMatchObject({ unknown: true });
    expect(hit).not.toEqual({ present: false });
  });

  test("inspect: eval throw is unknown not absent", async () => {
    const driver = createAskQuestionDriver(deps({
      connect: async () => ({
        async call() { throw new Error("eval fail"); },
        close() {},
      }),
    }));
    const hit = await driver.inspect("/Users/x/armada-test-ws");
    expect(hit).toMatchObject({ unknown: true });
    expect(hit).not.toEqual({ present: false });
  });

  test("inspect: a hung evaluate times out as unknown and releases the session", async () => {
    let closed = false;
    const driver = createAskQuestionDriver(deps({
      callTimeoutMs: 40,
      connect: async () => ({
        call() { return new Promise(() => {}); },
        close() { closed = true; },
      }),
    }));
    const hit = await driver.inspect("/Users/x/armada-test-ws");
    expect(hit).toEqual({ unknown: true, reason: "CDP_CALL_TIMEOUT" });
    expect(closed).toBe(true);
  });

  test("inspect: a hung window-stamp read is skipped so the poll can return", async () => {
    const driver = createAskQuestionDriver(deps({
      windowId: "win-a",
      callTimeoutMs: 40,
      connect: async () => ({
        call() { return new Promise(() => {}); },
        close() {},
      }),
    }));
    const started = Date.now();
    const hit = await driver.inspect("/Users/x/armada-test-ws");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(hit).toMatchObject({ unknown: true });
    expect(hit).not.toEqual({ present: false });
  });

  test("plan inspect maps CDP value through planInspectToAsk(parsePlanInspect)", async () => {
    const raw = {
      present: true,
      filename: "Markdown date line",
      overview: "在任意一份现有 markdown 文件末尾追加一行日期",
      conversation_id: "17ce6eee-b18a-4550-9548-b1b50040ca27",
    };
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession([{ present: false }, raw]),
    }));
    expect(await driver.inspect("/Users/x/armada-test-ws")).toEqual(planInspectToAsk(parsePlanInspect(raw)));
    const src = readFileSync(join(import.meta.dir, "../src/cdpInject.ts"), "utf8");
    expect(src).toMatch(/planInspectToAsk\s*\(\s*parsePlanInspect\s*\(/);
    expect(src).not.toMatch(/prompt:\s*`Created Plan: \$\{filename\}`/);
  });

  test("inspect connect throw plus pending does not resolve via askPollActions", async () => {
    const { askPollActions } = await import("../src/askDetect");
    const driver = createAskQuestionDriver(deps({
      connect: async () => { throw new Error("boom"); },
    }));
    const inspect = await driver.inspect("/Users/x/armada-test-ws");
    const acts = askPollActions(
      new Map([["r-1", { conversationId: "cid-1" }]]),
      new Map([["r-1", "ask-1"]]),
      inspect,
      () => "x",
    );
    expect(acts).toEqual([]);
  });

  test("continue clicks letter then CDP Enter, never composer insertText/ENTER JS", async () => {
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession(["OK", { present: false }], log),
    }));
    const r = await driver.submit("/Users/x/armada-test-ws", "continue", "b");
    expect(r.ok).toBe(true);
    expect(log.some((c) => c.method === "Input.insertText")).toBe(false);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter")).toBe(true);
    const evals = log.filter((c) => c.method === "Runtime.evaluate").map((c) => String(c.params?.expression ?? ""));
    expect(evals.some((e) => e.includes("composer-questionnaire-toolbar-option-letter"))).toBe(true);
    expect(evals.some((e) => e.includes("armadaDraftHit"))).toBe(false);
  });

  test("freeform focuses Other textarea then insertText and Enter, never composer JS", async () => {
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession(["OK", { present: false }], log),
    }));
    const r = await driver.submit("/Users/x/armada-test-ws", "freeform", undefined, undefined, "走平台合同");
    expect(r.ok).toBe(true);
    expect(log.some((c) => c.method === "Input.insertText" && c.params?.text === "走平台合同")).toBe(true);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter")).toBe(true);
    const evals = log.filter((c) => c.method === "Runtime.evaluate").map((c) => String(c.params?.expression ?? ""));
    expect(evals.some((e) => e.includes("composer-questionnaire-toolbar-freeform-input"))).toBe(true);
    expect(evals.some((e) => e.includes("armadaDraftHit"))).toBe(false);
  });

  test("skip clicks composer-skip-button, not Escape first", async () => {
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession(["OK", { present: false }], log),
    }));
    const r = await driver.submit("/Users/x/armada-test-ws", "skip");
    expect(r.ok).toBe(true);
    const evals = log.filter((c) => c.method === "Runtime.evaluate").map((c) => String(c.params?.expression ?? ""));
    expect(evals.some((e) => e.includes("composer-skip-button"))).toBe(true);
    expect(ASK_CLICK_SKIP_JS).toContain("composer-skip-button");
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Escape")).toBe(false);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter")).toBe(false);
  });

  test("skip Escape only when skip button is missing", async () => {
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession(["NO_SKIP", { present: false }], log),
    }));
    const r = await driver.submit("/Users/x/armada-test-ws", "skip");
    expect(r.ok).toBe(true);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Escape")).toBe(true);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter")).toBe(false);
  });

  test("Build clicks plan split-button and does not dispatch Enter", async () => {
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession(["OK", { present: false }], log),
    }));
    const r = await driver.submit("/Users/x/armada-test-ws", "continue", "build", "plan");
    expect(r.ok).toBe(true);
    const evals = log.filter((c) => c.method === "Runtime.evaluate").map((c) => String(c.params?.expression ?? ""));
    expect(evals.some((e) => e.includes("split-button") && e.includes("Build"))).toBe(true);
    expect(evals.some((e) => e.includes("composer-questionnaire-toolbar-option-letter"))).toBe(false);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent")).toBe(false);
  });

  test("kind=plan clicks plan split-button even when letter is not build", async () => {
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession(["OK", { present: false }], log),
    }));
    const r = await driver.submit("/Users/x/armada-test-ws", "continue", "x", "plan");
    expect(r.ok).toBe(true);
    const evals = log.filter((c) => c.method === "Runtime.evaluate").map((c) => String(c.params?.expression ?? ""));
    expect(evals.some((e) => e.includes("split-button") && e.includes("Build"))).toBe(true);
    expect(evals.some((e) => e.includes("composer-questionnaire-toolbar-option-letter"))).toBe(false);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent")).toBe(false);
  });

  test("letter=build without kind clicks Ask letter, not plan split-button", async () => {
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      connect: async () => mockSession(["OK", { present: false }], log),
    }));
    const r = await driver.submit("/Users/x/armada-test-ws", "continue", "build");
    expect(r.ok).toBe(true);
    const evals = log.filter((c) => c.method === "Runtime.evaluate").map((c) => String(c.params?.expression ?? ""));
    expect(evals.some((e) => e.includes("composer-questionnaire-toolbar-option-letter"))).toBe(true);
    expect(evals.some((e) => e.includes("split-button") && e.includes("Build"))).toBe(false);
    expect(log.some((c) => c.method === "Input.dispatchKeyEvent" && c.params?.key === "Enter")).toBe(true);
  });

  test("submit branches on kind===plan, not letter===build", () => {
    const src = readFileSync(join(import.meta.dir, "../src/cdpInject.ts"), "utf8");
    const start = src.indexOf("export function createAskQuestionDriver");
    const driver = src.slice(start, src.indexOf("export type CdpSubmitOpts"));
    expect(driver).toMatch(/kind\s*===\s*["']plan["']/);
    expect(driver).not.toMatch(/toLowerCase\(\)\s*===\s*["']build["']/);
  });

  test("lock held: inspect does not touch the debug port and does not clear a seen ask", async () => {
    const lockPath = join(mkdtempSync(join(tmpdir(), "armada-ask-lock-")), "cdp.lock");
    const held = await acquireCdpLock({ lockPath, timeoutMs: 0, sleep: async () => {} });
    expect(held.ok).toBe(true);
    let fetched = 0;
    let connected = 0;
    const driver = createAskQuestionDriver(deps({
      cdpLockPath: lockPath,
      fetchJson: async () => { fetched += 1; return [PAGE]; },
      connect: async () => { connected += 1; return mockSession([{ present: false }]); },
    }));
    const hit = await driver.inspect("/Users/x/armada-test-ws");
    expect(hit).toMatchObject({ unknown: true });
    expect(fetched).toBe(0);
    expect(connected).toBe(0);
    const acts = askPollMany(
      new Map([["r-1", { conversationId: "cid-1" }]]),
      new Map([["r-1", "ask-1"]]),
      [hit],
      [],
      () => "x",
    );
    expect(acts).toEqual([]);
    if (held.ok) held.release();
  });

  test("remembered debug page is not listed again and ask does not write the stamp", async () => {
    let fetches = 0;
    const urls: string[] = [];
    const log: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      windowId: "win-a",
      fetchJson: async () => {
        fetches += 1;
        return [{ type: "page", title: "note — armada-test-ws", webSocketDebuggerUrl: "ws://kept" }];
      },
      connect: async (url) => {
        urls.push(url);
        return stampSession({ stamp: "win-a", evalResults: [{ present: false }, { present: false }], log });
      },
    }));
    await driver.inspect("/Users/x/armada-test-ws");
    await driver.inspect("/Users/x/armada-test-ws");
    expect(fetches).toBe(1);
    expect(urls).toEqual(["ws://kept", "ws://kept"]);
    expect(log.some((c) => /setAttribute/.test(String(c.params?.expression ?? "")))).toBe(false);
  });

  test("lost remembered page scans once; a failed scan is not repeated on the next tick", async () => {
    let fetches = 0;
    let connects = 0;
    const driver = createAskQuestionDriver(deps({
      windowId: "win-a",
      fetchJson: async () => {
        fetches += 1;
        return [{ type: "page", title: "note — armada-test-ws", webSocketDebuggerUrl: "ws://kept" }];
      },
      connect: async () => {
        connects += 1;
        if (connects === 2) throw new Error("gone");
        return stampSession({ stamp: "win-a", evalResults: [{ present: false }, { present: false }] });
      },
    }));
    await driver.inspect("/Users/x/armada-test-ws");
    expect(fetches).toBe(1);
    await driver.inspect("/Users/x/armada-test-ws");
    expect(fetches).toBe(2);
    await driver.inspect("/Users/x/armada-test-ws");
    expect(fetches).toBe(2);

    let failedFetches = 0;
    const down = createAskQuestionDriver(deps({
      fetchJson: async () => { failedFetches += 1; throw new Error("down"); },
    }));
    expect(await down.inspect("/Users/x/armada-test-ws")).toMatchObject({ unknown: true });
    expect(await down.inspect("/Users/x/armada-test-ws")).toMatchObject({ unknown: true });
    expect(failedFetches).toBe(1);
  });

  test("ask selection does not write a stamp; inject still writes the unique unstamped title", async () => {
    const askLog: CallLog[] = [];
    const driver = createAskQuestionDriver(deps({
      windowId: "win-a",
      fetchJson: async () => [{
        type: "page",
        title: "SKILL.md - work - Cursor - Modified",
        webSocketDebuggerUrl: "ws://work",
      }],
      connect: async () => stampSession({ stamp: null, evalResults: [{ present: false }], log: askLog }),
    }));
    const hit = await driver.inspect("C:/Users/PC/Desktop/work");
    expect(hit).toMatchObject({ unknown: true });
    expect(askLog.some((c) => /setAttribute/.test(String(c.params?.expression ?? "")))).toBe(false);

    const injectLog: CallLog[] = [];
    const submit = createCdpSubmitter(deps({
      windowId: "win-a",
      fetchJson: async () => [{
        type: "page",
        title: "SKILL.md - work - Cursor - Modified",
        webSocketDebuggerUrl: "ws://work",
      }],
      connect: async () => stampSession({ stamp: null, evalResults: ["OK", "OK", "OK"], log: injectLog }),
    }));
    expect((await submit("C:/Users/PC/Desktop/work", "hi")).ok).toBe(true);
    expect(injectLog.some((c) => /setAttribute/.test(String(c.params?.expression ?? "")))).toBe(true);
  });

  test("a hung image paste evaluate fails the paste instead of waiting forever", async () => {
    let closed = 0;
    const paste = createImagePaster(deps({
      callTimeoutMs: 30,
      connect: async () => ({
        call() { return new Promise(() => {}); },
        close() { closed += 1; },
      }),
    }));
    const r = await paste(
      "/Users/x/armada-test-ws",
      "",
      [{ bytes: Buffer.from("x"), mime: "image/jpeg" }],
      async () => {},
      false,
    );
    expect(r).toEqual({ ok: false, reason: "CDP_CALL_TIMEOUT" });
    expect(closed).toBeGreaterThan(0);
  });

  test("extension forwards kind into askDriver.submit", () => {
    const src = readFileSync(join(import.meta.dir, "../src/extension.ts"), "utf8");
    expect(src).toMatch(/askDriver\.submit\(\s*workspaceRoot,\s*action,\s*letter,\s*kind/);
  });

  test("register and heartbeat retry the 9222 probe so one blip does not clear cdpReady", () => {
    const src = readFileSync(join(import.meta.dir, "../src/extension.ts"), "utf8");
    expect(src).not.toMatch(/probeCdpReady\(\{ port: config\.cdpPort \}\)/);
    expect(src.match(/probeCdpReadyForInject\(\{ port: config\.cdpPort \}\)/g)).toHaveLength(3);
    expect(src).toMatch(/if \(probe === "down"\) return \{ ok: false, reason: "CDP_UNREACHABLE" \}/);
    expect(src.match(/cdpReadyReport\(probe\)/g)).toHaveLength(2);
  });

  test("extension shares windowId CDP deps and returns image paste result object", () => {
    const src = readFileSync(join(import.meta.dir, "../src/extension.ts"), "utf8");
    expect(src).toMatch(/const cdpDeps = \{[\s\S]*port: config\.cdpPort[\s\S]*windowId[\s\S]*cdpLockPath[\s\S]*windowTitle:/);
    expect(src).toMatch(/createCdpSubmitter\(cdpDeps\)/);
    expect(src).toMatch(/createImagePaster\(cdpDeps\)/);
    expect(src).toMatch(/createFileMentionPaster\(cdpDeps\)/);
    expect(src).toMatch(/createComposerFinisher\(cdpDeps\)/);
    expect(src).toMatch(/createAskQuestionDriver\(cdpDeps\)/);
    expect(src).toMatch(/image paste failed[\s\S]*return r;/);
  });
});

function mockPlanDoc(opts: { filename: string; build: boolean; composerId?: string; overview?: string }) {
  const buildBtn = {
    innerText: "Build\n⌘⏎",
    clicked: false,
    focused: false,
    focus() { this.focused = true; },
    click() { this.clicked = true; },
  };
  const split = opts.build
    ? {
      getAttribute(name: string) {
        if (name === "data-component") return "split-button";
        if (name === "data-tone") return "plan";
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "button") return [buildBtn];
        return [];
      },
      scrollIntoView() {},
    }
    : null;
  const bar = {
    className: "composer-bar editor",
    getAttribute(name: string) {
      return name === "data-composer-id" ? (opts.composerId ?? null) : null;
    },
    parentElement: null as null,
  };
  let name: {
    innerText: string;
    getAttribute: (n: string) => string | null;
    parentElement: unknown;
  };
  const card = {
    getAttribute(name: string) {
      return name === "data-component" ? "transcript-card-root" : null;
    },
    innerText: `Created Plan\n${opts.filename}\n\n${opts.overview ?? "overview"}\n\nView Plan\nBuild\n⌘⏎`,
    parentElement: bar,
    querySelector(sel: string) {
      if (sel === "[data-testid=composer-plan-filename]") return name;
      if (sel === "[data-component=split-button][data-tone=plan]") return split;
      return null;
    },
  };
  name = {
    innerText: opts.filename,
    getAttribute(n: string) {
      return n === "data-testid" ? "composer-plan-filename" : null;
    },
    parentElement: card,
  };
  return {
    buildBtn,
    querySelector(sel: string) {
      if (sel === "[data-testid=composer-plan-filename]") return name;
      if (sel === "[data-component=split-button][data-tone=plan]") return split;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-testid=composer-plan-filename]") return [name];
      if (sel === "[data-component=split-button][data-tone=plan]") return split ? [split] : [];
      return [];
    },
  };
}

describe("Created Plan / Build JS", () => {
  test("inspect is present only while the Build split-button is on screen", () => {
    const live = mockPlanDoc({
      filename: "Markdown date line",
      build: true,
      composerId: "17ce6eee-b18a-4550-9548-b1b50040ca27",
      overview: "在任意一份现有 markdown 文件末尾追加一行日期",
    });
    const inspect = new Function("document", `return (${PLAN_INSPECT_JS});`)(live);
    expect(inspect()).toMatchObject({
      present: true,
      filename: "Markdown date line",
      conversation_id: "17ce6eee-b18a-4550-9548-b1b50040ca27",
      overview: "在任意一份现有 markdown 文件末尾追加一行日期",
    });
    const after = mockPlanDoc({ filename: "Markdown date line", build: false });
    const gone = new Function("document", `return (${PLAN_INSPECT_JS});`)(after);
    expect(gone()).toEqual({ present: false });
  });

  test("click Build hits the plan-tone primary button", () => {
    const live = mockPlanDoc({ filename: "Markdown date line", build: true });
    const click = new Function("document", `return (${PLAN_CLICK_BUILD_JS});`)(live);
    expect(click()).toBe("OK");
    expect(live.buildBtn.clicked).toBe(true);
  });

  test("Windows inspect is present on ui-split-button Build without data-tone=plan", () => {
    const live = mockWinPlanDoc({
      filename: "Empty Plan Card",
      buildText: "Build\nCtrl+⏎",
      composerId: "a1b3efe0-7e33-4d36-ab49-9f2040469a78",
    });
    const inspect = new Function("document", `return (${PLAN_INSPECT_JS});`)(live);
    expect(inspect()).toMatchObject({
      present: true,
      filename: "Empty Plan Card",
      conversation_id: "a1b3efe0-7e33-4d36-ab49-9f2040469a78",
    });
  });

  test("Windows inspect is absent while the split shows Building", () => {
    const live = mockWinPlanDoc({
      filename: "Empty Plan Card",
      buildText: "Building...\nCtrl+⏎",
    });
    const inspect = new Function("document", `return (${PLAN_INSPECT_JS});`)(live);
    expect(inspect()).toEqual({ present: false });
  });

  test("click Build hits the Windows ui-split-button", () => {
    const live = mockWinPlanDoc({ filename: "Empty Plan Card", buildText: "Build\nCtrl+⏎" });
    const click = new Function("document", `return (${PLAN_CLICK_BUILD_JS});`)(live);
    expect(click()).toBe("OK");
    expect(live.buildBtn.clicked).toBe(true);
  });

  test("inspect pairs filename with Build inside the same card and picks the last live card", () => {
    const live = mockTwoPlanCards({
      cards: [
        { filename: "Old Plan", buildText: "Building..." },
        { filename: "New Plan", buildText: "Build\n⌘⏎" },
      ],
    });
    const inspect = new Function("document", `return (${PLAN_INSPECT_JS});`)(live);
    expect(inspect()).toMatchObject({
      present: true,
      filename: "New Plan",
    });
  });
});

function mockTwoPlanCards(opts: {
  cards: { filename: string; buildText: string; composerId?: string }[];
}) {
  const made = opts.cards.map((cardOpts) => {
    const buildBtn = {
      innerText: cardOpts.buildText,
      clicked: false,
      focused: false,
      focus() { this.focused = true; },
      click() { this.clicked = true; },
    };
    const split = {
      getAttribute(name: string) {
        if (name === "data-component") return "split-button";
        if (name === "data-tone") return "plan";
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "button") return [buildBtn];
        return [];
      },
    };
    const bar = {
      className: "composer-bar editor",
      getAttribute(name: string) {
        return name === "data-composer-id" ? (cardOpts.composerId ?? null) : null;
      },
      parentElement: null as null,
    };
    let name: {
      innerText: string;
      getAttribute: (n: string) => string | null;
      parentElement: unknown;
    };
    const card = {
      getAttribute(name: string) {
        return name === "data-component" ? "transcript-card-root" : null;
      },
      innerText: `Created Plan\n${cardOpts.filename}\n\noverview\n\nView Plan\n${cardOpts.buildText}`,
      parentElement: bar,
      querySelector(sel: string) {
        if (sel === "[data-testid=composer-plan-filename]") return name;
        if (sel === "[data-component=split-button][data-tone=plan]") return split;
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === "button") return [buildBtn];
        if (sel === "[data-testid=composer-plan-filename]") return [name];
        return [];
      },
    };
    name = {
      innerText: cardOpts.filename,
      getAttribute(n: string) {
        return n === "data-testid" ? "composer-plan-filename" : null;
      },
      parentElement: card,
    };
    return { name, card, split, buildBtn };
  });
  return {
    cards: made,
    querySelector(sel: string) {
      if (sel === "[data-testid=composer-plan-filename]") return made[0]?.name ?? null;
      if (sel === "[data-component=split-button][data-tone=plan]") return made[0]?.split ?? null;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-testid=composer-plan-filename]") return made.map((c) => c.name);
      if (sel === "[data-component=split-button][data-tone=plan]") return made.map((c) => c.split);
      return [];
    },
  };
}

function mockWinPlanDoc(opts: { filename: string; buildText: string; composerId?: string }) {
  const buildBtn = {
    innerText: opts.buildText,
    clicked: false,
    focused: false,
    parentElement: null as { className: string; scrollIntoView?: () => void } | null,
    getAttribute(_name: string) { return null; },
    focus() { this.focused = true; },
    click() { this.clicked = true; },
    scrollIntoView() {},
  };
  const viewBtn = {
    innerText: "View Plan",
    parentElement: null as null,
    getAttribute(name: string) { return name === "data-variant" ? "text" : null; },
  };
  const menuBtn = {
    innerText: "",
    parentElement: null as { className: string } | null,
    getAttribute(name: string) { return name === "aria-label" ? "Open menu" : null; },
  };
  const splitDiv = {
    className: "ui-split-button ui-3nfvp2 ui-1qjc9v5",
    scrollIntoView() {},
  };
  buildBtn.parentElement = splitDiv;
  menuBtn.parentElement = splitDiv;
  const bar = {
    className: "composer-bar editor",
    getAttribute(name: string) {
      return name === "data-composer-id" ? (opts.composerId ?? null) : null;
    },
    parentElement: null as null,
  };
  const card = {
    getAttribute(name: string) {
      return name === "data-component" ? "transcript-card-root" : null;
    },
    innerText: `Created Plan\n${opts.filename}\n\nplaceholder\n\nView Plan\nBuild\nCtrl+⏎`,
    parentElement: bar,
    querySelectorAll(sel: string) {
      if (sel === "button") return [viewBtn, buildBtn, menuBtn];
      return [];
    },
  };
  const name = {
    innerText: opts.filename,
    getAttribute(name: string) {
      return name === "data-testid" ? "composer-plan-filename" : null;
    },
    parentElement: card,
  };
  return {
    buildBtn,
    querySelector(sel: string) {
      if (sel === "[data-testid=composer-plan-filename]") return name;
      if (sel === "[data-component=split-button][data-tone=plan]") return null;
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-testid=composer-plan-filename]") return [name];
      if (sel === "[data-component=split-button][data-tone=plan]") return [];
      return [];
    },
  };
}
