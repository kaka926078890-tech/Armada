package app.armada.remote

/**
 * Shared markdown block AST used by Android and iOS native renderers.
 *
 * Classification and fence/flow rules come from the existing splitFences / parseFlow
 * implementation (see MarkdownHtml / MarkdownHTML). Do not add a third parser.
 *
 * WebView islands are reserved for Mermaid. Tables and code fences are native
 * and must not grow a vertical inner scroller. Collapsed previews are plain
 * text truncated to [COLLAPSED_PREVIEW_MAX_CHARS] code points — they must not
 * measure Markdown blocks, start a WebView, or lay out Mermaid or tables.
 */
sealed class MdInline {
    data class Text(val text: String) : MdInline()
    data class Code(val text: String) : MdInline()
    data class Bold(val text: String) : MdInline()
    data class Italic(val text: String) : MdInline()
    data class Link(val label: String, val href: String) : MdInline()
}

sealed class MdBlock {
    data class Paragraph(val spans: List<MdInline>) : MdBlock()
    data class Heading(val level: Int, val spans: List<MdInline>) : MdBlock()
    data class Quote(val spans: List<MdInline>) : MdBlock()
    data object Rule : MdBlock()
    data class ListBlock(val ordered: Boolean, val items: List<List<MdInline>>) : MdBlock()
    data class CodeFence(val lang: String, val code: String) : MdBlock()
    data class Table(val head: List<List<MdInline>>, val body: List<List<List<MdInline>>>) : MdBlock()
    data class Mermaid(val code: String) : MdBlock()
}

enum class MarkdownItemKind { Group, Island }

data class MarkdownFlowItem(
    val kind: MarkdownItemKind,
    val blocks: List<MdBlock>,
)

object MarkdownBlocks {
    const val COLLAPSED_PREVIEW_DP = 180f
    const val COLLAPSED_FADE_DP = 28f
    /**
     * Folded chat turns and the detail「最近」prompt show at most this many
     * Unicode code points of stripped plain text. 240 ≈ eight 13px / 1.65
     * lines of CJK (180dp / 21.45dp ≈ 8.4 lines; ~30 glyphs per typical
     * phone content width). Surrogate pairs are never split.
     */
    const val COLLAPSED_PREVIEW_MAX_CHARS = 240
    const val LIFT_BLOCK_THRESHOLD = 6

    fun parse(source: String): List<MdBlock> = splitFences(source.replace("\r\n", "\n"))

    fun isWebViewIsland(block: MdBlock): Boolean = block is MdBlock.Mermaid

    /** Tables and code never use a vertical inner pane. Mermaid islands may cap and scroll inside the cap only. */
    fun hasVerticalInnerScroller(block: MdBlock): Boolean = false

    fun mermaidIslandHeight(content: Float, cap: Float): Float {
        val safeCap = cap.coerceAtLeast(1f)
        return minOf(maxOf(content, 1f), safeCap)
    }

    /** A remaining WebView must always receive a finite, capped frame. Never wrap_content / unbounded height. */
    fun webViewLayoutHeight(content: Float, cap: Float): Float = mermaidIslandHeight(content, cap)

    fun needsLift(blocks: List<MdBlock>, threshold: Int = LIFT_BLOCK_THRESHOLD): Boolean =
        blocks.any { isWebViewIsland(it) || isHeavyBlock(it) } || blocks.size > threshold

    /**
     * Collapsed previews stay a plain-text prefix, even when [needsLift] is true.
     * Only an expanded document that actually needs lifting is split into parent-list items.
     */
    fun shouldLiftIntoParent(expanded: Boolean, needsLift: Boolean): Boolean = expanded && needsLift

    /**
     * Short plain-text replies stay one Group (a native Column in one parent item).
     * A Mermaid island or many blocks are lifted into multiple parent-list items.
     * Never nest a Lazy list inside a Lazy item: each item is a Column or one island.
     */
    fun flowItems(blocks: List<MdBlock>, threshold: Int = LIFT_BLOCK_THRESHOLD): List<MarkdownFlowItem> {
        if (!needsLift(blocks, threshold)) {
            return listOf(MarkdownFlowItem(MarkdownItemKind.Group, blocks))
        }
        return blocks.flatMap { block ->
            if (isWebViewIsland(block)) listOf(MarkdownFlowItem(MarkdownItemKind.Island, listOf(block)))
            else splitHeavyBlock(block).map { MarkdownFlowItem(MarkdownItemKind.Group, listOf(it)) }
        }
    }

