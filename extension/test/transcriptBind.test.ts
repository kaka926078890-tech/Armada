import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { isAmbiguousMatch, type PendingRun } from "../src/binding";
import {
  collectTranscriptTails,
  conversationIdFromTranscriptPath,
  cursorProjectSlug,
  extractFirstUserPrompt,
  listLeafTranscripts,
  collectTranscriptViews,
  listSubagentTranscripts,
  childCidFromSubagentPath,
  matchTranscriptToPending,
  stopPayloadFromTranscriptLine,
  transcriptsDirForWorkspace,
  transcriptsDirsForRoots,
  findTranscriptForConversation,
  isWithinTranscriptBindWindow,
  TRANSCRIPT_BIND_WINDOW_MS,
  stopFromTranscriptFileContent,
  FollowupStopGuard,
  userPromptFromEventPayload,
  decideLateTranscriptAttach,
  transcriptJsonlPath,
  extractUserTurns,
} from "../src/transcriptBind";

function userLine(query: string, stamp: string): string {
  return JSON.stringify({
    role: "user",
    message: {
      content: [{
        type: "text",
        text: `<timestamp>${stamp}</timestamp>\n<user_query>\n${query}\n</user_query>`,
      }],
    },
  });
}

const CID = "c9597541-e291-40c9-9041-772c292acc24";
const P: PendingRun = {
  runId: "r-1",
  workspaceRoot: "c:\\Users\\PC\\Desktop\\work",
  prompt: "你好v2",
  dispatchedAt: 1_000_000,
};

const WRAP = [
  `{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>Monday, Aug 31, 2026, 5:30 PM (UTC+8)</timestamp>\\n<user_query>\\n你好v2\\n</user_query>"}]}}`,
  `{"role":"assistant","message":{"content":[{"type":"text","text":"你好。"}]}}`,
].join("\n");

describe("extractFirstUserPrompt", () => {
  test("pulls user_query out of Cursor wrapper tags", () => {
    expect(extractFirstUserPrompt(WRAP)).toBe("你好v2");
  });

  test("plain user text still binds", () => {
    expect(extractFirstUserPrompt(`{"role":"user","message":{"content":[{"type":"text","text":"hello"}]}}`)).toBe("hello");
  });

  test("skips assistant lines until a user line exists", () => {
    const jsonl = `{"role":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}\n{"role":"user","message":{"content":[{"type":"text","text":"task"}]}}\n`;
    expect(extractFirstUserPrompt(jsonl)).toBe("task");
  });

  test("PF39WTSM file chip prefix is not part of the prompt", () => {
    const query = "@.armada/inbox/r-8fa4dae9-8590-4d10-b8f5-83c720aacf1e/254c4033-armada-probe.txt ARMADA_WIN_PNG_TXT_1408 Reply ACK_PNG_TXT then stop. Do not edit files.";
    const line = JSON.stringify({
      role: "user",
      message: { content: [{ type: "text", text: `<user_query>\n${query}\n</user_query>` }] },
    });
    expect(extractFirstUserPrompt(line)).toBe("ARMADA_WIN_PNG_TXT_1408 Reply ACK_PNG_TXT then stop. Do not edit files.");
  });
});

describe("conversationIdFromTranscriptPath", () => {
  test("accepts leaf jsonl and rejects subagents", () => {
    const leaf = `c:/Users/PC/.cursor/projects/c-Users-PC-Desktop-work/agent-transcripts/${CID}/${CID}.jsonl`;
    expect(conversationIdFromTranscriptPath(leaf)).toBe(CID);
    expect(conversationIdFromTranscriptPath(
      `c:/Users/PC/.cursor/projects/c-Users-PC-Desktop-work/agent-transcripts/${CID}/subagents/child.jsonl`,
    )).toBeNull();
  });

  test("childCidFromSubagentPath reads the child uuid and listSubagentTranscripts finds sibling jsonl", () => {
    const parent = `c:/Users/PC/.cursor/projects/c-Users-PC-Desktop-work/agent-transcripts/${CID}/${CID}.jsonl`;
    const child = "a7bcf55d-baaa-41fb-95ec-e4b600bc9773";
    expect(childCidFromSubagentPath(
      `/Users/apple/.cursor/projects/desk/agent-transcripts/${CID}/subagents/${child}.jsonl`,
    )).toBe(child);
    expect(childCidFromSubagentPath(parent)).toBeNull();

    const root = mkdtempSync(join(tmpdir(), "armada-sub-"));
    const leafDir = join(root, CID);
    mkdirSync(join(leafDir, "subagents"), { recursive: true });
    writeFileSync(join(leafDir, `${CID}.jsonl`), "{}");
    writeFileSync(join(leafDir, "subagents", `${child}.jsonl`), "{}\n");
    writeFileSync(join(leafDir, "subagents", "not-a-uuid.jsonl"), "{}\n");
    const listed = listSubagentTranscripts(join(leafDir, `${CID}.jsonl`));
    expect(listed).toEqual([join(leafDir, "subagents", `${child}.jsonl`)]);
  });
});

