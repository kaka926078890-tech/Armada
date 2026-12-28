import type { RunEvent } from "./types";
import { displayUserText } from "../../../extension/src/imageMarkers";
import { CURSOR_INTERNAL_CONTEXT_MARKERS, CURSOR_PROTOCOL_USER_PREFIXES, isCursorProtocolUser } from "../../src/outboundClaim";
import { optionIdsCollide } from "./askOptions";

export { CURSOR_INTERNAL_CONTEXT_MARKERS, CURSOR_PROTOCOL_USER_PREFIXES };

export type UserMention = { text: string; name: string; kind: string };

export type ChatBlock =
  | { kind: "user"; text: string; seq: number; imageIds?: string[]; mentions?: UserMention[] }
  | { kind: "assistant"; text: string; seq: number }
  | { kind: "notice"; text: string; seq: number; task?: boolean; taskKind?: "shell" | "subagent" }
  | { kind: "thought"; text: string; seq: number }
  | { kind: "turn_end"; seq: number }
  | { kind: "tool"; name: string; summary: string; seq: number; count?: number }
  | { kind: "file"; path: string; seq: number }
  | {
    kind: "ask";
    seq: number;
    request_id: string;
    prompt: string;
    options: { id: string; label: string; text: string; freeform?: boolean }[];
    questions?: { id: string; prompt: string; options: { id: string; label: string; text: string; freeform?: boolean }[] }[];
    action: "pending" | "submitting" | "submit_failed" | "resolved";
    error?: string;
    askKind?: "plan";
    continueAllowed?: boolean;
    context?: string;
  }
  | {
    kind: "subagent";
    title: string;
    status: string;
    seq: number;
    id?: string;
    task?: string;
    cid?: string;
    text?: string;
    durationMs?: number;
    model?: string;
  };

type SubagentBlock = Extract<ChatBlock, { kind: "subagent" }>;

function normTask(s: string | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

function betterTitle(a: string, b: string): string {
  const ag = !a || a === "子代理";
  const bg = !b || b === "子代理";
  if (ag && !bg) return b;
  if (bg && !ag) return a;
  return b || a;
}

function mergeSubagent(prev: SubagentBlock, next: SubagentBlock): SubagentBlock {
  const prevDone = prev.status === "completed" || prev.status === "error";
  const nextDone = next.status === "completed" || next.status === "error";
  return {
    kind: "subagent",
    seq: prev.seq,
    id: next.id || prev.id,
    title: betterTitle(prev.title, next.title),
    status: nextDone || !prevDone ? next.status : prev.status,
    task: normTask(next.task) ? next.task : prev.task,
    cid: next.cid || prev.cid,
    text: next.text || prev.text,
    durationMs: next.durationMs ?? prev.durationMs,
    model: next.model || prev.model,
  };
}

function subagentFromHook(p: any, status: string, seq: number): SubagentBlock {
  const title = String(p?.description || "").trim() || "子代理";
  const cid = typeof p?.conversation_id === "string" ? p.conversation_id.trim() : "";
  return {
    kind: "subagent",
    seq,
    id: String(p?.subagent_id ?? "").trim() || undefined,
    title,
    status,
    task: typeof p?.task === "string" ? p.task : undefined,
    cid: cid || undefined,
    durationMs: typeof p?.duration_ms === "number" ? p.duration_ms : undefined,
    model: String(p?.subagent_model ?? p?.model ?? ""),
  };
}

export const ASK_TOOL_NAME = "AskQuestion";

function askOptionsFromInput(input: Record<string, unknown> | undefined): { id: string; label: string; text: string; freeform?: boolean }[] {
  const questions = Array.isArray(input?.questions) ? input.questions : [];
  const q = questions[0] as Record<string, unknown> | undefined;
  const opts = Array.isArray(q?.options) ? q.options : [];
  const out: { id: string; label: string; text: string; freeform?: boolean }[] = [];
  for (const item of opts) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id.trim() : "";
    if (!id) continue;
    const label = typeof o.label === "string" && o.label.trim() ? o.label.trim() : id;
    const text = typeof o.text === "string" && o.text.trim() ? o.text.trim() : label;
    const opt: { id: string; label: string; text: string; freeform?: boolean } = { id, label, text };
    if (o.freeform === true) opt.freeform = true;
    out.push(opt);
  }
  return out;
}

function askQuestionsFrom(raw: unknown): { id: string; prompt: string; options: { id: string; label: string; text: string; freeform?: boolean }[] }[] {
  if (!Array.isArray(raw)) return [];
  const out: { id: string; prompt: string; options: { id: string; label: string; text: string; freeform?: boolean }[] }[] = [];
  raw.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const q = item as Record<string, unknown>;
    const prompt = typeof q.prompt === "string" && q.prompt.trim() ? q.prompt.trim() : "Questions";
    const options = askOptionsFromInput({ questions: [q] });
    if (!options.length) return;
    const id = typeof q.id === "string" && q.id.trim() ? q.id.trim() : `q${i}`;
    out.push({ id, prompt, options });
  });
  return out;
}

function askPromptFromInput(input: Record<string, unknown> | undefined): string {
  const questions = Array.isArray(input?.questions) ? input.questions : [];
  const q = questions[0] as Record<string, unknown> | undefined;
  const prompt = typeof q?.prompt === "string" ? q.prompt.trim() : "";
  return prompt || "Questions";
}

function askContinueAllowed(questions: { allow_multiple?: boolean; options?: { id?: string }[] }[]): boolean {
  if (!questions.length) return false;
  return questions.every((q) => {
    if (q?.allow_multiple === true) return false;
    const ids = (q?.options ?? [])
      .map((o) => (typeof o?.id === "string" ? o.id.trim() : ""))
      .filter(Boolean);
    return !optionIdsCollide(ids.map((id) => ({ id })));
  });
}

function askKindOf(raw: unknown): "plan" | undefined {
  return raw === "plan" ? "plan" : undefined;
}

function askBlockFromPayload(p: any, seq: number, action: "pending" | "resolved"): ChatBlock | null {
  const questions = Array.isArray(p?.questions) ? p.questions : [];
  if (!questions.length) return null;
  const request_id = typeof p?.request_id === "string" && p.request_id.trim()
    ? p.request_id.trim()
    : `ask-hook-${seq}`;
  const q = questions[0] as Record<string, unknown>;
  const prompt = typeof q?.prompt === "string" && q.prompt.trim() ? q.prompt.trim() : "Questions";
  const options = askOptionsFromInput({ questions });
  if (!options.length) return null;
  return {
    kind: "ask",
    seq,
    request_id,
    prompt,
    options,
    questions: askQuestionsFrom(questions),
    action,
    askKind: askKindOf(p.kind),
    continueAllowed: askContinueAllowed(questions),
  };
}