    fun collapsedClipHeight(contentHeight: Float, cap: Float = COLLAPSED_PREVIEW_DP, minHeight: Float = 24f): Float =
        minOf(maxOf(contentHeight, minHeight), cap)

    /** Collapsed previews are a truncated Text; they must not inner-scroll or start a WebView. */
    fun collapsedUsesInnerScroll(): Boolean = false

    data class CollapsedPlainPreview(
        val text: String,
        val overflows: Boolean,
    )

    fun collapsedPreviewCharCount(text: String): Int =
        if (text.isEmpty()) 0 else text.codePointCount(0, text.length)

    /** Prefix of [maxChars] Unicode code points; never splits a surrogate pair. */
    fun takeCollapsedPreviewChars(text: String, maxChars: Int = COLLAPSED_PREVIEW_MAX_CHARS): String {
        if (maxChars <= 0 || text.isEmpty()) return ""
        var i = 0
        var n = 0
        while (i < text.length && n < maxChars) {
            i += Character.charCount(text.codePointAt(i))
            n++
        }
        return text.substring(0, i)
    }

    fun blockPlainText(block: MdBlock): String? = when (block) {
        is MdBlock.Paragraph -> plainText(block.spans)
        is MdBlock.Heading -> plainText(block.spans)
        is MdBlock.Quote -> plainText(block.spans)
        is MdBlock.Rule -> null
        is MdBlock.ListBlock -> block.items.joinToString("\n") { plainText(it) }
        is MdBlock.CodeFence -> block.code
        is MdBlock.Table -> {
            val rows = listOf(block.head) + block.body
            rows.joinToString("\n") { row -> row.joinToString(" ") { plainText(it) } }
        }
        is MdBlock.Mermaid -> null
    }

    /**
     * Strip markers by walking the AST, omit Mermaid (no WebView), and cut to
     * [maxChars] code points. Overflow is decided from the character cap (or an
     * omitted Mermaid), never from layout height.
     */
    fun collapsedPlainPreview(source: String, maxChars: Int = COLLAPSED_PREVIEW_MAX_CHARS): CollapsedPlainPreview {
        val sb = StringBuilder()
        var mermaid = false
        var overflow = false
        var count = 0
        for (block in parse(source)) {
            if (block is MdBlock.Mermaid) {
                mermaid = true
                continue
            }
            val piece = blockPlainText(block)?.trim().orEmpty()
            if (piece.isEmpty()) continue
            if (count > 0) {
                if (count >= maxChars) {
                    overflow = true
                    break
                }
                sb.append('\n')
                count += 1
            }
            if (count >= maxChars) {
                overflow = true
                break
            }
            val taken = takeCollapsedPreviewChars(piece, maxChars - count)
            sb.append(taken)
            count += collapsedPreviewCharCount(taken)
            if (taken != piece) {
                overflow = true
                break
            }
        }
        return CollapsedPlainPreview(sb.toString(), mermaid || overflow)
    }


    /** Parent-list chunks stay well under Compose's 2^23 px layout limit and avoid one giant item. */
    const val PARENT_LIST_CHUNK_LINES = 40
    const val PARENT_LIST_CHUNK_CHARS = 800


    fun lineCount(text: String): Int = if (text.isEmpty()) 0 else text.count { it == '\n' } + 1

    fun isHeavyText(text: String, maxLines: Int = PARENT_LIST_CHUNK_LINES, maxChars: Int = PARENT_LIST_CHUNK_CHARS): Boolean =
        lineCount(text) > maxLines || text.length > maxChars

    fun isHeavyBlock(block: MdBlock): Boolean = when (block) {
        is MdBlock.Paragraph -> isHeavyText(plainText(block.spans))
        is MdBlock.Heading -> isHeavyText(plainText(block.spans))
        is MdBlock.Quote -> isHeavyText(plainText(block.spans))
        is MdBlock.ListBlock ->
            block.items.size > PARENT_LIST_CHUNK_LINES ||
                block.items.sumOf { plainText(it).length } > PARENT_LIST_CHUNK_CHARS
        is MdBlock.CodeFence -> isHeavyText(block.code)
        is MdBlock.Table -> 1 + block.body.size > PARENT_LIST_CHUNK_LINES
        is MdBlock.Mermaid, MdBlock.Rule -> false
    }

