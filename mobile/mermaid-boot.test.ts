import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

const root = join(dirname(fileURLToPath(import.meta.url)));

describe("mobile mermaid boot", () => {
  test("pins mermaid 12 svg to the viewBox size before measuring", () => {
    const boot = readFileSync(join(root, "vendor/mermaid-boot.js"), "utf8");
    expect(boot).toContain("viewBox.baseVal");
    expect(boot).toContain('svg.setAttribute("width"');
    expect(boot).toContain('svg.setAttribute("height"');
    expect(boot).toContain("pinAll()");
    expect(boot.indexOf("pinAll()")).toBeLessThan(boot.lastIndexOf("notify()"));
  });

  test("iOS and Android mermaid svg is not capped to the first island frame", () => {
    const swift = readFileSync(join(root, "ios/ArmadaRemote/MarkdownView.swift"), "utf8");
    const kt = readFileSync(join(root, "android/core/src/main/kotlin/app/armada/remote/MarkdownHtml.kt"), "utf8");
    const blocks = readFileSync(join(root, "ios/ArmadaRemote/MarkdownBlocks.swift"), "utf8");
    expect(swift).toContain(".mermaid svg { display: block; max-width: 100%; width: auto; height: auto; max-height: none; }");
    expect(kt).toContain(".mermaid svg { display: block; max-width: 100%; width: auto; height: auto; max-height: none; }");
    expect(swift).not.toContain(".mermaid svg { max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); height: auto; }");
    expect(kt).not.toContain(".mermaid svg { max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); height: auto; }");
    expect(blocks).toContain("点击放大查看");
    expect(blocks).toContain("MermaidZoomSheet");
    expect(blocks).toContain("tableReadableMinWidth");
    expect(blocks).toContain("byWordWrapping");
    expect(blocks).not.toContain("minimumLineHeight");
  });
});
