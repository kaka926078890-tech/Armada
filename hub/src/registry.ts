import type { Database } from "bun:sqlite";
import type { ArmadaSocket } from "./ws";
import { cmpSemver } from "../../desktop-core/src/cursorReload";
import { cursorModelId, parseModelChoices, parseModelParamValues, type CursorModelChoice, type CursorModelParamValue } from "../../extension/src/cursorModels";
import { workspacePathIn, workspacePathsEqual } from "../../extension/src/workspacePath";

export interface MachineInfo {
  id: string; name: string; os: string;
  cursorVersion?: string; extensionVersion?: string;
  openWorkspaces: string[];
}

export interface MachineRow {
  id: string; name: string; os: string;
  cursor_version: string | null; extension_version: string | null;
  open_workspaces: string; status: string; last_seen_at: number | null;
  display_name: string | null;
  event_source?: string | null;
  queue_message_default_behavior?: string | null;
  cdp_ready?: boolean | null;
  /** 这些工作区的窗口声明了 composer.createNew，派发不要求调试口。 */
  command_submit_workspaces?: string[];
  /** Windows 续聊走聚焦输入框和系统按键，不要求调试口。 */
  command_followup_workspaces?: string[];
  /** 这台 Cursor 账号当前能选的模型。空数组表示扩展还没报上来。 */
  models?: CursorModelChoice[];
  /** Composer 正在用的模型。没报上来时是 null。 */
  current_model?: string | null;
  /** 和 Cursor 芯片同一组参数。 */
  current_model_params?: CursorModelParamValue[];
}

type Conn = {
  ws: ArmadaSocket; machineId: string; windowId: string; openWorkspaces: string[];
  extensionVersion: string | null; cdpReady: boolean | null;
  /** 新派发可以走 composer.createNew，文字、文件、图片都不要求 9222。 */
  commandSubmit: boolean;
  /** 同一条对话的续聊可以不靠 9222 提交。 */
  commandFollowup: boolean;
  /** Mac 问询在工作台页面内按键，不靠 9222，也不走系统键盘。 */
  commandAnswerAsk: boolean;
  models: CursorModelChoice[];
  currentModel: string | null;
  currentModelParams: CursorModelParamValue[];
};

export function parseCdpReady(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/** 心跳没带这个字段时不改。带了 null 或非法值就清掉。 */
export function reportedCurrentModel(msg: object): string | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(msg, "currentModel")) return undefined;
  const raw = (msg as { currentModel?: unknown }).currentModel;
  if (raw == null || raw === "") return null;
  return cursorModelId(raw);
}

export function reportedCurrentParams(msg: object, model: string | null | undefined): CursorModelParamValue[] | undefined {
  if (model === undefined) return undefined;
  if (!model) return [];
  return parseModelParamValues((msg as { currentModelParams?: unknown }).currentModelParams) ?? [];
}

export type InjectRoute =
  | { ok: true; windowId: string }
  | { ok: false; error: "WORKSPACE_NOT_OPEN" | "CDP_NOT_READY" };

export function workspaceListChanged(prev: string[], next: string[]): boolean {
  if (prev.length !== next.length) return true;
  const a = [...prev].sort();
  const b = [...next].sort();
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return true;
  }
  return false;
}

/** First vsix that opens a missing workspace with --new-window instead of openFolder on the busy window. */
export const OPEN_WINDOW_MIN_EXT = "0.4.40";

export type OpenWindowCandidate = {
  windowId: string;
  openWorkspaces: string[];
  extensionVersion: string | null;
};

/** A window that already has the folder must not be asked to open it again. */
export function pickOpenWindowExecutor(
  windows: OpenWindowCandidate[],
  workspaceRoot: string,
): string | null {
  const capable = windows.filter((w) =>
    typeof w.extensionVersion === "string" && cmpSemver(w.extensionVersion, OPEN_WINDOW_MIN_EXT) >= 0,
  );
  const pool = capable.length > 0 ? capable : windows;
  const other = pool.find((w) => !workspacePathIn(workspaceRoot, w.openWorkspaces));
  return other?.windowId ?? null;
}

