package app.armada.remote

import android.content.Intent
import android.net.Uri
import android.view.MotionEvent
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlin.math.roundToInt

data class MarkdownColors(
    val foreground: Color,
    val muted: Color,
    val codeBg: Color,
    val codeFg: Color,
    val border: Color,
    val link: Color,
    val quote: Color,
)

@Composable
fun rememberMarkdownColors(): MarkdownColors {
    val dark = LocalAppTheme.current == "dark"
    return remember(dark) {
        if (dark) MarkdownColors(
            foreground = Color(0xFFFAFAFA),
            muted = Color(0xFFA3A3A3),
            codeBg = Color(0xFF171717),
            codeFg = Color(0xFFFAFAFA),
            border = Color(0xFF2A2A2A),
            link = Color(0xFF599CE7),
            quote = Color(0xFF2A2A2A),
        ) else MarkdownColors(
            foreground = Color(0xFF0A0A0A),
            muted = Color(0xFF737373),
            codeBg = Color(0xFFF5F5F5),
            codeFg = Color(0xFF0A0A0A),
            border = Color(0xFFE5E5E5),
            link = Color(0xFF3B82C4),
            quote = Color(0xFFE5E5E5),
        )
    }
}

/** Equivalent of CSS overflow-wrap: anywhere — long tokens wrap instead of tearing the page. */
private val markdownOverflowWrap = LineBreak(
    strategy = LineBreak.Strategy.Simple,
    strictness = LineBreak.Strictness.Default,
    wordBreak = LineBreak.WordBreak.Default,
)

@Composable
fun MarkdownBlockColumn(
    blocks: List<MdBlock>,
    modifier: Modifier = Modifier,
    onWorkspaceFile: ((String) -> Unit)? = null,
    prevSibling: MdBlock? = null,
    isDocumentEnd: Boolean = true,
) {
    Column(modifier.fillMaxWidth()) {
        blocks.forEachIndexed { i, block ->
            val prev = if (i == 0) prevSibling else blocks[i - 1]
            val top = MarkdownBlocks.documentGap(prev, block)
            val bottom = if (i == blocks.lastIndex && isDocumentEnd) MarkdownBlocks.documentBottomMargin(block) else 0f
            Box(Modifier.fillMaxWidth().padding(top = top.dp, bottom = bottom.dp)) {
                MarkdownBlockView(block, onWorkspaceFile)
            }
        }
    }
}

@Composable
fun CollapsedPlainPreview(text: String) {
    Text(
        text,
        fontSize = MarkdownBlocks.BODY_SIZE.sp,
        lineHeight = MarkdownBlocks.bodyLineHeight().sp,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.fillMaxWidth(),
    )
}

@Composable
fun MarkdownBlockView(block: MdBlock, onWorkspaceFile: ((String) -> Unit)? = null) {
    val colors = rememberMarkdownColors()
    val body = TextStyle(
        fontSize = MarkdownBlocks.BODY_SIZE.sp,
        lineHeight = MarkdownBlocks.bodyLineHeight().sp,
        color = colors.foreground,
        lineBreak = markdownOverflowWrap,
    )
    when (block) {
        is MdBlock.Paragraph -> MarkdownInlineText(block.spans, body, onWorkspaceFile)
        is MdBlock.Heading -> {
            val size = MarkdownBlocks.headingSize(block.level)
            val weight = if (block.level <= 2) FontWeight.SemiBold else FontWeight.Medium
            MarkdownInlineText(
                block.spans,
                TextStyle(
                    fontSize = size.sp,
                    lineHeight = MarkdownBlocks.bodyLineHeight(size).sp,
                    fontWeight = weight,
                    color = colors.foreground,
                    lineBreak = markdownOverflowWrap,
                ),
                onWorkspaceFile,
            )
        }
        is MdBlock.Quote -> Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            Box(
                Modifier
                    .width(MarkdownBlocks.QUOTE_BAR.dp)
                    .fillMaxHeight()
                    .background(colors.quote),
            )
            MarkdownInlineText(
                block.spans,
                body.copy(color = colors.muted),
                onWorkspaceFile,
                modifier = Modifier.padding(start = MarkdownBlocks.QUOTE_PAD.dp).weight(1f),
            )
        }
        is MdBlock.Rule -> HorizontalDivider(thickness = MarkdownBlocks.TABLE_BORDER.dp, color = colors.border)
        is MdBlock.ListBlock -> Column(Modifier.fillMaxWidth()) {
            block.items.forEachIndexed { i, spans ->
                Row(
                    Modifier.fillMaxWidth().padding(top = if (i == 0) 0.dp else 2.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    Text(
                        if (block.ordered) "${i + 1}." else "•",
                        style = body,
                        textAlign = TextAlign.End,
                        modifier = Modifier
                            .widthIn(min = MarkdownBlocks.LIST_GUTTER.dp)
                            .padding(end = 4.dp),
                    )
                    MarkdownInlineText(spans, body, onWorkspaceFile, modifier = Modifier.weight(1f))
                }
            }
        }
        is MdBlock.CodeFence -> NativeCodeFence(block.code, colors)
        is MdBlock.Table -> NativeTable(block, colors, onWorkspaceFile)
        is MdBlock.Mermaid -> MarkdownMermaidIsland(block.code)
    }
}

