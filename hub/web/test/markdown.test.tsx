import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import ChatThread, { AssistantMarkdown, markdownComponentsFor, askContinueAnswers, askContinueLabel, askSkipLabel, continueAllowed, isPlanAsk, planOverviewOf, ASK_LOCK_MS } from "../src/components/ChatThread";
import { ASK_SUBMIT_TIMEOUT_MS } from "../../src/pendingAsk";
import { MERMAID_PREVIEW_MAX_PX, MERMAID_RENDER_HOST_STYLE, MermaidView, isolateSvgIds, mermaidZoomStyle, nextMermaidZoom, quoteReservedSequenceActors, svgWithIntrinsicSize } from "../src/components/MermaidChart";
import type { ChatBlock } from "../src/chatView";

describe("AssistantMarkdown", () => {
  test("renders bold, lists, and gfm tables", () => {
    const html = renderToStaticMarkup(
      <AssistantMarkdown text={"是的，**findesk 已经拉过**\n\n- 领先 5\n\n| 仓 | 结果 |\n| --- | --- |\n| findesk | 已 rebase |\n"} />,
    );
    expect(html).toContain("<strong");
    expect(html).toContain("<li");
    expect(html).toContain("<table");
    expect(html).toContain("findesk");
  });

  test("single Enter becomes a hard break", () => {
    const html = renderToStaticMarkup(<AssistantMarkdown text={"第一行\n第二行"} />);
    expect(html).toContain("<br");
  });

  test("mermaid fence is a diagram slot, not the flowchart source", () => {
    const html = renderToStaticMarkup(
      <AssistantMarkdown text={"说明\n\n```mermaid\nflowchart TD\n  A[开始] --> B[结束]\n```\n"} />,
    );
    expect(html).toContain("mermaid-block");
    expect(html).toContain("流程图");
    expect(html).not.toContain("flowchart TD");
    expect(html).not.toContain("<pre");
  });

  test("the same detail view reuses the mermaid host instead of remounting it", () => {
    const slot = {};
    const openFile = { current: undefined as ((path: string) => void) | undefined };
    const first = markdownComponentsFor(slot, openFile);
    const second = markdownComponentsFor(slot, openFile);
    expect(second.pre).toBe(first.pre);
    expect(markdownComponentsFor({}, openFile).pre).not.toBe(first.pre);
  });

  test("mermaid redraws off-screen and keeps the previous svg until the next one is ready", () => {
    const src = readFileSync(join(import.meta.dir, "../src/components/MermaidChart.tsx"), "utf8");
    const effect = src.slice(src.indexOf("useEffect(() => {"), src.indexOf("if (failed)"));
    expect(effect).not.toContain("setSvg(null)");
    expect(MERMAID_RENDER_HOST_STYLE).toContain("position:fixed");
    expect(MERMAID_RENDER_HOST_STYLE).toContain("left:-10000px");
    expect(src).toContain("mermaid.render(id, quoteReservedSequenceActors(source), host)");
  });

  test("a mermaid 12 svg with width 100% gets a real viewBox size", () => {
    const raw = '<svg id="a" width="100%" viewBox="4 4 744 94.2" style="max-width: 744px;"></svg>';
    const sized = svgWithIntrinsicSize(raw);
    expect(sized).toContain('width="744"');
    expect(sized).toContain('height="94.2"');
    expect(sized).not.toContain('width="100%"');
    expect(sized).toContain('viewBox="4 4 744 94.2"');
    expect(svgWithIntrinsicSize("<svg></svg>")).toBe("<svg></svg>");
  });

  test("a ready diagram is a capped preview with an expand button", () => {
    const html = renderToStaticMarkup(<MermaidView svg={'<svg id="a" viewBox="0 0 40 20"></svg>'} />);
    expect(html).toContain("mermaid-preview");
    expect(html).toContain('aria-label="展开流程图"');
    expect(html).not.toContain('aria-label="放大"');
    expect(MERMAID_PREVIEW_MAX_PX).toBe(220);
    expect(nextMermaidZoom(1, 0.25)).toBe(1.25);
    expect(nextMermaidZoom(3, 0.25)).toBe(3);
    expect(nextMermaidZoom(0.5, -0.25)).toBe(0.5);
  });

  test("the dialog copy does not reuse the preview svg ids", () => {
    const svg = '<svg id="a"><rect fill="url(#a)" href="#a"/></svg>';
    expect(isolateSvgIds(svg, "d1-")).toBe('<svg id="d1-a"><rect fill="url(#d1-a)" href="#d1-a"/></svg>');
    const themed = [
      '<svg id="armadaMermaid0" style="max-width: 744px;">',
      "<style>#armadaMermaid0 .node rect{fill:#ECECFF;stroke:#9370DB}#armadaMermaid0 .edgePath .path{stroke:#333;fill:none}</style>",
      '<marker id="armadaMermaid0_pointEnd"></marker>',
      '<path marker-end="url(#armadaMermaid0_pointEnd)"/>',
      "</svg>",
    ].join("");
    const isolated = isolateSvgIds(themed, "d1-");
    expect(isolated).toContain('id="d1-armadaMermaid0"');
    expect(isolated).toContain("#d1-armadaMermaid0 .node rect{fill:#ECECFF;stroke:#9370DB}");
    expect(isolated).toContain("#d1-armadaMermaid0 .edgePath .path{stroke:#333;fill:none}");
    expect(isolated).toContain('id="d1-armadaMermaid0_pointEnd"');
    expect(isolated).toContain('marker-end="url(#d1-armadaMermaid0_pointEnd)"');
    expect(isolated).not.toContain("#armadaMermaid0 ");
    expect(isolated).not.toContain("#armadaMermaid0{");
    expect(isolated).not.toContain("url(#d1-d1-");
    const html = renderToStaticMarkup(<MermaidView svg={svg} defaultOpen />);
    expect(html).toContain('aria-label="流程图"');
    expect(html).toContain('aria-label="放大"');
    expect(html).toContain('aria-label="缩小"');
    expect(html).toContain('aria-label="重置"');
    expect(html).toContain('fill="url(#a)"');
    expect(html).toMatch(/fill="url\(#d[0-9a-z]+-a\)"/);
    const css = readFileSync(join(import.meta.dir, "../src/index.css"), "utf8");
    expect(css).toContain(`max-height: ${MERMAID_PREVIEW_MAX_PX}px`);
    expect(css).toContain("max-width: none !important");
    expect(mermaidZoomStyle('<svg width="184.5" height="474.5"></svg>', 1)).toEqual({ width: "184.5px", height: "474.5px" });
    expect(mermaidZoomStyle('<svg width="184.5" height="474.5"></svg>', 1.5)).toEqual({ width: "276.75px", height: "711.75px" });
    expect(mermaidZoomStyle('<svg width="100%"></svg>', 2)).toEqual({ width: "200%" });
  });

  test("a participant named Box is quoted so sequenceDiagram does not lex it as a group", () => {
    const src = [
      "sequenceDiagram",
      "participant Lead as 主持成员进程",
      "participant Team as 团会话",
      "participant Box as 邮箱",
      "participant Proc as 新成员进程",
      "Lead->>Team: team_spawn_agent",
      "Team->>Team: 校验主持身份、预设、名字",
      "Team->>Team: 新建 conversation 和 slot",
      "Team->>Box: 写入欢迎消息",
      "Team->>Lead: 先返回，不等",
      "Team->>Proc: 后台写入 Team MCP 配置并启动进程",
      "Proc->>Box: 事件循环读未读，开始这一轮",
    ].join("\n");
    const out = quoteReservedSequenceActors(src);
    expect(out).toContain('participant "Box" as 邮箱');
    expect(out).toContain('Team->>"Box": 写入欢迎消息');
    expect(out).toContain('Proc->>"Box": 事件循环读未读，开始这一轮');
    expect(out).toContain("Lead->>Team: team_spawn_agent");
    expect(out).not.toMatch(/participant Box /);
    expect(out).not.toMatch(/->>Box:/);
  });

  test("box groups, closing end, and message text stay literal", () => {
    const src = [
      "sequenceDiagram",
      "box Aqua 组",
      "participant Lead",
      "end",
      "Lead->>Team: 打开 Box",
      "else 另一支",
    ].join("\n");
    expect(quoteReservedSequenceActors(src)).toBe(src);
    expect(quoteReservedSequenceActors("flowchart TD\n  A[开始] --> B[结束]")).toBe("flowchart TD\n  A[开始] --> B[结束]");
  });

  test("note, activate, create, and an actor named end are quoted around the keyword line", () => {
    const src = [
      "sequenceDiagram",
      "participant end as 结束",
      "participant Box as 邮箱",
      "create participant Box as 邮箱",
      "loop 一轮",
      "Note over Box, end: 打开 Box",
      "activate Box",
      "A->>end: hi",
      "end",
    ].join("\n");
    const out = quoteReservedSequenceActors(src);
    expect(out).toContain('participant "end" as 结束');
    expect(out).toContain('participant "Box" as 邮箱');
    expect(out).toContain('create participant "Box" as 邮箱');
    expect(out).toContain('Note over "Box", "end": 打开 Box');
    expect(out).toContain('activate "Box"');
    expect(out).toContain('A->>"end": hi');
    expect(out).toContain("loop 一轮");
    expect(out.endsWith("\nend")).toBe(true);
  });

  test("non-mermaid fence stays a code block with a copy button", () => {
    const html = renderToStaticMarkup(<AssistantMarkdown text={"```ts\nconst a = 1\n```\n"} />);
    expect(html).toContain("<pre");
    expect(html).toContain("const a = 1");
    expect(html).toContain('aria-label="复制代码"');
    expect(html).not.toContain("mermaid-block");
  });
});