    fun takeTextBudget(text: String, maxLines: Int, maxChars: Int): String {
        if (text.isEmpty() || maxLines <= 0 || maxChars <= 0) return ""
        var lines = 1
        var chars = 0
        for (ch in text) {
            if (chars >= maxChars) return text.substring(0, chars)
            if (ch == '\n' && lines >= maxLines) return text.substring(0, chars)
            chars++
            if (ch == '\n') lines++
        }
        return text
    }

    fun takeSpans(spans: List<MdInline>, maxChars: Int): List<MdInline> {
        if (maxChars <= 0) return emptyList()
        val out = mutableListOf<MdInline>()
        var left = maxChars
        for (span in spans) {
            val text = when (span) {
                is MdInline.Text -> span.text
                is MdInline.Code -> span.text
                is MdInline.Bold -> span.text
                is MdInline.Italic -> span.text
                is MdInline.Link -> span.label
            }
            if (text.length <= left) {
                out += span
                left -= text.length
                if (left == 0) break
            } else {
                val slice = text.take(left)
                out += when (span) {
                    is MdInline.Text -> MdInline.Text(slice)
                    is MdInline.Code -> MdInline.Code(slice)
                    is MdInline.Bold -> MdInline.Bold(slice)
                    is MdInline.Italic -> MdInline.Italic(slice)
                    is MdInline.Link -> MdInline.Link(slice, span.href)
                }
                break
            }
        }
        return out
    }

    fun dropSpans(spans: List<MdInline>, charCount: Int): List<MdInline> {
        if (charCount <= 0) return spans
        var left = charCount
        val out = mutableListOf<MdInline>()
        for (span in spans) {
            val text = when (span) {
                is MdInline.Text -> span.text
                is MdInline.Code -> span.text
                is MdInline.Bold -> span.text
                is MdInline.Italic -> span.text
                is MdInline.Link -> span.label
            }
            if (left <= 0) {
                out += span
                continue
            }
            if (text.length <= left) {
                left -= text.length
                continue
            }
            val rest = text.drop(left)
            left = 0
            out += when (span) {
                is MdInline.Text -> MdInline.Text(rest)
                is MdInline.Code -> MdInline.Code(rest)
                is MdInline.Bold -> MdInline.Bold(rest)
                is MdInline.Italic -> MdInline.Italic(rest)
                is MdInline.Link -> MdInline.Link(rest, span.href)
            }
        }
        return out
    }








    fun splitHeavyBlock(block: MdBlock): List<MdBlock> {
        if (!isHeavyBlock(block)) return listOf(block)
        return when (block) {
            is MdBlock.Paragraph -> chunkTextSpans(block.spans).map { MdBlock.Paragraph(it) }
            is MdBlock.Heading -> {
                val chunks = chunkTextSpans(block.spans)
                if (chunks.isEmpty()) listOf(block)
                else listOf(MdBlock.Heading(block.level, chunks.first())) +
                    chunks.drop(1).map { MdBlock.Paragraph(it) }
            }
            is MdBlock.Quote -> chunkTextSpans(block.spans).map { MdBlock.Quote(it) }
            is MdBlock.ListBlock ->
                block.items.chunked(PARENT_LIST_CHUNK_LINES).map { MdBlock.ListBlock(block.ordered, it) }
            is MdBlock.CodeFence ->
                block.code.split("\n").chunked(PARENT_LIST_CHUNK_LINES)
                    .map { MdBlock.CodeFence(block.lang, it.joinToString("\n")) }
            is MdBlock.Table ->
                block.body.chunked(PARENT_LIST_CHUNK_LINES).map { MdBlock.Table(block.head, it) }
            is MdBlock.Mermaid, MdBlock.Rule -> listOf(block)
        }
    }

    fun chunkTextSpans(
        spans: List<MdInline>,
        maxLines: Int = PARENT_LIST_CHUNK_LINES,
        maxChars: Int = PARENT_LIST_CHUNK_CHARS,
    ): List<List<MdInline>> {
        val text = plainText(spans)
        if (!isHeavyText(text, maxLines, maxChars)) return listOf(spans)
        val out = mutableListOf<List<MdInline>>()
        var rest = spans
        while (rest.isNotEmpty()) {
            val piece = takeTextBudget(plainText(rest), maxLines, maxChars)
            if (piece.isEmpty()) break
            out += takeSpans(rest, piece.length)
            var next = dropSpans(rest, piece.length)
            if (next.isNotEmpty()) {
                val first = when (val span = next.first()) {
                    is MdInline.Text -> span.text
                    is MdInline.Code -> span.text
                    is MdInline.Bold -> span.text
                    is MdInline.Italic -> span.text
                    is MdInline.Link -> span.label
                }
                if (first.startsWith("\n")) next = dropSpans(next, 1)
            }
            rest = next
        }
        return out.ifEmpty { listOf(spans) }
    }

