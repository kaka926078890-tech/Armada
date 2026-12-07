/**
 * CDP 注入:通过 Chromium 远程调试端口操作 composer DOM,实现全自动提交。
 *
 * 只在 9222 已经开着时使用。日常派发、续聊、贴图和普通问询走 composer 命令，不要为了这条路径去启动调试口。Created Plan 的 Build 仍点这张页面。
 * 端口只连 127.0.0.1;任何失败都返回 ok=false。自动提交时 CDP 不通必须 reject，禁止剪贴板假 ack。
 * 选窗见 pickCdpPage：文件夹名精确匹配，多窗口失败关闭。
 *
 * 真机实证(Cursor 3.15.19 / Electron 40)结论:
 * - composer 输入框: div.aislash-editor-input[contenteditable="true"](Agents 视图为 div.tiptap)
 * - 写入必须用 Input.insertText(浏览器真实输入管线);
 *   execCommand('insertText') 在刚挂载的空 composer 上会被编辑器模型对账吞掉(实测 VERIFY_FAIL)。
 * - 不做 DOM selectAllChildren+delete(编辑器错误合并,内容翻倍)。
 *   非空且等于本枪 prompt → 当草稿直接提交。
 *   非空但是 Armada 自己留下的(取消回灌 / 上次 insertText 未提交)→ Cmd/Ctrl+A + insertText 整框替换。
 *   外人草稿 → NON_EMPTY_INPUT,调用方不得剪贴板往里贴。
 * - 提交: 派发 keydown/keyup Enter(bubbles+composed),实证可触发 beforeSubmitPrompt。
 * - 同窗多个 composer 时优先空框(当前对话非空时 els[0] 是旧框,会误跳过回车)。
 * - 草稿匹配认完整 prompt 后缀(剪贴板追加后 prompt 在末尾);禁止 16 字任意位置子串。
 * - 核对读编辑器文档，不读 innerText。桌面框是 Lexical（`__lexicalEditor`），
 *   Agents 框是 TipTap（`editor.getText({ blockSeparator: "\\n" })`）。
 *   2026-09-28 真机：文档是「行\\n\\n行」，innerText 把这一处空行画成五个换行。
 */

import { request as httpRequest } from "http";
import { parseAskInspect, parsePlanInspect, planInspectToAsk, type AskInspect } from "./askDetect";
import { acquireCdpLock, CDP_LOCK_WAIT_MS } from "./cdpLock";
import { pickCdpPage, titleMatchesWorkspace, workspaceFolderName, workspaceMatchName } from "./cdpPage";
import { WS_HEARTBEAT_MS } from "./wsClient";

export interface CdpSubmitResult {
  ok: boolean;
  reason?: string;
}

export interface CdpSession {
  call(method: string, params?: Record<string, unknown>): Promise<any>;
  close(): void;
}

export interface CdpSubmitterDeps {
  port: number;
  fetchJson?: (url: string, timeoutMs: number) => Promise<any[]>;
  connect?: (wsUrl: string, timeoutMs: number) => Promise<CdpSession>;
  sleep?: (ms: number) => Promise<void>;
  log?: (s: string) => void;
  /** vscode.env.sessionId；缺省时不扫 stamp，选窗只走标题切段。 */
  windowId?: string;
  /** 多根工作区的窗口标题是工作区文件名，不是某一个根目录。缺省时仍用根目录最后一段。 */
  windowTitle?: string | (() => string);
  /** Runtime.evaluate 不返回时的上限。缺省 4s。卡住的 target 不能占住 Ask 轮询。 */
  callTimeoutMs?: number;
  /** 与 executor 共用的 cdp.lock。问询拿不到就本拍 unknown，不连接 9222。 */
  cdpLockPath?: string;
  now?: () => number;
}

/** 一次 CDP 调用的上限。Ask 轮询拿不到结果就当 unknown，下一拍再扫。 */
export const CDP_CALL_TIMEOUT_MS = 4000;

/**
 * 调试页 WebSocket 升级的上限。与 /json 的 4500 对齐。
 * Windows 上 9222 的响应约 3 秒才到，2 秒会把还能完成的握手记成 CDP_CONNECT_TIMEOUT。
 */
export const CDP_SOCKET_TIMEOUT_MS = 4500;

/** Windows 上 localhost / ::1 会先走 IPv6，握手不拒绝、一直挂到超时。只改这两个环回名。 */
export function debugSocketUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") return raw;
  const host = url.hostname.toLowerCase();
  if (host !== "localhost" && host !== "::1") return raw;
  url.hostname = "127.0.0.1";
  return url.href;
}

/**
 * 第一次握手超时先拆掉套接字再连一次。半开升级会占住 9222，同一次注入里的新连接才能完成。
 * 拒绝连接或其它错误不重试。
 */
async function openDebugSocket(
  connect: (wsUrl: string, timeoutMs: number) => Promise<CdpSession>,
  wsUrl: string,
): Promise<CdpSession> {
  const url = debugSocketUrl(wsUrl);
  try {
    return await connect(url, CDP_SOCKET_TIMEOUT_MS);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg !== "CDP_CONNECT_TIMEOUT") throw e;
    return await connect(url, CDP_SOCKET_TIMEOUT_MS);
  }
}

function connectFailReason(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.startsWith("CDP_CONNECT_FAIL:") ? msg : `CDP_CONNECT_FAIL:${msg}`;
}

export function withCallTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP_CALL_TIMEOUT")), ms);
    work.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); },
    );
  });
}

function callBudget(deps: CdpSubmitterDeps): number {
  const n = deps.callTimeoutMs;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : CDP_CALL_TIMEOUT_MS;
}

/** 超时后的 session。调用方不得再把它当未盖章页去写章。 */
const timedOutSessions = new WeakSet<CdpSession>();

function budgetSession(session: CdpSession, timeoutMs: number): CdpSession {
  let wrapped: CdpSession;
  wrapped = {
    call(method, params) {
      return withCallTimeout(session.call(method, params), timeoutMs).catch((e) => {
        if (e instanceof Error && e.message === "CDP_CALL_TIMEOUT") {
          timedOutSessions.add(wrapped);
          // 先拆掉这条调试连接，再去扫下一页。优雅 close 等不到对端握手，
          // 卡住的 Runtime.evaluate 会一直占着 9222，后面的派发和续聊全部探口失败。
          try { session.close(); } catch { /* already closed */ }
        }
        throw e;
      });
    },
    close() {
      session.close();
    },
  };
  return wrapped;
}

function callFail(e: unknown): CdpSubmitResult {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === "CDP_CALL_TIMEOUT") return { ok: false, reason: "CDP_CALL_TIMEOUT" };
  if (msg === "CLIPBOARD_TIMEOUT" || msg.endsWith("CLIPBOARD_TIMEOUT")) {
    return { ok: false, reason: "CLIPBOARD_TIMEOUT" };
  }
  return { ok: false, reason: `CDP_EVAL_FAIL:${msg}` };
}

export const WINDOW_STAMP_ATTR = "data-armada-window-id";
export const WINDOW_STAMP_READ_EXPRESSION =
  `document.documentElement.getAttribute(${JSON.stringify(WINDOW_STAMP_ATTR)})`;
export function windowStampWriteExpression(windowId: string): string {
  return `document.documentElement.setAttribute(${JSON.stringify(WINDOW_STAMP_ATTR)}, ${JSON.stringify(windowId)})`;
}

const SEL = 'div.aislash-editor-input[contenteditable="true"], div.tiptap[contenteditable="true"]';

/**
 * 同窗常有多个可见 composer(当前对话 + newAgentChat 新开的空框)。
 * 取 els[0] 会命中旧对话 → 误报 NON_EMPTY、只粘贴不回车。
 * 优先空框;否则完整 prompt 相等或以其结尾的草稿框(最长优先:残留+续聊长于「请继续」);
 * 再否则 reclaim 命中的 Armada 残留(取消回灌)。
 */
const VISIBLE_ELS = `Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(SEL)})).filter(function (e) { return e.offsetWidth > 0 && e.offsetHeight > 0; })`;

/**
 * 草稿比对。CR 折成 LF。
 * 文本来自编辑器文档：Lexical 根下每个块用 \\n 连接；TipTap 用 blockSeparator \\n。
 * 没有编辑器实例时不回退 innerText。
 */
