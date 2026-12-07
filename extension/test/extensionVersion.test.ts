import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { EXTENSION_VERSION, extensionVersionFromPackage } from "../src/extensionVersion";

describe("extension version reported to the hub", () => {
  test("matches extension/package.json", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as { version: string };
    expect(pkg.version).toBe("0.4.103");
    expect(EXTENSION_VERSION).toBe(pkg.version);
    expect(extensionVersionFromPackage(pkg)).toBe(pkg.version);
  });

  test("activate sends that value and does not keep a second constant", () => {
    const src = readFileSync(join(import.meta.dir, "../src/extension.ts"), "utf8");
    expect(src).toMatch(/import \{ EXTENSION_VERSION \} from "\.\/extensionVersion"/);
    expect(src).not.toMatch(/EXTENSION_VERSION\s*=\s*["']\d+\.\d+\.\d+["']/);
    expect(src).toContain("extensionVersion: EXTENSION_VERSION");
    expect(src).toContain("runningVsix: EXTENSION_VERSION");
  });
});