function parsePayload(raw: string): any {
  try { return JSON.parse(raw); } catch { return null; }
}

/** 去掉 Cursor transcript 包的 timestamp / user_query 壳,只留人看的那句。 */
export function extractUserText(raw: string): string {
  const q = raw.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/);
  if (q) return q[1].trim();
  return raw.replace(/<timestamp>[\s\S]*?<\/timestamp>\s*/g, "").trim();
}

function isCursorInternalContext(text: string): boolean {
  return CURSOR_INTERNAL_CONTEXT_MARKERS.some((marker) => text.includes(marker));
}

const IMAGE_CAPTION_RE = /^\[(?:图片|\d+ 张图片)\]\s*/;

export function userMessageCaption(text: string, imageIds?: string[]): string {
  if (!imageIds?.length) return text;
  return text.replace(IMAGE_CAPTION_RE, "");
}

function parseHookAttachmentIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string" && x.length > 0);
}

function parseHookMentions(raw: unknown): UserMention[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const o = row as { text?: unknown; name?: unknown; kind?: unknown };
    const text = typeof o.text === "string" ? o.text.trim() : "";
    if (!text) return [];
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim() : text;
    const kind = typeof o.kind === "string" && o.kind.trim() ? o.kind.trim() : "file";
    return [{ text, name, kind }];
  });
}

type UserEmitOpts = {
  simulated?: boolean;
  simulatedReason?: number;
  simulatedTitle?: string;
  suppressUi?: boolean;
  raw?: string;
  mentions?: UserMention[];
};

/** Cursor `SimulatedMsgReason.BACKGROUND_TASK_COMPLETION`. */
const BACKGROUND_TASK_COMPLETION = 3;

/**
 * `isSimulatedUserHidden` returns false for these `SimulatedMsgReason` numbers: the bubble is a
 * visible user action (plan execution, diff-tab buttons, quick actions). Other simulated
 * reasons are not drawn as a human message. Background task completion (3) is a
 * notification chip, and the acknowledgement sentence is not the chip.
 */
const VISIBLE_SIMULATED_REASONS = new Set([
  1, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 28, 29, 31, 32, 33, 34,
]);

function cursorOmitsSimulatedUser(text: string, opts?: UserEmitOpts): boolean {
  if (opts?.simulated === true) {
    const reason = opts.simulatedReason;
    if (typeof reason === "number" && VISIBLE_SIMULATED_REASONS.has(reason)) return false;
    return true;
  }
  // Stored rows predate the flag. Plan execution stays; shell / subagent acknowledgements do not.
  return isCursorProtocolUser(text) && !text.trim().startsWith("Implement the plan as specified");
}

function notificationTitle(raw: string, payloadTitle?: string): string {
  if (payloadTitle?.trim()) return payloadTitle.trim();
  const tagged = raw.match(/<title>\s*([\s\S]*?)\s*<\/title>/i);
  if (tagged?.[1]?.trim()) return tagged[1].trim();
  const line = raw.match(/(?:^|\n)title:\s*(.+)/i);
  return line?.[1]?.trim() ?? "";
}

function finishedChip(title: string): string {
  return title ? `Finished ${title}` : "Finished";
}

/** Notification text `kind: shell|subagent`. `foldNotificationGroups` groups only the same kind. */
function notificationTaskKind(raw: string): "shell" | "subagent" | undefined {
  const kind = raw.match(/^\s*kind:\s*(shell|subagent)\s*$/im)?.[1]?.toLowerCase();
  return kind === "shell" || kind === "subagent" ? kind : undefined;
}

function isBackgroundTaskNotice(text: string, opts?: UserEmitOpts): boolean {
  if (opts?.simulated === true) return opts.simulatedReason === BACKGROUND_TASK_COMPLETION;
  const raw = opts?.raw ?? text;
  // jsonl 协议确认句走 isSimulatedUserHidden，不进 Finished 折叠组。折叠只跟 isBackgroundTaskCompletion：reason 3 或 system_notification。
  return raw.includes("<system_notification>");
}

function emitTaskNotice(seq: number, opts?: UserEmitOpts): ChatBlock[] {
  const taskKind = notificationTaskKind(opts?.raw ?? "");
  const extra = taskKind ? { taskKind } : {};
  if (opts?.suppressUi === true) return [{ kind: "notice", text: "", seq, task: true, ...extra }];
  return [{ kind: "notice", text: finishedChip(notificationTitle(opts?.raw ?? "", opts?.simulatedTitle)), seq, task: true, ...extra }];
}

function emitUser(text: string, seq: number, imageIds?: string[], opts?: UserEmitOpts): ChatBlock[] {
  if (isBackgroundTaskNotice(text, opts)) return emitTaskNotice(seq, opts);
  if (!text) return [];
  if (cursorOmitsSimulatedUser(text, opts)) return [];
  if (isCursorInternalContext(text) && !isCursorProtocolUser(text)) {
    return [{ kind: "thought", text, seq }];
  }
  return [{
    kind: "user",
    text,
    seq,
    ...(imageIds?.length ? { imageIds } : {}),
    ...(opts?.mentions?.length ? { mentions: opts.mentions } : {}),
  }];
}

/** 首轮派发的 Cursor hook 没有 blob id；run.attachments 仍是当轮引用。多条无 id 的图片用户句只盖最后一条。 */
export function stampFallbackImageIds(blocks: ChatBlock[], attachmentIds: string[]): ChatBlock[] {
  if (!attachmentIds.length) return blocks;
  const need = blocks.filter((b): b is Extract<ChatBlock, { kind: "user" }> =>
    b.kind === "user" && !b.imageIds?.length && IMAGE_CAPTION_RE.test(b.text),
  );
  if (!need.length) return blocks;
  const target = need.length === 1 ? need[0] : need.at(-1)!;
  return blocks.map((b) => (b === target ? { ...b, imageIds: attachmentIds } : b));
}

/** transcript 用户句没有 blob id；hook BSP 有。同文案按出现顺序盖回去，供缩略图。 */
function stampUserImageIds(blocks: ChatBlock[], donors: ChatBlock[]): ChatBlock[] {
  const unused = donors.filter((b): b is Extract<ChatBlock, { kind: "user" }> =>
    b.kind === "user" && (!!b.imageIds?.length || !!b.mentions?.length),
  );
  if (!unused.length) return blocks;
  return blocks.map((b) => {
    if (b.kind !== "user" || b.imageIds?.length) return b;
    const key = attachmentTextKey(b.text);
    const i = unused.findIndex((h) => attachmentTextKey(h.text) === key);
    if (i < 0) return b;
    const [h] = unused.splice(i, 1);
    if (!h) return b;
    return {
      ...b,
      ...(h.imageIds?.length ? { imageIds: h.imageIds } : {}),
      ...(h.mentions?.length && !b.mentions?.length ? { mentions: h.mentions } : {}),
    };
  });
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? p;
}