@Composable
fun MarkdownInlineText(
    spans: List<MdInline>,
    style: TextStyle,
    onWorkspaceFile: ((String) -> Unit)?,
    modifier: Modifier = Modifier,
    fillMaxWidth: Boolean = true,
) {
    val colors = rememberMarkdownColors()
    val context = LocalContext.current
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val codeStyle = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontSize = MarkdownBlocks.INLINE_CODE_SIZE.sp,
        color = colors.codeFg,
    )
    val (annotated, inlineContent) = remember(spans, colors, style, density, measurer) {
        val extras = mutableMapOf<String, InlineTextContent>()
        val text = buildAnnotatedString {
            spans.forEachIndexed { index, span ->
                when (span) {
                    is MdInline.Text -> append(span.text)
                    is MdInline.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(span.text) }
                    is MdInline.Italic -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(span.text) }
                    is MdInline.Code -> {
                        val id = "code-$index"
                        val measured = measurer.measure(span.text, codeStyle)
                        val padH = with(density) { MarkdownBlocks.INLINE_CODE_PAD_H.dp.toPx() }
                        val padV = with(density) { MarkdownBlocks.INLINE_CODE_PAD_V.dp.toPx() }
                        val widthSp = with(density) { (measured.size.width + 2 * padH).toSp() }
                        val heightSp = with(density) { (measured.size.height + 2 * padV).toSp() }
                        extras[id] = InlineTextContent(
                            Placeholder(widthSp, heightSp, PlaceholderVerticalAlign.TextCenter),
                        ) {
                            Text(
                                span.text,
                                style = codeStyle,
                                maxLines = 1,
                                softWrap = false,
                                modifier = Modifier
                                    .background(colors.codeBg, RoundedCornerShape(MarkdownBlocks.INLINE_CODE_RADIUS.dp))
                                    .padding(
                                        horizontal = MarkdownBlocks.INLINE_CODE_PAD_H.dp,
                                        vertical = MarkdownBlocks.INLINE_CODE_PAD_V.dp,
                                    ),
                            )
                        }
                        appendInlineContent(id, span.text)
                    }
                    is MdInline.Link -> withLink(
                        LinkAnnotation.Clickable(
                            tag = span.href,
                            styles = TextLinkStyles(style = SpanStyle(color = colors.link)),
                            linkInteractionListener = {
                                openMarkdownHref(context, span.href, onWorkspaceFile)
                            },
                        ),
                    ) { append(span.label) }
                }
            }
        }
        text to extras
    }
    Text(
        annotated,
        modifier = if (fillMaxWidth) modifier.fillMaxWidth() else modifier,
        style = style.merge(TextStyle(lineBreak = markdownOverflowWrap)),
        inlineContent = inlineContent,
        softWrap = true,
    )
}

fun openMarkdownHref(context: android.content.Context, href: String, onWorkspaceFile: ((String) -> Unit)?) {
    val path = WorkspaceFile.pathFromHref(href)
    if (path != null) {
        onWorkspaceFile?.invoke(path)
        return
    }
    val uri = runCatching { Uri.parse(href) }.getOrNull() ?: return
    val scheme = uri.scheme ?: return
    if (scheme == "http" || scheme == "https" || scheme == "mailto") {
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri)) }
    }
}