describe("cursorProjectSlug", () => {
  test("Windows drive paths become c-Users-... slug", () => {
    expect(cursorProjectSlug("c:\\Users\\PC\\Desktop\\work")).toBe("c-Users-PC-Desktop-work");
    expect(cursorProjectSlug("C:/Users/PC/Desktop/work")).toBe("c-Users-PC-Desktop-work");
  });
});

describe("matchTranscriptToPending", () => {
  const file = {
    path: `/proj/agent-transcripts/${CID}/${CID}.jsonl`,
    mtimeMs: 1_002_000,
    firstPrompt: "你好v2",
    conversationId: CID,
  };

  test("unique prompt in time window binds", () => {
    const m = matchTranscriptToPending([P], [file]);
    expect(m && "run" in m ? m.run.runId : null).toBe("r-1");
    expect(m && "conversationId" in m ? m.conversationId : null).toBe(CID);
    expect(m && "transcriptPath" in m ? m.transcriptPath : null).toBe(file.path);
  });

  test("Mac inbox file chip after the prompt still binds that prompt", () => {
    const prompt = "仅测试文件派发，回复你好即可";
    const chip = "@.armada/inbox/r-8b6a97e5-446d-4ae6-91d6-6ca0c14d0d6e/aeca9309-r-8b6a97e5-446d-4ae6-91d6-6ca0c14d0d6e-2026-12-08.log";
    const query = `${prompt}\n${chip}`;
    const line = JSON.stringify({
      role: "user",
      message: { content: [{ type: "text", text: `<user_query>\n${query}\n</user_query>` }] },
    });
    expect(extractFirstUserPrompt(line)).toBe(prompt);
    const pending = { ...P, runId: "r-8b6a97e5", prompt, attachmentIds: ["aeca9309"] };
    const hit = { ...file, firstPrompt: query, conversationId: "1da438e8-d299-4bc8-a3b1-c455f8d6e9be" };
    const m = matchTranscriptToPending([pending], [hit]);
    expect(m && "run" in m ? m.run.runId : null).toBe("r-8b6a97e5");
  });

  test("PF39WTSM inbox file chips before the prompt still bind that prompt", () => {
    const prompt = "ARMADA_WIN_PNG_TXT_1408 Reply ACK_PNG_TXT then stop. Do not edit files.";
    const prefixed = "@.armada/inbox/r-8fa4dae9-8590-4d10-b8f5-83c720aacf1e/15585008-2026-09-21.log @.armada/inbox/r-8fa4dae9-8590-4d10-b8f5-83c720aacf1e/254c4033-armada-probe.txt " + prompt;
    const pending = { ...P, runId: "r-8fa4dae9", prompt, attachmentIds: ["png", "txt"] };
    const hit = { ...file, firstPrompt: prefixed, conversationId: "dd92b638-d086-4f28-9b5b-07fb42641519" };
    const m = matchTranscriptToPending([pending], [hit]);
    expect(m && "run" in m ? m.run.runId : null).toBe("r-8fa4dae9");
    const other = { ...hit, firstPrompt: "@README.md " + prompt };
    expect(matchTranscriptToPending([pending], [other])).toBeNull();
  });

  test("jsonl written 22s after dispatch still matches (mtime has no upper bound)", () => {
    const late = { ...file, mtimeMs: P.dispatchedAt + 22_000 };
    const m = matchTranscriptToPending([P], [late]);
    expect(m && "run" in m ? m.run.runId : null).toBe("r-1");
  });

  test("ignores transcripts older than dispatch minus 5s", () => {
    expect(matchTranscriptToPending([P], [{ ...file, mtimeMs: 990_000 }])).toBeNull();
  });

  test("two pending with the same prompt do not guess", () => {
    const older = { ...P, runId: "r-old", dispatchedAt: 999_000 };
    const newer = { ...P, runId: "r-new", dispatchedAt: 1_000_000 };
    const m = matchTranscriptToPending([newer, older], [file]);
    expect(m).toMatchObject({ ambiguous: true });
  });

  test("skips a conversation already bound", () => {
    expect(matchTranscriptToPending([P], [file], { boundCids: new Set([CID]) })).toBeNull();
  });

  test("later user_query in an already-running jsonl binds when its timestamp is this dispatch", () => {
    const pending = { ...P, prompt: "帮我定位一下这个问题，以及原因；", dispatchedAt: Date.UTC(2026, 8, 28, 4, 4, 50) };
    const first = userLine("帮我定位一下问题的原因", "Monday, Sep 28, 2026, 11:53 AM (UTC+8)");
    const later = userLine("帮我定位一下这个问题，以及原因；", "Monday, Sep 28, 2026, 12:04 PM (UTC+8)");
    const jsonl = `${first}\n${later}\n`;
    const turns = extractUserTurns(jsonl);
    expect(turns.map((t) => t.prompt)).toEqual(["帮我定位一下问题的原因", "帮我定位一下这个问题，以及原因；"]);
    expect(turns[1]!.atMs).toBe(Date.UTC(2026, 8, 28, 4, 4, 0));
    const m = matchTranscriptToPending([pending], [{
      ...file,
      mtimeMs: pending.dispatchedAt + 1000,
      firstPrompt: "帮我定位一下问题的原因",
      turns,
    }]);
    expect(m && "run" in m ? m.run.runId : null).toBe("r-1");
    expect(m && "attachOffset" in m ? m.attachOffset : null).toBe(turns[1]!.offset);
  });

  test("an older later user_query does not bind just because the file mtime is fresh", () => {
    const pending = { ...P, prompt: "帮我定位一下这个问题，以及原因；", dispatchedAt: Date.UTC(2026, 8, 28, 4, 4, 50) };
    const turns = extractUserTurns([
      userLine("帮我定位一下问题的原因", "Monday, Sep 28, 2026, 11:53 AM (UTC+8)"),
      userLine("帮我定位一下这个问题，以及原因；", "Monday, Sep 28, 2026, 11:53 AM (UTC+8)"),
    ].join("\n") + "\n");
    expect(matchTranscriptToPending([pending], [{
      ...file,
      mtimeMs: pending.dispatchedAt + 1000,
      firstPrompt: "帮我定位一下问题的原因",
      turns,
    }])).toBeNull();
  });

  test("two pending with different prompts are not ambiguous", () => {
    const a = { ...P, runId: "r-a", prompt: "alpha", dispatchedAt: 1_000_000 };
    const b = { ...P, runId: "r-b", prompt: "beta", dispatchedAt: 1_000_000 };
    const files = [
      { ...file, firstPrompt: "alpha", conversationId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", path: "/p/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa.jsonl" },
      { ...file, firstPrompt: "beta", conversationId: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb", path: "/p/bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb/bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb.jsonl" },
    ];
    const m = matchTranscriptToPending([a, b], files);
    expect(isAmbiguousMatch(m)).toBe(false);
    expect(m && "run" in m ? m.run.runId : null).toBe("r-a");
  });
});

describe("collectTranscriptViews", () => {
  test("a fresh file keeps the later user line, not only the first prompt", () => {
    const root = mkdtempSync(join(tmpdir(), "armada-views-"));
    const transcripts = join(root, "agent-transcripts");
    const leafDir = join(transcripts, CID);
    mkdirSync(leafDir, { recursive: true });
    const jsonl = [
      userLine("帮我定位一下问题的原因", "Monday, Sep 28, 2026, 11:53 AM (UTC+8)"),
      userLine("帮我定位一下这个问题，以及原因；", "Monday, Sep 28, 2026, 12:04 PM (UTC+8)"),
    ].join("\n") + "\n";
    writeFileSync(join(leafDir, `${CID}.jsonl`), jsonl);
    const views = collectTranscriptViews(transcripts);
    expect(views).toHaveLength(1);
    expect(views[0]!.firstPrompt).toBe("帮我定位一下问题的原因");
    expect(views[0]!.turns?.map((t) => t.prompt)).toEqual([
      "帮我定位一下问题的原因",
      "帮我定位一下这个问题，以及原因；",
    ]);
    expect(views[0]!.turns?.[1]?.first).toBe(false);
  });
});

describe("listLeafTranscripts", () => {
  test("finds cid/cid.jsonl and skips subagents", () => {
    const root = mkdtempSync(join(tmpdir(), "armada-tx-"));
    mkdirSync(join(root, CID), { recursive: true });
    mkdirSync(join(root, CID, "subagents"), { recursive: true });
    const leaf = join(root, CID, `${CID}.jsonl`);
    writeFileSync(leaf, WRAP);
    writeFileSync(join(root, CID, "subagents", "child.jsonl"), "{}");
    expect(listLeafTranscripts(root).sort()).toEqual([leaf]);
  });
});

describe("collectTranscriptTails", () => {
  test("tails parent and uuid subagent last lines", () => {
    const root = mkdtempSync(join(tmpdir(), "armada-tails-"));
    const child = "a7bcf55d-baaa-41fb-95ec-e4b600bc9773";
    mkdirSync(join(root, CID, "subagents"), { recursive: true });
    const leaf = join(root, CID, `${CID}.jsonl`);
    const sub = join(root, CID, "subagents", `${child}.jsonl`);
    writeFileSync(leaf, `{"type":"turn_ended","status":"success"}\n`);
    writeFileSync(sub, `{"role":"assistant","message":{"content":[{"type":"text","text":"child"}]}}\n`);
    const tails = collectTranscriptTails(root);
    expect(tails.map((t) => t.path).sort()).toEqual([leaf, sub].sort());
    expect(tails.find((t) => t.path === leaf)?.lastLine).toBe(`{"type":"turn_ended","status":"success"}`);
    expect(tails.find((t) => t.path === sub)?.lastLine).toContain("child");
  });
});

describe("transcriptsDirForWorkspace", () => {
  test("resolves slug dir when it exists (drive-letter case ignored)", () => {
    const home = mkdtempSync(join(tmpdir(), "armada-home-"));
    const slug = join(home, ".cursor", "projects", "c-Users-PC-Desktop-work", "agent-transcripts");
    mkdirSync(slug, { recursive: true });
    expect(transcriptsDirForWorkspace(home, "C:\\Users\\PC\\Desktop\\work")).toBe(slug);
  });
});

describe("findTranscriptForConversation", () => {
  test("finds jsonl under a sibling workspace root in a multi-root window", () => {
    const home = mkdtempSync(join(tmpdir(), "armada-home-"));
    const cid = "dbc425d8-ff0d-4d6a-9457-b733f6609207";
    const first = join(home, ".cursor", "projects", "Users-foo-chatkit-middleware", "agent-transcripts");
    mkdirSync(join(first, cid), { recursive: true });
    const jsonl = join(first, cid, `${cid}.jsonl`);
    writeFileSync(jsonl, "{}" + "\n");
    const roots = ["/Users/foo/chatkit-middleware", "/Users/foo/cursor-armada"];
    expect(transcriptsDirForWorkspace(home, "/Users/foo/cursor-armada")).toBeNull();
    expect(transcriptsDirsForRoots(home, roots)).toEqual([first]);
    expect(findTranscriptForConversation(home, roots, cid)).toBe(jsonl);
    expect(findTranscriptForConversation(home, ["/Users/foo/cursor-armada"], cid)).toBeNull();
  });
});

describe("stopPayloadFromTranscriptLine", () => {
  test("turn_ended success maps to hub stop completed", () => {
    expect(stopPayloadFromTranscriptLine(`{"type":"turn_ended","status":"success"}`)).toEqual({ status: "completed" });
  });

  test("turn_ended aborted maps to hub stop aborted", () => {
    expect(stopPayloadFromTranscriptLine(`{"type":"turn_ended","status":"aborted"}`)).toEqual({ status: "aborted" });
  });

  test("assistant/user lines are not stop", () => {
    expect(stopPayloadFromTranscriptLine(`{"role":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}`)).toBeNull();
    expect(stopPayloadFromTranscriptLine(`{"role":"user","message":{"content":[{"type":"text","text":"x"}]}}`)).toBeNull();
  });
});

describe("stopFromTranscriptFileContent", () => {
  test("last turn_ended line completes even if earlier lines were already tailed", () => {
    const body = [
      `{"role":"user","message":{"content":[{"type":"text","text":"hi"}]}}`,
      `{"role":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}`,
      `{"type":"turn_ended","status":"success"}`,
      ``,
    ].join("\n");
    expect(stopFromTranscriptFileContent(body)).toEqual({ status: "completed" });
  });

  test("a new user line after turn_ended means the turn is no longer finished", () => {
    const body = [
      `{"type":"turn_ended","status":"success"}`,
      `{"role":"user","message":{"content":[{"type":"text","text":"followup"}]}}`,
    ].join("\n");
    expect(stopFromTranscriptFileContent(body)).toBeNull();
  });
});

describe("FollowupStopGuard", () => {
  test("armed run suppresses stop until a new user line", () => {
    const g = new FollowupStopGuard();
    g.arm("r1");
    expect(g.shouldEmitStop("r1")).toBe(false);
    g.onUser("r1");
    expect(g.shouldEmitStop("r1")).toBe(true);
  });

  test("unarmed run still emits stop (first bind of a finished turn)", () => {
    const g = new FollowupStopGuard();
    expect(g.shouldEmitStop("r-new")).toBe(true);
  });
});

describe("userPromptFromEventPayload", () => {
  test("pulls user_query from a transcript user object", () => {
    expect(userPromptFromEventPayload(JSON.parse(WRAP.split("\n")[0]!))).toBe("你好v2");
  });

  test("pulls hook beforeSubmitPrompt.prompt", () => {
    expect(userPromptFromEventPayload({ prompt: "Findesk，core还有代码没有提交pr" }))
      .toBe("Findesk，core还有代码没有提交pr");
  });
});

describe("isWithinTranscriptBindWindow", () => {
  test("keeps scanning past 20s so a late jsonl still binds before hub BIND_TIMEOUT", () => {
    expect(TRANSCRIPT_BIND_WINDOW_MS).toBeGreaterThanOrEqual(60_000);
    expect(isWithinTranscriptBindWindow(0, 22_000)).toBe(true);
    expect(isWithinTranscriptBindWindow(0, 59_000)).toBe(true);
  });

  test("still scans past Windows hub BIND_TIMEOUT so a late run.bound can resurrect", () => {
    expect(TRANSCRIPT_BIND_WINDOW_MS).toBeGreaterThanOrEqual(180_000);
    expect(isWithinTranscriptBindWindow(0, 61_000)).toBe(true);
    expect(isWithinTranscriptBindWindow(0, 181_000)).toBe(true);
    expect(isWithinTranscriptBindWindow(0, 191_000)).toBe(false);
  });
});

describe("decideLateTranscriptAttach", () => {
  // 2026-09-17 r-3a334fe3: BSP bind with transcript_path=null; jsonl appeared later;
  // turn_ended never tailed → card stayed 运行中 until sidecar stop+AAR.
  const cid = "5b225248-9ca8-4bbd-9727-23569079d723";
  const path = transcriptJsonlPath("/tx", cid);

  test("attaches from the start when a bound run has no path and jsonl now exists", () => {
    expect(decideLateTranscriptAttach({ alreadyAttachedPath: undefined, candidatePath: path }))
      .toEqual({ action: "attach", path, fromEnd: false });
  });

  test("does not fromEnd (would drop the first-turn turn_ended)", () => {
    const d = decideLateTranscriptAttach({ alreadyAttachedPath: undefined, candidatePath: path });
    expect(d.action === "attach" && d.fromEnd).toBe(false);
  });

  test("skips when already attached (adopt must not reset offset)", () => {
    expect(decideLateTranscriptAttach({ alreadyAttachedPath: path, candidatePath: path }))
      .toEqual({ action: "skip" });
  });

  test("skips when jsonl still missing", () => {
    expect(decideLateTranscriptAttach({ alreadyAttachedPath: undefined, candidatePath: null }))
      .toEqual({ action: "skip" });
  });
});
