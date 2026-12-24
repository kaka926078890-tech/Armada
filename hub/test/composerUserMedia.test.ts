import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { BlobStore } from "../src/blobs";
import { openDb } from "../src/db";
import { enrichComposerUserEvents, openCursorDb } from "../src/composerUserMedia";

const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe("enrichComposerUserEvents", () => {
  test("stamps Cursor selectedImages and mention chips onto a stored BSP", () => {
    const home = mkdtempSync(join(tmpdir(), "armada-media-"));
    const shot = join(home, "shot.png");
    writeFileSync(shot, PNG_1x1);
    const hub = openDb(home);
    const blobs = new BlobStore(hub, home);
    const cursor = new Database(":memory:");
    const cid = "cid-media";
    cursor.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    cursor.query("INSERT INTO cursorDiskKV (key, value) VALUES (?1,?2)").run(`bubbleId:${cid}:u1`, JSON.stringify({
      type: 1,
      text: "@hualong/ai-web/sdk-chatkit 看这张",
      context: { selectedImages: [{ path: shot }] },
      richText: JSON.stringify({
        root: {
          children: [{
            children: [
              { type: "mention", text: "hualong/ai-web/sdk-chatkit", mentionName: "sdk-chatkit", typeaheadType: "folder" },
              { type: "text", text: " 看这张" },
            ],
          }],
        },
      }),
    }));
    const rows = enrichComposerUserEvents([{
      seq: 418,
      hook_event_name: "beforeSubmitPrompt",
      payload: JSON.stringify({
        prompt: "@hualong/ai-web/sdk-chatkit 看这张",
        bubble_id: "u1",
      }),
    }], { conversationId: cid, cursor, blobs });
    const payload = JSON.parse(String(rows[0]?.payload));
    expect(payload.attachmentIds).toHaveLength(1);
    expect(blobs.get(payload.attachmentIds[0])?.mime).toBe("image/png");
    expect(payload.mentions).toEqual([
      { text: "hualong/ai-web/sdk-chatkit", name: "sdk-chatkit", kind: "folder" },
    ]);
    cursor.close();
    hub.close();
  });

  test("openCursorDb opens a readonly sqlite file", () => {
    const home = mkdtempSync(join(tmpdir(), "armada-cursor-db-"));
    const path = join(home, "state.vscdb");
    const seed = new Database(path);
    seed.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT)");
    seed.close();
    const opened = openCursorDb(path);
    expect(opened).not.toBeNull();
    expect(opened?.query("SELECT 1 AS n").get()).toEqual({ n: 1 });
    opened?.close();
  });
});