/** Reload Window 掉线后，新 session 通常几秒内重新 register。 */
export const RELOAD_GRACE_MS = 15_000;

type ReloadGrace = { root: string; until: number };

export class Registry {
  private conns = new Map<string, Conn>();
  /** 窗口重载的空档里套接字先断。模型列表留在这里，续聊仍能校验刚才选过的模型。 */
  private lastModels = new Map<string, CursorModelChoice[]>();
  /** 断线后仍能显示刚才 Composer 用的模型名。 */
  private lastCurrentModel = new Map<string, string | null>();
  private lastCurrentParams = new Map<string, CursorModelParamValue[]>();
  /** Workspaces this process has seen on a live socket. Cleared when the machine has no connections. */
  private everOpen = new Map<string, Set<string>>();
  /** Roots whose socket dropped and have not come back. Heartbeat removal does not enter this map. */
  private reloadGrace = new Map<string, ReloadGrace[]>();
  public onMachineOffline: (machineId: string) => void = () => {};
  public onMachinesChanged: () => void = () => {};
  public onRegistered: (machineId: string, windowId: string) => void = () => {};

  constructor(private db: Database) {
    // Previous hub left machines `online`. This process has no sockets yet —
    // display offline without onMachineOffline (that would MACHINE_OFFLINE live runs).
    this.db.query(
      "UPDATE machines SET status='offline', open_workspaces='[]' WHERE status='online'",
    ).run();
    this.db.query(
      "UPDATE machines SET open_workspaces='[]' WHERE status='offline' AND open_workspaces != '[]'",
    ).run();
  }

  upsertMachine(m: MachineInfo): void {
    this.db.query(`
      INSERT INTO machines (id, name, os, cursor_version, extension_version, open_workspaces, status, last_seen_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'online', ?7)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, os=excluded.os,
        cursor_version=excluded.cursor_version, extension_version=excluded.extension_version,
        open_workspaces=excluded.open_workspaces, status='online', last_seen_at=excluded.last_seen_at
    `).run(m.id, m.name, m.os, m.cursorVersion ?? null, m.extensionVersion ?? null,
           JSON.stringify(m.openWorkspaces), Date.now());
  }

  listMachines(): MachineRow[] {
    const rows = this.db.query("SELECT * FROM machines ORDER BY name").all() as MachineRow[];
    return rows.map((r) => ({
      ...r,
      cdp_ready: this.machineCdpReady(r.id),
      command_submit_workspaces: this.commandSubmitWorkspaces(r.id),
      command_followup_workspaces: this.commandFollowupWorkspaces(r.id),
      models: this.modelsFor(r.id),
      current_model: this.currentModelFor(r.id),
      current_model_params: this.currentParamsFor(r.id),
    }));
  }

  getMachine(id: string): MachineRow | null {
    return (this.db.query("SELECT * FROM machines WHERE id=?1").get(id) as MachineRow) ?? null;
  }

  setDisplayName(id: string, displayName: string | null): { error?: string; machine?: MachineRow } {
    if (!this.getMachine(id)) return { error: "NOT_FOUND" };
    const next = displayName == null ? null : displayName.trim().slice(0, 40);
    const stored = next === "" ? null : next;
    this.db.query("UPDATE machines SET display_name=?1 WHERE id=?2").run(stored, id);
    return { machine: this.getMachine(id)! };
  }

  markOffline(id: string): void {
    const row = this.getMachine(id);
    if (!row) return;
    const already = row.status === "offline" && row.open_workspaces === "[]";
    this.db.query("UPDATE machines SET status='offline', open_workspaces='[]' WHERE id=?1").run(id);
    if (!already) this.onMachinesChanged();
  }

