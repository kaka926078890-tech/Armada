import { describe, expect, test } from "bun:test";
import { execFileSync } from "child_process";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  appleScriptString,
  createMacKeySender,
  CURSOR_BUNDLE_ID,
  cursorWindowInventory,
  macFrontFocusedWindowScript,
  macKeyScript,
  macListCursorWindowsScript,
  macOpenCursorWorkspaceArgs,
  macRaiseWindowByPidScript,
  macResolveCursorProcessNameScript,
  macTargetWindowHasFocus,
  macWindowFocusMatchesFolder,
  parseCursorProcessName,
  parseCursorWindowList,
  parseCursorWindowNames,
  pickCursorWindow,
  pickCursorWindowName,
  readFrontmostName,
  safeWindowTitle,
} from "../src/macComposerKeys";

function harness(front: Array<string | Error>) {
  const calls: string[][] = [];
  let i = 0;
  const sender = createMacKeySender({
    sleep: async () => {},
    exec: (args) => {
      calls.push(args);
      const script = args[1] ?? "";
      if (script.includes("frontmost") && !script.includes("every window") && !script.includes("set frontmost to true")) {
        const next = i < front.length ? front[i++] : front.at(-1);
        if (next instanceof Error) throw next;
        return next ?? "";
      }
      return "";
    },
  });
  return { calls, sender };
}

/** 模拟系统的前台应用和键盘焦点窗。AXRaise / open -b 是否真的挪动焦点由用例决定。 */
function focusSim(opts: {
  process?: string;
  windows: string[];
  front: string;
  focused: string;
  raiseMoves?: boolean;
  openMoves?: string | null;
}) {
  const proc = opts.process ?? "Cursor";
  const state = { front: opts.front, focused: opts.focused };
  const calls: string[] = [];
  const keys: string[] = [];
  const keyFocus: string[] = [];
  let opened = 0;
  const exec = (args: string[]) => {
    const script = args[1] ?? "";
    calls.push(script);
    if (isResolveScript(script)) return proc;
    if (script.includes("AXFocusedWindow")) return `${state.front}\n${state.focused}`;
    if (isListScript(script)) return opts.windows.map((title) => `1\t${title}`).join("\n") + "\n";
    if (script.includes("AXRaise")) {
      const hit = /name of w is "([^"]+)"/.exec(script)?.[1];
      if (opts.raiseMoves && hit) {
        state.front = proc;
        state.focused = hit;
      }
      return "";
    }
    keys.push(script);
    keyFocus.push(state.focused);
    return "";
  };
  return {
    calls,
    keys,
    keyFocus,
    get opened() { return opened; },
    sender(folder: string, o: { open?: boolean } = {}) {
      return createMacKeySender({
        sleep: async () => {},
        windowTitle: folder,
        raise: async () => false,
        exec,
        ...(o.open === false ? {} : {
          openWorkspace: async () => {
            opened++;
            if (opts.openMoves) {
              state.front = proc;
              state.focused = opts.openMoves;
            }
            return true;
          },
        }),
      });
    },
  };
}

function isResolveScript(script: string): boolean {
  return script.includes("CURSOR_PROCESS_NOT_FOUND");
}

function isListScript(script: string): boolean {
  return script.includes("unix id of p");
}

