package app.armada.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class MarkdownBlocksTest {
    @Test
    fun nativeBlocksAppearInParentFlow() {
        val src = """
            # Title

            hello **bold** and *i* and `code`

            - one
            - two

            > quote

            ---

            1. first
            2. second

            [docs](https://example.com)
        """.trimIndent()
        val blocks = MarkdownBlocks.parse(src)
        assertTrue(blocks.any { it is MdBlock.Heading && it.level == 1 }, blocks.toString())
        assertTrue(blocks.any { it is MdBlock.Paragraph }, blocks.toString())
        assertTrue(blocks.any { it is MdBlock.ListBlock && !it.ordered }, blocks.toString())
        assertTrue(blocks.any { it is MdBlock.Quote }, blocks.toString())
        assertTrue(blocks.any { it is MdBlock.Rule }, blocks.toString())
        assertTrue(blocks.any { it is MdBlock.ListBlock && it.ordered }, blocks.toString())
        val para = blocks.filterIsInstance<MdBlock.Paragraph>().first()
        assertTrue(para.spans.any { it is MdInline.Bold && it.text == "bold" }, para.spans.toString())
        assertTrue(para.spans.any { it is MdInline.Italic && it.text == "i" }, para.spans.toString())
        assertTrue(para.spans.any { it is MdInline.Code && it.text == "code" }, para.spans.toString())
        val linkPara = blocks.filterIsInstance<MdBlock.Paragraph>().last()
        val link = linkPara.spans.filterIsInstance<MdInline.Link>().single()
        assertEquals("docs", link.label)
        assertEquals("https://example.com", link.href)
        val items = MarkdownBlocks.flowItems(blocks, threshold = 20)
        assertEquals(1, items.size, "short plain text stays one native group in the parent flow")
        assertEquals(MarkdownItemKind.Group, items.single().kind)
        assertFalse(items.any { it.kind == MarkdownItemKind.Island })
        assertTrue(items.single().blocks.all { !MarkdownBlocks.isWebViewIsland(it) })
        assertFalse(MarkdownBlocks.needsLift(blocks.take(3)))
    }

    @Test
    fun mermaidIsLiftedAsCappedIslandAndCodeTableStayNative() {
        val src = """
            intro

            ```mermaid
            flowchart TD
              A --> B
            ```

            ```
            const a = 1
            ```

            | 项 | 内容 |
            | --- | --- |
            | 根因 | 路由 |
        """.trimIndent()
        val blocks = MarkdownBlocks.parse(src)
        assertIs<MdBlock.Paragraph>(blocks[0])
        assertIs<MdBlock.Mermaid>(blocks[1])
        assertIs<MdBlock.CodeFence>(blocks[2])
        assertIs<MdBlock.Table>(blocks[3])
        assertTrue(MarkdownBlocks.isWebViewIsland(blocks[1]))
        assertFalse(MarkdownBlocks.isWebViewIsland(blocks[2]))
        assertFalse(MarkdownBlocks.isWebViewIsland(blocks[3]))
        blocks.forEach { block ->
            assertFalse(MarkdownBlocks.hasVerticalInnerScroller(block), block.toString())
        }
        val items = MarkdownBlocks.flowItems(blocks)
        assertTrue(items.size > 1, "mermaid forces a lift into multiple parent-list items")
        assertEquals(MarkdownItemKind.Island, items[1].kind)
        assertTrue(items[1].blocks.single() is MdBlock.Mermaid)
        assertTrue(items.filter { it.blocks.any { b -> b is MdBlock.CodeFence || b is MdBlock.Table } }
            .all { it.kind == MarkdownItemKind.Group })
    }

    @Test
    fun manyBlocksLiftIntoParentList() {
        val src = (1..8).joinToString("\n\n") { "para $it" }
        val blocks = MarkdownBlocks.parse(src)
        assertEquals(8, blocks.size)
        assertTrue(MarkdownBlocks.needsLift(blocks))
        val items = MarkdownBlocks.flowItems(blocks)
        assertEquals(8, items.size)
        assertTrue(items.all { it.kind == MarkdownItemKind.Group && it.blocks.size == 1 })
    }

    @Test
    fun collapsedPreviewUsesCharacterCapWithoutInnerScroll() {
        assertEquals(240, MarkdownBlocks.COLLAPSED_PREVIEW_MAX_CHARS)
        assertFalse(MarkdownBlocks.collapsedUsesInnerScroll())
    }

    @Test
    fun mermaidIslandCapNeverLayoutsFullHeightWebView() {
        assertEquals(400f, MarkdownBlocks.mermaidIslandHeight(400f, 1_200f))
        assertEquals(1_200f, MarkdownBlocks.mermaidIslandHeight(8_000f, 1_200f))
        assertEquals(1f, MarkdownBlocks.mermaidIslandHeight(0f, 1_200f))
        val laidOut = MarkdownBlocks.webViewLayoutHeight(50_000f, 955f)
        assertEquals(955f, laidOut)
        assertTrue(laidOut < 50_000f)
        assertTrue(laidOut.isFinite())
        assertTrue(laidOut > 0f)
    }

    @Test
    fun workspacePathRewritingStaysOnLinks() {
        val blocks = MarkdownBlocks.parse("[spec](docs/foo.md)")
        val link = (blocks.single() as MdBlock.Paragraph).spans.filterIsInstance<MdInline.Link>().single()
        assertTrue(link.href.contains("armada-file://preview?p="), link.href)
        val html = MarkdownHtml.from("[spec](docs/foo.md)")
        assertTrue(html.contains("armada-file://preview?p="), html)
    }

    @Test
    fun mermaidDocumentKeepsBridgeContractAndNoPercentHeight() {
        val html = MarkdownHtml.mermaidDocument("flowchart TD\n  A[\"<b>\"] --> B")
        assertTrue(html.contains("class=\"mermaid\""), html)
        assertTrue(html.contains("&lt;b&gt;"), html)
        assertTrue(html.contains("mermaid-boot.js"), html)
        assertFalse(Regex("html,\\s*body\\s*\\{[^}]*height:\\s*100%").containsMatchIn(html), html)
        assertTrue(html.contains("height: auto"), html)
        assertFalse(html.contains("70vh"), html)
        val sized = MarkdownHtml.mermaidDocument("flowchart TD\nA-->B", viewportPx = 400)
        assertTrue(sized.contains("--armada-vh: 400px"), sized)
    }

    @Test
    fun mdScaleMatchesWebCss() {
        assertEquals(1f, MarkdownBlocks.mdScale("normal"))
        assertEquals(1.25f, MarkdownBlocks.mdScale("large"))
        assertEquals(1.5f, MarkdownBlocks.mdScale("xlarge"))
    }

    @Test
    fun documentSpacingStaysEightWhenBlocksAreSplit() {
        val a = MdBlock.Paragraph(listOf(MdInline.Text("one")))
        val b = MdBlock.Paragraph(listOf(MdInline.Text("two")))
        val heading = MdBlock.Heading(1, listOf(MdInline.Text("Title")))
        val rule = MdBlock.Rule
        assertEquals(0f, MarkdownBlocks.documentGap(null, a))
        assertEquals(MarkdownBlocks.BLOCK_GAP, MarkdownBlocks.documentGap(a, b))
        assertEquals(8f, MarkdownBlocks.documentGap(a, b))
        // CSS margin collapse: p bottom 8 and h top 12 -> 12; h bottom 4 and p top 0 -> 4.
        assertEquals(12f, MarkdownBlocks.documentGap(a, heading))
        assertEquals(4f, MarkdownBlocks.documentGap(heading, b))
        assertEquals(12f, MarkdownBlocks.documentGap(a, rule))
        assertEquals(12f, MarkdownBlocks.documentGap(rule, b))
        val blocks = listOf(a, b, heading, MdBlock.Paragraph(listOf(MdInline.Text("three"))))
        val items = MarkdownBlocks.flowItems(blocks, threshold = 1)
        assertEquals(4, items.size)
        val splitBlocks = items.map { it.blocks.single() }
        val gaps = MarkdownBlocks.documentGaps(splitBlocks)
        assertEquals(listOf(0f, 8f, 12f, 4f), gaps)
        assertEquals(8f, MarkdownBlocks.documentGap(splitBlocks[0], splitBlocks[1]))
        // Document edges use the block's own CSS margin only — no extra hanging 8.
        assertEquals(0f, MarkdownBlocks.documentGap(null, a))
        assertEquals(12f, MarkdownBlocks.documentGap(null, heading))
        assertEquals(0f, MarkdownBlocks.documentTopMargin(a))
        assertEquals(8f, MarkdownBlocks.documentBottomMargin(a))
        assertEquals(4f, MarkdownBlocks.documentBottomMargin(heading))
        assertEquals(12f, MarkdownBlocks.documentBottomMargin(rule))
        val list = MdBlock.ListBlock(true, listOf(listOf(MdInline.Text("one"))))
        val quote = MdBlock.Quote(listOf(MdInline.Text("q")))
        val fence = MdBlock.CodeFence("txt", "code")
        val table = MdBlock.Table(listOf(listOf(MdInline.Text("h"))), listOf(listOf(listOf(MdInline.Text("c")))))
        val mermaid = MdBlock.Mermaid("graph TD; A-->B;")
        for (block in listOf(a, list, quote, fence, table, mermaid)) {
            assertEquals(0f, MarkdownBlocks.documentTopMargin(block))
            assertEquals(8f, MarkdownBlocks.documentBottomMargin(block))
            assertEquals(8f, MarkdownBlocks.documentGap(a, block))
        }
        assertEquals(12f, MarkdownBlocks.documentGap(heading, rule))
        assertEquals(12f, MarkdownBlocks.documentGap(rule, heading))
        assertTrue(MarkdownBlocks.TABLE_BORDER_COLLAPSE)
    }

    @Test
    fun tableMinWidthBreaksCjkButKeepsAsciiWords() {
        assertEquals("Windows", MarkdownBlocks.tableUnbreakableSample("Windows「点击助理会不停新建对话」"))
        assertEquals("17", MarkdownBlocks.tableUnbreakableSample("17:42"))
        assertEquals("chatGenerationUUID", MarkdownBlocks.tableUnbreakableSample("chatGenerationUUID"))
        assertEquals(12f * 4f + 16f, MarkdownBlocks.tableReadableMinWidth())
    }

    @Test
    fun tableColumnsAlignStretchOrScrollWithoutDoublingBorders() {
        assertTrue(MarkdownBlocks.TABLE_BORDER_COLLAPSE)
        assertEquals(4f, MarkdownBlocks.TABLE_CELL_PAD_V)
        assertEquals(8f, MarkdownBlocks.TABLE_CELL_PAD_H)
        assertEquals(1f, MarkdownBlocks.TABLE_BORDER)
        val narrow = MarkdownBlocks.tableColumnLayout(
            preferredWidths = listOf(40f, 50f),
            minWidths = listOf(20f, 20f),
            available = 200f,
        )
        assertEquals(2, narrow.widths.size)
        assertEquals(200f, narrow.widths.sum(), 0.01f)
        assertFalse(narrow.horizontalScroll)
        assertEquals(narrow.widths[0] - 40f, narrow.widths[1] - 50f, 0.01f)

        val wrap = MarkdownBlocks.tableColumnLayout(
            preferredWidths = listOf(180f, 180f),
            minWidths = listOf(40f, 40f),
            available = 200f,
        )
        assertEquals(200f, wrap.widths.sum(), 0.01f)
        assertFalse(wrap.horizontalScroll)
        assertTrue(wrap.widths.all { it >= 40f })

        val wide = MarkdownBlocks.tableColumnLayout(
            preferredWidths = listOf(150f, 150f, 150f),
            minWidths = listOf(80f, 80f, 80f),
            available = 200f,
        )
        assertTrue(wide.horizontalScroll)
        assertEquals(listOf(150f, 150f, 150f), wide.widths)
        // Content widths are aligned per column; renderers share this list so rows cannot diverge.
        assertEquals(wide.widths[0], 150f)

        val outer = 200f
        val content = MarkdownBlocks.tableContentAvailable(outer, columnCount = 2)
        assertEquals(outer - MarkdownBlocks.TABLE_BORDER * 3f, content, 0.01f)
        val stretched = MarkdownBlocks.tableColumnLayout(
            preferredWidths = listOf(40f, 50f),
            minWidths = listOf(20f, 20f),
            available = content,
        )
        assertFalse(stretched.horizontalScroll)
        assertEquals(outer, MarkdownBlocks.tableGridWidth(stretched.widths), 0.01f)

        val wideOuter = MarkdownBlocks.tableColumnLayout(
            preferredWidths = listOf(150f, 150f, 150f),
            minWidths = listOf(80f, 80f, 80f),
            available = MarkdownBlocks.tableContentAvailable(200f, 3),
        )
        assertTrue(wideOuter.horizontalScroll)
        assertEquals(
            450f + MarkdownBlocks.TABLE_BORDER * 4f,
            MarkdownBlocks.tableGridWidth(wideOuter.widths),
            0.01f,
        )
    }

    @Test
    fun typographyTokensMatchWebCss() {
        assertEquals(13f, MarkdownBlocks.BODY_SIZE)
        assertEquals(1.65f, MarkdownBlocks.LINE_HEIGHT)
        assertEquals(21.45f, MarkdownBlocks.bodyLineHeight(), 0.001f)
        assertEquals(16f, MarkdownBlocks.headingSize(1))
        assertEquals(15f, MarkdownBlocks.headingSize(2))
        assertEquals(14f, MarkdownBlocks.headingSize(3))
        assertEquals(20f, MarkdownBlocks.LIST_GUTTER)
        assertEquals(10f, MarkdownBlocks.FENCE_PAD)
        assertEquals(6f, MarkdownBlocks.FENCE_RADIUS)
    }

    @Test
    fun shouldLiftIntoParentOnlyWhenExpandedAndNeeded() {
        assertFalse(MarkdownBlocks.shouldLiftIntoParent(expanded = false, needsLift = false))
        assertFalse(MarkdownBlocks.shouldLiftIntoParent(expanded = false, needsLift = true))
        assertFalse(MarkdownBlocks.shouldLiftIntoParent(expanded = true, needsLift = false))
        assertTrue(MarkdownBlocks.shouldLiftIntoParent(expanded = true, needsLift = true))
    }

    @Test
    fun collapsedPlainPreviewKeepsShortTextAndStripsMarkers() {
        val preview = MarkdownBlocks.collapsedPlainPreview("hello **world**")
        assertEquals("hello world", preview.text)
        assertFalse(preview.overflows)
        assertFalse(MarkdownBlocks.collapsedUsesInnerScroll())
        assertEquals(240, MarkdownBlocks.COLLAPSED_PREVIEW_MAX_CHARS)
    }

    @Test
    fun collapsedPlainPreviewShowsExpandWhenOverCharCap() {
        val src = "字".repeat(MarkdownBlocks.COLLAPSED_PREVIEW_MAX_CHARS + 1)
        val preview = MarkdownBlocks.collapsedPlainPreview(src)
        assertTrue(preview.overflows)
        assertEquals(MarkdownBlocks.COLLAPSED_PREVIEW_MAX_CHARS, MarkdownBlocks.collapsedPreviewCharCount(preview.text))
        assertEquals("字".repeat(MarkdownBlocks.COLLAPSED_PREVIEW_MAX_CHARS), preview.text)
    }

    @Test
    fun takeCollapsedPreviewCharsDoesNotSplitSurrogatePairs() {
        val emoji = "\uD83D\uDE00"
        assertEquals(2, emoji.length)
        assertEquals(1, MarkdownBlocks.collapsedPreviewCharCount(emoji))
        val src = "a".repeat(239) + emoji + "Z"
        val taken = MarkdownBlocks.takeCollapsedPreviewChars(src, 240)
        assertEquals(239 + emoji.length, taken.length)
        assertTrue(taken.endsWith(emoji))
        assertFalse(taken.contains("Z"))
        val naive = src.take(240)
        assertTrue(Character.isHighSurrogate(naive.last()))
        assertFalse(Character.isHighSurrogate(taken.last()))
        assertTrue(Character.isLowSurrogate(taken.last()))
        assertTrue(Character.isHighSurrogate(taken[taken.length - 2]))
    }

    @Test
    fun collapsedPlainPreviewOmitsMermaidAndDoesNotKeepItsSource() {
        val src = "intro\n\n```mermaid\nflowchart TD\n  A --> B\n```\n\nmore"
        val preview = MarkdownBlocks.collapsedPlainPreview(src)
        assertTrue(preview.overflows, "omitted mermaid must still offer 展开")
        assertEquals("intro\nmore", preview.text)
        assertFalse(preview.text.contains("mermaid"))
        assertFalse(preview.text.contains("flowchart"))
        val only = MarkdownBlocks.collapsedPlainPreview("```mermaid\nflowchart TD\n  A --> B\n```")
        assertTrue(only.overflows)
        assertEquals("", only.text)
        assertFalse(only.text.contains("flowchart"))
    }

    @Test
    fun heavyFenceIsSplitIntoParentListItems() {
        val code = (1..90).joinToString("\n") { "line $it" }
        val blocks = MarkdownBlocks.parse("```\n$code\n```")
        assertEquals(1, blocks.size)
        assertTrue(MarkdownBlocks.isHeavyBlock(blocks.single()))
        assertTrue(MarkdownBlocks.needsLift(blocks))
        val items = MarkdownBlocks.flowItems(blocks)
        assertTrue(items.size >= 3, items.size.toString())
        assertTrue(items.all { it.kind == MarkdownItemKind.Group && it.blocks.single() is MdBlock.CodeFence })
        val lines = items.flatMap { (it.blocks.single() as MdBlock.CodeFence).code.split("\n") }
        assertEquals(90, lines.size)
        assertEquals("line 1", lines.first())
        assertEquals("line 90", lines.last())
        val short = MarkdownBlocks.parse("```\nconst a = 1\n```")
        assertFalse(MarkdownBlocks.isHeavyBlock(short.single()))
        assertFalse(MarkdownBlocks.needsLift(short))
    }

    @Test
    fun takeSpansKeepsPrefixAndLinkHref() {
        val spans = listOf(
            MdInline.Text("hello "),
            MdInline.Link("docs", "https://example.com"),
            MdInline.Text(" world"),
        )
        val taken = MarkdownBlocks.takeSpans(spans, 8)
        assertEquals("hello do", MarkdownBlocks.plainText(taken))
        val link = taken.filterIsInstance<MdInline.Link>().single()
        assertEquals("do", link.label)
        assertEquals("https://example.com", link.href)
        assertEquals("cs world", MarkdownBlocks.plainText(MarkdownBlocks.dropSpans(spans, 8)))
    }
}