function toolSummary(name: string, input: Record<string, unknown> | undefined): string {
  if (!input) return name;
  if (name === "Task") {
    const d = String(input.description ?? "").trim();
    return d ? `子代理 · ${d}` : "子代理";
  }
  const path = String(input.path ?? input.file_path ?? input.glob ?? input.glob_pattern ?? "");
  if (path) return `${name} · ${basename(path)}`;
  const pattern = String(input.pattern ?? "");
  if (pattern) return `${name} · ${pattern.slice(0, 40)}`;
  return name;
}

function transcriptBlocks(ev: RunEvent, p: any): ChatBlock[] {
  if (p?.type === "turn_ended") return [{ kind: "turn_end", seq: ev.seq }];
  const role = p?.role;
  const parts: any[] = Array.isArray(p?.message?.content) ? p.message.content : [];
  const out: ChatBlock[] = [];
  if (role === "user") {
    const text = parts.filter((c) => c?.type === "text").map((c) => String(c.text ?? "")).join("\n");
    const shown = displayUserText(extractUserText(text));
    return emitUser(shown, ev.seq, undefined, { raw: text });
  }
  if (role === "assistant") {
    const hasToolUse = parts.some((c) => c?.type === "tool_use" && c.name);
    const askPart = parts.find((c) => c?.type === "tool_use" && c.name === ASK_TOOL_NAME);
    const askHasOptions = !!askPart && askOptionsFromInput((askPart.input ?? {}) as Record<string, unknown>).length > 0;
    const askContext = askHasOptions
      ? parts.filter((c) => c?.type === "text" && c.text).map((c) => String(c.text)).join("\n\n").trim()
      : "";
    for (const c of parts) {
      if (askHasOptions && c?.type === "text") continue;
      if (c?.type === "text" && c.text) {
        out.push({ kind: hasToolUse ? "thought" : "assistant", text: String(c.text), seq: ev.seq });
      }
      if (c?.type === "tool_use" && c.name === "Task") {
        const input = (c.input ?? {}) as Record<string, unknown>;
        out.push({
          kind: "subagent",
          seq: ev.seq,
          title: String(input.description ?? "").trim() || "子代理",
          status: "running",
          task: typeof input.prompt === "string" ? input.prompt : undefined,
          model: String(input.model ?? ""),
        });
        continue;
      }
      if (c?.type === "tool_use" && c.name === ASK_TOOL_NAME) {
        const input = (c.input ?? {}) as Record<string, unknown>;
        const options = askOptionsFromInput(input);
        const questions = Array.isArray(input.questions) ? input.questions as { allow_multiple?: boolean }[] : [];
        if (options.length) {
          out.push({
            kind: "ask",
            seq: ev.seq,
            request_id: typeof c.id === "string" && c.id.trim() ? c.id.trim() : `ask-jsonl-${ev.seq}`,
            prompt: askPromptFromInput(input),
            options,
            questions: askQuestionsFrom(input.questions),
            action: "resolved",
            askKind: askKindOf(input.kind),
            continueAllowed: askContinueAllowed(questions),
            ...(askContext ? { context: askContext } : {}),
          });
        }
        continue;
      }
      if (c?.type === "tool_use" && c.name) {
        out.push({ kind: "tool", name: String(c.name), summary: toolSummary(String(c.name), c.input), seq: ev.seq });
      }
    }
  }
  return out;
}

/** `/s:<n>` belongs to the user bubble before the slash. Tool rows are not a reply. */
function stepParentId(id: string): string | null {
  const slash = id.indexOf("/");
  const back = id.indexOf("\\");
  const cut = slash < 0 ? back : back < 0 ? slash : Math.min(slash, back);
  if (cut <= 0) return null;
  const tail = id.slice(cut + 1);
  if (!/^s:\d+$/.test(tail)) return null;
  return id.slice(0, cut);
}

function hookUserBody(raw: string): string {
  if (raw.includes("<system_notification>") && !raw.includes("<user_query>")) return "";
  if (raw.includes("<user_query>")) return extractUserText(raw);
  return raw;
}

function hookBlocks(ev: RunEvent, p: any): ChatBlock[] {
  const hook = ev.hook_event_name;
  if (hook === "beforeSubmitPrompt" && typeof p?.prompt === "string") {
    const ids = parseHookAttachmentIds(p?.attachmentIds);
    const shown = displayUserText(hookUserBody(p.prompt), ids.length);
    const simulated = p.simulated === true;
    const reason = typeof p.simulated_reason === "number" ? p.simulated_reason : undefined;
    const title = typeof p.simulated_title === "string" ? p.simulated_title : undefined;
    const mentions = parseHookMentions(p?.mentions);
    return emitUser(shown, ev.seq, ids, {
      raw: p.prompt,
      ...(simulated ? { simulated: true, simulatedReason: reason } : {}),
      ...(title ? { simulatedTitle: title } : {}),
      ...(p.simulated_suppress_ui === true ? { suppressUi: true } : {}),
      ...(mentions.length ? { mentions } : {}),
    });
  }
  if (hook === "afterAgentThought" && typeof p?.text === "string" && p.text.trim()) {
    return [{ kind: "thought", text: p.text.trim(), seq: ev.seq }];
  }
  if (hook === "preToolUse" && typeof p?.tool_name === "string") {
    return [{ kind: "tool", name: p.tool_name, summary: toolSummary(p.tool_name, p.tool_input), seq: ev.seq }];
  }
  if (hook === "afterFileEdit" && typeof p?.file_path === "string") {
    return [{ kind: "file", path: p.file_path, seq: ev.seq }];
  }
  if (hook === "followupRejected" && typeof p?.text === "string" && p.text.trim()) {
    return [{ kind: "notice", text: p.text.trim(), seq: ev.seq }];
  }
  if (hook === "afterAgentResponse" && typeof p?.text === "string" && p.text.trim()) {
    const text = p.text.trim().replace(/\[子代理\]\([^)]+\)\s*/g, "子代理 ");
    return [{ kind: "assistant", text, seq: ev.seq }];
  }
  if (hook === "subagentStart") {
    return [subagentFromHook(p, "running", ev.seq)];
  }
  if (hook === "subagentStop") {
    return [subagentFromHook(p, String(p?.status ?? "completed"), ev.seq)];
  }
  if (hook === "askQuestion") {
    const b = askBlockFromPayload(p, ev.seq, "pending");
    return b ? [b] : [];
  }
  if (hook === "askQuestionResolved") {
    const request_id = typeof p?.request_id === "string" ? p.request_id : "";
    if (!request_id) return [];
    return [{ kind: "ask", seq: ev.seq, request_id, prompt: "", options: [], action: "resolved" }];
  }
  return [];
}

