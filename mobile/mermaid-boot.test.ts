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
    expect(boot).toContain("box.height * (w / box.width)");
    expect(boot).toContain("window.armadaPinMermaid");
    expect(boot).toContain("pinAll()");
    expect(boot.indexOf("pinAll()")).toBeLessThan(boot.lastIndexOf("notify()"));
  });

  test("iOS and Android mermaid svg is not capped to the first island frame", () => {
    const swift = readFileSync(join(root, "ios/ArmadaRemote/MarkdownView.swift"), "utf8");
    const kt = readFileSync(join(root, "android/core/src/main/kotlin/app/armada/remote/MarkdownHtml.kt"), "utf8");
    const blocks = readFileSync(join(root, "ios/ArmadaRemote/MarkdownBlocks.swift"), "utf8");
    const screens = readFileSync(join(root, "ios/ArmadaRemote/Screens.swift"), "utf8");
    expect(swift).toContain(".mermaid svg { display: block; max-width: 100%; width: auto; height: auto; max-height: none; overflow: visible; }");
    expect(kt).toContain(".mermaid svg { display: block; max-width: 100%; width: auto; height: auto; max-height: none; }");
    expect(swift).toContain(".md-viewport { height: auto; max-height: none; overflow-x: auto; overflow-y: visible;");
    expect(kt).toContain(".md-viewport { height: auto; max-height: none; overflow-x: auto; overflow-y: visible;");
    expect(swift).not.toContain(".md-viewport { height: auto; max-height: var(--armada-vh, none);");
    expect(kt).not.toContain(".md-viewport { height: auto; max-height: var(--armada-vh, none);");
    expect(swift).toContain("window.armadaPinMermaid");
    expect(swift).toContain("heightChanged");
    expect(screens).toContain("Detail markdown and Mermaid islands must keep a real width");
    expect(screens).toContain("VStack(alignment: .leading, spacing: 0)");
    expect(blocks).toContain("点击放大查看");
    expect(blocks).toContain("MermaidZoomSheet");
    expect(blocks).toContain("tableReadableMinWidth");
    expect(blocks).toContain("byWordWrapping");
    expect(blocks).not.toContain("minimumLineHeight");
  });
});
