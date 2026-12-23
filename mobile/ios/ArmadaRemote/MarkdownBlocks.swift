import SwiftUI
import UIKit

enum MdInline: Equatable {
    case text(String)
    case code(String)
    case bold(String)
    case italic(String)
    case link(label: String, href: String)
}

enum MdBlock: Equatable {
    case paragraph([MdInline])
    case heading(level: Int, spans: [MdInline])
    case quote([MdInline])
    case rule
    case list(ordered: Bool, items: [[MdInline]])
    case codeFence(lang: String, code: String)
    case table(head: [[MdInline]], body: [[[MdInline]]])
    case mermaid(String)
}

enum MarkdownItemKind {
    case group
    case island
}

struct MarkdownFlowItem {
    let kind: MarkdownItemKind
    let blocks: [MdBlock]
}

enum MarkdownBlocks {
    static let collapsedPreview: CGFloat = 180
    static let collapsedFade: CGFloat = 28
    /// Folded chat turns and the detail「最近」prompt show at most this many
    /// extended grapheme clusters of stripped plain text. 240 ≈ eight 13pt / 1.65
    /// lines of CJK (180pt / 21.45pt ≈ 8.4 lines; ~30 glyphs per typical phone width).
    static let collapsedPreviewMaxChars = 240
    static let liftThreshold = 6

    static func parse(_ source: String) -> [MdBlock] {
        splitFences(source.replacingOccurrences(of: "\r\n", with: "\n"))
    }

    static func isWebViewIsland(_ block: MdBlock) -> Bool {
        if case .mermaid = block { return true }
        return false
    }

    static func hasVerticalInnerScroller(_ block: MdBlock) -> Bool { false }

    static func mermaidIslandHeight(_ content: CGFloat, cap: CGFloat) -> CGFloat {
        min(max(content, 1), max(cap, 1))
    }

    static func webViewLayoutHeight(_ content: CGFloat, cap: CGFloat) -> CGFloat {
        mermaidIslandHeight(content, cap: cap)
    }

    static func needsLift(_ blocks: [MdBlock], threshold: Int = liftThreshold) -> Bool {
        blocks.contains { isWebViewIsland($0) || isHeavyBlock($0) } || blocks.count > threshold
    }

    static func flowItems(_ blocks: [MdBlock], threshold: Int = liftThreshold) -> [MarkdownFlowItem] {
        if !needsLift(blocks, threshold: threshold) {
            return [MarkdownFlowItem(kind: .group, blocks: blocks)]
        }
        return blocks.flatMap { block -> [MarkdownFlowItem] in
            if isWebViewIsland(block) {
                return [MarkdownFlowItem(kind: .island, blocks: [block])]
            }
            return splitHeavyBlock(block).map { MarkdownFlowItem(kind: .group, blocks: [$0]) }
        }
    }

    static func collapsedClipHeight(_ contentHeight: CGFloat, cap: CGFloat = collapsedPreview, minHeight: CGFloat = 24) -> CGFloat {
        min(max(contentHeight, minHeight), cap)
    }

    static func collapsedUsesInnerScroll() -> Bool { false }

    struct CollapsedPlainPreview {
        let text: String
        let overflows: Bool
    }

    static func collapsedPreviewCharCount(_ text: String) -> Int { text.count }

    /// Prefix of `maxChars` extended grapheme clusters; never splits a surrogate pair or emoji.
    static func takeCollapsedPreviewChars(_ text: String, maxChars: Int = collapsedPreviewMaxChars) -> String {
        if maxChars <= 0 || text.isEmpty { return "" }
        if text.count <= maxChars { return text }
        return String(text.prefix(maxChars))
    }

    static func blockPlainText(_ block: MdBlock) -> String? {
        switch block {
        case .paragraph(let spans), .quote(let spans):
            return plainText(spans)
        case .heading(level: _, spans: let spans):
            return plainText(spans)
        case .rule:
            return nil
        case .list(ordered: _, items: let items):
            return items.map { plainText($0) }.joined(separator: "\n")
        case .codeFence(lang: _, code: let code):
            return code
        case .table(let head, let body):
            let rows = [head] + body
            return rows.map { row in row.map { plainText($0) }.joined(separator: " ") }.joined(separator: "\n")
        case .mermaid:
            return nil
        }
    }

    /// Strip markers by walking the AST, omit Mermaid (no WebView), and cut to
    /// `maxChars`. Overflow is decided from the character cap (or an omitted
    /// Mermaid), never from layout height.
    static func collapsedPlainPreview(_ source: String, maxChars: Int = collapsedPreviewMaxChars) -> CollapsedPlainPreview {
        var mermaid = false
        var overflow = false
        var count = 0
        var text = ""
        for block in parse(source) {
            if case .mermaid = block {
                mermaid = true
                continue
            }
            guard let piece = blockPlainText(block)?.trimmingCharacters(in: .whitespacesAndNewlines), !piece.isEmpty else { continue }
            if count > 0 {
                if count >= maxChars {
                    overflow = true
                    break
                }
                text += "\n"
                count += 1
            }
            if count >= maxChars {
                overflow = true
                break
            }
            let taken = takeCollapsedPreviewChars(piece, maxChars: maxChars - count)
            text += taken
            count += taken.count
            if taken != piece {
                overflow = true
                break
            }
        }
        return CollapsedPlainPreview(text: text, overflows: mermaid || overflow)
    }