function dedupe(blocks: ChatBlock[]): ChatBlock[] {
  const out: ChatBlock[] = [];
  const subById = new Map<string, number>();
  const subByTask = new Map<string, number>();
  const askById = new Map<string, number>();
  let lastThought = "";
  const asstSeen = new Set<string>();
  for (const b of blocks) {
    if (b.kind === "user") {
      asstSeen.clear();
    }
    if (b.kind === "thought") {
      if (b.text === lastThought) continue;
      lastThought = b.text;
    } else if (b.kind === "assistant") {
      // jsonl 在 turn_ended 后再写同一轮：连续同文（A,A）或夹工具的 A/B/A/B 都只留先到的正文。
      // 操作员用户句清集合，跨轮同文回复仍是两条气泡。
      if (asstSeen.has(b.text)) continue;
      asstSeen.add(b.text);
    } else if (b.kind === "ask") {
      const prev = b.request_id ? askById.get(b.request_id) : undefined;
      if (prev !== undefined) {
        const old = out[prev];
        if (old.kind === "ask") {
          const merged: typeof old = {
            ...old,
            prompt: b.prompt || old.prompt,
            options: b.options.length ? b.options : old.options,
            action: b.action === "pending" ? old.action === "resolved" ? "pending" : b.action : b.action,
            error: b.error || old.error,
            request_id: b.request_id || old.request_id,
            context: b.context || old.context,
          };
          out[prev] = merged;
          if (merged.request_id) askById.set(merged.request_id, prev);
        }
        continue;
      }
      if (b.request_id) askById.set(b.request_id, out.length);
    } else if (b.kind === "subagent") {
      const id = (b.id ?? "").trim();
      const task = normTask(b.task);
      let prev: number | undefined;
      if (id) prev = subById.get(id);
      if (prev === undefined && task) prev = subByTask.get(task);
      if (prev !== undefined) {
        const old = out[prev];
        if (old.kind === "subagent") {
          const merged = mergeSubagent(old, b);
          out[prev] = merged;
          if ((merged.id ?? "").trim()) subById.set(merged.id!.trim(), prev);
          if (normTask(merged.task)) subByTask.set(normTask(merged.task), prev);
        }
        continue;
      }
      if (id) subById.set(id, out.length);
      if (task) subByTask.set(task, out.length);
    }
    out.push(b);
  }
  return out;
}

function lastAssistantBlock(blocks: ChatBlock[]): Extract<ChatBlock, { kind: "assistant" }> | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b?.kind === "assistant") return b;
  }
  return undefined;
}

/**
 * Cursor jsonl: one assistant line is one UI unit; turn_ended closes a generation.
 * Keep the last text-only of the first generation (operator answer) and of the last
 * generation (latest protocol status). Other assistants become thoughts.
 * Composer db progress lines before the final body become thoughts. Cursor folds
 * those into Worked for; the detail body keeps the last operator answer.
 */
function applyCursorGenerations(blocks: ChatBlock[]): ChatBlock[] {
  const turns = splitChatTurns(blocks);
  const out: ChatBlock[] = [];
  for (const turn of turns) {
    const gens: ChatBlock[][] = [[]];
    for (const b of turn) {
      if (b.kind === "turn_end") {
        gens.push([]);
        continue;
      }
      gens[gens.length - 1]!.push(b);
    }
    while (gens.length > 1 && gens[gens.length - 1]!.length === 0) gens.pop();
    const first = lastAssistantBlock(gens[0] ?? []);
    const last = lastAssistantBlock(gens[gens.length - 1] ?? []);
    const keep = new Set<ChatBlock>();
    if (first) keep.add(first);
    if (last) keep.add(last);
    const noticeAt = turn.findIndex((b) => b.kind === "notice" && b.task);
    if (noticeAt >= 0) {
      const operatorBody = lastAssistantBlock(turn.slice(0, noticeAt));
      if (operatorBody) keep.add(operatorBody);
      // `foldNotificationGroups` already chose which post-notice assistant stays visible. Do not
      // drop an earlier group's report just because a later group also kept one.
      for (let i = noticeAt + 1; i < turn.length; i++) {
        const b = turn[i];
        if (b?.kind === "assistant") keep.add(b);
      }
    }
    for (const gen of gens) {
      for (const b of gen) {
        if (b.kind === "assistant" && !keep.has(b)) {
          out.push({ kind: "thought", text: b.text, seq: b.seq });
        } else {
          out.push(b);
        }
      }
    }
  }
  return out;
}

/** Cursor 把当轮思考接在 jsonl 助手正文后面。hook 的 afterAgentResponse 才是正文。 */
export function stripAppendedThought(text: string, replies: readonly string[]): string {
  let best: string | null = null;
  for (const raw of replies) {
    const reply = raw.trim();
    if (reply.length < 40) continue;
    if (best && reply.length <= best.length) continue;
    if (!text.startsWith(reply)) continue;
    if (!text.slice(reply.length).startsWith("\n\n")) continue;
    best = reply;
  }
  return best ?? text;
}

/** Ask 那一行 jsonl：正文后面接着当轮思考，原文就是某条 afterAgentThought。 */
export function stripTrailingThoughts(text: string, thoughts: readonly string[]): string {
  let out = text.trim();
  for (let changed = true; changed;) {
    changed = false;
    for (const raw of thoughts) {
      const t = raw.trim();
      if (t.length < 20 || t.length >= out.length || !out.endsWith(t)) continue;
      const head = out.slice(0, out.length - t.length);
      if (!head.endsWith("\n\n")) continue;
      out = head.trim();
      changed = true;
    }
  }
  return out;
}

function isTaskNotice(b: ChatBlock): b is Extract<ChatBlock, { kind: "notice" }> {
  return b.kind === "notice" && b.task === true;
}

function groupHasTool(rows: ChatBlock[]): boolean {
  return rows.some((b) => b.kind === "tool" || b.kind === "file" || b.kind === "subagent");
}

function sameNoticeKind(a: Extract<ChatBlock, { kind: "notice" }>, b: ChatBlock): boolean {
  return isTaskNotice(b) && (a.taskKind ?? "") === (b.taskKind ?? "");
}

