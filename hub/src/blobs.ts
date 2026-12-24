import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import type { Database } from "bun:sqlite";
import { clampRunLimit, DEFAULT_MAX_ATTACHMENTS } from "./concurrency";

export const MAX_BLOB_BYTES = 32 * 1024 * 1024;
export const MAX_ATTACHMENTS = DEFAULT_MAX_ATTACHMENTS;
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

export type BlobMeta = { id: string; sha256: string; mime: string; name: string; size: number };

export const FILE_EXTS = new Set([
  "pdf", "txt", "md", "json", "csv", "xml", "yaml", "yml", "html", "htm", "log",
  "zip", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
]);

const ZIP_EXTS = new Set(["zip", "docx", "xlsx", "pptx"]);
const OLE_EXTS = new Set(["doc", "xls", "ppt"]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  html: "text/html",
  htm: "text/html",
  log: "text/plain",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function detectImageMime(buf: Buffer): "image/png" | "image/jpeg" | null {
  if (buf.length >= 4 && buf.subarray(0, 4).equals(PNG)) return "image/png";
  if (buf.length >= 3 && buf.subarray(0, 3).equals(JPEG)) return "image/jpeg";
  return null;
}

export function isImageMime(mime: string): boolean {
  return mime === "image/png" || mime === "image/jpeg";
}

export function isInlineRenderMime(mime: string): boolean {
  return isImageMime(mime);
}

export function responseContentType(mime: string): string {
  return isInlineRenderMime(mime) ? mime : "application/octet-stream";
}

/** Filename on the GET so the thread can label a file. Images stay inline. */
export function contentDispositionHeader(name: string, inline: boolean): string {
  const base = name.replace(/[\r\n"]/g, "_").trim() || "file";
  const ascii = base.replace(/[^\x20-\x7e]/g, "_") || "file";
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`;
}

export function extOf(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() || "";
  const i = base.lastIndexOf(".");
  return i >= 0 ? base.slice(i + 1).toLowerCase() : "";
}

export function detectBlobKind(bytes: Buffer, name: string): { mime: string } | null {
  const image = detectImageMime(bytes);
  if (image) return { mime: image };
  const ext = extOf(name);
  if (!FILE_EXTS.has(ext)) return null;
  if (ext === "pdf") {
    if (bytes.length < 4 || bytes.subarray(0, 4).toString("ascii") !== "%PDF") return null;
    return { mime: "application/pdf" };
  }
  if (ZIP_EXTS.has(ext)) {
    if (bytes.length < ZIP_MAGIC.length || !bytes.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)) return null;
    return { mime: MIME_BY_EXT[ext] ?? "application/zip" };
  }
  if (OLE_EXTS.has(ext)) {
    if (bytes.length < OLE_MAGIC.length || !bytes.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC)) return null;
    return { mime: MIME_BY_EXT[ext] ?? "application/octet-stream" };
  }
  return { mime: MIME_BY_EXT[ext] ?? "text/plain" };
}

export function safeBlobName(name: string, mime: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() || "";
  const cleaned = base.replace(/[^\w.\u4e00-\u9fff-]+/g, "_").replace(/^\.+/, "");
  if (cleaned) return cleaned.slice(0, 120);
  if (mime === "image/png") return "image.png";
  if (mime === "image/jpeg") return "image.jpg";
  const ext = extOf(name);
  return ext ? `file.${ext}` : "file";
}

export function blobsDir(home: string): string {
  return join(home, "blobs");
}

const QUOTA_BYTES = 512 * 1024 * 1024;
const QUOTA_AUDIT_EVERY_MS = 60 * 60 * 1000;

export class BlobStore {
  private uploads: number[] = [];
  private inFlight = 0;
  private lastQuotaAudit = 0;
  private maxAttachments = DEFAULT_MAX_ATTACHMENTS;

  constructor(private db: Database, private home: string) {
    mkdirSync(blobsDir(home), { recursive: true });
  }

  setMaxAttachments(raw: unknown): void {
    this.maxAttachments = clampRunLimit(raw, this.maxAttachments);
  }

  maxAttachmentsSnapshot(): number {
    return this.maxAttachments;
  }

  beginUpload(): { error?: string; status?: number } {
    if (this.inFlight >= 2) return { error: "RATE_LIMIT", status: 429 };
    this.inFlight += 1;
    return {};
  }

  endUpload(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  put(bytes: Buffer, declaredMime: string, name: string, now = Date.now()): { error?: string; blob?: BlobMeta; status?: number } {
    const window = this.uploads.filter((t) => now - t < 60_000);
    this.uploads = window;
    if (window.length >= this.maxAttachments * 2) return { error: "RATE_LIMIT", status: 429 };

    if (bytes.length > MAX_BLOB_BYTES) return { error: "ATTACHMENT_TOO_LARGE", status: 413 };
    const kind = detectBlobKind(bytes, name);
    if (!kind) return { error: "ATTACHMENT_INVALID_MIME", status: 400 };
    if ((declaredMime === "image/png" || declaredMime === "image/jpeg") && declaredMime !== kind.mime) {
      return { error: "ATTACHMENT_INVALID_MIME", status: 400 };
    }
    const mime = kind.mime;
    const storedName = safeBlobName(name, mime);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const path = join(blobsDir(this.home), sha256);
    const existing = this.db.query("SELECT sha256, name FROM blobs WHERE sha256=?1").get(sha256) as { sha256: string; name?: string } | null;
    if (!existing) {
      writeFileSync(path, bytes);
      this.db.query("INSERT INTO blobs (sha256, mime, size, refcount, created_at, unref_at, name) VALUES (?1,?2,?3,0,?4,?4,?5)")
        .run(sha256, mime, bytes.length, now, storedName);
    } else if (!(existing.name ?? "").trim()) {
      this.db.query("UPDATE blobs SET name=?1 WHERE sha256=?2").run(storedName, sha256);
    }
    this.uploads.push(now);
    const row = this.db.query("SELECT mime, size, name FROM blobs WHERE sha256=?1").get(sha256) as { mime: string; size: number; name: string };
    return { blob: { id: sha256, sha256, mime: row.mime, name: row.name || storedName, size: row.size } };
  }

  /** Hub-side ingest of a Cursor screenshot. Skips the upload rate window. */
  putLocal(bytes: Buffer, name: string, now = Date.now()): { error?: string; blob?: BlobMeta } {
    if (bytes.length > MAX_BLOB_BYTES) return { error: "ATTACHMENT_TOO_LARGE" };
    const kind = detectBlobKind(bytes, name);
    if (!kind) return { error: "ATTACHMENT_INVALID_MIME" };
    const mime = kind.mime;
    const storedName = safeBlobName(name, mime);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const path = join(blobsDir(this.home), sha256);
    const existing = this.db.query("SELECT sha256, name FROM blobs WHERE sha256=?1").get(sha256) as { sha256: string; name?: string } | null;
    if (!existing) {
      writeFileSync(path, bytes);
      this.db.query("INSERT INTO blobs (sha256, mime, size, refcount, created_at, unref_at, name) VALUES (?1,?2,?3,0,?4,?4,?5)")
        .run(sha256, mime, bytes.length, now, storedName);
    } else if (!(existing.name ?? "").trim()) {
      this.db.query("UPDATE blobs SET name=?1 WHERE sha256=?2").run(storedName, sha256);
    }
    const row = this.db.query("SELECT mime, size, name FROM blobs WHERE sha256=?1").get(sha256) as { mime: string; size: number; name: string };
    return { blob: { id: sha256, sha256, mime: row.mime, name: row.name || storedName, size: row.size } };
  }

  get(id: string): { bytes: Buffer; mime: string; name: string } | null {
    const row = this.db.query("SELECT mime, size, name FROM blobs WHERE sha256=?1").get(id) as { mime: string; size: number; name: string } | null;
    if (!row) return null;
    const path = join(blobsDir(this.home), id);
    if (!existsSync(path)) return null;
    return { bytes: readFileSync(path), mime: row.mime, name: row.name || "file" };
  }

  metas(ids: string[]): { error?: string; items?: BlobMeta[]; status?: number } {
    if (ids.length > this.maxAttachments) return { error: "ATTACHMENT_COUNT", status: 400 };
    const items: BlobMeta[] = [];
    let total = 0;
    for (const id of ids) {
      const row = this.db.query("SELECT mime, size, name FROM blobs WHERE sha256=?1").get(id) as { mime: string; size: number; name: string } | null;
      if (!row) return { error: "ATTACHMENT_NOT_FOUND", status: 400 };
      total += row.size;
      items.push({ id, sha256: id, mime: row.mime, name: row.name || id.slice(0, 8), size: row.size });
    }
    if (total > MAX_TOTAL_BYTES) return { error: "ATTACHMENT_TOTAL_TOO_LARGE", status: 413 };
    return { items };
  }

  applyRefDelta(oldIds: string[], newIds: string[], now = Date.now()): void {
    const delta = new Map<string, number>();
    for (const id of oldIds) delta.set(id, (delta.get(id) ?? 0) - 1);
    for (const id of newIds) delta.set(id, (delta.get(id) ?? 0) + 1);
    for (const [id, d] of delta) {
      if (d === 0) continue;
      this.db.query("UPDATE blobs SET refcount = MAX(0, refcount + ?1) WHERE sha256=?2").run(d, id);
      const row = this.db.query("SELECT refcount FROM blobs WHERE sha256=?1").get(id) as { refcount: number } | null;
      if (!row) continue;
      if (row.refcount <= 0) {
        this.db.query("UPDATE blobs SET unref_at=?1 WHERE sha256=?2 AND unref_at IS NULL").run(now, id);
      } else {
        this.db.query("UPDATE blobs SET unref_at=NULL WHERE sha256=?1").run(id);
      }
    }
  }

  /** refcount = runs whose attachments JSON currently lists the sha; unref_at only stamps when first hitting 0. */
  syncRefsFromRuns(now = Date.now()): void {
    const runRows = this.db.query("SELECT attachments FROM runs").all() as { attachments: string }[];
    const outRows = this.db.query(
      "SELECT attachments FROM run_outbound WHERE state IN ('injecting','queued','steered','consumed','held','sending')",
    ).all() as { attachments: string }[];
    const eventRows = this.db.query(
      "SELECT payload FROM run_events WHERE hook_event_name='beforeSubmitPrompt'",
    ).all() as { payload: string }[];
    const counts = new Map<string, number>();
    for (const r of [...runRows, ...outRows]) {
      const seen = new Set<string>();
      for (const id of parseAttachmentIds(r.attachments)) {
        if (seen.has(id)) continue;
        seen.add(id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    for (const row of eventRows) {
      let ids: string[] = [];
      try {
        const payload = JSON.parse(row.payload) as { attachmentIds?: unknown };
        ids = Array.isArray(payload.attachmentIds)
          ? payload.attachmentIds.filter((x): x is string => typeof x === "string" && !!x)
          : [];
      } catch { ids = []; }
      const seen = new Set<string>();
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    const blobs = this.db.query("SELECT sha256, unref_at FROM blobs").all() as { sha256: string; unref_at: number | null }[];
    for (const row of blobs) {
      const refcount = counts.get(row.sha256) ?? 0;
      const unrefAt = refcount > 0 ? null : (row.unref_at ?? now);
      this.db.query("UPDATE blobs SET refcount=?1, unref_at=?2 WHERE sha256=?3").run(refcount, unrefAt, row.sha256);
    }
  }

  sweep(now = Date.now(), ttlMs = 24 * 60 * 60 * 1000): void {
    const rows = this.db.query(
      "SELECT sha256, created_at, unref_at FROM blobs WHERE refcount<=0",
    ).all() as { sha256: string; created_at: number; unref_at: number | null }[];
    for (const r of rows) {
      const zeroAt = r.unref_at ?? r.created_at;
      if (now - zeroAt < ttlMs) continue;
      const path = join(blobsDir(this.home), r.sha256);
      try { unlinkSync(path); } catch { /* missing */ }
      this.db.query("DELETE FROM blobs WHERE sha256=?1").run(r.sha256);
    }
    const total = (this.db.query("SELECT COALESCE(SUM(size),0) AS n FROM blobs").get() as { n: number }).n;
    if (total > QUOTA_BYTES && now - this.lastQuotaAudit >= QUOTA_AUDIT_EVERY_MS) {
      this.lastQuotaAudit = now;
      this.db.query("INSERT INTO audit (ts, actor, action, target, payload) VALUES (?1,'hub','blobs.quota','*',?2)")
        .run(now, JSON.stringify({ bytes: total, limit: QUOTA_BYTES }));
    }
  }
}

export function parseAttachmentIds(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