    static let parentListChunkLines = 40
    static let parentListChunkChars = 800

    static func lineCount(_ text: String) -> Int {
        if text.isEmpty { return 0 }
        return text.reduce(0) { $1 == "\n" ? $0 + 1 : $0 } + 1
    }

    static func isHeavyText(_ text: String, maxLines: Int = parentListChunkLines, maxChars: Int = parentListChunkChars) -> Bool {
        lineCount(text) > maxLines || text.count > maxChars
    }

    static func isHeavyBlock(_ block: MdBlock) -> Bool {
        switch block {
        case .paragraph(let spans), .quote(let spans):
            return isHeavyText(plainText(spans))
        case .heading(level: _, spans: let spans):
            return isHeavyText(plainText(spans))
        case .list(ordered: _, items: let items):
            return items.count > parentListChunkLines || items.reduce(0) { $0 + plainText($1).count } > parentListChunkChars
        case .codeFence(lang: _, code: let code):
            return isHeavyText(code)
        case .table(head: _, body: let body):
            return 1 + body.count > parentListChunkLines
        case .mermaid(_), .rule:
            return false
        }
    }

    static func inlineText(_ span: MdInline) -> String {
        switch span {
        case .text(let t), .code(let t), .bold(let t), .italic(let t):
            return t
        case .link(let label, _):
            return label
        }
    }

    static func mapInlineText(_ span: MdInline, _ text: String) -> MdInline {
        switch span {
        case .text: return .text(text)
        case .code: return .code(text)
        case .bold: return .bold(text)
        case .italic: return .italic(text)
        case .link(_, let href): return .link(label: text, href: href)
        }
    }

    static func takeTextBudget(_ text: String, maxLines: Int, maxChars: Int) -> String {
        if text.isEmpty || maxLines <= 0 || maxChars <= 0 { return "" }
        var lines = 1
        var chars = 0
        for ch in text {
            if chars >= maxChars {
                return String(text.prefix(chars))
            }
            if ch == "\n" && lines >= maxLines {
                return String(text.prefix(chars))
            }
            chars += 1
            if ch == "\n" { lines += 1 }
        }
        return text
    }

    static func takeSpans(_ spans: [MdInline], maxChars: Int) -> [MdInline] {
        if maxChars <= 0 { return [] }
        var out: [MdInline] = []
        var left = maxChars
        for span in spans {
            let text = inlineText(span)
            if text.count <= left {
                out.append(span)
                left -= text.count
                if left == 0 { break }
            } else {
                out.append(mapInlineText(span, String(text.prefix(left))))
                break
            }
        }
        return out
    }

    static func dropSpans(_ spans: [MdInline], charCount: Int) -> [MdInline] {
        if charCount <= 0 { return spans }
        var left = charCount
        var out: [MdInline] = []
        for span in spans {
            let text = inlineText(span)
            if left <= 0 {
                out.append(span)
                continue
            }
            if text.count <= left {
                left -= text.count
                continue
            }
            let rest = String(text.dropFirst(left))
            left = 0
            out.append(mapInlineText(span, rest))
        }
        return out
    }

    static func splitLines(_ text: String) -> [String] {
        text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    }

    static func chunk<T>(_ items: [T], size: Int) -> [[T]] {
        guard size > 0, !items.isEmpty else { return items.isEmpty ? [] : [items] }
        var out: [[T]] = []
        var i = 0
        while i < items.count {
            out.append(Array(items[i..<min(i + size, items.count)]))
            i += size
        }
        return out
    }

    static func splitHeavyBlock(_ block: MdBlock) -> [MdBlock] {
        if !isHeavyBlock(block) { return [block] }
        switch block {
        case .paragraph(let spans):
            return chunkTextSpans(spans).map { .paragraph($0) }
        case .heading(let level, let spans):
            let chunks = chunkTextSpans(spans)
            if chunks.isEmpty { return [block] }
            return [.heading(level: level, spans: chunks[0])] + chunks.dropFirst().map { .paragraph($0) }
        case .quote(let spans):
            return chunkTextSpans(spans).map { .quote($0) }
        case .list(let ordered, let items):
            return chunk(items, size: parentListChunkLines).map { .list(ordered: ordered, items: $0) }
        case .codeFence(let lang, let code):
            return chunk(splitLines(code), size: parentListChunkLines).map { .codeFence(lang: lang, code: $0.joined(separator: "\n")) }
        case .table(let head, let body):
            return chunk(body, size: parentListChunkLines).map { .table(head: head, body: $0) }
        case .mermaid(_), .rule:
            return [block]
        }
    }