    fun mdScale(fontScale: String): Float = when (fontScale) {
        "large" -> 1.25f
        "xlarge" -> 1.5f
        else -> 1f
    }

    /** Tokens matching the 0.1.30 WebView CSS (`MarkdownHtml` / `MarkdownHTML`). Units are CSS px / dp / points. */
    const val BODY_SIZE = 13f
    const val LINE_HEIGHT = 1.65f
    const val BLOCK_GAP = 8f
    const val HEADING_MARGIN_TOP = 12f
    const val HEADING_MARGIN_BOTTOM = 4f
    const val RULE_MARGIN = 12f
    const val H1_SIZE = 16f
    const val H2_SIZE = 15f
    const val H3_SIZE = 14f
    const val LIST_GUTTER = 20f
    const val QUOTE_BAR = 2f
    const val QUOTE_PAD = 12f
    const val INLINE_CODE_SIZE = 12f
    const val INLINE_CODE_PAD_V = 1f
    const val INLINE_CODE_PAD_H = 4f
    const val INLINE_CODE_RADIUS = 4f
    const val FENCE_PAD = 10f
    const val FENCE_RADIUS = 6f
    const val FENCE_SIZE = 12f
    const val TABLE_SIZE = 12f
    const val TABLE_CELL_PAD_V = 4f
    const val TABLE_CELL_PAD_H = 8f
    const val TABLE_BORDER = 1f
    /** Draw a single shared grid (outer stroke + internal rules only). */
    const val TABLE_BORDER_COLLAPSE = true
    /** Keep at least four CJK glyphs so headers do not wrap to one character. */
    const val TABLE_READABLE_CHARS = 4f

    fun tableReadableMinWidth(fontSize: Float = TABLE_SIZE, pad: Float = TABLE_CELL_PAD_H * 2f): Float =
        fontSize * TABLE_READABLE_CHARS + pad

    fun bodyLineHeight(size: Float = BODY_SIZE): Float = size * LINE_HEIGHT

    fun headingSize(level: Int): Float = when (level) {
        1 -> H1_SIZE
        2 -> H2_SIZE
        else -> H3_SIZE
    }

    fun documentTopMargin(block: MdBlock): Float = when (block) {
        is MdBlock.Heading -> HEADING_MARGIN_TOP
        is MdBlock.Rule -> RULE_MARGIN
        else -> 0f
    }

    fun documentBottomMargin(block: MdBlock): Float = when (block) {
        is MdBlock.Heading -> HEADING_MARGIN_BOTTOM
        is MdBlock.Rule -> RULE_MARGIN
        else -> BLOCK_GAP
    }

    /**
     * Vertical space before [next] when it follows [prev], matching CSS margin collapse
     * (adjacent positive margins collapse to the larger one). First block uses its top margin.
     * The same gaps apply when the document is split into parent-list items.
     */
    fun documentGap(prev: MdBlock?, next: MdBlock): Float {
        val top = documentTopMargin(next)
        if (prev == null) return top
        return maxOf(documentBottomMargin(prev), top)
    }

    fun documentGaps(blocks: List<MdBlock>): List<Float> =
        blocks.mapIndexed { i, block -> documentGap(blocks.getOrNull(i - 1), block) }

    data class TableColumnLayout(
        val widths: List<Float>,
        val horizontalScroll: Boolean,
    )

    /**
     * Widest piece a character-wrapping line will not break. An ASCII word stays whole.
     * CJK and punctuation break, so a Chinese sentence is not one column minimum.
     */
    fun tableUnbreakableSample(token: String): String {
        var word = ""
        var longest = ""
        fun consider(s: String) {
            if (s.length > longest.length) longest = s
        }
        for (ch in token) {
            if (ch.code < 128 && (ch.isLetter() || ch.isDigit())) {
                word += ch
            } else {
                consider(word)
                word = ""
                consider(ch.toString())
            }
        }
        consider(word)
        return if (longest.isEmpty()) " " else longest
    }