describe("user bubble markdown", () => {
  test("renders headings, lists, and Shift+Enter line breaks", () => {
    const blocks: ChatBlock[] = [{
      kind: "user",
      seq: 1,
      text: "### 标题\n第一行\n第二行\n\n- a\n- b",
    }];
    const html = renderToStaticMarkup(<ChatThread blocks={blocks} />);
    expect(html).toContain("<h3");
    expect(html).toContain("标题");
    expect(html).toContain("<li");
    expect(html).toContain("<br");
    expect(html).not.toContain("### 标题");
    expect(html).toContain('aria-label="复制消息"');
    expect(html).toContain("w-full min-w-0");
    expect(html).toContain("max-w-[78%]");
  });

  test("user bubble renders Cursor mention chips instead of raw @path markdown", () => {
    const html = renderToStaticMarkup(
      <ChatThread blocks={[{
        kind: "user",
        seq: 1,
        text: "@sdk_chatkit/foo_bar.ts 帮我看看",
        mentions: [{ text: "sdk_chatkit/foo_bar.ts", name: "foo_bar.ts", kind: "file" }],
      }]} />,
    );
    expect(html).toContain("data-mention-chip");
    expect(html).toContain("foo_bar.ts");
    expect(html).toContain("帮我看看");
    expect(html).not.toContain("@sdk_chatkit/foo_bar.ts");
    expect(html).not.toContain("<em");
  });

  test("user bubble with imageIds shows a Cursor-sized thumb and hides [图片]", () => {
    const html = renderToStaticMarkup(
      <ChatThread blocks={[{ kind: "user", seq: 1, text: "[图片] 看这张", imageIds: ["abc"] }]} />,
    );
    expect(html).toContain("size-36");
    expect(html).toContain("rounded-xl");
    expect(html).toContain("查看 图片");
    expect(html).toContain("看这张");
    expect(html).not.toContain("[图片]");
  });

  test("ask card prompt renders markdown line breaks", () => {
    const blocks: ChatBlock[] = [{
      kind: "ask",
      seq: 1,
      request_id: "ask-1",
      prompt: "选一个\n第二行",
      options: [{ id: "a", label: "A", text: "甲" }],
      action: "resolved",
    }];
    const html = renderToStaticMarkup(<ChatThread blocks={blocks} />);
    expect(html).toContain("<br");
    expect(html).toContain("选一个");
  });
});