    static func chunkTextSpans(_ spans: [MdInline], maxLines: Int = parentListChunkLines, maxChars: Int = parentListChunkChars) -> [[MdInline]] {
        let text = plainText(spans)
        if !isHeavyText(text, maxLines: maxLines, maxChars: maxChars) { return [spans] }
        var out: [[MdInline]] = []
        var rest = spans
        while !rest.isEmpty {
            let piece = takeTextBudget(plainText(rest), maxLines: maxLines, maxChars: maxChars)
            if piece.isEmpty { break }
            out.append(takeSpans(rest, maxChars: piece.count))
            var next = dropSpans(rest, charCount: piece.count)
            if let first = next.first, inlineText(first).hasPrefix("\n") {
                next = dropSpans(next, charCount: 1)
            }
            rest = next
        }
        return out.isEmpty ? [spans] : out
    }

    static func mdScale(_ fontScale: String) -> CGFloat {
        switch fontScale {
        case "large": return 1.25
        case "xlarge": return 1.5
        default: return 1
        }
    }

    static let bodySize: CGFloat = 13
    static let lineHeight: CGFloat = 1.65
    static let blockGap: CGFloat = 8
    static let headingMarginTop: CGFloat = 12
    static let headingMarginBottom: CGFloat = 4
    static let ruleMargin: CGFloat = 12
    static let h1Size: CGFloat = 16
    static let h2Size: CGFloat = 15
    static let h3Size: CGFloat = 14
    static let listGutter: CGFloat = 20
    static let quoteBar: CGFloat = 2
    static let quotePad: CGFloat = 12
    static let inlineCodeSize: CGFloat = 12
    static let fencePad: CGFloat = 10
    static let fenceRadius: CGFloat = 6
    static let fenceSize: CGFloat = 12
    static let tableSize: CGFloat = 12
    static let tableCellPadV: CGFloat = 4
    static let tableCellPadH: CGFloat = 8
    static let tableBorder: CGFloat = 1
    static let tableBorderCollapse = true
    /// Keep at least four CJK glyphs so headers such as「截图标注」do not wrap to one character.
    static let tableReadableChars: CGFloat = 4

    static func tableReadableMinWidth(fontSize: CGFloat = tableSize, pad: CGFloat = tableCellPadH * 2) -> CGFloat {
        fontSize * tableReadableChars + pad
    }

    static func bodyLineHeight(_ size: CGFloat = bodySize) -> CGFloat { size * lineHeight }

    static func headingSize(_ level: Int) -> CGFloat {
        switch level {
        case 1: return h1Size
        case 2: return h2Size
        default: return h3Size
        }
    }

    static func documentTopMargin(_ block: MdBlock) -> CGFloat {
        switch block {
        case .heading: return headingMarginTop
        case .rule: return ruleMargin
        default: return 0
        }
    }

    static func documentBottomMargin(_ block: MdBlock) -> CGFloat {
        switch block {
        case .heading: return headingMarginBottom
        case .rule: return ruleMargin
        default: return blockGap
        }
    }

    static func documentGap(_ prev: MdBlock?, _ next: MdBlock) -> CGFloat {
        let top = documentTopMargin(next)
        guard let prev else { return top }
        return max(documentBottomMargin(prev), top)
    }

    static func documentGaps(_ blocks: [MdBlock]) -> [CGFloat] {
        blocks.enumerated().map { i, block in
            documentGap(i == 0 ? nil : blocks[i - 1], block)
        }
    }

    struct TableColumnLayout {
        let widths: [CGFloat]
        let horizontalScroll: Bool
    }

    /// Widest piece `.byCharWrapping` will not break. An ASCII word stays whole.
    /// CJK and punctuation break, so a Chinese sentence is not one column minimum.
    static func tableUnbreakableSample(_ token: String) -> String {
        var word = ""
        var longest = ""
        func consider(_ s: String) {
            if s.count > longest.count { longest = s }
        }
        for ch in token {
            if ch.isASCII, ch.isLetter || ch.isNumber {
                word.append(ch)
            } else {
                consider(word)
                word = ""
                consider(String(ch))
            }
        }
        consider(word)
        return longest.isEmpty ? " " : longest
    }

    static func tableColumnLayout(preferredWidths: [CGFloat], minWidths: [CGFloat], available: CGFloat) -> TableColumnLayout {
        precondition(preferredWidths.count == minWidths.count)
        if preferredWidths.isEmpty { return TableColumnLayout(widths: [], horizontalScroll: false) }
        let safeMin = zip(minWidths, preferredWidths).map { floor, pref in
            let p = max(pref, 0)
            return min(max(floor, 0), p)
        }
        let prefs = zip(preferredWidths, safeMin).map { max($0, $1) }
        let sumPref = prefs.reduce(0, +)
        let sumMin = safeMin.reduce(0, +)
        if !available.isFinite || available <= 0 {
            return TableColumnLayout(widths: prefs, horizontalScroll: false)
        }
        if sumPref <= available + 0.01 {
            let each = max(available - sumPref, 0) / CGFloat(prefs.count)
            return TableColumnLayout(widths: prefs.map { $0 + each }, horizontalScroll: false)
        }
        if sumMin <= available + 0.01 {
            let shrink = sumPref - available
            let flexible = zip(prefs, safeMin).map { $0 - $1 }.reduce(0, +)
            if flexible <= 0.01 { return TableColumnLayout(widths: safeMin, horizontalScroll: false) }
            let widths = zip(prefs, safeMin).map { pref, minW in
                pref - shrink * ((pref - minW) / flexible)
            }
            return TableColumnLayout(widths: widths, horizontalScroll: false)
        }
        return TableColumnLayout(widths: prefs, horizontalScroll: true)
    }

