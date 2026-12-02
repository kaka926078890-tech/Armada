import { describe, expect, test } from "bun:test";
import { execFileSync } from "child_process";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  appleScriptString,
  createMacKeySender,
  CURSOR_BUNDLE_ID,
  macFocusedWindowScript,
  macKeyScript,
  macListCursorWindowNamesScript,
  macOpenCursorWorkspaceArgs,
  macRaiseWindowScript,
  macResolveCursorProcessNameScript,
  parseCursorProcessName,
  parseCursorWindowNames,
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
    if (isListScript(script)) return opts.windows.join("\n") + "\n";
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
  return script.includes("bundle identifier");
}

function isListScript(script: string): boolean {
  return script.includes("character id 10");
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
      macListCursorWindowNamesScript("Grok Build"),
      macRaiseWindowScript("README.md - desk - Cursor", "Grok Build"),
      macFocusedWindowScript("Grok Build"),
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

  test("sends at once when the target window already has keyboard focus", async () => {
    const sim = focusSim({ windows: ["Grok Build Settings — desk", "Browser Tab — Aris"], front: "Cursor", focused: "Grok Build Settings — desk" });
    const sender = sim.sender("desk");
    await sender.paste();
    expect(sim.keys).toEqual([macKeyScript("V")]);
    expect(sim.opened).toBe(0);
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

  test("upper window keeps the key: AXRaise returns to the target before open -b or any key", async () => {
    const sim = focusSim({
      windows: ["Grok Build Settings — desk", "Browser Tab — Aris"],
      front: "Cursor",
      focused: "Browser Tab — Aris",
      raiseMoves: true,
      openMoves: null,
    });
    const sender = sim.sender("desk");
    await sender.clearDraft();
    await sender.paste();
    await sender.enter();
    expect(sim.opened).toBe(0);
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
  });

  test("falls back to an exact-title AXRaise when open -b is unavailable", async () => {
    const sim = focusSim({
      windows: ["index.ts - chatkit-middleware - Cursor", "README.md - finclip - Cursor"],
      front: "Cursor",
      focused: "index.ts - chatkit-middleware - Cursor",
      raiseMoves: true,
    });
    await sim.sender("finclip", { open: false }).focusWindow();
    const raiseScript = sim.calls.find((s) => s.includes("AXRaise")) ?? "";
    expect(raiseScript).toBe(macRaiseWindowScript("README.md - finclip - Cursor", "Cursor"));
    expect(raiseScript).not.toContain("name of w contains");
    expect(raiseScript).not.toContain('tell application "Cursor" to activate');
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

  test("parseCursorWindowNames keeps full titles", () => {
    expect(parseCursorWindowNames("index.ts - chatkit-middleware - Cursor\nREADME.md - finclip - Cursor\n")).toEqual([
      "index.ts - chatkit-middleware - Cursor",
      "README.md - finclip - Cursor",
    ]);
  });

  test("safeWindowTitle drops characters that would break AppleScript", () => {
    expect(safeWindowTitle('chatkit"middleware')).toBe("chatkitmiddleware");
    expect(appleScriptString('foo"bar')).toBe('foo\\"bar');
    expect(macRaiseWindowScript('foo"bar')).toContain('foo\\"bar');
    expect(macRaiseWindowScript('foo"bar')).not.toContain('name of w is "foo"bar"');
  });

  test("resolves the System Events process by Cursor bundle id", () => {
    const script = macResolveCursorProcessNameScript();
    expect(script).toContain(CURSOR_BUNDLE_ID);
    expect(script).toContain("bundle identifier");
    expect(parseCursorProcessName("Grok Build\n")).toBe("Grok Build");
    expect(macListCursorWindowNamesScript("Grok Build")).toContain('tell process "Grok Build"');
    expect(macListCursorWindowNamesScript("Grok Build")).not.toContain('tell process "Cursor"');
    expect(macRaiseWindowScript("README.md - finclip - Cursor", "Grok Build")).toContain('tell process "Grok Build"');
    expect(macOpenCursorWorkspaceArgs("/tmp/finclip.code-workspace")).toEqual([
      "-b",
      CURSOR_BUNDLE_ID,
      "/tmp/finclip.code-workspace",
    ]);
  });

  test("08:22 style: raises finclip when the process is localized as Grok Build", async () => {
    const sim = focusSim({
      process: "Grok Build",
      windows: ["index.ts - chatkit-middleware - Cursor", "README.md - finclip.code-workspace - Cursor"],
      front: "Grok Build",
      focused: "index.ts - chatkit-middleware - Cursor",
      raiseMoves: true,
    });
    await sim.sender("finclip", { open: false }).paste();
    expect(sim.calls).toContain(macListCursorWindowNamesScript("Grok Build"));
    expect(sim.calls).toContain(macRaiseWindowScript("README.md - finclip.code-workspace - Cursor", "Grok Build"));
    expect(sim.calls.some((s) => s.includes('tell process "Cursor"'))).toBe(false);
    expect(sim.keys).toEqual([macKeyScript("V")]);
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
});