  // ---- WS 连接管理 ----

  onOpen(ws: ArmadaSocket): void {
    ws.data.regTimer = setTimeout(() => {
      if (!ws.data.registered) ws.close(4001, "unauthorized");
    }, 10_000);
  }

  onRegister(ws: ArmadaSocket, msg: any): void {
    if (ws.data.regTimer) { clearTimeout(ws.data.regTimer); ws.data.regTimer = undefined; }
    const machineId = typeof msg.machineId === "string" ? msg.machineId.trim() : "";
    const windowId = typeof msg.windowId === "string" ? msg.windowId.trim() : "";
    const os = typeof msg.os === "string" ? msg.os.trim() : "";
    if (!machineId || !windowId || !os) {
      ws.close(4001, "unauthorized");
      return;
    }
    const connKey = `${machineId}:${windowId}`;
    const old = this.conns.get(connKey);
    if (old && old.ws !== ws) old.ws.close(4000, "replaced");
    ws.data.registered = true;
    ws.data.connKey = connKey;
    ws.data.machineId = machineId;
    ws.data.windowId = windowId;
    this.conns.set(connKey, {
      ws, machineId, windowId,
      openWorkspaces: msg.openWorkspaces ?? [],
      extensionVersion: typeof msg.extensionVersion === "string" ? msg.extensionVersion : null,
      cdpReady: parseCdpReady(msg.cdpReady),
      commandSubmit: msg.commandSubmit === true,
      commandFollowup: msg.commandFollowup === true,
      commandAnswerAsk: msg.commandAnswerAsk === true,
      models: Array.isArray(msg.models) ? parseModelChoices(msg.models) : (this.lastModels.get(machineId) ?? []),
      currentModel: reportedCurrentModel(msg) ?? this.lastCurrentModel.get(machineId) ?? null,
      currentModelParams: reportedCurrentParams(msg, reportedCurrentModel(msg)) ?? this.lastCurrentParams.get(machineId) ?? [],
    });
    if (Array.isArray(msg.models)) this.lastModels.set(machineId, parseModelChoices(msg.models));
    const reported = reportedCurrentModel(msg);
    if (reported !== undefined) {
      this.lastCurrentModel.set(machineId, reported);
      this.lastCurrentParams.set(machineId, reportedCurrentParams(msg, reported) ?? []);
    }
    this.upsertMachine({
      id: machineId, name: msg.name, os,
      cursorVersion: msg.cursorVersion, extensionVersion: msg.extensionVersion,
      openWorkspaces: msg.openWorkspaces ?? [],
    });
    this.refreshMachineWorkspaces(machineId);
    this.onMachinesChanged();
    ws.send(JSON.stringify({ type: "registered", machineId }));
    this.onRegistered(machineId, windowId);
  }