    static func tableGridWidth(_ columnWidths: [CGFloat], border: CGFloat = tableBorder) -> CGFloat {
        if columnWidths.isEmpty { return 0 }
        return columnWidths.reduce(0, +) + border * CGFloat(columnWidths.count + 1)
    }

    static func tableContentAvailable(_ availableOuter: CGFloat, columnCount: Int, border: CGFloat = tableBorder) -> CGFloat {
        if columnCount <= 0 { return max(availableOuter, 0) }
        return max(availableOuter - border * CGFloat(columnCount + 1), 0)
    }

    static func plainText(_ spans: [MdInline]) -> String {
        spans.map { span in
            switch span {
            case .text(let t), .code(let t), .bold(let t), .italic(let t): return t
            case .link(let label, _): return label
            }
        }.joined()
    }

    static func renderArticle(_ blocks: [MdBlock]) -> String {
        blocks.map(renderBlock).joined()
    }

    private static func renderBlock(_ b: MdBlock) -> String {
        switch b {
        case .mermaid(let code):
            return "<div class=\"mermaid\">\(escape(code))</div>"
        case .codeFence(lang: _, code: let code):
            return "<pre><code>\(escape(code))</code></pre>"
        case .paragraph(let spans):
            return "<p>\(renderInlines(spans))</p>"
        case .heading(let level, let spans):
            return "<h\(level)>\(renderInlines(spans))</h\(level)>"
        case .quote(let spans):
            return "<blockquote>\(renderInlines(spans))</blockquote>"
        case .rule:
            return "<hr>"
        case .list(let ordered, let items):
            let tag = ordered ? "ol" : "ul"
            return "<\(tag)>" + items.map { "<li>\(renderInlines($0))</li>" }.joined() + "</\(tag)>"
        case .table(let head, let body):
            var html = "<div class=\"wrap\"><table><thead><tr>"
            html += head.map { "<th>\(renderInlines($0))</th>" }.joined()
            html += "</tr></thead><tbody>"
            for r in body {
                html += "<tr>" + r.map { "<td>\(renderInlines($0))</td>" }.joined() + "</tr>"
            }
            html += "</tbody></table></div>"
            return html
        }
    }

    private static func renderInlines(_ spans: [MdInline]) -> String {
        spans.map { span in
            switch span {
            case .text(let t): return escape(t)
            case .code(let t): return "<code>\(escape(t))</code>"
            case .bold(let t): return "<strong>\(escape(t))</strong>"
            case .italic(let t): return "<em>\(escape(t))</em>"
            case .link(let label, let href):
                let escaped = href.replacingOccurrences(of: "\"", with: "&quot;")
                return "<a href=\"\(escaped)\">\(escape(label))</a>"
            }
        }.joined()
    }

    private static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    private static func fenceLang(_ info: String) -> String {
        let token = info.trimmingCharacters(in: .whitespaces).split(whereSeparator: { $0 == " " || $0 == "\t" }).first.map(String.init) ?? ""
        return token.lowercased()
    }

