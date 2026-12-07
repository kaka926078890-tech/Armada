import { spawn } from "child_process";
import { join } from "path";

/** Cold process start, including the WinForms load that used to blow the send timeout. */
export const WIN_READY_TIMEOUT_MS = 30_000;
export const WIN_KEY_TIMEOUT_MS = 8_000;
export const WIN_CLIP_TIMEOUT_MS = 15_000;

export function armadaWinExePath(): string {
  return join(__dirname, "..", "hooks", "armada-win.exe");
}

export type WinResidentChild = {
  stdin: { write(s: string): unknown; end(): void };
  stdout: { on(ev: string, cb: (chunk: Buffer) => void): void };
  kill(): void;
};

export type WinResidentDeps = {
  pid?: number;
  /** Wait for the first READY. Defaults to 30s, or to opTimeoutMs when a test shortens that. */
  readyTimeoutMs?: number;
  exe?: string;
  spawn?: (cmd: string, args: string[], env: NodeJS.ProcessEnv) => WinResidentChild;
};

export type WinResident = {
  /** `line === null` only waits until READY. A non-OK reply rejects with that line, or FOCUS_LOST. */
  /** Resolves to the reply line. `OK` and `OK\\t...` are success. */
  request(line: string | null, opTimeoutMs: number, timeoutError: string): Promise<string>;
  close(): Promise<void>;
};

function takeLine(buf: string): { line: string; rest: string } | null {
  const i = buf.indexOf("\n");
  if (i < 0) return null;
  return { line: buf.slice(0, i).replace(/\r$/, "").trim(), rest: buf.slice(i + 1) };
}

export function createWinResident(over: WinResidentDeps = {}): WinResident {
  const readyTimeoutMs = over.readyTimeoutMs ?? WIN_READY_TIMEOUT_MS;
  const pid = over.pid ?? process.ppid;
  const exe = over.exe ?? armadaWinExePath();
  const spawnChild = over.spawn ?? ((cmd, args, env) => spawn(cmd, args, {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
    env,
  }) as WinResidentChild);

  let child: WinResidentChild | null = null;
  let acc = "";
  let opened = false;
  let opening: Promise<void> | null = null;
  const waiters: Array<{ resolve: (line: string) => void; reject: (e: Error) => void }> = [];

  function failAll(e: Error) {
    const pending = waiters.splice(0);
    for (const w of pending) w.reject(e);
  }

  function pump() {
    while (waiters.length > 0) {
      const next = takeLine(acc);
      if (!next) break;
      acc = next.rest;
      if (!next.line) continue;
      waiters.shift()!.resolve(next.line);
    }
  }

  function onStdout(chunk: Buffer) {
    acc += chunk.toString("utf8");
    pump();
  }

  function ensure(): WinResidentChild {
    if (child) return child;
    const env = { ...process.env, ARMADA_CURSOR_PID: String(pid) };
    child = spawnChild(exe, [], env);
    child.stdout.on("data", onStdout);
    return child;
  }

  function dropChild() {
    try { child?.kill(); } catch { /* ignore */ }
    child = null;
    acc = "";
    opened = false;
  }

  function nextLine(timeoutMs: number, timeoutError: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (line: string) => { clearTimeout(t); resolve(line); },
        reject: (e: Error) => { clearTimeout(t); reject(e); },
      };
      const t = setTimeout(() => {
        const i = waiters.indexOf(waiter);
        if (i >= 0) waiters.splice(i, 1);
        dropChild();
        waiter.reject(new Error(timeoutError));
      }, timeoutMs);
      waiters.push(waiter);
      pump();
    });
  }

  async function ready() {
    if (opened && child) return;
    if (!opening) {
      opening = (async () => {
        opened = false;
        ensure();
        const line = await nextLine(readyTimeoutMs, "KEY_SEND_FAILED");
        if (line !== "READY") throw new Error("KEY_SEND_FAILED");
        opened = true;
      })().finally(() => { opening = null; });
    }
    await opening;
  }

  let chain: Promise<void> = Promise.resolve();

  function request(line: string | null, opTimeoutMs: number, timeoutError: string): Promise<string> {
    const run = chain.then(async () => {
      await ready();
      if (line == null) return "";
      const pending = nextLine(opTimeoutMs, timeoutError);
      ensure().stdin.write(`${line}\n`);
      const got = await pending;
      if (got === "OK" || got.startsWith("OK\t")) return got;
      if (got === "FOCUS" || got === "NOHWND") throw new Error("FOCUS_LOST");
      throw new Error(timeoutError);
    });
    chain = run.then(() => {}, () => {});
    return run;
  }

  return {
    request,
    close: async () => {
      opened = false;
      opening = null;
      if (!child) {
        failAll(new Error("KEY_SEND_FAILED"));
        return;
      }
      try { child.stdin.write("QUIT\n"); } catch { /* ignore */ }
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
      child = null;
      failAll(new Error("KEY_SEND_FAILED"));
    },
  };
}

let shared: WinResident | null = null;

/** The window-long helper. Key sends and image pastes share it. */
export function sharedWinResident(): WinResident {
  if (!shared) shared = createWinResident();
  return shared;
}

export function retireWinResident(): void {
  const cur = shared;
  shared = null;
  void cur?.close();
}