  onHeartbeat(ws: ArmadaSocket, msg: any): void {
    const id = ws.data.machineId;
    if (!id) return;
    const conn = ws.data.connKey ? this.conns.get(ws.data.connKey) : undefined;
    const prevReady = id ? this.machineCdpReady(id) : null;
    const prevSubmit = conn ? this.commandSubmitWorkspaces(id) : [];
    const prevFollow = conn ? this.commandFollowupWorkspaces(id) : [];
    const prevModels = JSON.stringify(this.modelsFor(id));
    const prevCurrent = JSON.stringify({ id: this.currentModelFor(id), params: this.currentParamsFor(id) });
    if (conn && conn.ws === ws) {
      conn.openWorkspaces = msg.openWorkspaces ?? [];
      if (typeof msg.cdpReady === "boolean") conn.cdpReady = msg.cdpReady;
      if (typeof msg.commandSubmit === "boolean") conn.commandSubmit = msg.commandSubmit;
      if (typeof msg.commandFollowup === "boolean") conn.commandFollowup = msg.commandFollowup;
      if (typeof msg.commandAnswerAsk === "boolean") conn.commandAnswerAsk = msg.commandAnswerAsk;
      if (Array.isArray(msg.models)) {
        conn.models = parseModelChoices(msg.models);
        this.lastModels.set(id, conn.models);
      }
      const reported = reportedCurrentModel(msg);
      if (reported !== undefined) {
        conn.currentModel = reported;
        conn.currentModelParams = reportedCurrentParams(msg, reported) ?? [];
        this.lastCurrentModel.set(id, reported);
        this.lastCurrentParams.set(id, conn.currentModelParams);
      }
    }
    const wsChanged = this.refreshMachineWorkspaces(id);
    const readyChanged = this.machineCdpReady(id) !== prevReady;
    const submitChanged = JSON.stringify(prevSubmit) !== JSON.stringify(this.commandSubmitWorkspaces(id));
    const followChanged = JSON.stringify(prevFollow) !== JSON.stringify(this.commandFollowupWorkspaces(id));
    const modelsChanged = prevModels !== JSON.stringify(this.modelsFor(id));
    const currentChanged = JSON.stringify({ id: this.currentModelFor(id), params: this.currentParamsFor(id) }) !== prevCurrent;
    if (wsChanged || readyChanged || submitChanged || followChanged || modelsChanged || currentChanged) this.onMachinesChanged();
    this.db.query(
      "UPDATE machines SET last_seen_at=?1, status='online' WHERE id=?2"
    ).run(Date.now(), id);
    if (typeof msg.queueMessageDefaultBehavior === "string") {
      this.db.query("UPDATE machines SET queue_message_default_behavior=?1 WHERE id=?2")
        .run(msg.queueMessageDefaultBehavior, id);
    }
  }