    private static func splitFences(_ source: String) -> [MdBlock] {
        var out: [MdBlock] = []
        var rest = source
        while let start = rest.range(of: "```") {
            let before = String(rest[..<start.lowerBound])
            if !before.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                out.append(contentsOf: parseFlow(before))
            }
            rest = String(rest[start.upperBound...])
            let nl = rest.firstIndex(of: "\n") ?? rest.endIndex
            let lang = fenceLang(String(rest[..<nl]))
            rest = nl == rest.endIndex ? "" : String(rest[rest.index(after: nl)...])
            let code: String
            if let end = rest.range(of: "```") {
                code = String(rest[..<end.lowerBound]).trimmingCharacters(in: .newlines)
                rest = String(rest[end.upperBound...])
                if rest.hasPrefix("\n") { rest.removeFirst() }
            } else {
                code = rest
                rest = ""
            }
            out.append(lang == "mermaid" ? .mermaid(code) : .codeFence(lang: lang, code: code))
        }
        if !rest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            out.append(contentsOf: parseFlow(rest))
        }
        return out
    }

    private static func parseFlow(_ text: String) -> [MdBlock] {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var i = 0
        var out: [MdBlock] = []
        while i < lines.count {
            let t = lines[i].trimmingCharacters(in: .whitespaces)
            if t.isEmpty { i += 1; continue }
            if t.hasPrefix("|") && t.contains("|") {
                var rows: [String] = []
                while i < lines.count {
                    let r = lines[i].trimmingCharacters(in: .whitespaces)
                    if r.hasPrefix("|") { rows.append(r); i += 1 } else { break }
                }
                if let table = parseTable(rows) { out.append(table) }
                continue
            }
            if t == "---" || t == "***" || t == "___" {
                out.append(.rule)
                i += 1
                continue
            }
            if t.hasPrefix("> ") || t == ">" {
                var buf: [String] = []
                while i < lines.count {
                    let r = lines[i].trimmingCharacters(in: .whitespaces)
                    if r.hasPrefix("> ") { buf.append(String(r.dropFirst(2))); i += 1 }
                    else if r == ">" { buf.append(""); i += 1 }
                    else { break }
                }
                out.append(.quote(parseInlines(buf.joined(separator: " "))))
                continue
            }
            if let h = heading(t) {
                out.append(.heading(level: h.level, spans: parseInlines(h.text)))
                i += 1
                continue
            }
            if isUl(t) || isOl(t) {
                let ordered = isOl(t)
                var items: [[MdInline]] = []
                while i < lines.count {
                    let r = lines[i].trimmingCharacters(in: .whitespaces)
                    if ordered, let item = olItem(r) { items.append(parseInlines(item)); i += 1 }
                    else if !ordered, let item = ulItem(r) { items.append(parseInlines(item)); i += 1 }
                    else { break }
                }
                out.append(.list(ordered: ordered, items: items))
                continue
            }
            var para: [String] = [t]
            i += 1
            while i < lines.count {
                let r = lines[i].trimmingCharacters(in: .whitespaces)
                if r.isEmpty || r.hasPrefix("|") || r.hasPrefix("#") || r.hasPrefix("> ") || isUl(r) || isOl(r) || r == "---" { break }
                para.append(r)
                i += 1
            }
            out.append(.paragraph(parseInlines(para.joined(separator: " "))))
        }
        return out
    }

    private static func heading(_ t: String) -> (level: Int, text: String)? {
        if t.hasPrefix("### ") { return (3, String(t.dropFirst(4))) }
        if t.hasPrefix("## ") { return (2, String(t.dropFirst(3))) }
        if t.hasPrefix("# ") { return (1, String(t.dropFirst(2))) }
        return nil
    }

    private static func isUl(_ t: String) -> Bool { t.hasPrefix("- ") || t.hasPrefix("* ") }
    private static func ulItem(_ t: String) -> String? {
        if t.hasPrefix("- ") { return String(t.dropFirst(2)) }
        if t.hasPrefix("* ") { return String(t.dropFirst(2)) }
        return nil
    }
    private static func isOl(_ t: String) -> Bool { olItem(t) != nil }
    private static func olItem(_ t: String) -> String? {
        guard let dot = t.firstIndex(of: ".") else { return nil }
        let n = t[..<dot]
        guard !n.isEmpty, n.allSatisfy(\.isNumber) else { return nil }
        let rest = t[t.index(after: dot)...]
        guard rest.hasPrefix(" ") else { return nil }
        return String(rest.dropFirst())
    }

    private static func parseTable(_ rows: [String]) -> MdBlock? {
        let parsed = rows.map { row -> [String] in
            var parts = row.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            if parts.first == "" { parts.removeFirst() }
            if parts.last == "" { parts.removeLast() }
            return parts
        }.filter { row in !row.allSatisfy { $0.allSatisfy({ $0 == "-" || $0 == ":" || $0.isWhitespace }) } }
        guard let head = parsed.first else { return nil }
        let body = Array(parsed.dropFirst())
        return .table(head: head.map(parseInlines), body: body.map { $0.map(parseInlines) })
    }

    static func parseInlines(_ raw: String) -> [MdInline] {
        guard let re = try? NSRegularExpression(pattern: #"`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)]+)\)"#) else {
            return raw.isEmpty ? [] : [.text(raw)]
        }
        let ns = raw as NSString
        let matches = re.matches(in: raw, range: NSRange(location: 0, length: ns.length))
        var out: [MdInline] = []
        var cursor = 0
        for m in matches {
            if m.range.location > cursor {
                out.append(.text(ns.substring(with: NSRange(location: cursor, length: m.range.location - cursor))))
            }
            if m.range(at: 1).location != NSNotFound {
                out.append(.code(ns.substring(with: m.range(at: 1))))
            } else if m.range(at: 2).location != NSNotFound {
                out.append(.bold(ns.substring(with: m.range(at: 2))))
            } else if m.range(at: 3).location != NSNotFound {
                out.append(.italic(ns.substring(with: m.range(at: 3))))
            } else {
                let label = ns.substring(with: m.range(at: 4))
                let href = WorkspaceFileLink.rewrite(ns.substring(with: m.range(at: 5)))
                out.append(.link(label: label, href: href))
            }
            cursor = m.range.location + m.range.length
        }
        if cursor < ns.length {
            out.append(.text(ns.substring(from: cursor)))
        }
        return out.filter { if case .text(let t) = $0 { return !t.isEmpty } else { return true } }
    }
}