    /**
     * HTML-like table columns: stretch a narrow table to [available], wrap/shrink when
     * preferred widths overflow but minimums still fit, and only then allow horizontal scroll.
     * Borders are not included in these content widths.
     */
    fun tableColumnLayout(
        preferredWidths: List<Float>,
        minWidths: List<Float>,
        available: Float,
    ): TableColumnLayout {
        require(preferredWidths.size == minWidths.size)
        if (preferredWidths.isEmpty()) return TableColumnLayout(emptyList(), false)
        val safeMin = minWidths.mapIndexed { i, m ->
            val pref = maxOf(preferredWidths[i], 0f)
            m.coerceIn(0f, pref)
        }
        val prefs = preferredWidths.mapIndexed { i, p -> maxOf(p, safeMin[i]) }
        val sumPref = prefs.sum()
        val sumMin = safeMin.sum()
        if (!available.isFinite() || available <= 0f) {
            return TableColumnLayout(prefs, false)
        }
        return when {
            sumPref <= available + 0.01f -> {
                val extra = (available - sumPref).coerceAtLeast(0f)
                val each = extra / prefs.size
                TableColumnLayout(prefs.map { it + each }, false)
            }
            sumMin <= available + 0.01f -> {
                val shrink = sumPref - available
                val flexible = prefs.mapIndexed { i, p -> p - safeMin[i] }.sum()
                if (flexible <= 0.01f) TableColumnLayout(safeMin, false)
                else TableColumnLayout(
                    prefs.mapIndexed { i, p -> p - shrink * ((p - safeMin[i]) / flexible) },
                    false,
                )
            }
            else -> TableColumnLayout(prefs, true)
        }
    }

    /** Collapsed table width: content columns plus one shared border on every edge. */
    fun tableGridWidth(columnWidths: List<Float>, border: Float = TABLE_BORDER): Float =
        if (columnWidths.isEmpty()) 0f
        else columnWidths.sum() + border * (columnWidths.size + 1)

    fun tableContentAvailable(availableOuter: Float, columnCount: Int, border: Float = TABLE_BORDER): Float {
        if (columnCount <= 0) return availableOuter.coerceAtLeast(0f)
        return (availableOuter - border * (columnCount + 1)).coerceAtLeast(0f)
    }

    fun plainText(spans: List<MdInline>): String = spans.joinToString("") { span ->
        when (span) {
            is MdInline.Text -> span.text
            is MdInline.Code -> span.text
            is MdInline.Bold -> span.text
            is MdInline.Italic -> span.text
            is MdInline.Link -> span.label
        }
    }

    private fun fenceLang(info: String): String {
        val token = info.trim().split(Regex("\\s+")).firstOrNull() ?: ""
        return token.lowercase()
    }

    private fun splitFences(source: String): List<MdBlock> {
        val out = mutableListOf<MdBlock>()
        var rest = source
        while (true) {
            val start = rest.indexOf("```")
            if (start < 0) {
                if (rest.trim().isNotEmpty()) out += parseFlow(rest)
                break
            }
            val before = rest.substring(0, start)
            if (before.trim().isNotEmpty()) out += parseFlow(before)
            rest = rest.substring(start + 3)
            val nl = rest.indexOf('\n')
            val lang = fenceLang(if (nl < 0) rest else rest.substring(0, nl))
            rest = if (nl < 0) "" else rest.substring(nl + 1)
            val end = rest.indexOf("```")
            val code: String
            if (end >= 0) {
                code = rest.substring(0, end).trim('\n')
                rest = rest.substring(end + 3).removePrefix("\n")
            } else {
                code = rest
                rest = ""
            }
            out += if (lang == "mermaid") MdBlock.Mermaid(code) else MdBlock.CodeFence(lang, code)
        }
        return out
    }