/**
 * `foldNotificationGroups`: consecutive background-task notifications of the same
 * `kind: shell|subagent` collapse. Tool batches, and every subagent batch, keep
 * the last assistant markdown; shell batches without tools hide every reminder reply.
 * A later shell group does not swallow the subagent report Cursor already left visible.
 * Detail is body-only, but tools still decide which reply Cursor leaves visible.
 */
function foldCursorNotificationGroups(blocks: ChatBlock[]): ChatBlock[] {
  const out: ChatBlock[] = [];
  let i = 0;
  while (i < blocks.length) {
    const cur = blocks[i]!;
    if (!isTaskNotice(cur)) {
      out.push(cur);
      i += 1;
      continue;
    }
    const batch: ChatBlock[] = [];
    while (i < blocks.length) {
      const b = blocks[i]!;
      if (b.kind === "user") break;
      if (isTaskNotice(b) && batch.length > 0 && !sameNoticeKind(cur, b)) break;
      if (isTaskNotice(b) || batch.length > 0) {
        batch.push(b);
        i += 1;
        continue;
      }
      break;
    }
    const tools = groupHasTool(batch);
    const keepLast = tools || cur.taskKind === "subagent";
    let lastAssistant = -1;
    if (keepLast) {
      for (let k = batch.length - 1; k >= 0; k--) {
        if (batch[k]?.kind === "assistant") {
          lastAssistant = k;
          break;
        }
      }
    }
    let keptNotice = false;
    for (let k = 0; k < batch.length; k++) {
      const b = batch[k]!;
      if (isTaskNotice(b)) {
        if (!keptNotice && b.text.trim()) {
          out.push(b);
          keptNotice = true;
        } else if (!keptNotice && !b.text.trim()) {
          out.push(b);
          keptNotice = true;
        }
        continue;
      }
      if (b.kind === "assistant" && k !== lastAssistant) {
        out.push({ kind: "thought", text: b.text, seq: b.seq });
        continue;
      }
      out.push(b);
    }
  }
  return out;
}

function finish(blocks: ChatBlock[]): ChatBlock[] {
  const hasSub = blocks.some((b) => b.kind === "subagent");
  const filtered = hasSub ? blocks.filter((b) => !(b.kind === "tool" && b.name === "Task")) : blocks;
  return collapseRepeatedTools(applyCursorGenerations(foldCursorNotificationGroups(dedupe(filtered))));
}

/** Stable by seq so same-seq transcript parts keep relative order. */
function orderBySeq(blocks: ChatBlock[]): ChatBlock[] {
  return blocks
    .map((b, i) => ({ b, i }))
    .sort((a, c) => a.b.seq - c.b.seq || a.i - c.i)
    .map(({ b }) => b);
}

/** extraUsers 里 hub+hook 同文案只留先到的一条；transcript 跨轮同句不走这里。 */
function uniqueUserText(blocks: ChatBlock[]): ChatBlock[] {
  const seen = new Set<string>();
  const out: ChatBlock[] = [];
  for (const b of blocks) {
    if (b.kind === "user") {
      if (seen.has(b.text)) continue;
      seen.add(b.text);
    }
    out.push(b);
  }
  return out;
}

type ChildAcc = { cid: string; task: string; texts: string[] };

function takeChildLine(p: any): { cid: string; role: string; text: string } | null {
  const cid = typeof p?.__subagent_cid === "string" ? p.__subagent_cid : "";
  if (!cid) return null;
  const role = typeof p?.role === "string" ? p.role : "";
  const parts: any[] = Array.isArray(p?.message?.content) ? p.message.content : [];
  const text = parts.filter((c) => c?.type === "text").map((c) => String(c.text ?? "")).join("\n");
  return { cid, role, text };
}

function lastAssistant(texts: string[]): string {
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = texts[i]!.trim();
    if (t) return t;
  }
  return "";
}

function attachChildText(blocks: ChatBlock[], children: Map<string, ChildAcc>): ChatBlock[] {
  const unused = [...children.values()];
  return blocks.map((b) => {
    if (b.kind !== "subagent") return b;
    const i = unused.findIndex((c) => !!(b.cid && c.cid === b.cid));
    if (i < 0) return b;
    const [c] = unused.splice(i, 1);
    if (!c) return b;
    return { ...b, cid: c.cid, text: lastAssistant(c.texts) || b.text };
  });
}

/**
 * 把 run_events 收成可读对话。
 * 有 transcript 时以它为骨架(和 IDE 一致);其后新到的 hook 作为「正在进行」补在末尾。
 * 尚无 transcript 时(刚开始跑)完全用 hook 拼。
 * 续聊 fromEnd tail 会丢掉首轮 jsonl:若更早的 hook 里已有助手回复,接到 transcript 前面。
 * 对不上 transcript 的用户句(extraUsers)按 seq 插回时间线,禁止整包垫在最新助手后面。
 * 续聊 hub 合成 BSP 与 Mac composer hook 同文案双发:所有 hook 用户句都走 extraUsers,按 text 留最早 seq。
 * prefixHooks 不含用户句,避免 fromEnd 下同一 BSP 在前缀里再画一次。
 * 子代理卡片来自父 jsonl 的 Task tool_use；Start/Stop 按 subagent_id 或 task 合并；
 * 子代理 jsonl 只填卡片正文，不进父助手骨架。
 * 协议轮用户句隐藏后，同一折里 jsonl 重放的同文助手只留先到的一条（含 A/B/A/B）。
 * 与 Cursor 一致：同行 text+tool_use 是过程旁白；turn_ended 切 generation；
 * 操作员折只留第一代最后正文 + 最后一代状态，其余助手进思考。
 */