@Composable
fun NativeCodeFence(code: String, colors: MarkdownColors) {
    Box(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(MarkdownBlocks.FENCE_RADIUS.dp))
            .background(colors.codeBg),
    ) {
        Row(
            Modifier
                .horizontalScroll(rememberScrollState())
                .padding(MarkdownBlocks.FENCE_PAD.dp),
        ) {
            Text(
                code,
                fontFamily = FontFamily.Monospace,
                fontSize = MarkdownBlocks.FENCE_SIZE.sp,
                lineHeight = MarkdownBlocks.bodyLineHeight(MarkdownBlocks.FENCE_SIZE).sp,
                color = colors.codeFg,
                softWrap = false,
                overflow = TextOverflow.Visible,
            )
        }
    }
}

@Composable
fun NativeTable(table: MdBlock.Table, colors: MarkdownColors, onWorkspaceFile: ((String) -> Unit)?) {
    val cellStyle = TextStyle(
        fontSize = MarkdownBlocks.TABLE_SIZE.sp,
        lineHeight = MarkdownBlocks.bodyLineHeight(MarkdownBlocks.TABLE_SIZE).sp,
        color = colors.foreground,
        lineBreak = markdownOverflowWrap,
    )
    val headerStyle = cellStyle.copy(fontWeight = FontWeight.SemiBold)
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val cols = maxOf(table.head.size, table.body.maxOfOrNull { it.size } ?: 0)
    fun cells(row: List<List<MdInline>>): List<List<MdInline>> =
        (0 until cols).map { i -> row.getOrElse(i) { emptyList() } }
    val measured = remember(table, density.density, density.fontScale, colors.foreground) {
        fun textWidth(spans: List<MdInline>, style: TextStyle): Float {
            val text = MarkdownBlocks.plainText(spans).ifEmpty { " " }
            val result = measurer.measure(text, style, softWrap = false, maxLines = 1)
            return with(density) { result.size.width.toDp().value }
        }
        fun longestToken(spans: List<MdInline>, style: TextStyle): Float {
            val tokens = MarkdownBlocks.plainText(spans).split(Regex("\\s+")).filter { it.isNotEmpty() }
            val parts = tokens.ifEmpty { listOf(" ") }
            return parts.maxOf {
                val sample = MarkdownBlocks.tableUnbreakableSample(it)
                with(density) { measurer.measure(sample, style, softWrap = false, maxLines = 1).size.width.toDp().value }
            }
        }
        val pad = MarkdownBlocks.TABLE_CELL_PAD_H * 2f
        val preferred = (0 until cols).map { c ->
            val headW = if (c < table.head.size) textWidth(table.head[c], headerStyle) else 0f
            val bodyW = table.body.maxOfOrNull { row -> if (c < row.size) textWidth(row[c], cellStyle) else 0f } ?: 0f
            maxOf(headW, bodyW) + pad
        }
        val minWidths = (0 until cols).map { c ->
            val headMin = if (c < table.head.size) longestToken(table.head[c], headerStyle) else 0f
            val bodyMin = table.body.maxOfOrNull { row -> if (c < row.size) longestToken(row[c], cellStyle) else 0f } ?: 0f
            maxOf(headMin, bodyMin, MarkdownBlocks.tableReadableMinWidth(pad = 0f)) + pad
        }
        preferred to minWidths
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val available = if (maxWidth == Dp.Infinity || maxWidth == Dp.Unspecified) 0f else maxWidth.value
        val layout = MarkdownBlocks.tableColumnLayout(
            measured.first,
            measured.second,
            MarkdownBlocks.tableContentAvailable(available, cols),
        )
        val gridWidth = MarkdownBlocks.tableGridWidth(layout.widths)
        val grid = @Composable {
            Column(
                Modifier
                    .then(if (layout.horizontalScroll) Modifier.width(gridWidth.dp) else Modifier.fillMaxWidth())
                    .border(MarkdownBlocks.TABLE_BORDER.dp, colors.border)
                    .padding(MarkdownBlocks.TABLE_BORDER.dp),
            ) {
                TableGridRow(cells(table.head), layout.widths, headerStyle, colors, onWorkspaceFile, first = true)
                table.body.forEach { row ->
                    TableGridRow(cells(row), layout.widths, cellStyle, colors, onWorkspaceFile, first = false)
                }
            }
        }
        if (layout.horizontalScroll) {
            Row(Modifier.horizontalScroll(rememberScrollState())) { grid() }
        } else {
            grid()
        }
    }
}