struct MarkdownBlockColumn: View {
    let blocks: [MdBlock]
    var onWorkspaceFile: ((String) -> Void)? = nil
    var prevSibling: MdBlock? = nil
    var isDocumentEnd: Bool = true

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { i, block in
                let prev = i == 0 ? prevSibling : blocks[i - 1]
                let top = MarkdownBlocks.documentGap(prev, block)
                let bottom = (i == blocks.count - 1 && isDocumentEnd) ? MarkdownBlocks.documentBottomMargin(block) : 0
                MarkdownBlockView(block: block, onWorkspaceFile: onWorkspaceFile)
                    .padding(.top, top)
                    .padding(.bottom, bottom)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct CollapsedPlainPreview: View {
    let text: String
    @EnvironmentObject var appearance: Appearance

    var body: some View {
        let size = MarkdownBlocks.bodySize * MarkdownBlocks.mdScale(appearance.fontScale)
        Text(text)
            .font(Font(markdownUIFont(size: size, weight: .regular)))
            .lineSpacing(MarkdownBlocks.bodyLineHeight(size) - size)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct MarkdownBlockView: View {
    let block: MdBlock
    var onWorkspaceFile: ((String) -> Void)? = nil
    @EnvironmentObject var appearance: Appearance

    private var scale: CGFloat { MarkdownBlocks.mdScale(appearance.fontScale) }
    private var dark: Bool { appearance.theme != "light" }
    private var fg: Color { dark ? Color(hex: 0xFAFAFA) : Color(hex: 0x0A0A0A) }
    private var muted: Color { dark ? Color(hex: 0xA3A3A3) : Color(hex: 0x737373) }
    private var codeBg: Color { dark ? Color(hex: 0x171717) : Color(hex: 0xF5F5F5) }
    private var codeFg: Color { dark ? Color(hex: 0xFAFAFA) : Color(hex: 0x0A0A0A) }
    private var border: Color { dark ? Color(hex: 0x2A2A2A) : Color(hex: 0xE5E5E5) }
    private var link: Color { dark ? Color(hex: 0x599CE7) : Color(hex: 0x3B82C4) }
    private var quote: Color { dark ? Color(hex: 0x2A2A2A) : Color(hex: 0xE5E5E5) }

    var body: some View {
        switch block {
        case .paragraph(let spans):
            MarkdownInlineText(spans: spans, size: MarkdownBlocks.bodySize * scale, weight: .regular, color: fg, link: link, codeBg: codeBg, codeFg: codeFg, scale: scale, onWorkspaceFile: onWorkspaceFile)
        case .heading(let level, let spans):
            let size = MarkdownBlocks.headingSize(level) * scale
            let weight: Font.Weight = level <= 2 ? .semibold : .medium
            MarkdownInlineText(spans: spans, size: size, weight: weight, color: fg, link: link, codeBg: codeBg, codeFg: codeFg, scale: scale, onWorkspaceFile: onWorkspaceFile)
        case .quote(let spans):
            MarkdownInlineText(spans: spans, size: MarkdownBlocks.bodySize * scale, weight: .regular, color: muted, link: link, codeBg: codeBg, codeFg: codeFg, scale: scale, onWorkspaceFile: onWorkspaceFile)
                .padding(.leading, MarkdownBlocks.quotePad)
                .overlay(alignment: .leading) {
                    Rectangle().fill(quote)
                        .frame(width: MarkdownBlocks.quoteBar)
                        .frame(maxHeight: .infinity)
                }
        case .rule:
            Divider().overlay(border)
        case .list(let ordered, let items):
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.offset) { i, spans in
                    HStack(alignment: .top, spacing: 0) {
                        Text(ordered ? "\(i + 1)." : "•")
                            .font(Font(markdownUIFont(size: MarkdownBlocks.bodySize * scale, weight: .regular)))
                            .foregroundStyle(fg)
                            .multilineTextAlignment(.trailing)
                            .frame(minWidth: MarkdownBlocks.listGutter, alignment: .trailing)
                            .padding(.trailing, 4)
                            .lineSpacing(MarkdownBlocks.bodySize * scale * (MarkdownBlocks.lineHeight - 1))
                        MarkdownInlineText(spans: spans, size: MarkdownBlocks.bodySize * scale, weight: .regular, color: fg, link: link, codeBg: codeBg, codeFg: codeFg, scale: scale, onWorkspaceFile: onWorkspaceFile)
                    }
                    .padding(.top, i == 0 ? 0 : 2)
                }
            }
        case .codeFence(lang: _, code: let code):
            ScrollView(.horizontal, showsIndicators: true) {
                Text(code)
                    .font(Font(markdownUIFont(size: MarkdownBlocks.fenceSize * scale, weight: .regular, mono: true)))
                    .lineSpacing(MarkdownBlocks.fenceSize * scale * (MarkdownBlocks.lineHeight - 1))
                    .foregroundStyle(codeFg)
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(MarkdownBlocks.fencePad)
            }
            .fixedSize(horizontal: false, vertical: true)
            .background(codeBg)
            .clipShape(RoundedRectangle(cornerRadius: MarkdownBlocks.fenceRadius))
        case .table(let head, let body):
            NativeMarkdownTable(head: head, rows: body, scale: scale, fg: fg, border: border, link: link, codeBg: codeBg, codeFg: codeFg, onWorkspaceFile: onWorkspaceFile)
        case .mermaid(let code):
            MarkdownMermaidIsland(code: code)
        }
    }
}

struct MarkdownInlineText: View {
    let spans: [MdInline]
    let size: CGFloat
    let weight: Font.Weight
    let color: Color
    let link: Color
    let codeBg: Color
    let codeFg: Color
    let scale: CGFloat
    var onWorkspaceFile: ((String) -> Void)? = nil
    var fillWidth: Bool = true

    var body: some View {
        Text(attributed)
            .environment(\.openURL, OpenURLAction { url in
                if let path = WorkspaceFileLink.path(from: url) {
                    onWorkspaceFile?(path)
                    return .handled
                }
                return .systemAction
            })
            .lineSpacing(max(MarkdownBlocks.bodyLineHeight(size) - size, 0))
            .frame(maxWidth: fillWidth ? .infinity : nil, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var attributed: AttributedString {
        var out = AttributedString()
        let paragraph = NSMutableParagraphStyle()
        // Word wrap keeps Latin tokens intact; CJK still breaks between glyphs.
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.lineBreakStrategy = .standard
        for span in spans {
            var piece: AttributedString
            switch span {
            case .text(let t):
                piece = AttributedString(t)
                piece.font = Font(markdownUIFont(size: size, weight: weight))
                piece.foregroundColor = color
            case .bold(let t):
                piece = AttributedString(t)
                piece.font = Font(markdownUIFont(size: size, weight: .semibold))
                piece.foregroundColor = color
            case .italic(let t):
                piece = AttributedString(t)
                piece.font = Font(markdownUIFont(size: size, weight: weight, italic: true))
                piece.foregroundColor = color
            case .code(let t):
                // SwiftUI Text drops NSTextAttachment, so an image chip renders as nothing.
                piece = AttributedString(t)
                piece.font = Font(markdownUIFont(size: MarkdownBlocks.inlineCodeSize * scale, weight: .regular, mono: true))
                piece.foregroundColor = codeFg
                piece.backgroundColor = codeBg
            case .link(let label, let href):
                piece = AttributedString(label)
                piece.font = Font(markdownUIFont(size: size, weight: weight))
                piece.foregroundColor = link
                if let url = URL(string: href) {
                    piece.link = url
                }
            }
            var paragraphAttrs = AttributeContainer()
            paragraphAttrs.paragraphStyle = paragraph
            piece.mergeAttributes(paragraphAttrs)
            out.append(piece)
        }
        return out
    }
}

private struct TableWidthKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

struct NativeMarkdownTable: View {
    let head: [[MdInline]]
    let rows: [[[MdInline]]]
    let scale: CGFloat
    let fg: Color
    let border: Color
    let link: Color
    let codeBg: Color
    let codeFg: Color
    var onWorkspaceFile: ((String) -> Void)? = nil
    @State private var available: CGFloat = 0

    var body: some View {
        let cols = max(head.count, rows.map(\.count).max() ?? 0)
        let pad = MarkdownBlocks.tableCellPadH * 2
        let fontSize = MarkdownBlocks.tableSize * scale
        let preferred = (0..<cols).map { c in
            let headW = c < head.count ? measure(MarkdownBlocks.plainText(head[c]), size: fontSize, bold: true) : 0
            let bodyW = rows.map { row in c < row.count ? measure(MarkdownBlocks.plainText(row[c]), size: fontSize, bold: false) : 0 }.max() ?? 0
            return max(headW, bodyW) + pad
        }
        let minWidths = (0..<cols).map { c in
            func longest(_ spans: [MdInline], bold: Bool) -> CGFloat {
                let tokens = MarkdownBlocks.plainText(spans).split(whereSeparator: \.isWhitespace).map(String.init)
                let parts = tokens.isEmpty ? [" "] : tokens
                return parts.map { measure(MarkdownBlocks.tableUnbreakableSample($0), size: fontSize, bold: bold) }.max() ?? 0
            }
            let headMin = c < head.count ? longest(head[c], bold: true) : 0
            let bodyMin = rows.map { row in c < row.count ? longest(row[c], bold: false) : 0 }.max() ?? 0
            return max(headMin, bodyMin, MarkdownBlocks.tableReadableMinWidth(fontSize: fontSize, pad: 0)) + pad
        }
        let layout = MarkdownBlocks.tableColumnLayout(
            preferredWidths: preferred,
            minWidths: minWidths,
            available: MarkdownBlocks.tableContentAvailable(available, columnCount: cols)
        )
        let gridWidth = MarkdownBlocks.tableGridWidth(layout.widths)
        let bounded = available > 0 ? available : gridWidth
        let grid = VStack(alignment: .leading, spacing: 0) {
            gridRow(cells(head, cols: cols), widths: layout.widths, header: true)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                Rectangle().fill(border).frame(height: MarkdownBlocks.tableBorder)
                gridRow(cells(row, cols: cols), widths: layout.widths, header: false)
            }
        }
        .padding(MarkdownBlocks.tableBorder)
        .overlay(Rectangle().stroke(border, lineWidth: MarkdownBlocks.tableBorder))
        .frame(width: layout.horizontalScroll ? gridWidth : bounded, alignment: .leading)

        ZStack(alignment: .topLeading) {
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: 0)
                .background(
                    GeometryReader { g in
                        Color.clear.preference(key: TableWidthKey.self, value: g.size.width)
                    }
                )
            if available > 0 {
                Group {
                    if layout.horizontalScroll {
                        ScrollView(.horizontal, showsIndicators: true) { grid }
                            .frame(width: bounded)
                    } else {
                        grid
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onPreferenceChange(TableWidthKey.self) { w in
            if w > 0, abs(w - available) > 0.5 { available = w }
        }
    }

    private func cells(_ row: [[MdInline]], cols: Int) -> [[MdInline]] {
        (0..<cols).map { $0 < row.count ? row[$0] : [] }
    }

    private func measure(_ text: String, size: CGFloat, bold: Bool) -> CGFloat {
        let font = markdownUIFont(size: size, weight: bold ? .semibold : .regular)
        let bounds = (text as NSString).boundingRect(
            with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: font.lineHeight),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: [.font: font],
            context: nil
        )
        return ceil(bounds.width)
    }

    @ViewBuilder
    private func gridRow(_ row: [[MdInline]], widths: [CGFloat], header: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(Array(row.enumerated()), id: \.offset) { c, cell in
                if c > 0 {
                    Rectangle().fill(border).frame(width: MarkdownBlocks.tableBorder)
                }
                MarkdownInlineText(
                    spans: cell,
                    size: MarkdownBlocks.tableSize * scale,
                    weight: header ? .semibold : .regular,
                    color: fg,
                    link: link,
                    codeBg: codeBg,
                    codeFg: codeFg,
                    scale: scale,
                    onWorkspaceFile: onWorkspaceFile,
                    fillWidth: false
                )
                .padding(.horizontal, MarkdownBlocks.tableCellPadH)
                .padding(.vertical, MarkdownBlocks.tableCellPadV)
                .frame(width: c < widths.count ? widths[c] : 0, alignment: .topLeading)
            }
        }
    }
}

struct MarkdownDocumentView: View {
    let text: String
    var onWorkspaceFile: ((String) -> Void)? = nil

    var body: some View {
        MarkdownBlockColumn(blocks: MarkdownBlocks.parse(text), onWorkspaceFile: onWorkspaceFile)
    }
}

/// Mermaid is the only default WebView island. Frame height is always
/// min(content, cap) in points; `--armada-vh` is the same height in points
/// (WKWebView CSS px == points at initial-scale=1). Never layout the web view
/// at unbounded height.
struct MarkdownMermaidIsland: View {
    let code: String
    @State private var measured: CGFloat = 120
    @State private var expanded = false
    @Environment(\.hub) private var hub

    var body: some View {
        let cap = currentMarkdownSafeMaxHeight()
        let shown = MarkdownBlocks.mermaidIslandHeight(measured, cap: cap)
        VStack(alignment: .leading, spacing: 6) {
            MarkdownWebView(
                text: "```mermaid\n\(code)\n```",
                height: $measured,
                scrollEnabled: measured > shown + 0.5
            )
            .frame(height: shown, alignment: .top)
            .clipped()
            Button {
                expanded = true
            } label: {
                Text("点击放大查看")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(hub.mutedForeground)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("放大流程图")
        }
        .sheet(isPresented: $expanded) {
            MermaidZoomSheet(code: code)
        }
    }
}

private struct MermaidZoomSheet: View {
    let code: String
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject var appearance: Appearance
    @State private var measured: CGFloat = 240

    var body: some View {
        NavigationStack {
            MarkdownWebView(
                text: "```mermaid\n\(code)\n```",
                height: $measured,
                scrollEnabled: true,
                zoomable: true
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(appearance.theme == "light" ? Color.white : Color(hex: 0x0A0A0A))
            .navigationTitle("流程图")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}


func markdownUIFont(size: CGFloat, weight: Font.Weight, italic: Bool = false, mono: Bool = false) -> UIFont {
    let uiWeight: UIFont.Weight
    switch weight {
    case .semibold: uiWeight = .semibold
    case .medium: uiWeight = .medium
    case .bold: uiWeight = .bold
    default: uiWeight = .regular
    }
    let base = mono
        ? UIFont.monospacedSystemFont(ofSize: size, weight: uiWeight)
        : UIFont.systemFont(ofSize: size, weight: uiWeight)
    if italic, let desc = base.fontDescriptor.withSymbolicTraits(.traitItalic) {
        return UIFont(descriptor: desc, size: size)
    }
    return base
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}
