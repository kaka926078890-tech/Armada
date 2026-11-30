import { Database } from "bun:sqlite";
import { hostname, homedir } from "os";
import { join } from "path";
import {
  attachChatgpt, CHATGPT_LOCAL_MACHINE, sameHost, type ChatgptMachineView,
} from "./chatgptAttach";
import { boardTargets, inNormalArea, openWorkspace, parseChatgptRoot, planStop, sidebarThreadId, stageParentForProject } from "./chatgptDesktop";
import { openCreateProject, prepareAndSend, prepareFollowup } from "./chatgptDrive";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import {
  chatgptAppRunning, chatgptPortUp, connectChatgptPage, readRolloutFile, recentRolloutFiles, relaunchChatgptWithPort,
} from "./chatgptCdp";
import type { Registry } from "./registry";
import type { RunService } from "./runs";
import type { SseHub } from "./sse";
import type { BlobStore } from "./blobs";

function codexProjectRoots(): { name: string; path: string }[] {
  let names: string[] = [];
  try { names = readdirSync(join(homedir(), ".codex")); } catch { return []; }
  const file = names.filter((name) => /^state_\d+\.sqlite$/.test(name)).sort().at(-1);
  if (!file) return [];
  let db: Database;
  try { db = new Database(join(homedir(), ".codex", file), { readonly: true }); } catch { return []; }
  try {
    return db.query(
      `SELECT p.name AS name, r.path AS path
       FROM projects p JOIN project_roots r ON r.project_id = p.id
       ORDER BY p.name, r.position`,
    ).all() as { name: string; path: string }[];
  } catch {
    return [];
  } finally {
    db.close();
  }
}