@Composable
private fun TableGridRow(
    cells: List<List<MdInline>>,
    widths: List<Float>,
    style: TextStyle,
    colors: MarkdownColors,
    onWorkspaceFile: ((String) -> Unit)?,
    first: Boolean,
) {
    Column(Modifier.fillMaxWidth()) {
        if (!first) Box(Modifier.fillMaxWidth().height(MarkdownBlocks.TABLE_BORDER.dp).background(colors.border))
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            cells.forEachIndexed { c, cell ->
                if (c > 0) Box(Modifier.width(MarkdownBlocks.TABLE_BORDER.dp).fillMaxHeight().background(colors.border))
                Box(
                    Modifier
                        .width(widths.getOrElse(c) { 0f }.dp)
                        .padding(horizontal = MarkdownBlocks.TABLE_CELL_PAD_H.dp, vertical = MarkdownBlocks.TABLE_CELL_PAD_V.dp),
                    contentAlignment = Alignment.TopStart,
                ) {
                    MarkdownInlineText(cell, style, onWorkspaceFile, fillMaxWidth = false)
                }
            }
        }
    }
}

/**
 * Mermaid is the only default WebView island. Frame height is always
 * min(content, cap) in dp; `--armada-vh` is the same height in physical pixels.
 * Never layout this WebView at unconstrained wrap_content height.
 */
@Composable
fun MarkdownMermaidIsland(code: String) {
    val fontScale = LocalFontScale.current
    val theme = LocalAppTheme.current
    val safeMax = rememberMarkdownSafeMaxDp()
    var measured by remember(code, fontScale, theme) { mutableFloatStateOf(80f) }
    val shown = MarkdownBlocks.mermaidIslandHeight(measured, safeMax)
    val holder = remember { MarkdownHolder() }
    holder.onHeight = { h -> measured = h }
    holder.onWorkspaceFile = null
    val viewportPx = with(LocalDensity.current) { shown.dp.roundToPx() }
    val islandScroll = measured > shown + 0.5f
    holder.scrollable = islandScroll
    holder.viewportPx = viewportPx
    AndroidView(
        factory = { c ->
            WebView(c).apply {
                settings.javaScriptEnabled = true
                isVerticalScrollBarEnabled = islandScroll
                isHorizontalScrollBarEnabled = false
                isNestedScrollingEnabled = islandScroll
                overScrollMode = View.OVER_SCROLL_NEVER
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                addJavascriptInterface(MermaidBridge(this, holder), "ArmadaMermaid")
                setOnTouchListener { v, event ->
                    if (holder.scrollable) {
                        when (event.actionMasked) {
                            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE ->
                                v.parent?.requestDisallowInterceptTouchEvent(true)
                            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
                                v.parent?.requestDisallowInterceptTouchEvent(false)
                        }
                        false
                    } else {
                        if (event.actionMasked == MotionEvent.ACTION_MOVE) {
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                        }
                        event.actionMasked == MotionEvent.ACTION_MOVE
                    }
                }
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        view.evaluateJavascript(MarkdownHtml.viewportSizeJs(holder.viewportPx, holder.scrollable), null)
                        view.evaluateJavascript(MarkdownHtml.MEASURE_JS) { raw ->
                            val h = raw?.trim('"')?.toFloatOrNull() ?: return@evaluateJavascript
                            holder.onHeight(maxOf(h, 1f))
                        }
                    }
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                        val uri = request.url
                        if (uri.host != "armada.local") return null
                        val name = uri.lastPathSegment ?: return null
                        if (name != "mermaid.min.js" && name != "mermaid-boot.js") return null
                        return try {
                            WebResourceResponse("application/javascript", "UTF-8", view.context.assets.open(name))
                        } catch (_: Exception) {
                            null
                        }
                    }
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
                }
            }
        },
        update = { web ->
            web.isVerticalScrollBarEnabled = holder.scrollable
            web.isNestedScrollingEnabled = holder.scrollable
            if (!holder.scrollable) web.scrollTo(0, 0)
            web.evaluateJavascript(MarkdownHtml.viewportSizeJs(holder.viewportPx, holder.scrollable), null)
            val key = "$code|$fontScale|$theme|$viewportPx"
            if (holder.lastKey != key) {
                holder.lastKey = key
                val html = MarkdownHtml.mermaidDocument(code, fontScale, theme, viewportPx.takeIf { it > 0 })
                web.loadDataWithBaseURL("https://armada.local/", html, "text/html", "utf-8", null)
            }
        },
        modifier = Modifier.fillMaxWidth().height(shown.dp).clipToBounds(),
    )
}