export function eventsToChat(events: RunEvent[]): ChatBlock[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const lastTx = sorted.reduce((m, e) => e.source === "transcript" ? Math.max(m, e.seq) : m, 0);
  const firstTx = sorted.reduce((m, e) => e.source === "transcript" ? Math.min(m, e.seq) : m, Infinity);
  const fromTx: ChatBlock[] = [];
  const pendingUsers: ChatBlock[] = [];
  const pendingNotes: ChatBlock[] = [];
  const fromHooks: ChatBlock[] = [];
  const liveHooks: ChatBlock[] = [];
  const subFromHooks: ChatBlock[] = [];
  const children = new Map<string, ChildAcc>();
  const hookReplies: string[] = [];
  const hookThoughts: string[] = [];
  const assistantByBubble = new Map<string, Extract<ChatBlock, { kind: "assistant" }>>();
  const userBubbleSeq: { id: string; seq: number }[] = [];
  const lateParentSeq: { seq: number; parent: string }[] = [];

  for (const ev of sorted) {
    const p = parsePayload(ev.payload);
    if (!p) continue;
    if (ev.source === "subagent-transcript") {
      const line = takeChildLine(p);
      if (!line) continue;
      let acc = children.get(line.cid);
      if (!acc) { acc = { cid: line.cid, task: "", texts: [] }; children.set(line.cid, acc); }
      if (line.role === "user" && !acc.task) acc.task = extractUserText(line.text);
      if (line.role === "assistant" && line.text) acc.texts.push(line.text);
      continue;
    }
    if (ev.source === "transcript") {
      fromTx.push(...transcriptBlocks(ev, p));
      continue;
    }
    if (ev.hook_event_name === "afterAgentResponse" && typeof p?.text === "string" && p.text.trim()) {
      hookReplies.push(p.text);
    }
    if (ev.hook_event_name === "afterAgentThought" && typeof p?.text === "string" && p.text.trim()) {
      hookThoughts.push(p.text);
    }
    const hb = hookBlocks(ev, p);
    if (ev.hook_event_name === "beforeSubmitPrompt" && typeof p?.bubble_id === "string" && p.bubble_id) {
      userBubbleSeq.push({ id: p.bubble_id, seq: ev.seq });
    }
    if (typeof p?.bubble_id === "string" && p.bubble_id) {
      lateParentSeq.push({ seq: ev.seq, parent: stepParentId(p.bubble_id) ?? "" });
    }
    if (ev.hook_event_name === "afterAgentResponse" && typeof p?.bubble_id === "string" && hb[0]?.kind === "assistant") {
      const parent = stepParentId(p.bubble_id);
      const mine = parent ? userBubbleSeq.find((u) => u.id === parent) : undefined;
      const later = mine ? userBubbleSeq.filter((u) => u.seq > mine.seq) : [];
      const nextAt = later.length ? Math.min(...later.map((u) => u.seq)) : null;
      // Arrival order is not the turn. A step body recorded after the next prompt still belongs to its parent.
      if (mine && nextAt != null && ev.seq >= nextAt) hb[0] = { ...hb[0], seq: nextAt - 0.5 };
      const prev = assistantByBubble.get(p.bubble_id);
      // r-af47f349: the same step was stored as "……0.4." and later grew.
      // Keep that bubble's place in the thread and show the longer text.
      if (prev && hb[0].text.startsWith(prev.text) && hb[0].text.length > prev.text.length) {
        prev.text = hb[0].text;
        continue;
      }
      assistantByBubble.set(p.bubble_id, hb[0]);
    }
    fromHooks.push(...hb);
    for (const b of hb) if (b.kind === "subagent") subFromHooks.push(b);
    // Hook 用户句一律进 pendingUsers，由 extraUsers uniqueUserText 收口。
    // lastTx===0 时若跟 thought/AAR 一起进 liveHooks，hub+composer 双 BSP 会画出两条相同气泡。
    // 后台任务 Finished 芯片不是用户句，跟其它 hook 走同一条时间线。
    if (ev.hook_event_name === "beforeSubmitPrompt") {
      pendingUsers.push(...hb.filter((b) => b.kind === "user"));
      pendingNotes.push(...hb.filter((b) => b.kind !== "user"));
      continue;
    }
    if (lastTx === 0) {
      liveHooks.push(...hb);
      continue;
    }
    if (ev.seq > lastTx) liveHooks.push(...hb);
  }

  // r-3fda0d78: the reminder reply landed at seq 414, then its reason-3 BSP at 416.
  // Cursor draws the Finished chip first. Move those child rows to just after the parent.
  const lateSeq = new Map<number, number>();
  for (const row of lateParentSeq) {
    if (!row.parent) continue;
    const mine = userBubbleSeq.find((u) => u.id === row.parent);
    if (mine && row.seq < mine.seq) lateSeq.set(row.seq, mine.seq + 0.25 + row.seq / 1e6);
  }
  const placeLate = (b: ChatBlock): ChatBlock => {
    const next = lateSeq.get(b.seq);
    return next == null ? b : { ...b, seq: next };
  };

  const clipReply = (b: ChatBlock): ChatBlock => {
    if (b.kind === "assistant") return { ...b, text: stripAppendedThought(b.text, hookReplies) };
    if (b.kind === "ask" && b.context) return { ...b, context: stripTrailingThoughts(b.context, hookThoughts) };
    return b;
  };
  const txBlocks = fromTx.map(clipReply);
  const liveBlocks = liveHooks.map(clipReply).map(placeLate);
  const txUser = new Set(txBlocks.filter((b) => b.kind === "user").map((b) => b.kind === "user" ? b.text : ""));
  const txAsst = new Set(txBlocks.filter((b) => b.kind === "assistant").map((b) => b.kind === "assistant" ? b.text : ""));
  const txNotice = txBlocks.filter((b): b is Extract<ChatBlock, { kind: "notice" }> => b.kind === "notice").map((b) => b.text);
  const dropTxDup = (b: ChatBlock) => {
    if (b.kind === "user" && txUser.has(b.text)) return false;
    if (b.kind === "assistant" && txAsst.has(b.text)) return false;
    if (b.kind === "notice") {
      const i = txNotice.indexOf(b.text);
      if (i >= 0) {
        txNotice.splice(i, 1);
        return false;
      }
    }
    return true;
  };
  // 前缀只留助手/过程；用户句走 extraUsers，避免 fromEnd 下 hub+hook 同文案在 prefix 里各画一条。
  const prefixHooks = Number.isFinite(firstTx)
    ? fromHooks.filter((b) => b.seq < firstTx && b.kind !== "user").map(clipReply).map(placeLate).filter(dropTxDup)
    : [];
  const live = liveBlocks.filter(dropTxDup);
  const extraUsers = uniqueUserText(
    pendingUsers.filter((b) => b.kind === "user" && !txUser.has(b.text)),
  );
  const extraNotes = pendingNotes.map(placeLate).filter(dropTxDup);
  const skeleton = [...prefixHooks, ...txBlocks];
  return attachChildText(
    finish(orderBySeq(stampUserImageIds([...skeleton, ...extraUsers, ...extraNotes, ...live, ...subFromHooks], pendingUsers))),
    children,
  );
}

export type PendingAskView = {
  request_id: string;
  kind?: "plan";
  questions: { prompt: string; allow_multiple?: boolean; options: { id: string; label: string; text: string; freeform?: boolean }[] }[];
};