  /** 机器级 open_workspaces = 该机器所有在线连接工作区的并集(仅用于展示;路由按连接级匹配)。 */
  private storedWorkspaces(machineId: string): string[] {
    const row = this.getMachine(machineId);
    if (!row) return [];
    try {
      const parsed = JSON.parse(row.open_workspaces || "[]");
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  /** @returns whether the stored union changed */
  private refreshMachineWorkspaces(machineId: string): boolean {
    const union = new Set<string>();
    for (const c of this.conns.values()) {
      if (c.machineId !== machineId) continue;
      for (const w of c.openWorkspaces) union.add(w);
    }
    const next = [...union];
    let seen = this.everOpen.get(machineId);
    if (!seen) {
      seen = new Set();
      this.everOpen.set(machineId, seen);
    }
    for (const w of next) seen.add(w);
    const prev = this.storedWorkspaces(machineId);
    this.dropReloadGrace(machineId, next);
    if (!workspaceListChanged(prev, next)) return false;
    this.db.query("UPDATE machines SET open_workspaces=?1 WHERE id=?2")
      .run(JSON.stringify(next), machineId);
    return true;
  }

  /**
   * 套接字关掉后，这些根已经不在任何活窗口上。
   * 心跳里拿掉工作区不会走这里，那种关闭仍然马上是 WORKSPACE_NOT_OPEN。
   */
  private noteSocketWorkspacesGone(machineId: string, roots: string[], now: number): void {
    const open = this.storedWorkspaces(machineId);
    const list = this.reloadGrace.get(machineId) ?? [];
    for (const root of roots) {
      if (workspacePathIn(root, open)) continue;
      const hit = list.find((g) => workspacePathsEqual(g.root, root));
      const until = now + RELOAD_GRACE_MS;
      if (hit) hit.until = until;
      else list.push({ root, until });
    }
    if (list.length) this.reloadGrace.set(machineId, list);
  }

  private dropReloadGrace(machineId: string, open: string[]): void {
    const list = this.reloadGrace.get(machineId);
    if (!list) return;
    const next = list.filter((g) => !workspacePathIn(g.root, open));
    if (next.length === 0) this.reloadGrace.delete(machineId);
    else this.reloadGrace.set(machineId, next);
  }

  /** waiting: 窗口刚掉线。expired: 宽限过了还没回来。none: 没有这条掉线记录。 */
  reloadGap(machineId: string, workspaceRoot: string, now = Date.now()): "waiting" | "expired" | "none" {
    const list = this.reloadGrace.get(machineId);
    const hit = list?.find((g) => workspacePathsEqual(g.root, workspaceRoot));
    if (!hit) return "none";
    if (workspacePathIn(workspaceRoot, this.storedWorkspaces(machineId))) return "none";
    return now < hit.until ? "waiting" : "expired";
  }

  /** True only if this process already saw the root on a live socket and it is gone from the union. */
  workspaceDropped(machineId: string, workspaceRoot: string): boolean {
    const seen = this.everOpen.get(machineId);
    if (!seen) return false;
    const known = [...seen].some((r) => workspacePathsEqual(r, workspaceRoot));
    if (!known) return false;
    return !workspacePathIn(workspaceRoot, this.storedWorkspaces(machineId));
  }

  onClose(ws: ArmadaSocket): void {
    if (ws.data.regTimer) { clearTimeout(ws.data.regTimer); ws.data.regTimer = undefined; }
    const key = ws.data.connKey;
    if (key && this.conns.get(key)?.ws === ws) {
      const mid = ws.data.machineId;
      const goneRoots = this.conns.get(key)?.openWorkspaces ?? [];
      const prevReady = mid ? this.machineCdpReady(mid) : null;
      this.conns.delete(key);
      if (mid) {
        const still = [...this.conns.values()].some((c) => c.machineId === mid);
        if (!still) this.everOpen.delete(mid);
        const wsChanged = this.refreshMachineWorkspaces(mid);
        this.noteSocketWorkspacesGone(mid, goneRoots, Date.now());
        const readyChanged = this.machineCdpReady(mid) !== prevReady;
        if (wsChanged || readyChanged) this.onMachinesChanged();
      }
    }
  }

  sweep(now = Date.now()): void {
    const stale = this.db.query(
      "SELECT id FROM machines WHERE status='online' AND last_seen_at < ?1"
    ).all(now - 45_000) as { id: string }[];
    for (const { id } of stale) {
      this.markOffline(id);
      this.onMachineOffline(id);
    }
  }

  isConnected(machineId: string, windowId: string): boolean {
    return this.conns.has(`${machineId}:${windowId}`);
  }

  isMachineConnected(machineId: string): boolean {
    for (const c of this.conns.values()) {
      if (c.machineId === machineId) return true;
    }
    return false;
  }

  sendTo(machineId: string, windowId: string, msg: object): boolean {
    const c = this.conns.get(`${machineId}:${windowId}`);
    if (!c) return false;
    c.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Push to every live extension socket, or only one machine. */
  sendToConnected(msg: object, machineId?: string): number {
    let n = 0;
    for (const c of this.conns.values()) {
      if (machineId && c.machineId !== machineId) continue;
      c.ws.send(JSON.stringify(msg));
      n += 1;
    }
    return n;
  }

  findWindowForWorkspace(machineId: string, workspaceRoot: string): { machineId: string; windowId: string } | null {
    const ids = this.windowsForWorkspace(machineId, workspaceRoot);
    return ids.length ? { machineId, windowId: ids[0]! } : null;
  }

  findWindowToOpenWorkspace(machineId: string, workspaceRoot: string): { machineId: string; windowId: string } | null {
    const windows: OpenWindowCandidate[] = [];
    for (const c of this.conns.values()) {
      if (c.machineId !== machineId) continue;
      windows.push({
        windowId: c.windowId,
        openWorkspaces: c.openWorkspaces,
        extensionVersion: c.extensionVersion,
      });
    }
    const windowId = pickOpenWindowExecutor(windows, workspaceRoot);
    return windowId ? { machineId, windowId } : null;
  }

  windowsForWorkspace(machineId: string, workspaceRoot: string): string[] {
    const ids: string[] = [];
    for (const c of this.conns.values()) {
      if (c.machineId !== machineId) continue;
      if (workspacePathIn(workspaceRoot, c.openWorkspaces)) ids.push(c.windowId);
    }
    return ids;
  }

  windowCdpReady(machineId: string, windowId: string): boolean | null {
    return this.conns.get(`${machineId}:${windowId}`)?.cdpReady ?? null;
  }

  windowCommandSubmit(machineId: string, windowId: string): boolean {
    return this.conns.get(`${machineId}:${windowId}`)?.commandSubmit === true;
  }

  windowCommandFollowup(machineId: string, windowId: string): boolean {
    return this.conns.get(`${machineId}:${windowId}`)?.commandFollowup === true;
  }

  windowCommandAnswerAsk(machineId: string, windowId: string): boolean {
    return this.conns.get(`${machineId}:${windowId}`)?.commandAnswerAsk === true;
  }

  modelsFor(machineId: string): CursorModelChoice[] {
    const seen = new Map<string, CursorModelChoice>();
    let live = false;
    for (const c of this.conns.values()) {
      if (c.machineId !== machineId) continue;
      live = true;
      for (const model of c.models) seen.set(model.id, model);
    }
    if (live) return [...seen.values()];
    return this.lastModels.get(machineId) ?? [];
  }

  currentModelFor(machineId: string): string | null {
    let live = false;
    let value: string | null = null;
    for (const c of this.conns.values()) {
      if (c.machineId !== machineId) continue;
      live = true;
      if (c.currentModel) value = c.currentModel;
    }
    if (live) return value;
    return this.lastCurrentModel.get(machineId) ?? null;
  }

  currentParamsFor(machineId: string): CursorModelParamValue[] {
    let live = false;
    let params: CursorModelParamValue[] = [];
    let found = false;
    for (const c of this.conns.values()) {
      if (c.machineId !== machineId) continue;
      live = true;
      if (c.currentModel) {
        params = c.currentModelParams;
        found = true;
      }
    }
    if (live) return found ? params : [];
    return this.lastCurrentParams.get(machineId) ?? [];
  }

  commandSubmitWorkspaces(machineId: string): string[] {
    return this.commandWorkspaces(machineId, "commandSubmit");
  }

  commandFollowupWorkspaces(machineId: string): string[] {
    return this.commandWorkspaces(machineId, "commandFollowup");
  }

  private commandWorkspaces(machineId: string, flag: "commandSubmit" | "commandFollowup"): string[] {
    const roots = new Set<string>();
    for (const c of this.conns.values()) {
      if (c.machineId !== machineId || !c[flag]) continue;
      for (const root of c.openWorkspaces) roots.add(root);
    }
    return [...roots];
  }

  machineCdpReady(machineId: string): boolean | null {
    const mine = [...this.conns.values()].filter((c) => c.machineId === machineId);
    if (mine.length === 0) return null;
    if (mine.some((c) => c.cdpReady === true)) return true;
    return false;
  }

  routeForInject(machineId: string, workspaceRoot: string): InjectRoute {
    const win = this.findWindowForWorkspace(machineId, workspaceRoot);
    if (!win) return { ok: false, error: "WORKSPACE_NOT_OPEN" };
    if (this.windowCdpReady(machineId, win.windowId) !== true) {
      return { ok: false, error: "CDP_NOT_READY" };
    }
    return { ok: true, windowId: win.windowId };
  }

  windowExtensionVersion(machineId: string, windowId: string): string | null {
    return this.conns.get(`${machineId}:${windowId}`)?.extensionVersion ?? null;
  }

  public inboundHandler: (ws: ArmadaSocket, msg: any) => void = () => {};

  dispatchInbound(ws: ArmadaSocket, msg: any): void {
    this.inboundHandler(ws, msg);
  }
}