fun LazyListScope.markdownFlowItems(
    keyPrefix: String,
    blocks: List<MdBlock>,
    onWorkspaceFile: ((String) -> Unit)? = null,
) {
    val parts = MarkdownBlocks.flowItems(blocks)
    parts.forEachIndexed { i, part ->
        val prev = if (i == 0) null else parts[i - 1].blocks.last()
        item(key = "$keyPrefix-$i") {
            MarkdownBlockColumn(
                part.blocks,
                onWorkspaceFile = onWorkspaceFile,
                prevSibling = prev,
                isDocumentEnd = i == parts.lastIndex,
            )
        }
    }
}

@Composable
fun MarkdownDocument(text: String, onWorkspaceFile: ((String) -> Unit)? = null) {
    val blocks = remember(text) { MarkdownBlocks.parse(text) }
    MarkdownBlockColumn(blocks, onWorkspaceFile = onWorkspaceFile)
}


fun LazyListScope.chatHistoryMarkdownRows(
    rows: List<ChatItemDto>,
    expanded: MutableMap<String, Boolean>,
) {
    rows.forEachIndexed { index, item ->
        when (item) {
            is ChatItemDto.Line -> {
                val key = "line-${item.role}-$index"
                chatTurnItems(
                    key = key,
                    turn = ChatTurnDto(item.role, item.text),
                    expanded = expanded[key] == true,
                    onToggle = { expanded[key] = expanded[key] != true },
                )
            }
            is ChatItemDto.Notice -> item(key = "notice-$index") {
                Text(
                    item.text,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 12.sp,
                )
            }
            is ChatItemDto.Process -> item(key = "process-${item.label}-$index") {
                ProcessFold(item)
            }
        }
        item(key = "gap-$index") { Spacer(Modifier.height(16.dp)) }
    }
}

fun LazyListScope.chatTurnItems(
    key: String,
    turn: ChatTurnDto,
    expanded: Boolean,
    onToggle: () -> Unit,
    onWorkspaceFile: ((String) -> Unit)? = null,
) {
    val preview = MarkdownBlocks.collapsedPlainPreview(turn.text)
    val overflows = preview.overflows
    val user = turn.role == "user"
    if (!expanded) {
        item(key = key) {
            ChatTurnShell(user = user, first = true, last = true) {
                CollapsedPlainPreview(preview.text)
                if (overflows) MarkdownToggle(expanded, onToggle)
            }
        }
        return
    }
    val blocks = MarkdownBlocks.parse(turn.text)
    if (!MarkdownBlocks.shouldLiftIntoParent(expanded, MarkdownBlocks.needsLift(blocks))) {
        item(key = key) {
            ChatTurnShell(user = user, first = true, last = true) {
                MarkdownBlockColumn(blocks, onWorkspaceFile = onWorkspaceFile)
                if (overflows) MarkdownToggle(expanded, onToggle)
            }
        }
        return
    }
    val parts = MarkdownBlocks.flowItems(blocks)
    parts.forEachIndexed { i, part ->
        val isLast = i == parts.lastIndex && !overflows
        val prev = if (i == 0) null else parts[i - 1].blocks.last()
        item(key = "$key-$i") {
            ChatTurnShell(user = user, first = i == 0, last = isLast) {
                MarkdownBlockColumn(
                    part.blocks,
                    onWorkspaceFile = onWorkspaceFile,
                    prevSibling = prev,
                    isDocumentEnd = i == parts.lastIndex,
                )
            }
        }
    }
    if (overflows) {
        item(key = "$key-toggle") {
            ChatTurnShell(user = user, first = false, last = true) {
                MarkdownToggle(expanded, onToggle)
            }
        }
    }
}