describe("mac composer keys", () => {
  test("paste is command-v when Cursor is already frontmost", async () => {
    const { calls, sender } = harness(["Cursor"]);
    await sender.paste();
    expect(calls.map((c) => c[1])).toEqual([
      expect.stringContaining("frontmost"),
      macKeyScript("V"),
    ]);
  });

  test("enter is the return key code", async () => {
    const { calls, sender } = harness(["Cursor"]);
    await sender.enter();
    expect(calls.at(-1)?.[1]).toBe(macKeyScript("ENTER"));
  });

  test("a letter, escape, and shift-tab use the ask card keys", async () => {
    const { calls, sender } = harness(["Cursor", "Cursor", "Cursor"]);
    await sender.key("B");
    await sender.key("ESC");
    await sender.key("STAB");
    expect(calls.filter((c) => !c[1]?.includes("frontmost")).map((c) => c[1])).toEqual([
      macKeyScript("B"),
      macKeyScript("ESC"),
      macKeyScript("STAB"),
    ]);
  });

  test("activates Cursor when another app is frontmost", async () => {
    const { calls, sender } = harness(["Safari", "Cursor"]);
    await sender.paste();
    expect(calls.map((c) => c[1])).toEqual([
      expect.stringContaining("frontmost"),
      macResolveCursorProcessNameScript(),
      expect.stringContaining("activate"),
      expect.stringContaining("frontmost"),
      macKeyScript("V"),
    ]);
  });

  test("stays failed when Cursor does not come forward", async () => {
    const { sender } = harness(["Safari", "Safari"]);
    await expect(sender.enter()).rejects.toThrow("FOCUS_LOST");
  });

  test("an osascript failure is a key send failure", async () => {
    const sender = createMacKeySender({
      sleep: async () => {},
      exec: (args) => {
        if ((args[1] ?? "").includes("frontmost")) return "Cursor";
        throw new Error("not permitted");
      },
    });
    await expect(sender.paste()).rejects.toThrow("KEY_SEND_FAILED");
  });

  test("a refused keystroke keeps the osascript error in the log", async () => {
    const lines: string[] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      log: (line) => lines.push(line),
      exec: (args) => {
        if ((args[1] ?? "").includes("frontmost")) return "Cursor";
        throw new Error("“osascript”不允许发送按键。 (1002)");
      },
    });
    await expect(sender.paste()).rejects.toThrow("KEY_SEND_FAILED");
    expect(lines.some((l) => l.includes("(1002)"))).toBe(true);
  });

  test.skipIf(process.platform !== "darwin")("generated AppleScript compiles", () => {
    const out = join(mkdtempSync(join(tmpdir(), "armada-osa-")), "x.scpt");
    for (const script of [
      macResolveCursorProcessNameScript(),
      macListCursorWindowsScript(),
      macRaiseWindowByPidScript("README.md - desk - Cursor", "42"),
      macFrontFocusedWindowScript(),
    ]) {
      expect(() => execFileSync("osacompile", ["-e", script, "-o", out], { stdio: "pipe" })).not.toThrow();
    }
  });

  test("an empty or invalid frontmost list is not thrown as a raw osascript error", () => {
    expect(readFrontmostName(() => { throw new Error("osascript: -1719"); })).toBeNull();
    expect(readFrontmostName(() => "")).toBeNull();
    expect(readFrontmostName(() => "Cursor\n")).toBe("Cursor");
  });

  test("activates first when frontmost cannot be read, then sends the key", async () => {
    const missing = new Error("osascript failed: -1719");
    const { calls, sender } = harness([missing, missing, missing, missing, missing, missing]);
    await sender.paste();
    expect(calls[0]?.[1]).toContain("frontmost");
    expect(calls[1]?.[1]).toContain("activate");
    expect(calls.at(-1)?.[1]).toBe(macKeyScript("V"));
    expect(calls.some((c) => c[1] === macKeyScript("V"))).toBe(true);
  });

  test("a failed activate after an empty frontmost list is FOCUS_LOST, not a raw error", async () => {
    const sender = createMacKeySender({
      sleep: async () => {},
      exec: (args) => {
        const script = args[1] ?? "";
        if (script.includes("frontmost") && !script.includes("set frontmost to true")) throw new Error("osascript: -1719");
        if (script.includes("activate")) throw new Error("osa failed");
        return "";
      },
    });
    await expect(sender.focusWindow()).rejects.toThrow("FOCUS_LOST");
  });

  test("reuses the workspace with open -b even when the target window already has keyboard focus", async () => {
    const sim = focusSim({ windows: ["Grok Build Settings — desk", "Browser Tab — Aris"], front: "Cursor", focused: "Grok Build Settings — desk" });
    const sender = sim.sender("desk");
    await sender.paste();
    expect(sim.keys).toEqual([macKeyScript("V")]);
    expect(sim.opened).toBe(1);
    expect(sender.getRaiseInfo()).toEqual({
      openedWorkspace: true,
      focusedWindow: "Cursor / Grok Build Settings — desk",
    });
    await sender.enter();
    expect(sim.opened).toBe(1);
    expect(sim.keys).toEqual([macKeyScript("V"), macKeyScript("ENTER")]);
  });

  test("10:51 style: AXRaise reports ok but focus stays on Aris, so open -b moves it before any key", async () => {
    const sim = focusSim({
      windows: ["Grok Build Settings — desk", "Browser Tab — Aris"],
      front: "desktop",
      focused: "Browser Tab — Aris",
      raiseMoves: false,
      openMoves: "Grok Build Settings — desk",
    });
    const sender = sim.sender("desk");
    await sender.paste();
    await sender.enter();
    expect(sim.opened).toBe(1);
    expect(sim.keys).toEqual([macKeyScript("V"), macKeyScript("ENTER")]);
    expect(sim.keyFocus).toEqual(["Grok Build Settings — desk", "Grok Build Settings — desk"]);
  });

  test("opening the workspace file moves focus before any key", async () => {
    const sim = focusSim({
      windows: ["Grok Build Settings — desk", "Browser Tab — Aris"],
      front: "Cursor",
      focused: "Browser Tab — Aris",
      raiseMoves: false,
      openMoves: "Grok Build Settings — desk",
    });
    const sender = sim.sender("desk");
    await sender.clearDraft();
    await sender.paste();
    await sender.enter();
    expect(sim.opened).toBe(1);
    expect(sim.calls.some((s) => s.includes("AXRaise") || s.includes("unix id of p"))).toBe(false);
    expect(sim.keys).toEqual([
      macKeyScript("SELECT_ALL"),
      macKeyScript("DELETE"),
      macKeyScript("V"),
      macKeyScript("ENTER"),
    ]);
    expect(sim.keyFocus).toEqual([
      "Grok Build Settings — desk",
      "Grok Build Settings — desk",
      "Grok Build Settings — desk",
      "Grok Build Settings — desk",
    ]);
  });

  test("no key is sent when neither open -b nor AXRaise moves focus to the target", async () => {
    const sim = focusSim({
      windows: ["Grok Build Settings — desk", "Browser Tab — Aris"],
      front: "Cursor",
      focused: "Browser Tab — Aris",
      raiseMoves: false,
      openMoves: null,
    });
    await expect(sim.sender("desk").paste()).rejects.toThrow("FOCUS_LOST");
    expect(sim.keys).toEqual([]);
    expect(sim.calls.some((s) => s.includes("unix id of p"))).toBe(true);
    expect(sim.calls.some((s) => s.includes("AXRaise"))).toBe(true);
    expect(sim.calls.some((s) => s.includes("activate"))).toBe(false);
  });

  test("does not search window titles when the workspace file cannot be opened", async () => {
    const sim = focusSim({
      windows: ["index.ts - chatkit-middleware - Cursor", "README.md - finclip - Cursor"],
      front: "Cursor",
      focused: "index.ts - chatkit-middleware - Cursor",
      raiseMoves: true,
    });
    await expect(sim.sender("finclip", { open: false }).focusWindow()).rejects.toThrow("FOCUS_LOST");
    expect(sim.calls.some((s) => s.includes("AXRaise") || s.includes("unix id of p"))).toBe(false);
    expect(sim.keys).toEqual([]);
  });

  test("07:48 style: does not send keys when only the other Cursor window exists", async () => {
    const sim = focusSim({
      windows: ["index.ts - chatkit-middleware - Cursor"],
      front: "Cursor",
      focused: "index.ts - chatkit-middleware - Cursor",
      raiseMoves: true,
    });
    await expect(sim.sender("finclip", { open: false }).paste()).rejects.toThrow("FOCUS_LOST");
    expect(sim.keys).toEqual([]);
    expect(sim.calls.some((s) => s.includes("activate"))).toBe(false);
  });

  test("a contains hit on finclip-genui is not a finclip window", () => {
    expect(pickCursorWindowName([
      "src - finclip-genui - Cursor",
      "index.ts - chatkit-middleware - Cursor",
    ], "finclip")).toBeNull();
    expect(pickCursorWindowName([
      "src - finclip-genui - Cursor",
      "README.md - finclip - Cursor",
    ], "finclip")).toBe("README.md - finclip - Cursor");
  });

  test("parseCursorWindowNames keeps full titles, including CR-only breaks", () => {
    expect(parseCursorWindowNames("index.ts - chatkit-middleware - Cursor\nREADME.md - finclip - Cursor\n")).toEqual([
      "index.ts - chatkit-middleware - Cursor",
      "README.md - finclip - Cursor",
    ]);
    expect(parseCursorWindowNames("index.ts - chatkit-middleware - Cursor\rREADME.md - finclip - Cursor\r")).toEqual([
      "index.ts - chatkit-middleware - Cursor",
      "README.md - finclip - Cursor",
    ]);
  });

  test("a windowless same-named process does not hide the window that has a title", () => {
    const hits = parseCursorWindowList([
      "7\t",
      "8\tGrok Build Settings — chatkit-middleware (Workspace)",
      "8\tGrok Build Settings — finclip (Workspace)",
    ].join("\n"));
    expect(cursorWindowInventory(hits)).toBe(
      "7:0, 8:Grok Build Settings — chatkit-middleware (Workspace) | Grok Build Settings — finclip (Workspace)",
    );
    expect(pickCursorWindow(hits, "chatkit-middleware")?.pid).toBe("8");
    expect(pickCursorWindow(hits, "coo-wanwu")).toBeNull();
  });

  test("safeWindowTitle drops characters that would break AppleScript", () => {
    expect(safeWindowTitle('chatkit"middleware')).toBe("chatkitmiddleware");
    expect(appleScriptString('foo"bar')).toBe('foo\\"bar');
    expect(macRaiseWindowByPidScript('foo"bar', "5")).toContain('foo\\"bar');
    expect(macRaiseWindowByPidScript('foo"bar', "5")).not.toContain('name of w is "foo"bar"');
    expect(macRaiseWindowByPidScript("desk", "nope")).toBe("");
  });

  test("resolves the System Events process by Cursor bundle id", () => {
    const script = macResolveCursorProcessNameScript();
    expect(script).toContain(CURSOR_BUNDLE_ID);
    expect(script).toContain("bundle identifier");
    expect(parseCursorProcessName("Grok Build\n")).toBe("Grok Build");
    const list = macListCursorWindowsScript();
    expect(list).toContain(CURSOR_BUNDLE_ID);
    expect(list).toContain("unix id of p");
    expect(list).not.toContain('tell process "Cursor"');
    expect(macRaiseWindowByPidScript("README.md - finclip - Cursor", "42")).toContain("unix id is 42");
    expect(macRaiseWindowByPidScript("README.md - finclip - Cursor", "42")).not.toContain('tell process "Cursor"');
    expect(macOpenCursorWorkspaceArgs("/tmp/finclip.code-workspace")).toEqual([
      "-b",
      CURSOR_BUNDLE_ID,
      "/tmp/finclip.code-workspace",
    ]);
  });

  test("08:22 style: opening the workspace file focuses finclip before any key", async () => {
    const sim = focusSim({
      process: "Grok Build",
      windows: ["index.ts - chatkit-middleware - Cursor", "README.md - finclip.code-workspace - Cursor"],
      front: "Grok Build",
      focused: "index.ts - chatkit-middleware - Cursor",
      raiseMoves: false,
      openMoves: "README.md - finclip.code-workspace - Cursor",
    });
    await sim.sender("finclip").paste();
    expect(sim.opened).toBe(1);
    expect(sim.calls.some((s) => s.includes("AXRaise") || s.includes("unix id of p"))).toBe(false);
    expect(sim.keys).toEqual([macKeyScript("V")]);
    expect(sim.keyFocus).toEqual(["README.md - finclip.code-workspace - Cursor"]);
  });

  test("no key is sent when System Events cannot resolve the process, because focus cannot be checked", async () => {
    let opened = 0;
    const calls: string[] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "finclip",
      raise: async () => false,
      openWorkspace: async () => { opened++; return true; },
      exec: (args) => {
        const script = args[1] ?? "";
        calls.push(script);
        if (isResolveScript(script)) throw new Error("osascript: -609");
        return "";
      },
    });
    await expect(sender.paste()).rejects.toThrow("FOCUS_LOST");
    expect(calls.some((s) => s === macKeyScript("V"))).toBe(false);
  });

  test("a focused Cursor window is accepted by bundle id when the first process name differs", async () => {
    const chatkit = "Grok Build Settings — chatkit-middleware (Workspace)";
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "chatkit-middleware",
      raise: async () => false,
      exec: (args) => {
        const script = args[1] ?? "";
        if (script.includes("CURSOR_PROCESS_NOT_FOUND")) throw new Error("must not resolve item 1");
        if (script.includes("AXFocusedWindow")) {
          return `Cursor\n${chatkit}\n${CURSOR_BUNDLE_ID}`;
        }
        if (script === macKeyScript("V")) return "";
        throw new Error(`unexpected ${script}`);
      },
    });
    await sender.paste();
  });

  test("20:45 style: opening the workspace file focuses the window without listing titles", async () => {
    const state = { focused: "" };
    const chatkit = "Grok Build Settings — chatkit-middleware (Workspace)";
    let opened = 0;
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "chatkit-middleware",
      raise: async () => false,
      openWorkspace: async () => {
        opened += 1;
        state.focused = chatkit;
        return true;
      },
      exec: (args) => {
        const script = args[1] ?? "";
        if (script.includes("AXFocusedWindow")) return `Cursor\n${state.focused}\n${CURSOR_BUNDLE_ID}`;
        if (isListScript(script) || script.includes("AXRaise")) throw new Error("title search");
        if (script === macKeyScript("V")) return "";
        throw new Error(`unexpected ${script}`);
      },
    });
    await sender.paste();
    expect(opened).toBe(1);
  });

  test("focus that stays on another workspace receives no keys", async () => {
    const lines: string[] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "chatkit-middleware",
      raise: async () => false,
      log: (line) => lines.push(line),
      openWorkspace: async () => true,
      exec: (args) => {
        const script = args[1] ?? "";
        if (script.includes("AXFocusedWindow")) {
          return `Cursor\nGrok Build Settings — finclip (Workspace)\n${CURSOR_BUNDLE_ID}`;
        }
        if (isListScript(script)) {
          return "8\tGrok Build Settings — finclip (Workspace)\n";
        }
        if (script.includes("AXRaise")) throw new Error("must not raise a non-unique/wrong window");
        if (script.includes("activate")) throw new Error("must not activate the whole app");
        throw new Error(`unexpected ${script}`);
      },
    });
    await expect(sender.paste()).rejects.toThrow("FOCUS_LOST");
    expect(lines.some((l) => l.includes("Grok Build Settings — finclip (Workspace)"))).toBe(true);
  });

  test("open -b leaving only the product title is recovered by AXRaise of the unique workspace window", async () => {
    const chatkit = "Grok Build Settings — chatkit-middleware (Workspace)";
    const finclip = "README.md — finclip (Workspace)";
    const sim = focusSim({
      windows: ["Grok Build", chatkit, finclip],
      front: "Cursor",
      focused: "Grok Build",
      raiseMoves: true,
      openMoves: "Grok Build",
    });
    await sim.sender("chatkit-middleware").paste();
    expect(sim.opened).toBe(1);
    expect(sim.calls.some((s) => s.includes("unix id of p"))).toBe(true);
    expect(sim.calls.some((s) => s.includes("AXRaise") && s.includes(chatkit))).toBe(true);
    expect(sim.calls.some((s) => s.includes("activate"))).toBe(false);
    expect(sim.keys).toEqual([macKeyScript("V")]);
    expect(sim.keyFocus).toEqual([chatkit]);
  });

  test("logs the full Cursor window list before the AXRaise fallback and when it still misses", async () => {
    const chatkit = "index.ts — chatkit-middleware (Workspace) — Grok Build";
    const lines: string[] = [];
    const state = { focused: "Grok Build" };
    let listed = 0;
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "chatkit-middleware",
      raise: async () => false,
      log: (line) => lines.push(line),
      openWorkspace: async () => {
        state.focused = "Grok Build";
        return true;
      },
      exec: (args) => {
        const script = args[1] ?? "";
        if (script.includes("AXFocusedWindow")) return `Cursor\n${state.focused}\n${CURSOR_BUNDLE_ID}`;
        if (isListScript(script)) {
          listed += 1;
          return [
            "7\t",
            "8\tGrok Build",
            `8\t${chatkit}`,
            "9\tGrok Build Settings — finclip (Workspace)",
          ].join("\n") + "\n";
        }
        if (script.includes("AXRaise")) {
          // Raise reports ok but focus stays on the product-name window, as in the 21:36 miss.
          return "";
        }
        if (script.includes("activate")) throw new Error("must not activate the whole app");
        throw new Error(`unexpected ${script}`);
      },
    });
    await expect(sender.paste()).rejects.toThrow("FOCUS_LOST");
    expect(listed).toBeGreaterThanOrEqual(1);
    const inventoryLines = lines.filter((l) => l.includes("Grok Build") && l.includes(chatkit) && l.includes("finclip"));
    expect(inventoryLines.length).toBeGreaterThanOrEqual(1);
    expect(lines.some((l) => l.includes("8:") && l.includes(chatkit))).toBe(true);
  });

  test("two matching workspace windows are not raised or sent keys", async () => {
    const lines: string[] = [];
    const a = "Grok Build Settings — chatkit-middleware (Workspace)";
    const b = "index.ts — chatkit-middleware (Workspace) — Grok Build";
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "chatkit-middleware",
      raise: async () => false,
      log: (line) => lines.push(line),
      openWorkspace: async () => true,
      exec: (args) => {
        const script = args[1] ?? "";
        if (script.includes("AXFocusedWindow")) return `Cursor\nGrok Build\n${CURSOR_BUNDLE_ID}`;
        if (isListScript(script)) return `8\t${a}\n9\t${b}\n`;
        if (script.includes("AXRaise")) throw new Error("must not raise when two windows match");
        if (script.includes("activate")) throw new Error("must not activate the whole app");
        throw new Error(`unexpected ${script}`);
      },
    });
    await expect(sender.paste()).rejects.toThrow("FOCUS_LOST");
    expect(lines.some((l) => l.includes(a) && l.includes(b))).toBe(true);
  });
});