    private fun parseFlow(text: String): List<MdBlock> {
        val lines = text.split("\n")
        var i = 0
        val out = mutableListOf<MdBlock>()
        while (i < lines.size) {
            val t = lines[i].trim()
            if (t.isEmpty()) { i++; continue }
            if (t.startsWith("|") && t.contains("|")) {
                val rows = mutableListOf<String>()
                while (i < lines.size) {
                    val r = lines[i].trim()
                    if (r.startsWith("|")) { rows += r; i++ } else break
                }
                parseTable(rows)?.let { out += it }
                continue
            }
            if (t == "---" || t == "***" || t == "___") {
                out += MdBlock.Rule
                i++
                continue
            }
            if (t.startsWith("> ") || t == ">") {
                val buf = mutableListOf<String>()
                while (i < lines.size) {
                    val r = lines[i].trim()
                    when {
                        r.startsWith("> ") -> { buf += r.removePrefix("> "); i++ }
                        r == ">" -> { buf += ""; i++ }
                        else -> break
                    }
                }
                out += MdBlock.Quote(parseInlines(buf.joinToString(" ")))
                continue
            }
            val headingParts = heading(t)
            if (headingParts != null) {
                out += MdBlock.Heading(headingParts.first, parseInlines(headingParts.second))
                i++
                continue
            }
            if (isUl(t) || isOl(t)) {
                val ordered = isOl(t)
                val items = mutableListOf<List<MdInline>>()
                while (i < lines.size) {
                    val r = lines[i].trim()
                    val item = if (ordered) olItem(r) else ulItem(r)
                    if (item != null) { items += parseInlines(item); i++ } else break
                }
                out += MdBlock.ListBlock(ordered, items)
                continue
            }
            val para = mutableListOf(t)
            i++
            while (i < lines.size) {
                val r = lines[i].trim()
                if (r.isEmpty() || r.startsWith("|") || r.startsWith("#") || r.startsWith("> ") || isUl(r) || isOl(r) || r == "---") break
                para += r
                i++
            }
            out += MdBlock.Paragraph(parseInlines(para.joinToString(" ")))
        }
        return out
    }

    private fun heading(t: String): Pair<Int, String>? = when {
        t.startsWith("### ") -> 3 to t.removePrefix("### ")
        t.startsWith("## ") -> 2 to t.removePrefix("## ")
        t.startsWith("# ") -> 1 to t.removePrefix("# ")
        else -> null
    }

    private fun isUl(t: String) = t.startsWith("- ") || t.startsWith("* ")
    private fun ulItem(t: String): String? = when {
        t.startsWith("- ") -> t.removePrefix("- ")
        t.startsWith("* ") -> t.removePrefix("* ")
        else -> null
    }
    private fun isOl(t: String) = olItem(t) != null
    private fun olItem(t: String): String? {
        val dot = t.indexOf('.')
        if (dot <= 0) return null
        val n = t.substring(0, dot)
        if (n.any { !it.isDigit() }) return null
        if (!t.substring(dot).startsWith(". ")) return null
        return t.substring(dot + 2)
    }

    private fun parseTable(rows: List<String>): MdBlock.Table? {
        val parsed = rows.map { row ->
            val parts = row.split("|").map { it.trim() }.toMutableList()
            if (parts.firstOrNull() == "") parts.removeFirst()
            if (parts.lastOrNull() == "") parts.removeLast()
            parts
        }.filter { row -> !row.all { cell -> cell.all { it == '-' || it == ':' || it.isWhitespace() } } }
        val head = parsed.firstOrNull() ?: return null
        val body = parsed.drop(1)
        return MdBlock.Table(
            head = head.map { parseInlines(it) },
            body = body.map { r -> r.map { parseInlines(it) } },
        )
    }

    internal fun parseInlines(raw: String): List<MdInline> {
        val out = mutableListOf<MdInline>()
        var i = 0
        for (m in INLINE_RE.findAll(raw)) {
            if (m.range.first > i) out += MdInline.Text(raw.substring(i, m.range.first))
            when {
                m.groups[1] != null -> out += MdInline.Code(m.groupValues[1])
                m.groups[2] != null -> out += MdInline.Bold(m.groupValues[2])
                m.groups[3] != null -> out += MdInline.Italic(m.groupValues[3])
                else -> {
                    val href = WorkspaceFile.rewriteHref(m.groupValues[5])
                    out += MdInline.Link(m.groupValues[4], href)
                }
            }
            i = m.range.last + 1
        }
        if (i < raw.length) out += MdInline.Text(raw.substring(i))
        return out.filterNot { it is MdInline.Text && it.text.isEmpty() }
    }

    private val INLINE_RE = Regex("`([^`]+)`|\\*\\*([^*]+)\\*\\*|\\*([^*]+)\\*|\\[([^\\]]+)]\\(([^)]+)\\)")
}
