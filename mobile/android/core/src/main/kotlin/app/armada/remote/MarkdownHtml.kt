package app.armada.remote

object MarkdownHtml {
    // Trailing script/style have no box. Keep in sync with iOS MarkdownHeight.measureJavaScript and mobile/markdown-measure.ts.
    const val MEASURE_JS =
        "(function(){var b=document.body;if(!b)return 1;var root=(b.querySelector&&b.querySelector('.md-viewport'))||b;if(!root.lastElementChild)return 1;var last=root.lastElementChild;while(last&&(last.tagName==='SCRIPT'||last.tagName==='STYLE'))last=last.previousElementSibling;if(!last)return 1;var mb=parseFloat(getComputedStyle(last).marginBottom)||0;var top=(root.getBoundingClientRect&&root.getBoundingClientRect().top)||0;return Math.ceil(Math.max(last.getBoundingClientRect().bottom+mb-top+(root.scrollTop||0),1));})()"

    /** Toggle overflow. Does not set a 0px viewport height, which would hide the text. */
    fun viewportOverflowJs(scrollable: Boolean): String = viewportSizeJs(viewportPx = 0, scrollable = scrollable)

    /**
     * Pin the in-page viewport to a real pixel height from the native view.
     * Skip the assignment when [viewportPx] is 0 so a not-yet-laid-out WebView
     * cannot collapse --armada-vh and clip the markdown.
     */
    fun viewportSizeJs(viewportPx: Int, scrollable: Boolean): String {
        val mode = if (scrollable) "auto" else "hidden"
        val setVar = if (viewportPx > 0) {
            "document.documentElement.style.setProperty('--armada-vh','${viewportPx}px');"
        } else {
            ""
        }
        return "(function(){${setVar}var v=document.querySelector('.md-viewport');if(!v)return;v.style.overflowY='$mode';if('$mode'==='hidden')v.scrollTop=0;})()"
    }

    fun from(source: String, fontScale: String = "normal", theme: String = "dark", viewportPx: Int? = null): String {
        val blocks = MarkdownBlocks.parse(source)
        val inner = renderArticle(blocks)
        val mermaid = blocks.any { it is MdBlock.Mermaid }
        val scale = when (fontScale) {
            "large" -> "1.25"
            "xlarge" -> "1.5"
            else -> "1"
        }
        val dark = theme == "dark"
        val fg = if (dark) "#fafafa" else "#0a0a0a"
        val heading = if (dark) "#fafafa" else "#0a0a0a"
        val muted = if (dark) "#a3a3a3" else "#737373"
        val codeBg = if (dark) "#171717" else "#f5f5f5"
        val codeFg = if (dark) "#fafafa" else "#0a0a0a"
        val border = if (dark) "#2a2a2a" else "#e5e5e5"
        val link = if (dark) "#599ce7" else "#3b82c4"
        val quote = if (dark) "#2a2a2a" else "#e5e5e5"
        val scripts = if (mermaid) """<script src="mermaid.min.js"></script><script src="mermaid-boot.js"></script>""" else ""
        val vhDecl = viewportPx?.takeIf { it > 0 }?.let { "--armada-vh: ${it}px; " } ?: ""
        return """<!doctype html><html data-theme="${if (dark) "dark" else "light"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<style>
:root { color-scheme: ${if (dark) "dark" else "light"}; --md-scale: $scale; $vhDecl}
html, body { margin: 0; padding: 0; height: auto; max-height: none; overflow: hidden; }
body {
  font: calc(13px * var(--md-scale))/1.65 sans-serif;
  color: $fg;
  word-wrap: break-word;
  overflow-wrap: anywhere;
}
.md-viewport { height: auto; max-height: var(--armada-vh, none); overflow-x: hidden; overflow-y: hidden; -webkit-overflow-scrolling: touch; }
img, video, canvas { max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); height: auto; }
h1 { font-size: calc(16px * var(--md-scale)); font-weight: 600; margin: 12px 0 4px; color: $heading; }
h2 { font-size: calc(15px * var(--md-scale)); font-weight: 600; margin: 12px 0 4px; color: $heading; }
h3 { font-size: calc(14px * var(--md-scale)); font-weight: 500; margin: 12px 0 4px; color: $heading; }
p { margin: 0 0 8px; }
ul, ol { margin: 0 0 8px; padding-left: 20px; }
li { margin: 2px 0; }
strong { font-weight: 600; }
em { font-style: italic; }
hr { border: none; border-top: 1px solid $border; margin: 12px 0; }
blockquote { border-left: 2px solid $quote; padding-left: 12px; color: $muted; margin: 0 0 8px; }
a { color: $link; text-decoration: none; }
pre {
  margin: 0 0 8px; padding: 10px; border-radius: 6px;
  background: $codeBg; color: $codeFg; overflow: auto; font-size: calc(12px * var(--md-scale));
  font-family: ui-monospace, monospace;
  max-width: 100%; max-height: min(720px, var(--armada-vh, 720px));
}
pre code { background: none; padding: 0; font-size: calc(12px * var(--md-scale)); }
code {
  font-family: ui-monospace, monospace;
  font-size: calc(12px * var(--md-scale)); background: $codeBg; color: $codeFg; padding: 1px 4px; border-radius: 4px;
}
table { border-collapse: collapse; font-size: calc(12px * var(--md-scale)); margin: 0 0 8px; width: 100%; }
th, td { border: 1px solid $border; padding: 4px 8px; text-align: left; vertical-align: top; }
th { font-weight: 600; }
.wrap { overflow: auto; margin: 0 0 8px; max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); }
.mermaid { margin: 0 0 8px; overflow: auto; background: transparent; max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); }
.mermaid svg { max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); height: auto; }
.mermaid .background { fill: transparent !important; }
</style></head><body><div class="md-viewport">$inner</div>$scripts</body></html>"""
    }

