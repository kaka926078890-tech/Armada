/**
 * Cursor → Armada 收养：规则与扫库候选人。
 * 落库建卡在 RunService.adoptFromCursorComposer；feed 只编排「扫 → 建 → 盯」。
 */
import { workspacePathIn } from "../../extension/src/workspacePath";
import {
  cheapComposerTreeBusy,
  composerTreeBusy,
  readComposerView,
  dispatchUserText,
  readHeaderRows,
  type ComposerView,
  type HeaderRow,
} from "./composerDb";

/** 只扫最近建的主对话头，不回灌全库历史。 */
export const ADOPT_HEADER_LOOKBACK_MS = 48 * 60 * 60 * 1000;

export type AdoptGate = {
  isSubagent: boolean;
  alreadyBound: boolean;
  workspaceOpen: boolean;
  pendingDispatchInWorkspace: boolean;
  busy: boolean;
  firstUserText: string | null | undefined;
};

/**
 * 主对话已开跑且 Armada 未挂卡 → 可收养。
 * 子代理 / 已绑 / 工作区未开 / 同区有待绑派发 / 无首句 / 未执行中 → 否。
 */
export function shouldAdoptComposer(input: AdoptGate): boolean {
  if (input.isSubagent) return false;
  if (input.alreadyBound) return false;
  if (!input.workspaceOpen) return false;
  if (input.pendingDispatchInWorkspace) return false;
  if (!input.busy) return false;
  if (!String(input.firstUserText ?? "").trim()) return false;
  return true;
}

export function workspaceHasPendingDispatch(
  workspacePath: string,
  pendingWorkspaces: readonly string[],
): boolean {
  return pendingWorkspaces.some((ws) => workspacePathIn(workspacePath, [ws]));
}

export type AdoptCandidate = {
  conversationId: string;
  workspaceRoot: string;
  prompt: string;
  generationId: string | null;
};

type AdoptKv = {
  query(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
};

function readTree(db: AdoptKv, cid: string): { parent: ComposerView; children: ComposerView[] } | null {
  const parent = readComposerView(db, cid);
  if (!parent) return null;
  const children: ComposerView[] = [];
  for (const id of parent.subagentIds) {
    const child = readComposerView(db, id);
    if (child) children.push(child);
  }
  return { parent, children };
}

function headerPassesGate(
  h: HeaderRow,
  ctx: { boundCids: ReadonlySet<string>; openWorkspaces: readonly string[]; pendingWorkspaces: readonly string[] },
  busy: boolean,
  firstUserText: string | null | undefined,
): boolean {
  return shouldAdoptComposer({
    isSubagent: h.isSubagent,
    alreadyBound: ctx.boundCids.has(h.composerId),
    workspaceOpen: workspacePathIn(h.workspacePath, [...ctx.openWorkspaces]),
    pendingDispatchInWorkspace: workspaceHasPendingDispatch(h.workspacePath, ctx.pendingWorkspaces),
    busy,
    firstUserText,
  });
}

/**
 * 从 Cursor 库列出本拍可收养的主对话（不写 hub.db）。
 * busy 以父∪子 composerTreeBusy 为准；子代理头已被 readHeaderCandidates 剔除。
 */
export function listAdoptCandidates(
  db: AdoptKv,
  ctx: {
    openWorkspaces: readonly string[];
    boundCids: ReadonlySet<string>;
    pendingWorkspaces: readonly string[];
    now?: number;
    lookbackMs?: number;
  },
): AdoptCandidate[] {
  const now = ctx.now ?? Date.now();
  const since = now - (ctx.lookbackMs ?? ADOPT_HEADER_LOOKBACK_MS);
  const headers = readHeaderRows(db, since);
  const out: AdoptCandidate[] = [];
  const seen = new Set<string>();

  for (const h of headers) {
    if (seen.has(h.composerId)) continue;
    // 头字段先挡已绑 / 未开工作区。完成态对话不再整树读气泡。
    if (!headerPassesGate(h, ctx, true, "pending")) continue;
    if (!cheapComposerTreeBusy(db, h.composerId)) continue;
    const tree = readTree(db, h.composerId);
    if (!tree) continue;
    const busy = composerTreeBusy(tree.parent, tree.children);
    const prompt = String(dispatchUserText(tree.parent.bubbles) ?? "").trim();
    if (!headerPassesGate(h, ctx, busy, prompt)) continue;
    if (!prompt) continue;
    seen.add(h.composerId);
    out.push({
      conversationId: h.composerId,
      workspaceRoot: h.workspacePath,
      prompt,
      generationId: tree.parent.generationId,
    });
  }
  return out;
}
