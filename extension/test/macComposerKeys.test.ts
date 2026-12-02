import { describe, expect, test } from "bun:test";
import { execFileSync } from "child_process";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  appleScriptString,
  createMacKeySender,
  CURSOR_BUNDLE_ID,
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

  test("raises a specific window even when another Cursor window is already frontmost", async () => {
    const raised: string[] = [];
    const calls: string[][] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "chatkit-middleware",
      raise: async () => { raised.push("electron"); return true; },
      exec: (args) => {
        calls.push(args);
        return "Cursor";
      },
    });
    await sender.paste();
    expect(raised).toEqual(["electron"]);
    expect(calls.map((c) => c[1])).toEqual([macKeyScript("V")]);
  });

  test("falls back to an exact title match when electron raise fails", async () => {
    const calls: string[][] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "finclip",
      raise: async () => false,
      exec: (args) => {
        calls.push(args);
        const script = args[1] ?? "";
        if (isResolveScript(script)) return "Cursor";
        if (isListScript(script) || script.includes("every window")) {
          return "index.ts - chatkit-middleware - Cursor\nREADME.md - finclip - Cursor\n";
        }
        return "";
      },
    });
    await sender.focusWindow();
    expect(calls[0]?.[1]).toBe(macResolveCursorProcessNameScript());
    expect(calls[1]?.[1]).toBe(macListCursorWindowNamesScript("Cursor"));
    expect(calls[2]?.[1]).toBe(macRaiseWindowScript("README.md - finclip - Cursor", "Cursor"));
    expect(calls[2]?.[1]).toContain("AXRaise");
    expect(calls[2]?.[1]).toContain('name of w is "README.md - finclip - Cursor"');
    expect(calls[2]?.[1]).not.toContain('name of w contains');
    expect(calls[2]?.[1]).not.toContain('tell application "Cursor" to activate');
  });

  test("07:48 style: does not send keys when only the other Cursor window can be raised", async () => {
    const calls: string[][] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "finclip",
      raise: async () => false,
      exec: (args) => {
        calls.push(args);
        const script = args[1] ?? "";
        if (isResolveScript(script)) return "Cursor";
        if (isListScript(script) || script.includes("every window")) {
          return "index.ts - chatkit-middleware - Cursor\n";
        }
        return "";
      },
    });
    await expect(sender.paste()).rejects.toThrow("FOCUS_LOST");
    expect(calls.map((c) => c[1])).toEqual([
      macResolveCursorProcessNameScript(),
      macListCursorWindowNamesScript("Cursor"),
    ]);
    expect(calls.some((c) => c[1] === macKeyScript("V"))).toBe(false);
    expect(calls.some((c) => (c[1] ?? "").includes("activate"))).toBe(false);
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
    const calls: string[][] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "finclip",
      raise: async () => false,
      exec: (args) => {
        calls.push(args);
        const script = args[1] ?? "";
        if (isResolveScript(script)) return "Grok Build";
        if (script.includes('tell process "Cursor"') && !script.includes("bundle identifier")) {
          throw new Error("System Events: Can’t get process \"Cursor\"");
        }
        if (isListScript(script)) {
          expect(script).toContain('tell process "Grok Build"');
          return "index.ts - chatkit-middleware - Cursor\nREADME.md - finclip.code-workspace - Cursor\n";
        }
        return "";
      },
    });
    await sender.focusWindow();
    expect(calls[0]?.[1]).toBe(macResolveCursorProcessNameScript());
    expect(calls[1]?.[1]).toBe(macListCursorWindowNamesScript("Grok Build"));
    expect(calls[2]?.[1]).toBe(macRaiseWindowScript("README.md - finclip.code-workspace - Cursor", "Grok Build"));
    expect(calls.some((c) => (c[1] ?? "").includes('tell process "Cursor"') && !(c[1] ?? "").includes("bundle identifier"))).toBe(false);
  });

  test("opens the workspace file when System Events cannot resolve the process", async () => {
    const opened: string[] = [];
    const calls: string[][] = [];
    const sender = createMacKeySender({
      sleep: async () => {},
      windowTitle: "finclip",
      raise: async () => false,
      openWorkspace: async () => {
        opened.push("open");
        return true;
      },
      exec: (args) => {
        calls.push(args);
        const script = args[1] ?? "";
        if (isResolveScript(script)) throw new Error("osascript: -609");
        return "";
      },
    });
    await sender.focusWindow();
    expect(opened).toEqual(["open"]);
    expect(calls.some((c) => c[1] === macKeyScript("V"))).toBe(false);
  });
});
