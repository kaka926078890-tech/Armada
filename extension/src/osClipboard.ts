import { execFileSync } from "child_process";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createWinResident, sharedWinResident, WIN_CLIP_TIMEOUT_MS, type WinResident, type WinResidentDeps } from "./winResident";

const WRITE_TIMEOUT_MS = WIN_CLIP_TIMEOUT_MS;

export type OsClipboardDeps = {
  platform?: NodeJS.Platform;
  writeTimeoutMs?: number;
  readyTimeoutMs?: number;
  mkdtempSync: (prefix: string) => string;
  writeFileSync: (path: string, bytes: Buffer) => void;
  rmSync: (path: string, opts: { recursive: boolean; force: boolean }) => void;
  execFileSync: (cmd: string, args: string[], opts?: { timeout?: number }) => Buffer | string;
  /** Test double. Production uses the shared armada-win.exe resident. */
  spawn?: WinResidentDeps["spawn"];
};

function defaultDeps(over: Partial<OsClipboardDeps> = {}): OsClipboardDeps {
  return {
    platform: (over.platform ?? process.platform) as NodeJS.Platform,
    writeTimeoutMs: over.writeTimeoutMs,
    readyTimeoutMs: over.readyTimeoutMs,
    mkdtempSync: over.mkdtempSync ?? ((p) => mkdtempSync(p)),
    writeFileSync: over.writeFileSync ?? writeFileSync,
    rmSync: over.rmSync ?? rmSync,
    execFileSync: over.execFileSync ?? execFileSync,
    spawn: over.spawn,
  };
}

export type OsClipboardWriter = {
  write(bytes: Buffer, mime: string): Promise<void>;
  close(): Promise<void>;
};

export function createOsClipboardWriter(over: Partial<OsClipboardDeps> = {}): OsClipboardWriter {
  const deps = defaultDeps(over);
  const opTimeout = deps.writeTimeoutMs ?? WRITE_TIMEOUT_MS;
  // A test-supplied spawn owns a private helper. Production shares the window-long one
  // and must not tear it down when a single paste finishes.
  const owned: WinResident | null = deps.spawn
    ? createWinResident({
        spawn: deps.spawn,
        readyTimeoutMs: deps.readyTimeoutMs ?? deps.writeTimeoutMs,
      })
    : null;

  async function write(bytes: Buffer, mime: string): Promise<void> {
    const dir = deps.mkdtempSync(join(tmpdir(), "armada-clip-"));
    const src = join(dir, mime === "image/png" ? "a.png" : "a.jpg");
    deps.writeFileSync(src, bytes);
    try {
      if (deps.platform === "darwin") {
        let png = src;
        if (mime !== "image/png") {
          png = join(dir, "a.png");
          deps.execFileSync("sips", ["-s", "format", "png", src, "--out", png], { timeout: WRITE_TIMEOUT_MS });
        }
        deps.execFileSync("osascript", ["-e", `set the clipboard to (read POSIX file ${JSON.stringify(png)} as «class PNGf»)`], { timeout: 10_000 });
        return;
      }
      if (deps.platform === "win32") {
        const resident = owned ?? sharedWinResident();
        await resident.request(`IMG\t${src}`, opTimeout, "CLIPBOARD_TIMEOUT");
        return;
      }
      throw new Error("CLIPBOARD_UNSUPPORTED_OS");
    } finally {
      try { deps.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  async function close(): Promise<void> {
    if (owned) await owned.close();
  }

  return { write, close };
}