const DRAFT_HELPERS = `function armadaBreaks(s) {
  return String(s || "").replace(/\\r\\n/g, "\\n").replace(/\\r/g, "\\n");
}
function armadaNodeText(node) {
  if (!node) return "";
  if (typeof node.text === "string") return node.text;
  if (node.type === "linebreak") return "\\n";
  var kids = node.children || [];
  var parts = [];
  for (var i = 0; i < kids.length; i++) parts.push(armadaNodeText(kids[i]));
  if (node.type === "root") return parts.join("\\n");
  return parts.join("");
}
function armadaComposerText(el) {
  var lex = el.__lexicalEditor;
  if (lex && typeof lex.getEditorState === "function") {
    try {
      var json = lex.getEditorState().toJSON();
      if (json && json.root) return armadaNodeText(json.root);
    } catch (e) {}
  }
  var tip = el.editor;
  if (tip && typeof tip.getText === "function") {
    try { return String(tip.getText({ blockSeparator: "\\n" })); } catch (e) {}
  }
  return null;
}
function armadaDraftHit(el, promptT) {
  if (!promptT) return false;
  var raw = armadaComposerText(el);
  if (raw == null) return false;
  var a = armadaBreaks(raw).trim();
  var b = armadaBreaks(promptT);
  return a === b || a.endsWith(b);
}
function armadaMismatch(el, promptT) {
  var raw = armadaComposerText(el);
  if (raw == null) return "NO_EDITOR";
  var a = armadaBreaks(raw).trim().split("\\n");
  var b = armadaBreaks(promptT).split("\\n");
  var n = a.length > b.length ? a.length : b.length;
  for (var i = 0; i < n; i++) {
    var got = a[i] || "";
    var want = b[i] || "";
    if (got !== want) return "L" + (i + 1) + " lines " + a.length + "/" + b.length + ":" + got.slice(0, 40);
  }
  return "lines " + a.length + "/" + b.length;
}
function armadaNorm(s) {
  return String(s || "").replace(/\\s+/g, " ").trim();
}
function armadaReclaimHit(t, reclaim) {
  if (!t || !reclaim || !reclaim.length) return false;
  var n = armadaNorm(t);
  for (var i = 0; i < reclaim.length; i++) {
    var r = armadaNorm(reclaim[i]);
    if (r && n === r) return true;
  }
  return false;
}`;

/** 2026-09-03 P1：芯片是 .ai-input-full-input-box 里的 .context-pill-image（不在 contenteditable，也不在输入框 8 层祖先内）。整页还有 transcript 药丸，必须限定本输入框。 */
const CHIP_HELPERS = `function armadaChipRoot(el) {
  var n = el;
  for (var i = 0; i < 16 && n; i++) {
    if (/\\bai-input-full-input-box\\b/.test(String(n.className || ""))) return n;
    n = n.parentElement;
  }
  return el;
}
function armadaChipCount(el) {
  var root = armadaChipRoot(el);
  return root.querySelectorAll ? root.querySelectorAll(".context-pill-image").length : 0;
}
function armadaFileMentionCount(el) {
  var root = armadaChipRoot(el);
  return root.querySelectorAll ? root.querySelectorAll('span.mention[data-typeahead-type="file"]').length : 0;
}
function armadaImageTarget(els) {
  var pristine = null, pasted = null, imageOnly = null, anyImage = null, anyFile = null;
  for (var i = 0; i < els.length; i++) {
    var t = els[i].innerText.trim();
    var imgs = armadaChipCount(els[i]);
    var files = armadaFileMentionCount(els[i]);
    if (imgs && !anyImage) anyImage = els[i];
    if (imgs && !files && !imageOnly) imageOnly = els[i];
    if (imgs && !files && !t && !pasted) pasted = els[i];
    if (files && !anyFile) anyFile = els[i];
    if (!t && !imgs && !files && !pristine) pristine = els[i];
  }
  return pristine || pasted || imageOnly || anyImage || anyFile || els[0];
}`;

/** 导出供单测直接 eval(注入 mock document) */
export const COMPOSER_FOCUS_JS = `function (prompt, reclaim) {
  ${DRAFT_HELPERS}
  var els = ${VISIBLE_ELS};
  if (!els.length) return "NO_INPUT";
  var promptT = String(prompt || "").trim();
  var empty = null, matched = null, matchedLen = -1, owned = null, sawEditor = false;
  for (var i = 0; i < els.length; i++) {
    var raw = armadaComposerText(els[i]);
    if (raw == null) continue;
    sawEditor = true;
    var t = armadaBreaks(raw).trim();
    if (!t) { if (!empty) empty = els[i]; }
    else if (armadaDraftHit(els[i], promptT) && t.length > matchedLen) { matched = els[i]; matchedLen = t.length; }
    else if (!owned && armadaReclaimHit(t, reclaim)) { owned = els[i]; }
  }
  if (empty) { empty.focus(); return "OK"; }
  if (matched) { matched.focus(); return "DRAFT"; }
  if (owned) { owned.focus(); return "OWNED"; }
  if (!sawEditor) return "NO_EDITOR";
  var shown = "";
  for (var j = 0; j < els.length; j++) {
    var head = armadaComposerText(els[j]);
    if (head != null) { shown = armadaBreaks(head).trim(); break; }
  }
  return "NON_EMPTY:" + shown;
}`;

export const COMPOSER_SET_TEXT_JS = `function (text) {
  ${DRAFT_HELPERS}
  var els = ${VISIBLE_ELS};
  if (!els.length) return "NO_INPUT";
  var want = String(text || "");
  var el = document.activeElement;
  if (!el || els.indexOf(el) < 0) {
    el = null;
    for (var i = 0; i < els.length; i++) {
      var raw = armadaComposerText(els[i]);
      if (raw == null) continue;
      if (!armadaBreaks(raw).trim()) { el = els[i]; break; }
      if (!el) el = els[i];
    }
  }
  if (!el) return "NO_EDITOR";
  if (typeof el.focus === "function") el.focus();
  var lex = el.__lexicalEditor;
  if (lex && typeof lex.parseEditorState === "function" && typeof lex.setEditorState === "function") {
    try {
      var paras = want.split("\\n");
      var children = [];
      for (var p = 0; p < paras.length; p++) {
        var line = paras[p];
        children.push({
          type: "paragraph", version: 1, direction: "ltr", format: "", indent: 0,
          children: line ? [{ type: "text", version: 1, text: line, detail: 0, format: 0, mode: "normal", style: "" }] : [],
        });
      }
      var state = { root: { type: "root", version: 1, children: children, direction: "ltr", format: "", indent: 0 } };
      lex.setEditorState(lex.parseEditorState(state));
      return "OK";
    } catch (e) {}
  }
  var tip = el.editor;
  if (tip && tip.commands && typeof tip.commands.setContent === "function") {
    try { tip.commands.setContent(want); return "OK"; } catch (e) {}
  }
  return "NO_EDITOR_API";
}`;

export const COMPOSER_VERIFY_JS = `function (prompt) {
  ${DRAFT_HELPERS}
  var els = ${VISIBLE_ELS};
  var promptT = String(prompt || "").trim();
  var sample = null;
  for (var i = 0; i < els.length; i++) {
    if (armadaComposerText(els[i]) == null) continue;
    if (!sample) sample = els[i];
    if (armadaDraftHit(els[i], promptT)) return "OK";
  }
  if (!els.length) return "NO_INPUT";
  if (!sample) return "NO_EDITOR";
  return "MISMATCH:" + armadaMismatch(sample, promptT);
}`;

export const COMPOSER_CHIP_COUNT_JS = `function () {
  ${CHIP_HELPERS}
  var els = ${VISIBLE_ELS};
  if (!els.length) return 0;
  return armadaChipCount(armadaImageTarget(els));
}`;

export const COMPOSER_FILE_MENTION_COUNT_JS = `function () {
  ${CHIP_HELPERS}
  var els = ${VISIBLE_ELS};
  if (!els.length) return 0;
  return armadaFileMentionCount(armadaImageTarget(els));
}`;

/**
 * 2026-09-28 PF39WTSM：菜单开着时根是 `.typeahead-popover.mentions-menu`，
 * 行是 `#typeahead-item-0`（里面还有 `.composer-unified-context-menu-item`）。
 * 点 `#typeahead-item-0` 才出现 `span.mention[data-typeahead-type=file]`。
 * 侧栏 `.clickable` 是反斜杠路径，不是选项。
 * 文件还没进索引时 `.mentions-menu` 卸掉，只剩空的 `#typeahead-menu`，这时仍是 NO_MENU。
 */
export const COMPOSER_CLICK_FILE_MENTION_JS = `function (needle) {
  var menu = document.querySelector(".mentions-menu");
  var anchor = document.querySelector("#typeahead-menu");
  var root = menu || anchor;
  if (!root) return "NO_MENU";
  var want = String(needle || "");
  if (!want) return "NO_MATCH";
  function lineHits(line) {
    var t = String(line || "").trim();
    if (!t || t === want) return t === want;
    var slash = Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\\\"));
    return slash >= 0 && t.slice(slash + 1) === want;
  }
  function rowHits(el) {
    var lines = String(el.innerText || "").split(/\\r?\\n/);
    for (var j = 0; j < lines.length; j++) if (lineHits(lines[j])) return true;
    return false;
  }
  var items = Array.prototype.slice.call(root.querySelectorAll("[id^='typeahead-item']"));
  if (!items.length) items = Array.prototype.slice.call(root.querySelectorAll("[class*='menu-item'], [role='option']"));
  if (!items.length) return menu ? "NO_ITEM" : "NO_MENU";
  var hits = [];
  for (var i = 0; i < items.length; i++) if (rowHits(items[i])) hits.push(items[i]);
  if (hits.length > 1) return "AMBIGUOUS";
  if (hits.length !== 1) return "NO_MATCH";
  var item = hits[0];
  item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  item.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  item.click();
  return "OK";
}`;