describe("ask / plan action buttons", () => {
  test("plan Build uses the shared 32px control, not a 12px chip or 44px row", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "plan-1",
          prompt: "Created Plan: Markdown date line",
          askKind: "plan",
          options: [{ id: "build", label: "Build", text: "overview" }],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("Build");
    expect(html).toContain("h-8");
    expect(html).toContain("#F1B467");
    expect(html).toContain("border-l-[#F1B467]");
    expect(html).not.toContain("min-h-11");
    expect(html).not.toContain("min-h-9");
    expect(html).not.toContain("min-w-[128px]");
    expect(html).not.toContain("Building...");
    expect(html).toContain("overview");
  });

  test("submitting plan shows Building... spinner until the ask clears", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "plan-1",
          prompt: "Created Plan: Markdown date line",
          askKind: "plan",
          options: [{ id: "build", label: "Build", text: "overview" }],
          action: "submitting",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("Building...");
    expect(html).toContain("animate-spin");
    expect(html).toContain("aria-busy");
  });

  test("step-mode Continue / Skip / options share the 32px control", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "ask-1",
          prompt: "选一个",
          options: [{ id: "a", label: "A", text: "甲" }, { id: "b", label: "B", text: "乙" }],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("Continue");
    expect(html).toContain("Skip");
    expect(html).toContain("h-8");
    expect(html).toContain("min-h-8");
    expect(html).toContain("#599CE7");
    expect(html).not.toContain("min-h-11");
    expect(html).not.toContain("min-h-9");
  });

  test("labels match Cursor Building... / Continuing... while in-flight", () => {
    expect(isPlanAsk({ askKind: "plan" })).toBe(true);
    expect(isPlanAsk({ askKind: undefined })).toBe(false);
    expect(isPlanAsk({})).toBe(false);
    expect(askContinueLabel(true, false)).toBe("Build");
    expect(askContinueLabel(true, true)).toBe("Building...");
    expect(askContinueLabel(false, false)).toBe("Continue");
    expect(askContinueAnswers({ askKind: "plan", options: [{ id: "build" }] }, "")).toEqual([
      { question_id: "q0", option_ids: ["build"] },
    ]);
    expect(askContinueAnswers({ options: [{ id: "a" }] }, "a")).toEqual([
      { question_id: "q0", option_ids: ["a"] },
    ]);
    expect(askContinueAnswers({ options: [{ id: "a" }] }, "")).toEqual([]);
    expect(askContinueLabel(false, true)).toBe("Continuing...");
    expect(askSkipLabel(false)).toBe("Skip");
    expect(askSkipLabel(true)).toBe("Skipping...");
  });

  test("a submitted answer stays locked until the hub gives up on it", () => {
    expect(ASK_LOCK_MS).toBeGreaterThan(ASK_SUBMIT_TIMEOUT_MS);
  });

  test("single option id=build without kind is not plan", () => {
    expect(isPlanAsk({ askKind: undefined })).toBe(false);
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "ask-1",
          prompt: "选一个",
          options: [{ id: "build", label: "B", text: "one" }],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("提问");
    expect(html).toContain("Continue");
    expect(html).not.toContain("Created Plan");
    expect(html).not.toContain("border-l-[#F1B467]");
    expect(html).toContain("#599CE7");
  });

  test("kind=plan with a non-build option id is still plan", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "plan-1",
          prompt: "Created Plan: other id",
          askKind: "plan",
          options: [{ id: "go", label: "Go", text: "overview body" }],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("Created Plan");
    expect(html).toContain("Build");
    expect(html).toContain("border-l-[#F1B467]");
    expect(html).toContain("overview body");
    expect(html).not.toContain("Continue");
  });

  test("two questions hide Continue", () => {
    expect(continueAllowed({ continueAllowed: true })).toBe(true);
    expect(continueAllowed({ continueAllowed: false })).toBe(false);
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "ask-2",
          prompt: "第一问",
          options: [{ id: "a", label: "A", text: "甲" }],
          action: "pending",
          continueAllowed: false,
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("Skip");
    expect(html).not.toContain("Continue");
  });

  test("multi ask shows an Other row on each question", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "ask-m",
          prompt: "第一题",
          options: [{ id: "a", label: "A", text: "甲" }],
          questions: [
            {
              id: "q0",
              prompt: "第一题",
              options: [
                { id: "a", label: "A", text: "甲" },
                { id: "d", label: "D", text: "Skip Esc Continue", freeform: true },
              ],
            },
            {
              id: "q1",
              prompt: "第二题",
              options: [
                { id: "a", label: "A", text: "乙" },
                { id: "d", label: "D", text: "Other...", freeform: true },
              ],
            },
          ],
          action: "pending",
          continueAllowed: true,
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("第一题");
    expect(html).toContain("第二题");
    expect(html).not.toContain("Skip Esc Continue");
    expect(html.match(/Other/g)?.length).toBeGreaterThanOrEqual(2);
  });

  test("repeated letter ids hide the shared picker", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "ask-collide",
          prompt: "上传成功后，用户在哪里问这个知识库？",
          options: [
            { id: "a", label: "A", text: "第一题甲" },
            { id: "b", label: "B", text: "第一题乙" },
            { id: "a", label: "A", text: "第二题甲" },
          ],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("逐题作答");
    expect(html).toContain("Skip");
    expect(html).not.toContain("Continue");
    expect(html).not.toContain("第一题甲");
  });

  test("Ask card shows A/B/C and D Other like Cursor, without duplicating the letter", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "ask-1",
          prompt: "选一个",
          options: [
            { id: "a", label: "A", text: "A：芯片只显示 A/B/C" },
            { id: "b", label: "B", text: "乙" },
            { id: "c", label: "C", text: "丙" },
          ],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain(">A</span>");
    expect(html).toContain("芯片只显示 A/B/C");
    expect(html).not.toContain("A：芯片只显示");
    expect(html).toMatch(/>D<\/span>/);
    expect(html).toContain("Other...");
    expect(html).not.toContain("placeholder=\"Other...\"");
    expect(html).toContain("Continue");
    expect(html).toContain("Skip");
  });

  test("plan card renders captured overview, not just Created Plan filename", () => {
    expect(planOverviewOf({ askKind: "plan", options: [{ id: "build", text: "同一分支继续完成内嵌通道修复" }] })).toBe("同一分支继续完成内嵌通道修复");
    expect(planOverviewOf({ askKind: "plan", options: [{ id: "build", text: "Build" }] })).toBe("");
    expect(planOverviewOf({ options: [{ id: "build", text: "同一分支继续完成内嵌通道修复" }] })).toBe("");
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "plan-1",
          prompt: "Created Plan: Dual Browser Channels",
          askKind: "plan",
          options: [{ id: "build", label: "Build", text: "同一分支继续完成内嵌通道修复，并并列接入腾讯 BrowserSkill。" }],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("Created Plan: Dual Browser Channels");
    expect(html).toContain("同一分支继续完成内嵌通道修复，并并列接入腾讯 BrowserSkill。");
  });

  test("plan card renders the plan file markdown body, not only the one-line overview", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{
          kind: "ask",
          seq: 1,
          request_id: "plan-1",
          prompt: "Created Plan: Markdown date line",
          askKind: "plan",
          options: [{ id: "build", label: "Build", text: "# 在 markdown 追加日期\n\n在任意一份现有 markdown 末尾追加一行。" }],
          action: "pending",
        }]}
        onAnswerAsk={async () => true}
      />,
    );
    expect(html).toContain("在 markdown 追加日期");
    expect(html).toContain("max-h-80");
  });
});