function stageAttachments(blobs: BlobStore, ids: string[], project: string | null): { dir: string; files: string[] } {
  const parent = stageParentForProject(project, codexProjectRoots(), tmpdir());
  let dir: string;
  try { dir = mkdtempSync(join(parent, ".armada-codex-")); }
  catch { dir = mkdtempSync(join(tmpdir(), "armada-codex-")); }
  const names = new Set<string>();
  try {
    const files = ids.map((id, index) => {
      const blob = blobs.get(id);
      if (!blob) throw new Error("CHATGPT_ATTACHMENT_MISSING");
      let name = blob.name.replace(/[<>:\"/\\|?*\x00-\x1f]/g, "_").replace(/^\.+/, "").trim() || `file-${index + 1}`;
      if (names.has(name.toLowerCase())) name = `${index + 1}-${name}`;
      names.add(name.toLowerCase());
      const path = join(dir, name);
      writeFileSync(path, blob.bytes, { flag: "wx" });
      return path;
    });
    return { dir, files };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

function readThreadBindings(): Record<string, unknown> | null {
  try {
    const raw = JSON.parse(readFileSync(join(homedir(), ".codex", ".codex-global-state.json"), "utf8")) as {
      "electron-persisted-atom-state"?: { "client-thread-bindings-v1"?: Record<string, unknown> };
    };
    return raw["electron-persisted-atom-state"]?.["client-thread-bindings-v1"] ?? null;
  } catch {
    return null;
  }
}

export class ChatgptBridge {
  private viewState: ChatgptMachineView = { port: "absent", targets: [] };
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private launching = false;
  private fingerprint = "";
  private stagedByRun = new Map<string, { dir: string; createdAt: number }>();

  constructor(
    private db: Database,
    private runs: RunService,
    private registry: Registry,
    private sse: SseHub,
    private blobs: BlobStore,
  ) {}

  view(): ChatgptMachineView {
    return this.viewState;
  }

  machines<T extends { id: string; name: string; os: string; status: string }>(rows: T[]): T[] {
    return attachChatgpt(rows, this.viewState, hostname());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, 2000);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async launchMonitor(): Promise<{ ok: true } | { error: string }> {
    if (this.launching) return { error: "CHATGPT_PORT_DOWN" };
    this.launching = true;
    let result: { ok: true } | { error: string };
    try {
      await relaunchChatgptWithPort();
      result = { ok: true };
    } catch (err) {
      const code = err instanceof Error && err.message.startsWith("CHATGPT_") ? err.message : "CHATGPT_PORT_DOWN";
      result = { error: code };
    } finally {
      this.launching = false;
    }
    await this.tick();
    return result;
  }

  private publish(next: ChatgptMachineView): void {
    const fp = JSON.stringify(next);
    this.viewState = next;
    this.runs.setChatgptRoots(next.port === "ready" ? next.targets.map((item) => item.root) : []);
    if (fp === this.fingerprint) return;
    this.fingerprint = fp;
    this.sse.broadcast("*", { type: "machine.updated" });
  }

  private ensureLocalRow(): void {
    const rows = this.registry.listMachines();
    const local = rows.filter((machine) => machine.id !== CHATGPT_LOCAL_MACHINE && sameHost(machine.name, hostname()));
    if (local.some((machine) => machine.status === "online")) {
      this.db.query("UPDATE machines SET status='offline', open_workspaces='[]' WHERE id=?1 AND status!='offline'")
        .run(CHATGPT_LOCAL_MACHINE);
      return;
    }
    const now = Date.now();
    this.db.query(
      `INSERT INTO machines (id, name, os, open_workspaces, status, last_seen_at)
       VALUES (?1,?2,?4,'[]','online',?3)
       ON CONFLICT(id) DO UPDATE SET status='online', last_seen_at=?3, name=?2, os=?4`,
    ).run(CHATGPT_LOCAL_MACHINE, hostname(), now, process.platform);
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.launching) return;
    this.ticking = true;
    try {
      const up = await chatgptPortUp();
      if (!up) {
        const running = chatgptAppRunning();
        if (running) this.ensureLocalRow();
        else this.db.query("UPDATE machines SET status='offline' WHERE id=?1").run(CHATGPT_LOCAL_MACHINE);
        this.publish(running ? { port: "down", targets: [] } : { port: "absent", targets: [] });
      } else {
        const page = await connectChatgptPage();
        try {
          const targets = boardTargets(await page.controls());
          this.ensureLocalRow();
          this.publish({ port: "ready", targets });
        } finally {
          page.close();
        }
      }
      await this.feedRollouts();
      await this.drain();
    } catch {
      /* 这一拍读不到页面就等下一拍，不把已发出的任务标失败 */
    } finally {
      this.ticking = false;
    }
  }

  private async feedRollouts(): Promise<void> {
    const active = this.runs.activeChatgptRuns();
    if (active.length) {
      const files = recentRolloutFiles(join(homedir(), ".codex", "sessions"), Date.now() - 10 * 60 * 1000);
      for (const file of files) {
        const jsonl = readRolloutFile(file);
        if (!jsonl) continue;
        for (const run of active) this.runs.noteChatgptRollout(run.id, jsonl);
      }
    }
    const now = Date.now();
    for (const [runId, staged] of this.stagedByRun) {
      const run = this.runs.get(runId);
      if (!run || ["completed", "error", "cancelled", "unknown"].includes(run.status) || now - staged.createdAt > 30 * 60 * 1000) {
        rmSync(staged.dir, { recursive: true, force: true });
        this.stagedByRun.delete(runId);
      }
    }
  }

  async createProject(): Promise<{ ok: true } | { error: string }> {
    if (this.viewState.port !== "ready") return { error: "CHATGPT_PORT_DOWN" };
    let page;
    try {
      page = await connectChatgptPage();
      await openCreateProject(page);
      return { ok: true };
    } catch (err) {
      const code = err instanceof Error && err.message.startsWith("CHATGPT_") ? err.message : "CHATGPT_PROJECT_CREATE_MISSING";
      return { error: code };
    } finally {
      page?.close();
    }
  }

  async focusWorkspace(root: string): Promise<{ ok: true } | { error: string }> {
    const target = parseChatgptRoot(root);
    if (!target) return { error: "CHATGPT_ROOT" };
    if (this.viewState.port !== "ready") return { error: "CHATGPT_PORT_DOWN" };
    let page;
    try {
      page = await connectChatgptPage();
      const controls = await page.controls();
      if (target.project === null) {
        if (!inNormalArea(controls)) await page.clickName(openWorkspace(controls, null).name);
        return { ok: true };
      }
      try {
        openWorkspace(controls, target.project);
      } catch {
        await page.clickName(target.project);
      }
      return { ok: true };
    } catch (err) {
      const code = err instanceof Error && err.message.startsWith("CHATGPT_") ? err.message : "CHATGPT_PROJECT_MISSING";
      return { error: code };
    } finally {
      page?.close();
    }
  }

  /** 生成过程中点可见的「停止」。按钮还没出现就返回，不把卡片改成失败。 */
  async stopVisible(): Promise<{ ok: true } | { error: string }> {
    if (this.viewState.port !== "ready") return { error: "CHATGPT_PORT_DOWN" };
    let page;
    try {
      page = await connectChatgptPage();
      const plan = planStop(await page.controls());
      if ("error" in plan) return { error: "CHATGPT_STOP_MISSING" };
      await page.pointer(plan.x, plan.y);
      return { ok: true };
    } catch (err) {
      const code = err instanceof Error && err.message.startsWith("CHATGPT_") ? err.message : "CHATGPT_STOP_MISSING";
      return { error: code };
    } finally {
      page?.close();
    }
  }

  private async drain(): Promise<void> {
    if (this.viewState.port !== "ready") return;
    const run = this.runs.claimChatgptSend();
    if (!run) return;
    let page;
    let stagedDir: string | null = null;
    try {
      page = await connectChatgptPage();
      const project = parseChatgptRoot(run.workspace_root)?.project ?? null;
      const staged = run.attachmentIds.length ? stageAttachments(this.blobs, run.attachmentIds, project) : { dir: "", files: [] };
      stagedDir = staged.dir || null;
      if (run.chatgpt_thread_id) {
        await prepareFollowup(page, run.chatgpt_thread_id, sidebarThreadId(readThreadBindings(), run.chatgpt_thread_id), run.prompt, staged.files);
      } else {
        await prepareAndSend(page, run.workspace_root, run.prompt, staged.files);
      }
      if (stagedDir) this.stagedByRun.set(run.id, { dir: stagedDir, createdAt: Date.now() });
      stagedDir = null;
    } catch (err) {
      const code = err instanceof Error && err.message.startsWith("CHATGPT_") ? err.message : "CHATGPT_SEND_FAILED";
      this.runs.failChatgpt(run.id, code);
    } finally {
      if (stagedDir) rmSync(stagedDir, { recursive: true, force: true });
      page?.close();
    }
  }
}