/** 重打前选中失败的 `@文件名` 文本节点，不动已经挂上的 mention。选不中返回 NO_QUERY。 */
export const COMPOSER_SELECT_QUERY_JS = `function (needle) {
  ${CHIP_HELPERS}
  var els = ${VISIBLE_ELS};
  if (!els.length) return "NO_INPUT";
  var el = armadaImageTarget(els);
  el.focus();
  var q = "@" + String(needle || "");
  if (!document.createTreeWalker || !window.getSelection || !document.createRange) return "NO_QUERY";
  var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  var node = null;
  var cur;
  while ((cur = walker.nextNode())) {
    if (String(cur.textContent || "").indexOf(q) >= 0) node = cur;
  }
  if (!node) return "NO_QUERY";
  var range = document.createRange();
  range.selectNodeContents(node);
  var sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return "OK";
}`;

export const COMPOSER_FOCUS_IMAGE_JS = `function () {
  ${CHIP_HELPERS}
  var els = ${VISIBLE_ELS};
  if (!els.length) return "NO_INPUT";
  var el = armadaImageTarget(els);
  el.focus();
  return "OK";
}`;
export const COMPOSER_ENTER_JS = `function (prompt) {
  ${CHIP_HELPERS}
  ${DRAFT_HELPERS}
  var els = ${VISIBLE_ELS};
  if (!els.length) return "NO_INPUT";
  var promptT = String(prompt || "").trim();
  var el = null, matchedLen = -1;
  for (var i = 0; i < els.length; i++) {
    var raw = armadaComposerText(els[i]);
    if (raw == null) continue;
    var t = armadaBreaks(raw).trim();
    if (armadaDraftHit(els[i], promptT) && t.length > matchedLen) { el = els[i]; matchedLen = t.length; }
  }
  if (!el) el = armadaImageTarget(els);
  if (!el) return "NO_TARGET";
  el.focus();
  var opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
  el.dispatchEvent(new KeyboardEvent('keydown', opts));
  el.dispatchEvent(new KeyboardEvent('keyup', opts));
  return "OK";
}`;

export type CdpListFail = "CDP_UNREACHABLE" | "CDP_PROBE_TIMEOUT";
export type CdpProbe = "ready" | "down" | "unknown";

/** 心跳：超时不带 cdpReady，中台保留上一拍。只有拒绝连接才写成 false。 */
export function cdpReadyReport(probe: CdpProbe): { cdpReady?: boolean } {
  if (probe === "unknown") return {};
  return { cdpReady: probe === "ready" };
}

export function classifyFetchError(e: unknown): CdpListFail {
  const code = (e as { code?: unknown })?.code;
  const msg = e instanceof Error ? e.message : String(e);
  const text = `${typeof code === "string" ? code : ""} ${msg}`;
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH/.test(text)) return "CDP_UNREACHABLE";
  return "CDP_PROBE_TIMEOUT";
}

/** 每次新开 TCP。超时销毁 socket，不把半开连接留在全局 fetch 池里。 */
function defaultFetchJson(url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const req = httpRequest(url, {
      agent: false,
      headers: { connection: "close" },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer | string) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on("end", () => {
        finish(() => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        });
      });
    });
    const timer = setTimeout(() => {
      const err = Object.assign(new Error("CDP_PROBE_TIMEOUT"), { code: "CDP_PROBE_TIMEOUT" });
      try { req.destroy(err); } catch { /* already gone */ }
      // 到点就结束。不能等 close：Windows 上 9222 的响应体要 3 秒才到，
      // close 若先于 end，会把已经成功的 200 判成超时，三次重试越过中台 10 秒注册闸。
      finish(() => reject(err));
    }, timeoutMs);
    req.on("error", (e: Error) => {
      finish(() => reject(e));
    });
    req.end();
  });
}

async function nap(ms: number, sleep?: (n: number) => Promise<void>): Promise<void> {
  if (sleep) {
    await sleep(ms);
    return;
  }
  await new Promise((r) => setTimeout(r, ms));
}

export async function fetchJsonWithRetry(
  fetchJson: (url: string, timeoutMs: number) => Promise<unknown>,
  url: string,
  timeoutMs: number,
  opts?: { tries?: number; gapMs?: number; sleep?: (n: number) => Promise<void> },
): Promise<{ ok: true; body: unknown } | { ok: false; reason: CdpListFail }> {
  const tries = opts?.tries ?? 3;
  const gapMs = opts?.gapMs ?? 400;
  let reason: CdpListFail = "CDP_PROBE_TIMEOUT";
  for (let i = 0; i < tries; i++) {
    try {
      return { ok: true, body: await fetchJson(url, timeoutMs) };
    } catch (e) {
      const next = classifyFetchError(e);
      if (next === "CDP_UNREACHABLE") reason = next;
      if (i === tries - 1) return { ok: false, reason };
      await nap(gapMs, opts?.sleep);
    }
  }
  return { ok: false, reason };
}

/** 口通不通：GET /json 300ms。不 pick workspace page（残实例是口都不通）。 */
export async function probeCdpReady(opts: {
  port: number;
  fetchJson?: (url: string, timeoutMs: number) => Promise<unknown>;
  timeoutMs?: number;
}): Promise<boolean> {
  const fetchJson = opts.fetchJson ?? defaultFetchJson;
  try {
    const body = await fetchJson(`http://127.0.0.1:${opts.port}/json`, opts.timeoutMs ?? 300);
    return Array.isArray(body);
  } catch {
    return false;
  }
}

/**
 * 注册和心跳探 9222。拒绝连接是 down。超时是 unknown：调用方不把 cdpReady 写成 false。
 * 本机 /json 约 3 秒才返回，时限须盖住这一跳，否则永远报 unknown，中台不派发。
 * 续聊拿到锁之后不靠这次探活决定成败。
 */
export async function probeCdpReadyForInject(opts: {
  port: number;
  fetchJson?: (url: string, timeoutMs: number) => Promise<unknown>;
  timeoutMs?: number;
  sleep?: (n: number) => Promise<void>;
}): Promise<CdpProbe> {
  const fetchJson = opts.fetchJson ?? defaultFetchJson;
  const got = await fetchJsonWithRetry(
    fetchJson,
    `http://127.0.0.1:${opts.port}/json`,
    opts.timeoutMs ?? 4000,
    { sleep: opts.sleep },
  );
  if (got.ok && Array.isArray(got.body)) return "ready";
  if (!got.ok && got.reason === "CDP_UNREACHABLE") return "down";
  return "unknown";
}

/** `ws` 的 message 可能是 Buffer，也可能是 Uint8Array。后者的 String() 是逗号字节，JSON.parse 会抛，调用一直挂到超时。 */
export function cdpMessageText(data: unknown): string | null {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  return null;
}

function defaultConnect(wsUrl: string, timeoutMs: number): Promise<CdpSession> {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const WebSocket = require("ws");
    // 与 /json 一样不进全局 agent。扩展宿主的共享连接池会把 127.0.0.1:9222 的升级请求挂住：
    // 外面新建的连接几十毫秒能读到窗口章，宿主里的 evaluate 却每次顶满 4 秒。
    // CDP 也不协商 permessage-deflate，避免压缩帧把应答留在解压队列里。
    const ws = new WebSocket(wsUrl, { agent: false, family: 4, perMessageDeflate: false });
    let mid = 0;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    let gone = false;
    let settled = false;
    const failConnect = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const drop = (err: Error) => {
      if (gone) return;
      gone = true;
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      try { ws.terminate(); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => {
      const err = new Error("CDP_CONNECT_TIMEOUT");
      drop(err);
      failConnect(err);
    }, timeoutMs);
    ws.on("open", () => {
      clearTimeout(timer);
      settled = true;
      resolve({
        call(method, params = {}) {
          if (gone) return Promise.reject(new Error("CDP_CLOSED"));
          const id = ++mid;
          return new Promise((res, rej) => {
            pending.set(id, { resolve: res, reject: rej });
            try {
              ws.send(JSON.stringify({ id, method, params }));
            } catch (e) {
              pending.delete(id);
              rej(e instanceof Error ? e : new Error(String(e)));
            }
          });
        },
        // RST，不等 close 握手。对端卡在 evaluate 时优雅关闭不会摘掉 debugger。
        close() { drop(new Error("CDP_CLOSED")); },
      });
    });
    ws.on("message", (data: unknown) => {
      const text = cdpMessageText(data);
      if (text == null) return;
      let d: { id?: number; error?: { message?: string }; result?: unknown };
      try {
        d = JSON.parse(text);
      } catch {
        return;
      }
      if (typeof d.id !== "number") return;
      const p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      if (d.error) p.reject(new Error(d.error.message ?? "CDP_ERROR"));
      else p.resolve(d.result);
    });
    ws.on("error", (e: unknown) => {
      clearTimeout(timer);
      const err = e instanceof Error ? e : new Error(String(e));
      failConnect(err);
      drop(err);
    });
    ws.on("close", () => {
      clearTimeout(timer);
      const err = new Error("CDP_CLOSED");
      drop(err);
      failConnect(err);
    });
  });
}

const ASK_ESC = /[.*+?^${}()|[\\]\\\\]/g;