describe("workspace file links", () => {
  test("md links intercept when onOpenFile is set", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[{ kind: "assistant", seq: 1, text: "[spec](docs/foo.md)" }]}
        onOpenFile={() => {}}
      />,
    );
    expect(html).toContain("docs/foo.md");
    expect(html).toContain("spec");
    expect(html).not.toContain("target=\"_blank\"");
  });

  test("http links stay external", () => {
    const html = renderToStaticMarkup(
      <AssistantMarkdown text={"[docs](https://example.com/foo.md)"} onOpenFile={() => {}} />,
    );
    expect(html).toContain("https://example.com/foo.md");
    expect(html).toContain("target=\"_blank\"");
  });
});

describe("Cursor-like tool fold", () => {
  test("collapsed process header shows merged Read count, not 1250 rows", () => {
    const html = renderToStaticMarkup(
      <ChatThread
        blocks={[
          { kind: "user", seq: 1, text: "打包" },
          { kind: "tool", seq: 2, name: "Read", summary: "Read · 552282.txt", count: 1250 },
        ]}
      />,
    );
    expect(html).toContain("思考过程 · Read · 552282.txt × 1250");
    expect(html).not.toContain("思考过程 · 1250 步");
    const reads = html.split("Read · 552282.txt");
    expect(reads.length).toBe(2);
  });
});