    /**
     * `--armada-vh` is in this platform's WebView CSS pixels, which are not interchangeable:
     * Android writes physical pixels (`shownDp * density`) to match the island frame's layout px.
     * iOS writes points (the island frame height in points). WKWebView uses width=device-width
     * and initial-scale=1, so 1 CSS px == 1 point. Never pass Android physical pixels into the
     * iOS CSS variable or the cap and the frame will misalign.
     *
     * Remaining WebViews are Mermaid islands only. The native frame height is always
     * min(content, cap) — never unconstrained wrap_content.
     */
    fun mermaidDocument(code: String, fontScale: String = "normal", theme: String = "dark", viewportPx: Int? = null): String =
        from("```mermaid\n$code\n```", fontScale, theme, viewportPx)

    internal fun renderArticle(blocks: List<MdBlock>): String =
        blocks.joinToString("") { renderBlock(it) }

    private fun renderBlock(b: MdBlock): String = when (b) {
        is MdBlock.Mermaid -> "<div class=\"mermaid\">${escape(b.code)}</div>"
        is MdBlock.CodeFence -> "<pre><code>${escape(b.code)}</code></pre>"
        is MdBlock.Paragraph -> "<p>${renderInlines(b.spans)}</p>"
        is MdBlock.Heading -> "<h${b.level}>${renderInlines(b.spans)}</h${b.level}>"
        is MdBlock.Quote -> "<blockquote>${renderInlines(b.spans)}</blockquote>"
        is MdBlock.Rule -> "<hr>"
        is MdBlock.ListBlock -> {
            val tag = if (b.ordered) "ol" else "ul"
            "<$tag>" + b.items.joinToString("") { "<li>${renderInlines(it)}</li>" } + "</$tag>"
        }
        is MdBlock.Table -> renderTable(b)
    }

    private fun renderTable(table: MdBlock.Table): String {
        val sb = StringBuilder("<div class=\"wrap\"><table><thead><tr>")
        table.head.forEach { sb.append("<th>${renderInlines(it)}</th>") }
        sb.append("</tr></thead><tbody>")
        table.body.forEach { r ->
            sb.append("<tr>")
            r.forEach { sb.append("<td>${renderInlines(it)}</td>") }
            sb.append("</tr>")
        }
        sb.append("</tbody></table></div>")
        return sb.toString()
    }

    private fun renderInlines(spans: List<MdInline>): String = spans.joinToString("") { span ->
        when (span) {
            is MdInline.Text -> escape(span.text)
            is MdInline.Code -> "<code>${escape(span.text)}</code>"
            is MdInline.Bold -> "<strong>${escape(span.text)}</strong>"
            is MdInline.Italic -> "<em>${escape(span.text)}</em>"
            is MdInline.Link -> {
                val href = span.href.replace("\"", "&quot;")
                "<a href=\"$href\">${escape(span.label)}</a>"
            }
        }
    }

    private fun escape(s: String): String =
        s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
}