/** Skip: aria/文案 /skip/i，或 `.composer-skip-button`。Other: 祖先 `option-freeform`。都没有才回退「最后一个 letter」。 */
export const ASK_LETTER_BUTTONS_JS = `function armadaLetterButtons(btns, bar) {
  function skipish(b) {
    var aria = "";
    try { aria = b && b.getAttribute ? String(b.getAttribute("aria-label") || "") : ""; } catch (e) {}
    var text = String((b && b.innerText) || "");
    return /skip/i.test(aria) || /skip/i.test(text);
  }
  function isFreeform(b) {
    var n = b;
    for (var i = 0; i < 6 && n; i++) {
      var cls = n.className != null ? String(n.className) : "";
      if (/\\bcomposer-questionnaire-toolbar-option-freeform\\b/.test(cls)) return true;
      n = n.parentElement;
    }
    return false;
  }
  var skipBtn = null;
  try { skipBtn = bar && bar.querySelector ? bar.querySelector(".composer-skip-button") : null; } catch (e) {}
  if (!btns.length) return { real: [], skip: null, skip_unidentified: false };
  if (btns.length === 1) return { real: btns.slice(), skip: skipBtn, skip_unidentified: false };
  var real = [];
  var skip = null;
  var hasFreeform = false;
  for (var i = 0; i < btns.length; i++) {
    if (skipish(btns[i])) { if (!skip) skip = btns[i]; continue; }
    if (isFreeform(btns[i])) hasFreeform = true;
    real.push(btns[i]);
  }
  if (skip) return { real: real, skip: skip, skip_unidentified: false };
  if (skipBtn) return { real: real, skip: skipBtn, skip_unidentified: false };
  if (hasFreeform) return { real: real, skip: skipBtn, skip_unidentified: false };
  if (btns.length >= 2) return { real: btns.slice(0, -1), skip: btns[btns.length - 1], skip_unidentified: false };
  return { real: btns.slice(), skip: null, skip_unidentified: true };
}
function armadaIsFreeformLetter(b) {
  var n = b;
  for (var i = 0; i < 6 && n; i++) {
    var cls = n.className != null ? String(n.className) : "";
    if (/\\bcomposer-questionnaire-toolbar-option-freeform\\b/.test(cls)) return true;
    n = n.parentElement;
  }
  return false;
}
function armadaQuestionGroups(real) {
  var groups = [];
  var seen = {};
  var cur = [];
  for (var i = 0; i < real.length; i++) {
    var L = String(real[i].innerText || "").trim().toUpperCase();
    if (L && seen[L]) {
      groups.push(cur);
      cur = [];
      seen = {};
    }
    if (L) seen[L] = true;
    cur.push(real[i]);
  }
  if (cur.length) groups.push(cur);
  return groups;
}`;

/** Questions 探测。cid：toolbar 祖先 → 包含 toolbar 的 [data-composer-id] → 唯一可见输入框祖先（Windows 控件常不在 composer 树上）。 */
export const ASK_INSPECT_JS = `function () {
  ${ASK_LETTER_BUTTONS_JS}
  function composerIdFromNode(start) {
    var n = start;
    for (var i = 0; i < 40 && n; i++) {
      var id = n.getAttribute && n.getAttribute("data-composer-id");
      if (id && String(id).trim()) return String(id).trim();
      n = n.parentElement;
    }
    return "";
  }
  var bar = document.querySelector(".composer-questionnaire-toolbar");
  if (!bar) return { present: false };
  var conversation_id = composerIdFromNode(bar);
  if (!conversation_id) {
    var hosts = document.querySelectorAll("[data-composer-id]");
    for (var h = 0; h < hosts.length; h++) {
      if (hosts[h].contains && hosts[h].contains(bar)) {
        conversation_id = String(hosts[h].getAttribute("data-composer-id") || "").trim();
        if (conversation_id) break;
      }
    }
  }
  if (!conversation_id) {
    var els = Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(SEL)})).filter(function (e) {
      return e.offsetWidth > 0 && e.offsetHeight > 0;
    });
    var seen = "";
    var unique = true;
    for (var i = 0; i < els.length; i++) {
      var cid = composerIdFromNode(els[i]);
      if (!cid) continue;
      if (!seen) seen = cid;
      else if (seen !== cid) unique = false;
    }
    if (unique && seen) conversation_id = seen;
  }
  var btns = Array.prototype.slice.call(bar.querySelectorAll("button.composer-questionnaire-toolbar-option-letter"));
  var classified = armadaLetterButtons(btns, bar);
  var real = classified.real;
  var skip = classified.skip;
  var letters = real.map(function (b) { return String(b.innerText || "").trim(); });
  var raw = String(bar.innerText || "").replace(/\\s+/g, " ").trim();
  var upper = raw.toUpperCase();
  var skipText = skip ? String(skip.innerText || "").trim() : "";
  var texts = [];
  var starts = [];
  var ends = [];
  var from = 0;
  for (var ti = 0; ti < letters.length; ti++) {
    var L = letters[ti];
    var token = " " + String(L || "").toUpperCase() + " ";
    var start = L ? upper.indexOf(token, from) : -1;
    var contentStart = start >= 0 ? start + token.length : from;
    var next = ti + 1 < letters.length ? letters[ti + 1] : skipText;
    var end = raw.length;
    if (next) {
      var ntok = " " + String(next).toUpperCase() + " ";
      var npos = upper.indexOf(ntok, contentStart);
      if (npos < 0) npos = upper.indexOf(" " + String(next).toUpperCase(), contentStart);
      if (npos > contentStart) end = npos;
    }
    var numbered = raw.slice(contentStart, end).search(/(?:^|\\s)\\d+\\.\\s/);
    if (numbered >= 0 && contentStart + numbered < end) end = contentStart + numbered;
    var text = raw.slice(contentStart, end).replace(/(?:^|\\s+)Skip\\s+Esc\\s+Continue[\\s\\S]*$/i, "").trim() || L;
    texts.push(text);
    starts.push(start >= 0 ? start : contentStart);
    ends.push(end);
    from = end > contentStart ? end : contentStart;
  }
  var groups = armadaQuestionGroups(real);
  var cursor = 0;
  var built = [];
  var promptFrom = 0;
  for (var gi = 0; gi < groups.length; gi++) {
    var opts = [];
    var letterAt = starts[cursor] != null ? starts[cursor] : promptFrom;
    var qPrompt = letterAt > promptFrom ? raw.slice(promptFrom, letterAt) : "";
    qPrompt = qPrompt.replace(/^Questions\\s+\\d+\\s+of\\s+\\d+\\s+/i, "").trim();
    qPrompt = qPrompt.replace(/^\\d+\\.\\s*/, "").replace(/\\s+\\d+\\.\\s*$/, "").trim();
    qPrompt = qPrompt.replace(/\\s+Skip\\s+Esc\\s+Continue[\\s\\S]*$/i, "").trim();
    for (var bi = 0; bi < groups[gi].length; bi++) {
      var btn = groups[gi][bi];
      var lab = String(btn.innerText || "").trim();
      var body = texts[cursor] || lab;
      cursor++;
      var opt = { id: lab.toLowerCase(), label: lab, text: body };
      if (armadaIsFreeformLetter(btn)) {
        opt.freeform = true;
        opt.text = "Other...";
      }
      opts.push(opt);
    }
    promptFrom = ends[cursor - 1] != null ? ends[cursor - 1] : promptFrom;
    if (!qPrompt) qPrompt = gi === 0 ? "Questions" : ("Question " + (gi + 1));
    built.push({ id: "q" + gi, prompt: qPrompt, options: opts });
  }
  var prompt = (built[0] && built[0].prompt) || "Questions";
  var options = (built[0] && built[0].options) || [];
  var out = { present: true, prompt: prompt, options: options, questions: built, conversation_id: conversation_id };
  if (classified.skip_unidentified) out.skip_unidentified = true;
  return out;
}`;

/** 点目标字母；禁止点 Skip 控件。 */
export const ASK_CLICK_LETTER_JS = `function (letter, questionIndex) {
  ${ASK_LETTER_BUTTONS_JS}
  var bar = document.querySelector(".composer-questionnaire-toolbar");
  if (!bar) return "GONE";
  var btns = Array.prototype.slice.call(bar.querySelectorAll("button.composer-questionnaire-toolbar-option-letter"));
  var real = armadaLetterButtons(btns, bar).real;
  var groups = armadaQuestionGroups(real);
  var gi = typeof questionIndex === "number" ? questionIndex : parseInt(questionIndex, 10);
  if (!(gi >= 0)) gi = 0;
  var pool = groups[gi] || groups[0] || [];
  var want = String(letter || "").trim().toUpperCase();
  var btn = null;
  for (var i = 0; i < pool.length; i++) {
    if (String(pool[i].innerText || "").trim().toUpperCase() === want) { btn = pool[i]; break; }
  }
  if (!btn) return "NO_LETTER";
  if (typeof bar.scrollIntoView === "function") bar.scrollIntoView({ block: "center" });
  if (typeof btn.focus === "function") btn.focus();
  if (typeof btn.click === "function") btn.click();
  return "OK";
}`;