fun LazyListScope.detailPromptItems(
    label: String,
    text: String,
    expanded: Boolean,
    onToggle: () -> Unit,
) {
    val preview = MarkdownBlocks.collapsedPlainPreview(text)
    val overflows = preview.overflows
    if (!expanded) {
        item(key = "prompt") {
            DetailCardShell(first = true, last = true) {
                DetailCardHeader(label, overflows, expanded, onToggle)
                CollapsedPlainPreview(preview.text)
            }
        }
        return
    }
    val blocks = MarkdownBlocks.parse(text)
    if (!MarkdownBlocks.shouldLiftIntoParent(expanded, MarkdownBlocks.needsLift(blocks))) {
        item(key = "prompt") {
            DetailCardShell(first = true, last = true) {
                DetailCardHeader(label, overflows, expanded, onToggle)
                MarkdownBlockColumn(blocks)
            }
        }
        return
    }
    item(key = "prompt-head") {
        DetailCardShell(first = true, last = false) {
            DetailCardHeader(label, overflows, expanded, onToggle)
        }
    }
    val parts = MarkdownBlocks.flowItems(blocks)
    parts.forEachIndexed { i, part ->
        val last = i == parts.lastIndex && !overflows
        val prev = if (i == 0) null else parts[i - 1].blocks.last()
        item(key = "prompt-$i") {
            DetailCardShell(first = false, last = last) {
                MarkdownBlockColumn(part.blocks, prevSibling = prev, isDocumentEnd = i == parts.lastIndex)
            }
        }
    }
    if (overflows) {
        item(key = "prompt-end") {
            DetailCardShell(first = false, last = true) { }
        }
    }
}

fun LazyListScope.detailReplyItems(text: String?, isLive: Boolean, onOpenFile: (String) -> Unit) {
    if (text.isNullOrEmpty()) {
        item(key = "reply-empty") {
            Text(if (isLive) "还没有终态正文" else "没有正文", color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f))
        }
        return
    }
    markdownFlowItems("reply", MarkdownBlocks.parse(text), onOpenFile)
}

fun LazyListScope.workspaceMarkdownItems(text: String, onOpenFile: (String) -> Unit) {
    markdownFlowItems("file", MarkdownBlocks.parse(text), onOpenFile)
}

@Composable
fun ChatTurnShell(user: Boolean, first: Boolean, last: Boolean, content: @Composable ColumnScope.() -> Unit) {
    val bubble = LocalIosPalette.current.secondary
    val shape = RoundedCornerShape(
        topStart = if (first) 16.dp else 0.dp,
        topEnd = if (first) 16.dp else 0.dp,
        bottomStart = if (last) 16.dp else 0.dp,
        bottomEnd = if (last) 16.dp else 0.dp,
    )
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (user) Arrangement.End else Arrangement.Start) {
        Column(
            Modifier
                .fillMaxWidth(if (user) 0.78f else 1f)
                .then(
                    if (user) {
                        Modifier
                            .clip(shape)
                            .background(bubble)
                            .padding(horizontal = 14.dp)
                            .padding(top = if (first) 8.dp else 0.dp, bottom = if (last) 8.dp else 0.dp)
                    } else Modifier.padding(top = if (first) 0.dp else 0.dp)
                ),
            horizontalAlignment = if (user) Alignment.End else Alignment.Start,
            content = content,
        )
    }
}

@Composable
fun DetailCardShell(first: Boolean, last: Boolean, content: @Composable ColumnScope.() -> Unit) {
    val bubble = LocalIosPalette.current.secondary
    val shape = RoundedCornerShape(
        topStart = if (first) 12.dp else 0.dp,
        topEnd = if (first) 12.dp else 0.dp,
        bottomStart = if (last) 12.dp else 0.dp,
        bottomEnd = if (last) 12.dp else 0.dp,
    )
    Column(
        Modifier.fillMaxWidth().clip(shape).background(bubble).padding(horizontal = 12.dp)
            .padding(top = if (first) 12.dp else 0.dp, bottom = if (last) 12.dp else 0.dp),
        content = content,
    )
}

@Composable
fun DetailCardHeader(label: String, overflows: Boolean, expanded: Boolean, onToggle: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.weight(1f))
        if (overflows) BarButton(markdownToggleLabel(expanded), compact = true, onClick = onToggle)
    }
    Spacer(Modifier.height(8.dp))
}

@Composable
fun MarkdownToggle(expanded: Boolean, onToggle: () -> Unit) {
    Text(
        markdownToggleLabel(expanded),
        fontSize = 13.sp,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.clickable(onClick = onToggle).padding(top = 6.dp),
    )
}

@Composable
fun MeasuredMarkdownColumn(
    blocks: List<MdBlock>,
    onWorkspaceFile: ((String) -> Unit)?,
    onContentHeight: (Float) -> Unit,
) {
    val density = LocalDensity.current
    MarkdownBlockColumn(
        blocks,
        modifier = Modifier.fillMaxWidth().onSizeChanged { size ->
            val h = size.height / density.density
            if (h > 0f) onContentHeight(h)
        },
        onWorkspaceFile = onWorkspaceFile,
    )
}
