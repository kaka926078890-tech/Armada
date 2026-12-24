import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { basename, join } from "path";
import type { Database } from "bun:sqlite";
import type { BlobStore } from "./blobs";
import { readComposerBubbleMedia } from "./composerDb";

type EventRow = {
  seq?: number;
  hook_event_name?: string | null;
  payload?: unknown;
};

function payloadOf(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function stringIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string" && x.length > 0);
}

function ingestImage(blobs: BlobStore, path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    const bytes = readFileSync(path);
    const put = blobs.putLocal(bytes, basename(path) || "image.png");
    return put.blob?.id ?? null;
  } catch {
    return null;
  }
}

/** Stamp Cursor user-bubble images and @ chips onto BSP events the detail already reads. */
export function enrichComposerUserEvents<T extends EventRow>(
  rows: T[],
  opts: {
    conversationId: string | null | undefined;
    cursor: { query(sql: string): { get(...args: unknown[]): unknown } } | null;
    blobs: BlobStore;
    persist?: (seq: number, payload: string) => void;
  },
): T[] {
  const cid = opts.conversationId?.trim() ?? "";
  if (!cid || !opts.cursor) return rows;
  return rows.map((row) => {
    if (row.hook_event_name !== "beforeSubmitPrompt") return row;
    const payload = payloadOf(row.payload);
    if (!payload) return row;
    const bubbleId = typeof payload.bubble_id === "string" ? payload.bubble_id : "";
    if (!bubbleId) return row;
    const haveIds = stringIds(payload.attachmentIds);
    const haveMentions = Array.isArray(payload.mentions) && payload.mentions.length > 0;
    if (haveIds.length && haveMentions) return row;
    const media = readComposerBubbleMedia(opts.cursor, cid, bubbleId);
    if (!media) return row;
    const next = { ...payload };
    let changed = false;
    if (!haveIds.length && media.imagePaths.length) {
      const ids = media.imagePaths.flatMap((path) => {
        const id = ingestImage(opts.blobs, path);
        return id ? [id] : [];
      });
      if (ids.length) {
        next.attachmentIds = ids;
        changed = true;
      }
    }
    if (!haveMentions && media.mentions.length) {
      next.mentions = media.mentions;
      changed = true;
    }
    if (!changed) return row;
    const encoded = JSON.stringify(next);
    if (typeof row.seq === "number") opts.persist?.(row.seq, encoded);
    return { ...row, payload: typeof row.payload === "string" ? encoded : next };
  });
}

export function defaultCursorDbPath(): string | null {
  const home = homedir();
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  if (process.platform === "win32") {
    return join(home, "AppData", "Roaming", "Cursor", "User", "globalStorage", "state.vscdb");
  }
  return null;
}

export function openCursorDb(path: string | null | undefined): Database | null {
  if (!path) return null;
  try {
    return new Database(path, { readonly: true });
  } catch {
    return null;
  }
}