/** 点 Cursor Skip 控件 `.composer-skip-button`；禁止点字母、禁止先 Escape。 */
export const ASK_CLICK_SKIP_JS = `function () {
  ${ASK_LETTER_BUTTONS_JS}
  var bar = document.querySelector(".composer-questionnaire-toolbar");
  if (!bar) return "GONE";
  var btns = Array.prototype.slice.call(bar.querySelectorAll("button.composer-questionnaire-toolbar-option-letter"));
  var classified = armadaLetterButtons(btns, bar);
  var btn = classified.skip;
  if (!btn) {
    try { btn = bar.querySelector(".composer-skip-button"); } catch (e) {}
  }
  if (!btn) return "NO_SKIP";
  if (typeof bar.scrollIntoView === "function") bar.scrollIntoView({ block: "center" });
  if (typeof btn.focus === "function") btn.focus();
  if (typeof btn.click === "function") btn.click();
  return "OK";
}`;

/** 点指定题的 Other 并聚焦该题自由输入。未传题号时用第一题。禁止走 composer insertText。 */
export const ASK_FOCUS_FREEFORM_JS = `function (questionIndex) {
  ${ASK_LETTER_BUTTONS_JS}
  var bar = document.querySelector(".composer-questionnaire-toolbar");
  if (!bar) return "GONE";
  var btns = Array.prototype.slice.call(bar.querySelectorAll("button.composer-questionnaire-toolbar-option-letter"));
  var real = armadaLetterButtons(btns, bar).real;
  var groups = armadaQuestionGroups(real);
  var gi = typeof questionIndex === "number" ? questionIndex : parseInt(questionIndex, 10);
  if (!(gi >= 0)) gi = 0;
  var pool = groups[gi] || groups[0] || [];
  var btn = null;
  for (var i = 0; i < pool.length; i++) {
    if (armadaIsFreeformLetter(pool[i])) { btn = pool[i]; break; }
  }
  if (!btn) return "NO_FREEFORM";
  if (typeof btn.click === "function") btn.click();
  var input = null;
  var n = btn;
  for (var up = 0; up < 6 && n; up++) {
    if (n.querySelector) input = n.querySelector("textarea.composer-questionnaire-toolbar-freeform-input");
    if (input) break;
    n = n.parentElement;
  }
  if (!input && bar.querySelector) input = bar.querySelector("textarea.composer-questionnaire-toolbar-freeform-input");
  if (!input) return "NO_FREEFORM";
  if (typeof input.focus === "function") input.focus();
  return "OK";
}`;

/** Mac：`[data-component=split-button][data-tone=plan]`。Windows 真机 2026-09-15：无 data-tone，Build 在 class `ui-split-button` 的普通 BUTTON。闸是主按钮文案 `Build`，不含 `Building`。 */
const PLAN_FIND_BUILD_JS = `function planIsBuildLabel(t) {
  var s = String(t || "").replace(/\\s+/g, " ").trim();
  return /^Build(\\s|$)/.test(s);
}
function planCardOf(el) {
  var card = el;
  for (var c = 0; c < 40 && card; c++) {
    if (card.getAttribute && card.getAttribute("data-component") === "transcript-card-root") return card;
    card = card.parentElement;
  }
  return null;
}
function planFindBuildInCard(card) {
  if (!card) return null;
  var split = card.querySelector ? card.querySelector("[data-component=split-button][data-tone=plan]") : null;
  if (split && split.querySelectorAll) {
    var macBtns = split.querySelectorAll("button");
    for (var i = 0; i < macBtns.length; i++) {
      if (planIsBuildLabel(macBtns[i].innerText)) return macBtns[i];
    }
  }
  if (!card.querySelectorAll) return null;
  var winBtns = card.querySelectorAll("button");
  for (var j = 0; j < winBtns.length; j++) {
    if (!planIsBuildLabel(winBtns[j].innerText)) continue;
    var p = winBtns[j].parentElement;
    var cls = p && p.className != null ? String(p.className) : "";
    if (/\\bui-split-button\\b/.test(cls)) return winBtns[j];
  }
  return null;
}
function planFindLive(doc) {
  var names = doc.querySelectorAll ? doc.querySelectorAll("[data-testid=composer-plan-filename]") : [];
  var lastName = null;
  var lastBtn = null;
  for (var i = 0; i < names.length; i++) {
    var btn = planFindBuildInCard(planCardOf(names[i]));
    if (btn) { lastName = names[i]; lastBtn = btn; }
  }
  return { name: lastName, btn: lastBtn };
}
function planFindBuild(doc) {
  return planFindLive(doc).btn;
}`;

/** Created Plan 探测。闸是 Build 主按钮，不是 filename / View Plan（点过 Build 后卡片仍可能留着）。Mac middleware + Windows Win Destop 2026-09-15。 */
export const PLAN_INSPECT_JS = `function () {
  ${PLAN_FIND_BUILD_JS}
  var hit = planFindLive(document);
  var name = hit.name;
  var btn = hit.btn;
  if (!name || !btn) return { present: false };
  var filename = String(name.innerText || "").replace(/\\s+/g, " ").trim() || "Plan";
  var conversation_id = "";
  var overview = "";
  var n = name;
  for (var i = 0; i < 40 && n; i++) {
    var id = n.getAttribute && n.getAttribute("data-composer-id");
    if (id && String(id).trim() && !conversation_id) conversation_id = String(id).trim();
    var comp = n.getAttribute && n.getAttribute("data-component");
    if (comp === "transcript-card-root" && !overview) {
      overview = String(n.innerText || "").replace(/\\s+/g, " ").trim()
        .replace(/^Created Plan\\s*/i, "")
        .replace(filename, "")
        .replace(/\\s*View Plan[\\s\\S]*$/i, "")
        .trim();
    }
    n = n.parentElement;
  }
  return { present: true, filename: filename, overview: overview, conversation_id: conversation_id };
}`;

/** 点 Build。真机 2026-09-15 Mac/Windows：element.click() 会启动 Implement the plan。不要再派 Enter。 */
export const PLAN_CLICK_BUILD_JS = `function () {
  ${PLAN_FIND_BUILD_JS}
  var btn = planFindBuild(document);
  if (!btn) return "GONE";
  var host = btn.parentElement || btn;
  if (typeof host.scrollIntoView === "function") host.scrollIntoView({ block: "center" });
  else if (typeof btn.scrollIntoView === "function") btn.scrollIntoView({ block: "center" });
  if (typeof btn.focus === "function") btn.focus();
  if (typeof btn.click === "function") btn.click();
  return "OK";
}`;

export type AskCdpInspect = AskInspect;

async function readWindowStamp(session: CdpSession, timeoutMs: number): Promise<string | null> {
  try {
    const v = await withCallTimeout(session.call("Runtime.evaluate", {
      expression: WINDOW_STAMP_READ_EXPRESSION,
      returnByValue: true,
    }), timeoutMs);
    const val = v?.result?.value;
    return typeof val === "string" && val ? val : null;
  } catch {
    return null;
  }
}

type PageConnectOpts = {
  /** 注入选窗才写章。问询回退只读，写失败不再把空章页交出去。 */
  writeStamp?: boolean;
  /** 只读全量持锁到这时刻就停。 */
  deadline?: number;
  /** 问询全量一拍只列一次 /json。 */
  listOnce?: boolean;
};

function pageTitleKey(deps: CdpSubmitterDeps, workspaceRoot: string): string {
  const raw = typeof deps.windowTitle === "function" ? deps.windowTitle() : deps.windowTitle;
  return workspaceMatchName(raw ?? "") || workspaceFolderName(workspaceRoot);
}