export function mergePendingAsk(blocks: ChatBlock[], pending: PendingAskView | null | undefined): ChatBlock[] {
  if (!pending?.request_id || !pending.questions?.[0]) {
    return blocks.map((b) => (b.kind === "ask" && b.action === "pending" ? { ...b, action: "resolved" as const } : b));
  }
  const q = pending.questions[0];
  const card: Extract<ChatBlock, { kind: "ask" }> = {
    kind: "ask",
    seq: Number.MAX_SAFE_INTEGER,
    request_id: pending.request_id,
    prompt: q.prompt,
    options: q.options ?? [],
    questions: pending.questions.map((item, i) => ({
      id: `q${i}`,
      prompt: item.prompt,
      options: item.options ?? [],
    })),
    action: "pending",
    askKind: askKindOf(pending.kind),
    continueAllowed: askContinueAllowed(pending.questions),
  };
  const idx = blocks.findIndex((b) => b.kind === "ask" && b.request_id === pending.request_id);
  if (idx < 0) return [...blocks, card];
  const copy = [...blocks];
  const old = copy[idx];
  if (old.kind === "ask") copy[idx] = { ...old, ...card, seq: old.seq };
  return copy;
}

const PROCESS = new Set(["thought", "tool", "file", "subagent"]);

export type ProcessSegment = {
  kind: "process";
  collapsed: boolean;
  steps: ChatBlock[];
  seq: number;
};

export type ChatSegment = ChatBlock | ProcessSegment;

/** 详情「复制正文」：只拼助手回复，不含思考/工具/用户句。 */
export function assistantBodyText(blocks: ChatBlock[]): string {
  return blocks.filter((b) => b.kind === "assistant").map((b) => b.text).join("\n\n").trim();
}

/** Snap / App 终态正文：最后一折助手，不按 prompt 对齐。 */
export function lastTurnAssistantBody(blocks: ChatBlock[]): string {
  return assistantBodyText(splitChatTurns(blocks).at(-1) ?? blocks);
}

export type OperatorChatTurn = { role: "user" | "assistant"; text: string };

export type PhoneChatStep =
  | { kind: "thought"; text: string }
  | { kind: "tool"; summary: string; count?: number }
  | { kind: "file"; name: string }
  | { kind: "subagent"; title: string; status: string; text?: string };

export type PhoneChatItem =
  | { kind: "user" | "assistant" | "notice"; text: string }
  | { kind: "process"; label: string; steps: PhoneChatStep[] };

function phoneStep(block: ChatBlock): PhoneChatStep | null {
  if (block.kind === "thought") {
    const text = block.text.trim();
    return text ? { kind: "thought", text } : null;
  }
  if (block.kind === "tool") {
    const summary = block.summary.trim();
    if (!summary) return null;
    return block.count && block.count > 1
      ? { kind: "tool", summary, count: block.count }
      : { kind: "tool", summary };
  }
  if (block.kind === "file") {
    const name = block.path.split(/[\\/]/).pop()?.trim() || block.path.trim();
    return name ? { kind: "file", name } : null;
  }
  if (block.kind === "subagent") {
    const done = block.status === "completed" || block.status === "error";
    const text = block.text?.trim();
    return {
      kind: "subagent",
      title: block.title === "子代理" ? "" : block.title,
      status: done ? (block.status === "error" ? "失败" : "已回复") : "运行中",
      ...(text ? { text } : {}),
    };
  }
  return null;
}

/** 手机对话记录里的折叠。思考全文只在点开对话时带上，不进看板快照。 */
export function phoneChatItems(events: RunEvent[]): PhoneChatItem[] {
  const out: PhoneChatItem[] = [];
  for (const seg of segmentChat(eventsToChat(events))) {
    if (seg.kind === "process") {
      const steps = seg.steps.flatMap((step) => {
        const row = phoneStep(step);
        return row ? [row] : [];
      });
      if (steps.length === 0) continue;
      out.push({ kind: "process", label: processFoldLabel(seg.steps), steps });
      continue;
    }
    if (seg.kind === "notice" && !seg.text.trim()) continue;
    if ((seg.kind === "user" || seg.kind === "assistant" || seg.kind === "notice") && seg.text.trim()) {
      out.push({ kind: seg.kind, text: seg.text.trim() });
      continue;
    }
    if (seg.kind === "tool" || seg.kind === "file" || seg.kind === "subagent") {
      const step = phoneStep(seg);
      if (!step) continue;
      const label = seg.kind === "tool" ? seg.summary.trim() : seg.kind === "file"
        ? (seg.path.split(/[\\/]/).pop()?.trim() || seg.path.trim())
        : (seg.title.trim() || "子代理");
      if (!label) continue;
      out.push({ kind: "process", label, steps: [step] });
    }
  }
  return out;
}

/** App 对话记录：每一折只留用户原话和该折助手最终正文，不含思考、工具、Ask。 */
export function operatorChatTurns(events: RunEvent[]): OperatorChatTurn[] {
  const out: OperatorChatTurn[] = [];
  for (const turn of splitChatTurns(eventsToChat(events))) {
    const user = turn.find((b): b is Extract<ChatBlock, { kind: "user" }> => b.kind === "user");
    const userText = user?.text.trim() ?? "";
    if (userText) out.push({ role: "user", text: userText });
    const body = assistantBodyText(turn);
    if (body) out.push({ role: "assistant", text: body });
  }
  return out;
}