describe("macTargetWindowHasFocus", () => {
  const chatkit = "index.ts — chatkit-middleware (Workspace) — Grok Build";
  const finclip = "README.md — finclip — Grok Build";

  test("matches the focused Cursor window by title and bundle id", () => {
    const raw = `Grok Build\n${chatkit}\n${CURSOR_BUNDLE_ID}`;
    expect(macWindowFocusMatchesFolder(raw, "chatkit-middleware")).toBe(true);
    expect(macTargetWindowHasFocus("chatkit-middleware", () => raw)).toBe(true);
  });

  test("returns false when the focused window belongs to another workspace", () => {
    const raw = `Grok Build\n${finclip}\n${CURSOR_BUNDLE_ID}`;
    expect(macWindowFocusMatchesFolder(raw, "chatkit-middleware")).toBe(false);
    expect(macTargetWindowHasFocus("chatkit-middleware", () => raw)).toBe(false);
  });

  test("returns false when the frontmost app is not Cursor, as under lock", () => {
    const raw = `loginwindow\n\n`;
    expect(macWindowFocusMatchesFolder(raw, "chatkit-middleware")).toBe(false);
    expect(macTargetWindowHasFocus("chatkit-middleware", () => raw)).toBe(false);
  });

  test("returns false when osascript cannot read the focused window", () => {
    expect(macTargetWindowHasFocus("chatkit-middleware", () => { throw new Error("osascript: -1719"); })).toBe(false);
  });

  test("matches by process name when the probe has no bundle id", () => {
    const raw = `Grok Build\n${chatkit}\n`;
    expect(macWindowFocusMatchesFolder(raw, "chatkit-middleware", { processName: "Grok Build" })).toBe(true);
    expect(macWindowFocusMatchesFolder(raw, "chatkit-middleware")).toBe(false);
    expect(macTargetWindowHasFocus("chatkit-middleware", (args) => {
      const script = args[1] ?? "";
      if (script.includes("AXFocusedWindow")) return raw;
      if (script.includes("bundle identifier") || script.includes("hits to every process")) return "Grok Build\n";
      throw new Error(`unexpected ${script}`);
    })).toBe(true);
  });
});