async function connectWorkspacePage(
  deps: Required<Pick<CdpSubmitterDeps, "port">> & CdpSubmitterDeps,
  workspaceRoot: string,
  opts?: PageConnectOpts,
): Promise<{ ok: true; session: CdpSession; wsUrl: string } | { ok: false; reason: string }> {
  const fetchJson = deps.fetchJson ?? defaultFetchJson;
  const connect = deps.connect ?? defaultConnect;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  const writeStampEnabled = opts?.writeStamp !== false;
  const pastDeadline = () => typeof opts?.deadline === "number" && now() >= opts.deadline;
  if (pastDeadline()) return { ok: false, reason: "CDP_SCAN_BUDGET" };
  const url = `http://127.0.0.1:${deps.port}/json`;
  // Windows 上同一端口的 /json 稳定约 3 秒。1.5 秒会在正文到达前拆掉连接，注入失败，新对话是空的。
  const listMs = 4500;
  const listed = opts?.listOnce
    ? await (async () => {
      try {
        return { ok: true as const, body: await fetchJson(url, listMs) };
      } catch (e) {
        return { ok: false as const, reason: classifyFetchError(e) };
      }
    })()
    : await fetchJsonWithRetry(fetchJson, url, listMs, { sleep: deps.sleep });
  if (!listed.ok) return { ok: false, reason: listed.reason };
  const targets = listed.body as any[];
  const windowId = typeof deps.windowId === "string" ? deps.windowId.trim() : "";
  const timeoutMs = callBudget(deps);
  if (windowId) {
    const pages = (Array.isArray(targets) ? targets : []).filter(
      (t) => t?.type === "page" && typeof t.webSocketDebuggerUrl === "string" && t.webSocketDebuggerUrl,
    );
    const opened: { session: CdpSession; stamp: string | null; title: string; wsUrl: string }[] = [];
    let sawTimeout = false;
    let connectFail = "";
    const closeExcept = (keep: CdpSession | null) => {
      for (const o of opened) {
        if (o.session !== keep) o.session.close();
      }
    };
    for (const t of pages) {
      if (pastDeadline()) {
        closeExcept(null);
        return { ok: false, reason: "CDP_SCAN_BUDGET" };
      }
      const wsUrl = debugSocketUrl(String(t.webSocketDebuggerUrl));
      try {
        const raw = await openDebugSocket(connect, wsUrl);
        if (pastDeadline()) {
          raw.close();
          closeExcept(null);
          return { ok: false, reason: "CDP_SCAN_BUDGET" };
        }
        const session = budgetSession(raw, timeoutMs);
        const stamp = await readWindowStamp(session, timeoutMs);
        if (timedOutSessions.has(session)) {
          // 这一页的 evaluate 没有回来。连接已拆掉，不能留到扫完再关，
          // 也不能当成「没盖章」去写章（写章会再挂 8 秒，并把 9222 占死）。
          sawTimeout = true;
          try { session.close(); } catch { /* already closed */ }
          continue;
        }
        opened.push({
          session,
          stamp,
          title: typeof t.title === "string" ? t.title : "",
          wsUrl,
        });
      } catch (e) {
        // 连不上不当成未盖章，也不据此 AMBIGUOUS。一页都没打开时要把连接失败交出去，
        // 不能写成 WINDOW_TARGET_NOT_FOUND（页在，只是这条调试连接没立起来）。
        if (!connectFail) connectFail = connectFailReason(e);
      }
    }
    const writeStamp = async (session: CdpSession): Promise<boolean> => {
      try {
        await session.call("Runtime.evaluate", {
          expression: windowStampWriteExpression(windowId),
          returnByValue: true,
        });
        return true;
      } catch (e) {
        log(`window stamp write failed: ${String(e)}`);
        return false;
      }
    };
    const hits = opened.filter((o) => o.stamp === windowId);
    if (hits.length === 1) {
      closeExcept(hits[0]!.session);
      return { ok: true, session: hits[0]!.session, wsUrl: hits[0]!.wsUrl };
    }
    if (hits.length > 1) {
      closeExcept(null);
      return { ok: false, reason: "WINDOW_TARGET_AMBIGUOUS" };
    }
    const titleKey = pageTitleKey(deps, workspaceRoot);
    const titleHits = opened.filter((o) => titleMatchesWorkspace(o.title, titleKey));
    const unstamped = titleHits.filter((o) => !o.stamp);
    if (unstamped.length === 1) {
      const chosen = unstamped[0]!;
      closeExcept(chosen.session);
      if (!writeStampEnabled) {
        chosen.session.close();
        return { ok: false, reason: "WINDOW_TARGET_NOT_FOUND" };
      }
      let wrote = await writeStamp(chosen.session);
      if (!wrote) wrote = await writeStamp(chosen.session);
      if (!wrote) {
        chosen.session.close();
        log("cdp phase: stamp-write CDP_CALL_TIMEOUT");
        return { ok: false, reason: "CDP_CALL_TIMEOUT" };
      }
      return { ok: true, session: chosen.session, wsUrl: chosen.wsUrl };
    }
    closeExcept(null);
    if (unstamped.length > 1) return { ok: false, reason: "WINDOW_TARGET_AMBIGUOUS" };
    if (sawTimeout) {
      log("cdp phase: stamp-read CDP_CALL_TIMEOUT");
      return { ok: false, reason: "CDP_CALL_TIMEOUT" };
    }
    if (opened.length === 0 && connectFail) return { ok: false, reason: connectFail };
    return { ok: false, reason: "WINDOW_TARGET_NOT_FOUND" };
  }
  const picked = pickCdpPage(targets, workspaceRoot, pageTitleKey(deps, workspaceRoot));
  if (!picked.ok) return picked;
  if (pastDeadline()) return { ok: false, reason: "CDP_SCAN_BUDGET" };
  try {
    const raw = await openDebugSocket(connect, picked.wsUrl);
    if (pastDeadline()) {
      raw.close();
      return { ok: false, reason: "CDP_SCAN_BUDGET" };
    }
    return { ok: true, session: budgetSession(raw, timeoutMs), wsUrl: debugSocketUrl(picked.wsUrl) };
  } catch (e) {
    return { ok: false, reason: connectFailReason(e) };
  }
}

async function dispatchKey(session: CdpSession, key: "Enter" | "Escape"): Promise<void> {
  const code = key === "Enter" ? "Enter" : "Escape";
  const vk = key === "Enter" ? 13 : 27;
  await session.call("Input.dispatchKeyEvent", {
    type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  });
  await session.call("Input.dispatchKeyEvent", {
    type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  });
}

function unknownFrom(e: unknown): AskCdpInspect {
  const msg = e instanceof Error ? e.message : String(e);
  return { unknown: true, reason: msg === "CDP_CALL_TIMEOUT" ? msg : `CDP_EVAL_FAIL:${msg}` };
}

async function probePage(session: CdpSession, timeoutMs: number): Promise<AskCdpInspect> {
  const ask = parseAskInspect(await withCallTimeout(session.call("Runtime.evaluate", {
    expression: `(${ASK_INSPECT_JS})()`, returnByValue: true,
  }).then((x) => x?.result?.value), timeoutMs));
  if (ask.present && ask.options.length > 0) return ask;
  return planInspectToAsk(parsePlanInspect(
    await withCallTimeout(session.call("Runtime.evaluate", {
      expression: `(${PLAN_INSPECT_JS})()`, returnByValue: true,
    }).then((x) => x?.result?.value), timeoutMs),
  ));
}

export function createAskQuestionDriver(deps: CdpSubmitterDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let rememberedUrl: string | null = null;
  let rescanNotBefore = 0;

  async function inspectLocked(workspaceRoot: string, now: () => number): Promise<AskCdpInspect> {
    const connect = deps.connect ?? defaultConnect;
    const timeoutMs = callBudget(deps);
    const windowId = typeof deps.windowId === "string" ? deps.windowId.trim() : "";
    if (rememberedUrl) {
      const url = rememberedUrl;
      try {
        const raw = await openDebugSocket(connect, url);
        const session = budgetSession(raw, timeoutMs);
        if (windowId) {
          const stamp = await readWindowStamp(session, timeoutMs);
          if (stamp !== windowId) {
            session.close();
            rememberedUrl = null;
          } else {
            try {
              return await probePage(session, timeoutMs);
            } catch (e) {
              return unknownFrom(e);
            } finally {
              session.close();
            }
          }
        } else {
          try {
            return await probePage(session, timeoutMs);
          } catch (e) {
            return unknownFrom(e);
          } finally {
            session.close();
          }
        }
      } catch {
        rememberedUrl = null;
      }
    }
    if (now() < rescanNotBefore) return { unknown: true, reason: "CDP_SCAN_COOLDOWN" };
    const hit = await connectWorkspacePage(deps, workspaceRoot, {
      writeStamp: false,
      deadline: now() + CDP_LOCK_WAIT_MS,
      listOnce: true,
    });
    if (!hit.ok) {
      rescanNotBefore = now() + WS_HEARTBEAT_MS;
      return { unknown: true, reason: hit.reason };
    }
    rememberedUrl = hit.wsUrl;
    try {
      return await probePage(hit.session, timeoutMs);
    } catch (e) {
      return unknownFrom(e);
    } finally {
      hit.session.close();
    }
  }

  async function inspect(workspaceRoot: string): Promise<AskCdpInspect> {
    const now = deps.now ?? Date.now;
    if (!deps.cdpLockPath) return inspectLocked(workspaceRoot, now);
    const lock = await acquireCdpLock({
      lockPath: deps.cdpLockPath,
      timeoutMs: 0,
      sleep: deps.sleep,
      now,
    });
    if (!lock.ok) return { unknown: true, reason: "CDP_LOCK_TIMEOUT" };
    try {
      return await inspectLocked(workspaceRoot, now);
    } finally {
      lock.release();
    }
  }

  async function submit(
    workspaceRoot: string,
    action: "continue" | "skip" | "freeform",
    letter?: string,
    kind?: "plan",
    text?: string,
    picks?: { index: number; letter: string; text?: string }[],
  ): Promise<CdpSubmitResult> {
    const hit = await connectWorkspacePage(deps, workspaceRoot);
    if (!hit.ok) return { ok: false, reason: hit.reason };
    try {
      if (action === "continue" && kind === "plan") {
        const clicked = String(await hit.session.call("Runtime.evaluate", {
          expression: `(${PLAN_CLICK_BUILD_JS})()`,
          returnByValue: true,
        }).then((x) => x?.result?.value));
        if (clicked !== "OK") return { ok: false, reason: clicked === "GONE" ? "ASK_WIDGET_NOT_FOUND" : "ASK_INVALID_OPTION" };
        for (let i = 0; i < 8; i++) {
          const v = await hit.session.call("Runtime.evaluate", {
            expression: `(${PLAN_INSPECT_JS})()`, returnByValue: true,
          }).then((x) => x?.result?.value);
          if (!v || v.present !== true) return { ok: true };
          await sleep(400);
        }
        return { ok: false, reason: "ASK_SUBMIT_FAILED" };
      }
      if (action === "freeform") {
        const focused = String(await hit.session.call("Runtime.evaluate", {
          expression: `(${ASK_FOCUS_FREEFORM_JS})()`,
          returnByValue: true,
        }).then((x) => x?.result?.value));
        if (focused !== "OK") return { ok: false, reason: focused === "GONE" ? "ASK_WIDGET_NOT_FOUND" : "ASK_INVALID_OPTION" };
        await hit.session.call("Input.insertText", { text: String(text || "") });
        await dispatchKey(hit.session, "Enter");
      } else if (action === "continue") {
        const list = picks?.length ? picks : [{ index: 0, letter: String(letter || "") }];
        const notes = list.filter((p) => p.text);
        const letters = list.filter((p) => !p.text);
        for (const pick of letters) {
          const clicked = String(await hit.session.call("Runtime.evaluate", {
            expression: `(${ASK_CLICK_LETTER_JS})(${JSON.stringify(String(pick.letter || "").toUpperCase())}, ${JSON.stringify(pick.index)})`,
            returnByValue: true,
          }).then((x) => x?.result?.value));
          if (clicked !== "OK") return { ok: false, reason: clicked === "GONE" ? "ASK_WIDGET_NOT_FOUND" : "ASK_INVALID_OPTION" };
        }
        for (const pick of notes) {
          const focused = String(await hit.session.call("Runtime.evaluate", {
            expression: `(${ASK_FOCUS_FREEFORM_JS})(${JSON.stringify(pick.index)})`,
            returnByValue: true,
          }).then((x) => x?.result?.value));
          if (focused !== "OK") return { ok: false, reason: focused === "GONE" ? "ASK_WIDGET_NOT_FOUND" : "ASK_INVALID_OPTION" };
          await hit.session.call("Input.insertText", { text: String(pick.text || "") });
        }
        await dispatchKey(hit.session, "Enter");
      } else {
        const clicked = String(await hit.session.call("Runtime.evaluate", {
          expression: `(${ASK_CLICK_SKIP_JS})()`,
          returnByValue: true,
        }).then((x) => x?.result?.value));
        if (clicked === "GONE") return { ok: false, reason: "ASK_WIDGET_NOT_FOUND" };
        if (clicked !== "OK") await dispatchKey(hit.session, "Escape");
      }
      for (let i = 0; i < 8; i++) {
        const v = await hit.session.call("Runtime.evaluate", {
          expression: `(${ASK_INSPECT_JS})()`, returnByValue: true,
        }).then((x) => x?.result?.value);
        if (!v || v.present !== true) return { ok: true };
        await sleep(400);
      }
      return { ok: false, reason: "ASK_SUBMIT_FAILED" };
    } catch (e) {
      return callFail(e);
    } finally {
      hit.session.close();
    }
  }

  return { inspect, submit };
}