function normPrompt(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Table bubbles keep the raw prompt. Donors prefix `[图片]`. Both name the same line. */
function attachmentTextKey(text: string): string {
  return normPrompt(text.replace(IMAGE_CAPTION_RE, ""));
}

/** 中转详情只取本轮（匹配 prompt 的那一折）助手正文，不含同一对话更早的任务。 */
export function assistantBodyForPrompt(blocks: ChatBlock[], prompt: string): string {
  const turns = splitChatTurns(blocks);
  const p = normPrompt(extractUserText(prompt));
  const pick = (pred: (u: string) => boolean): string => {
    for (let i = turns.length - 1; i >= 0; i--) {
      const user = turns[i].find((b) => b.kind === "user");
      if (user?.kind !== "user") continue;
      if (!pred(normPrompt(user.text))) continue;
      const body = assistantBodyText(turns[i]);
      if (body) return body;
    }
    return "";
  };
  if (p) {
    const exact = pick((u) => u === p);
    if (exact) return exact;
  }
  for (let i = turns.length - 1; i >= 0; i--) {
    const body = assistantBodyText(turns[i]);
    if (body) return body;
  }
  return assistantBodyText(blocks);
}

/** 有正文后把该轮思考/工具收成一段；尚未出正文时同样折叠（Cursor 生成中也不平铺工具墙）。 */
export function segmentChat(blocks: ChatBlock[]): ChatSegment[] {
  const turns = splitChatTurns(blocks);
  const out: ChatSegment[] = [];
  for (const turn of turns) {
    const buf: ChatBlock[] = [];
    let notify = false;
    const flush = () => {
      if (buf.length === 0) return;
      out.push({ kind: "process", collapsed: true, steps: [...buf], seq: buf[0]!.seq });
      buf.length = 0;
    };
    for (const b of turn) {
      if (b.kind === "turn_end") continue;
      if (b.kind === "user") notify = false;
      if (b.kind === "notice" && b.task) notify = true;
      if (notify && b.kind === "thought") continue;
      if (notify && PROCESS.has(b.kind)) {
        flush();
        out.push(b);
        continue;
      }
      if (PROCESS.has(b.kind)) buf.push(b);
      else {
        flush();
        out.push(b);
      }
    }
    flush();
  }
  return out;
}

export const INITIAL_VISIBLE_TURNS = 1;
export const LOAD_MORE_TURNS = 5;

const BODY_KINDS = new Set(["user", "assistant", "notice", "ask", "turn_end"]);

/** 详情默认只画正文。思考、工具、过程折叠不进这一层。 */
export function bodyChatBlocks(blocks: ChatBlock[]): ChatBlock[] {
  return blocks.filter((b) => BODY_KINDS.has(b.kind));
}

export function splitChatTurns(blocks: ChatBlock[]): ChatBlock[][] {
  const turns: ChatBlock[][] = [];
  let cur: ChatBlock[] = [];
  for (const b of blocks) {
    // 计划执行仍是用户气泡，但不切操作员轮次。合成确认句已经在 emitUser 丢掉。
    const operatorUser = b.kind === "user" && !isCursorProtocolUser(b.text);
    if (operatorUser && cur.length > 0) {
      turns.push(cur);
      cur = [];
    }
    cur.push(b);
  }
  if (cur.length) turns.push(cur);
  return turns;
}

export function initialHiddenPrefixTurns(blocks: ChatBlock[], keep = INITIAL_VISIBLE_TURNS): number {
  return Math.max(0, splitChatTurns(blocks).length - keep);
}

export function recentTurnsWindow(blocks: ChatBlock[], hiddenPrefixTurns: number): ChatBlock[] {
  const turns = splitChatTurns(blocks);
  if (turns.length === 0) return blocks;
  const start = Math.min(Math.max(0, hiddenPrefixTurns), turns.length);
  return turns.slice(start).flat();
}

export type OutboundRow = {
  id: string;
  prompt: string;
  expected_mode: string;
  state: string;
  created_at: number;
  attachment_ids?: string[];
};

/** 续发气泡和 transcript 用同一句展示文案，图才会盖到同一条上。 */
export function outboundUserText(prompt: string, attachmentCount: number): string {
  const n = normPrompt(extractUserText(prompt));
  if (!n && attachmentCount <= 0) return "";
  if (attachmentCount <= 0) return prompt;
  return displayUserText(n || prompt, attachmentCount);
}

export function stampOutboundImages(
  blocks: ChatBlock[],
  donors: { prompt: string; attachment_ids?: string[] }[] | null | undefined,
): ChatBlock[] {
  const hooks: ChatBlock[] = [];
  for (const [i, d] of (donors ?? []).entries()) {
    const ids = d.attachment_ids ?? [];
    if (!ids.length) continue;
    const text = outboundUserText(d.prompt, ids.length);
    if (!text) continue;
    hooks.push({ kind: "user", text, seq: i, imageIds: ids });
  }
  return stampUserImageIds(blocks, hooks);
}

function isQueueMode(mode: string): boolean {
  return mode === "queue";
}

/** 还没打进 Composer。不进 Cursor 托盘。 */
export function heldOutbound(outbound: OutboundRow[] | null | undefined): OutboundRow[] {
  return (outbound ?? []).filter((o) => o.state === "held");
}

/** 托盘：queue 配置下 injecting/queued。steer/unknown 不进托盘。 */
export function queuedOutbound(outbound: OutboundRow[] | null | undefined): OutboundRow[] {
  return (outbound ?? []).filter((o) =>
    o.state === "queued" || (o.state === "injecting" && isQueueMode(o.expected_mode)),
  );
}

/** steered / injecting(非 queue) 乐观用户句；jsonl 同文到达后只留 transcript。 */
export function mergeOutboundChat(blocks: ChatBlock[], outbound: OutboundRow[] | null | undefined): ChatBlock[] {
  if (!outbound?.length) return blocks;
  const seenKey = (text: string, imageIds?: string[]) => {
    const n = normPrompt(extractUserText(text));
    if (!n) return "";
    return imageIds?.length ? `${n}\n${imageIds.join(",")}` : n;
  };
  const seen = new Set(
    blocks.filter((b): b is Extract<ChatBlock, { kind: "user" }> => b.kind === "user")
      .map((b) => seenKey(b.text, b.imageIds)),
  );
  const extra: ChatBlock[] = [];
  let seq = (blocks.at(-1)?.seq ?? 0) + 1;
  for (const o of outbound) {
    if (isQueueMode(o.expected_mode)) continue;
    if (o.state !== "injecting" && o.state !== "steered") continue;
    const ids = o.attachment_ids ?? [];
    const text = outboundUserText(o.prompt, ids.length);
    const key = seenKey(text, ids);
    if (!text || !key || seen.has(key)) continue;
    extra.push({ kind: "user", text, seq: seq++, ...(ids.length ? { imageIds: ids } : {}) });
    seen.add(key);
  }
  return extra.length ? [...blocks, ...extra] : blocks;
}

/** Consecutive identical tools (same name+summary) become one row with count. */
export function collapseRepeatedTools(blocks: ChatBlock[]): ChatBlock[] {
  const out: ChatBlock[] = [];
  for (const b of blocks) {
    const prev = out.at(-1);
    if (
      b.kind === "tool" && prev?.kind === "tool"
      && prev.name === b.name && prev.summary === b.summary
    ) {
      out[out.length - 1] = { ...prev, count: (prev.count ?? 1) + (b.count ?? 1) };
      continue;
    }
    out.push(b);
  }
  return out;
}

/** Cursor-like compact process header: last tool + × N, else step count. */
export function processFoldLabel(steps: ChatBlock[]): string {
  for (let i = steps.length - 1; i >= 0; i--) {
    const b = steps[i];
    if (b?.kind !== "tool") continue;
    const times = b.count && b.count > 1 ? ` × ${b.count}` : "";
    return `思考过程 · ${b.summary}${times}`;
  }
  return `思考过程 · ${steps.length} 步`;
}