export type CdpSubmitOpts = {
  reclaim?: string[];
  shouldAbort?: () => boolean;
  /** 长注入中途续命。hub 只在上次 progress 后再静默 30s 才记 DISPATCH_TIMEOUT。 */
  onProgress?: () => void;
};

function aborted(shouldAbort?: () => boolean): { ok: false; reason: "CANCELLED" } | null {
  return shouldAbort?.() ? { ok: false, reason: "CANCELLED" } : null;
}

function normDraft(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function reclaimHit(existing: string, reclaim?: string[]): boolean {
  if (!existing || !reclaim?.length) return false;
  const n = normDraft(existing);
  return reclaim.some((r) => {
    const x = normDraft(r);
    return !!x && x === n;
  });
}

/**
 * Input.insertText 遇到换行即停，后文不会进入 composer。
 * 这个框里换行是 Shift+Enter，裸 Enter 是发送。按行写入，不改提示词、不改 DOM。
 */
async function insertComposerText(session: CdpSession, text: string, onProgress?: () => void): Promise<void> {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    onProgress?.();
    if (i > 0) await shiftEnter(session);
    const line = lines[i] ?? "";
    if (line) await session.call("Input.insertText", { text: line });
  }
}

async function shiftEnter(session: CdpSession): Promise<void> {
  const key = {
    modifiers: 8,
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  };
  await session.call("Input.dispatchKeyEvent", { type: "keyDown", ...key });
  await session.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

/** 真机 2026-09-18：Cmd/Ctrl+A + Input.insertText 整框替换，不翻倍。禁止 selectAllChildren+delete。 */
async function selectAllComposer(session: CdpSession): Promise<void> {
  const meta = process.platform === "win32" ? 2 : 4;
  await session.call("Input.dispatchKeyEvent", {
    type: "keyDown", modifiers: meta, key: "a", code: "KeyA", windowsVirtualKeyCode: 65,
  });
  await session.call("Input.dispatchKeyEvent", {
    type: "keyUp", modifiers: meta, key: "a", code: "KeyA", windowsVirtualKeyCode: 65,
  });
}

export function createCdpSubmitter(deps: CdpSubmitterDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});

  return async function submit(workspaceRoot: string, prompt: string, opts?: CdpSubmitOpts): Promise<CdpSubmitResult> {
    const hit = await connectWorkspacePage(deps, workspaceRoot);
    if (!hit.ok) return hit;
    const session = hit.session;
    const reclaim = opts?.reclaim ?? [];

    try {
      // composer 在 newAgentChat 后异步挂载;同窗已有非空对话时要等到新空框出现,不能立刻 NON_EMPTY 放弃
      let focused = false;
      let draftMatched = false;
      let owned = false;
      let lastFocus = "NO_INPUT";
      for (let attempt = 0; attempt < 6 && !focused && !draftMatched && !owned; attempt++) {
        opts?.onProgress?.();
        const r = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_FOCUS_JS})(${JSON.stringify(prompt)}, ${JSON.stringify(reclaim)})`,
          returnByValue: true,
        }).then((x) => x?.result?.value));
        lastFocus = r;
        if (r === "OK") {
          focused = true;
        } else if (r === "DRAFT") {
          draftMatched = true;
        } else if (r === "OWNED") {
          owned = true;
        } else if (r.startsWith("NON_EMPTY:")) {
          const existing = r.slice("NON_EMPTY:".length);
          if (existing === prompt.trim()) {
            draftMatched = true;
          } else if (reclaimHit(existing, reclaim)) {
            owned = true;
          } else {
            await sleep(800);
          }
        } else {
          await sleep(800);
        }
      }
      if (!focused && !draftMatched && !owned) {
        if (lastFocus.startsWith("NON_EMPTY:")) {
          return { ok: false, reason: `NON_EMPTY_INPUT:${lastFocus.slice("NON_EMPTY:".length).slice(0, 30)}` };
        }
        return { ok: false, reason: "NO_INPUT_AFTER_RETRY" };
      }

      const stopped = aborted(opts?.shouldAbort);
      if (stopped) return stopped;
      if (owned || focused) {
        if (owned) await selectAllComposer(session);
        await insertComposerText(session, prompt, opts?.onProgress);
        const v = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_VERIFY_JS})(${JSON.stringify(prompt)})`, returnByValue: true,
        }).then((x) => x?.result?.value));
        if (v !== "OK") return { ok: false, reason: `VERIFY_FAIL:${v}` };
      }

      const stoppedEnter = aborted(opts?.shouldAbort);
      if (stoppedEnter) return stoppedEnter;
      const e = String(await session.call("Runtime.evaluate", {
        expression: `(${COMPOSER_ENTER_JS})(${JSON.stringify(prompt)})`, returnByValue: true,
      }).then((x) => x?.result?.value));
      if (e !== "OK") return { ok: false, reason: `ENTER_FAIL:${e}` };
      return { ok: true };
    } catch (e) {
      const failed = callFail(e);
      if (failed.reason === "CDP_CALL_TIMEOUT") log("cdp phase: composer CDP_CALL_TIMEOUT");
      return failed;
    } finally {
      session.close();
    }
  };
}

export type ImagePasteStep = { bytes: Buffer; mime: string };

export function createImagePaster(deps: CdpSubmitterDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});
  const meta = process.platform === "win32" ? 2 : 4;

  return async function paste(
    workspaceRoot: string,
    prompt: string,
    steps: ImagePasteStep[],
    writeClipboard: (bytes: Buffer, mime: string) => void | Promise<void>,
    autoSubmit: boolean,
    shouldAbort?: () => boolean,
    onProgress?: () => void,
  ): Promise<CdpSubmitResult> {
    const hit = await connectWorkspacePage(deps, workspaceRoot);
    if (!hit.ok) return hit;
    const session = hit.session;

    try {
      let focused = false;
      for (let attempt = 0; attempt < 6 && !focused; attempt++) {
        onProgress?.();
        const r = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_FOCUS_IMAGE_JS})()`, returnByValue: true,
        }).then((x) => x?.result?.value));
        if (r === "OK") focused = true;
        else await sleep(800);
      }
      if (!focused) return { ok: false, reason: "NO_INPUT_AFTER_RETRY" };

      for (let i = 0; i < steps.length; i++) {
        const stopped = aborted(shouldAbort);
        if (stopped) return stopped;
        onProgress?.();
        const step = steps[i]!;
        await writeClipboard(step.bytes, step.mime);
        let okChip = false;
        // 先数芯片：已经贴上的不得再 Cmd+V（探测失败也不连贴三张）。
        for (let retry = 0; retry < 3 && !okChip; retry++) {
          const stoppedRetry = aborted(shouldAbort);
          if (stoppedRetry) return stoppedRetry;
          const n = Number(await session.call("Runtime.evaluate", {
            expression: `(${COMPOSER_CHIP_COUNT_JS})()`, returnByValue: true,
          }).then((x) => x?.result?.value));
          if (n >= i + 1) { okChip = true; break; }
          await session.call("Runtime.evaluate", {
            expression: `(${COMPOSER_FOCUS_IMAGE_JS})()`, returnByValue: true,
          });
          // 2026-10-23 真机：Meta+V 能到 aisplash 输入框，但不会发出 paste，芯片数停在 0。
          // commands:paste 才会带上 image/png，.context-pill-image 才会出现。
          await session.call("Input.dispatchKeyEvent", {
            type: "keyDown", modifiers: meta, key: "v", code: "KeyV", windowsVirtualKeyCode: 86,
            commands: ["paste"],
          });
          await session.call("Input.dispatchKeyEvent", {
            type: "keyUp", modifiers: meta, key: "v", code: "KeyV", windowsVirtualKeyCode: 86,
          });
          await sleep(400);
        }
        if (!okChip) {
          const n = Number(await session.call("Runtime.evaluate", {
            expression: `(${COMPOSER_CHIP_COUNT_JS})()`, returnByValue: true,
          }).then((x) => x?.result?.value));
          okChip = n >= i + 1;
        }
        if (!okChip) return { ok: false, reason: `CHIP_COUNT:${i + 1}` };
      }

      const stopped = aborted(shouldAbort);
      if (stopped) return stopped;
      if (prompt.trim()) {
        await insertComposerText(session, prompt, onProgress);
        const v = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_VERIFY_JS})(${JSON.stringify(prompt)})`, returnByValue: true,
        }).then((x) => x?.result?.value));
        if (v !== "OK") return { ok: false, reason: `VERIFY_FAIL:${v}` };
      }
      const stoppedEnter = aborted(shouldAbort);
      if (stoppedEnter) return stoppedEnter;
      if (autoSubmit) {
        const e = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_ENTER_JS})(${JSON.stringify(prompt)})`, returnByValue: true,
        }).then((x) => x?.result?.value));
        if (e !== "OK") return { ok: false, reason: `ENTER_FAIL:${e}` };
      }
      return { ok: true };
    } catch (e) {
      log(`image paste fail: ${String(e)}`);
      return callFail(e);
    } finally {
      session.close();
    }
  };
}

export function createFileMentionPaster(deps: CdpSubmitterDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});

  return async function paste(
    workspaceRoot: string,
    needles: string[],
  ): Promise<CdpSubmitResult> {
    const hit = await connectWorkspacePage(deps, workspaceRoot);
    if (!hit.ok) return hit;
    const session = hit.session;

    try {
      let focused = false;
      for (let attempt = 0; attempt < 6 && !focused; attempt++) {
        const r = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_FOCUS_IMAGE_JS})()`, returnByValue: true,
        }).then((x) => x?.result?.value));
        if (r === "OK") focused = true;
        else await sleep(800);
      }
      if (!focused) return { ok: false, reason: "NO_INPUT_AFTER_RETRY" };
      // Inbox files just landed; Windows typeahead lags (hub: FILE_MENTION_FAILED then retry ok).
      await sleep(800);

      const press = async (key: string, code: string, vk: number) => {
        await session.call("Input.dispatchKeyEvent", {
          type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
        });
        await session.call("Input.dispatchKeyEvent", {
          type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
        });
      };
      const typeAndClick = async (needle: string) => {
        await session.call("Input.insertText", { text: "@" });
        await sleep(400);
        await session.call("Input.insertText", { text: needle });
        await sleep(700);
        let clicked = "NO_MENU";
        for (let attempt = 0; attempt < 8 && clicked !== "OK" && clicked !== "AMBIGUOUS"; attempt++) {
          clicked = String(await session.call("Runtime.evaluate", {
            expression: `(${COMPOSER_CLICK_FILE_MENTION_JS})(${JSON.stringify(needle)})`, returnByValue: true,
          }).then((x) => x?.result?.value));
          if (clicked !== "OK" && clicked !== "AMBIGUOUS") await sleep(400);
        }
        return clicked;
      };
      const meta = process.platform === "win32" ? 2 : 4;
      // 2026-09-28 PF39WTSM：Escape 把焦点丢到 xterm-helper-textarea。
      // 裸 Backspace 即使焦点回到 composer 也不删字（25 次后查询还在）。
      // 选中 `@文件名` 后下一次 insertText 会替换它；选不中再 Ctrl/Cmd+A 加一次 Backspace。
      // 图片芯片在编辑器外面，全选不会拆芯片。已挂上的 mention 只在选不中查询时才会被全选清掉。
      const clearTyped = async (needle: string): Promise<boolean> => {
        await press("Escape", "Escape", 27);
        const selected = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_SELECT_QUERY_JS})(${JSON.stringify(needle)})`,
          returnByValue: true,
        }).then((x) => x?.result?.value));
        if (selected === "OK") return true;
        await session.call("Input.dispatchKeyEvent", {
          type: "keyDown", modifiers: meta, key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65,
        });
        await session.call("Input.dispatchKeyEvent", {
          type: "keyUp", modifiers: meta, key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65,
        });
        await press("Backspace", "Backspace", 8);
        return false;
      };
      // One retype for the whole paste. A just-written inbox file often has no
      // .mentions-menu until the workspace index catches up (~15s). A second
      // full dispatch then succeeds; do that wait here so the run is not rejected.
      let retypesLeft = 1;

      for (let i = 0; i < needles.length; i++) {
        const needle = needles[i]!;
        let clicked = await typeAndClick(needle);
        if (clicked === "AMBIGUOUS") {
          log(`file mention ambiguous needle=${needle}`);
          await clearTyped(needle);
          return { ok: false, reason: "MENTION_CLICK:AMBIGUOUS" };
        }
        if (clicked !== "OK" && retypesLeft > 0) {
          retypesLeft -= 1;
          log(`file mention menu not ready, retyping needle=${needle}`);
          // 先等索引。选区撑不过这 10 秒，所以清空放在等待之后、insertText 之前。
          await sleep(10_000);
          await clearTyped(needle);
          clicked = await typeAndClick(needle);
        }
        if (clicked === "AMBIGUOUS") {
          await clearTyped(needle);
          return { ok: false, reason: "MENTION_CLICK:AMBIGUOUS" };
        }
        if (clicked !== "OK") return { ok: false, reason: `MENTION_CLICK:${clicked}` };
        let okChip = false;
        const countChip = async () => {
          for (let retry = 0; retry < 5 && !okChip; retry++) {
            const n = Number(await session.call("Runtime.evaluate", {
              expression: `(${COMPOSER_FILE_MENTION_COUNT_JS})()`, returnByValue: true,
            }).then((x) => x?.result?.value));
            if (n >= i + 1) { okChip = true; break; }
            await sleep(300);
          }
        };
        await countChip();
        // Click can return OK while the chip node is still missing. Same one-shot
        // wait as the menu retype; do not backspace — the query text is already gone.
        if (!okChip && retypesLeft > 0) {
          retypesLeft -= 1;
          log(`file mention chip not ready, waiting needle=${needle}`);
          await sleep(10_000);
          await countChip();
        }
        if (!okChip) return { ok: false, reason: `FILE_MENTION_COUNT:${i + 1}` };
      }
      return { ok: true };
    } catch (e) {
      log(`file mention fail: ${String(e)}`);
      return callFail(e);
    } finally {
      session.close();
    }
  };
}

export function createComposerFinisher(deps: CdpSubmitterDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  return async function finish(
    workspaceRoot: string,
    prompt: string,
    autoSubmit: boolean,
    shouldAbort?: () => boolean,
    onProgress?: () => void,
  ): Promise<CdpSubmitResult> {
    const hit = await connectWorkspacePage(deps, workspaceRoot);
    if (!hit.ok) return hit;
    const session = hit.session;
    try {
      onProgress?.();
      await session.call("Runtime.evaluate", {
        expression: `(${COMPOSER_FOCUS_IMAGE_JS})()`, returnByValue: true,
      });
      if (prompt.trim()) {
        await insertComposerText(session, prompt, onProgress);
        await sleep(200);
        const v = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_VERIFY_JS})(${JSON.stringify(prompt)})`, returnByValue: true,
        }).then((x) => x?.result?.value));
        if (v !== "OK") return { ok: false, reason: `VERIFY_FAIL:${v}` };
      }
      const stoppedEnter = aborted(shouldAbort);
      if (stoppedEnter) return stoppedEnter;
      if (autoSubmit) {
        const e = String(await session.call("Runtime.evaluate", {
          expression: `(${COMPOSER_ENTER_JS})(${JSON.stringify(prompt)})`, returnByValue: true,
        }).then((x) => x?.result?.value));
        if (e !== "OK") return { ok: false, reason: `ENTER_FAIL:${e}` };
      }
      return { ok: true };
    } catch (e) {
      return callFail(e);
    } finally {
      session.close();
    }
  };
}
