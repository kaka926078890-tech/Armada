import SwiftUI
import WebKit
import UIKit

enum MarkdownHTML {
    /// `--armada-vh` is in this platform's WebView CSS pixels, which are not interchangeable:
    /// Android writes physical pixels (`shownDp * density`) to match the island frame's layout px.
    /// iOS writes points (the island frame height in points). WKWebView uses width=device-width
    /// and initial-scale=1, so 1 CSS px == 1 point. Never pass Android physical pixels into the
    /// iOS CSS variable or the cap and the frame will misalign.
    ///
    /// Remaining WebViews are Mermaid islands only. The native frame height is always
    /// min(content, cap) — never unconstrained wrap content.
    static func mermaidDocument(_ code: String, fontScale: String = "normal", theme: String = "dark", viewportPx: CGFloat? = nil, zoomable: Bool = false) -> String {
        from("```mermaid\n\(code)\n```", fontScale: fontScale, theme: theme, viewportPx: viewportPx, zoomable: zoomable)
    }

    static func from(_ source: String, fontScale: String = "normal", theme: String = "dark", viewportPx: CGFloat? = nil, zoomable: Bool = false) -> String {
        let blocks = MarkdownBlocks.parse(source)
        let inner = MarkdownBlocks.renderArticle(blocks)
        let mermaid = blocks.contains { if case .mermaid = $0 { return true } else { return false } }
        let scale: String
        switch fontScale {
        case "large": scale = "1.25"
        case "xlarge": scale = "1.5"
        default: scale = "1"
        }
        let dark = theme == "dark"
        let fg = dark ? "#fafafa" : "#0a0a0a"
        let heading = dark ? "#fafafa" : "#0a0a0a"
        let muted = dark ? "#a3a3a3" : "#737373"
        let codeBg = dark ? "#171717" : "#f5f5f5"
        let codeFg = dark ? "#fafafa" : "#0a0a0a"
        let border = dark ? "#2a2a2a" : "#e5e5e5"
        let link = dark ? "#599ce7" : "#3b82c4"
        let quote = dark ? "#2a2a2a" : "#e5e5e5"
        let vhDecl: String
        if let viewportPx, viewportPx > 0 {
            vhDecl = "--armada-vh: \(Int(viewportPx.rounded()))px; "
        } else {
            vhDecl = ""
        }
        return """
        <!doctype html><html data-theme="\(dark ? "dark" : "light")"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=\(zoomable ? "5" : "1")\(zoomable ? "" : ", user-scalable=no")">
        <style>
        :root { color-scheme: \(dark ? "dark" : "light"); --md-scale: \(scale); \(vhDecl)}
        html, body { margin: 0; padding: 0; height: auto; max-height: none; overflow: hidden; }
        body {
          font: calc(13px * var(--md-scale))/1.65 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
          color: \(fg);
          word-wrap: break-word;
          overflow-wrap: anywhere;
        }
        .md-viewport { height: auto; max-height: none; overflow-x: auto; overflow-y: visible; -webkit-overflow-scrolling: touch; }
        img, video, canvas { max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); height: auto; }
        h1 { font-size: calc(16px * var(--md-scale)); font-weight: 600; margin: 12px 0 4px; color: \(heading); }
        h2 { font-size: calc(15px * var(--md-scale)); font-weight: 600; margin: 12px 0 4px; color: \(heading); }
        h3 { font-size: calc(14px * var(--md-scale)); font-weight: 500; margin: 12px 0 4px; color: \(heading); }
        p { margin: 0 0 8px; }
        ul, ol { margin: 0 0 8px; padding-left: 20px; }
        li { margin: 2px 0; }
        strong { font-weight: 600; }
        em { font-style: italic; }
        hr { border: none; border-top: 1px solid \(border); margin: 12px 0; }
        blockquote { border-left: 2px solid \(quote); padding-left: 12px; color: \(muted); margin: 0 0 8px; }
        a { color: \(link); text-decoration: none; }
        pre {
          margin: 0 0 8px; padding: 10px; border-radius: 6px;
          background: \(codeBg); color: \(codeFg); overflow: auto; font-size: calc(12px * var(--md-scale));
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          max-width: 100%; max-height: min(720px, var(--armada-vh, 720px));
        }
        pre code { background: none; padding: 0; font-size: calc(12px * var(--md-scale)); }
        code {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: calc(12px * var(--md-scale)); background: \(codeBg); color: \(codeFg); padding: 1px 4px; border-radius: 4px;
        }
        table { border-collapse: collapse; font-size: calc(12px * var(--md-scale)); margin: 0 0 8px; width: 100%; }
        th, td { border: 1px solid \(border); padding: 4px 8px; text-align: left; vertical-align: top; }
        th { font-weight: 600; }
        .wrap { overflow: auto; margin: 0 0 8px; max-width: 100%; max-height: min(720px, var(--armada-vh, 720px)); }
        .mermaid { margin: 0 0 8px; overflow: auto; background: transparent; max-width: 100%; }
        .mermaid svg { display: block; max-width: 100%; width: auto; height: auto; max-height: none; overflow: visible; }
        .mermaid .background { fill: transparent !important; }
        </style></head><body><div class="md-viewport">\(inner)</div>\(mermaid ? Self.mermaidScripts : "")</body></html>
        """
    }

    /// Offline diagram runtime. Keep the script URLs in sync with Android `MarkdownHtml`.
    private static let mermaidScripts = """
    <script src="armada-asset://local/mermaid.min.js"></script>
    <script src="armada-asset://local/mermaid-boot.js"></script>
    """

}



enum WorkspaceFileLink {
    static let scheme = "armada-file"
    private static let previewExts: Set<String> = [
        "md", "markdown", "txt", "json", "csv", "xml", "yaml", "yml", "html", "htm", "log", "toml",
    ]

    static func extOf(_ name: String) -> String {
        let base = name.split { $0 == "/" || $0 == "\\" }.map(String.init).last ?? name
        guard let i = base.lastIndex(of: "."), i > base.startIndex else { return "" }
        return String(base[base.index(after: i)...]).lowercased()
    }

    static func decodeHref(_ href: String) -> String {
        var s = href.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "" }
        if s.lowercased().hasPrefix("\(scheme):") {
            if let r = s.range(of: "p=", options: .backwards) {
                let q = String(s[r.upperBound...]).split(separator: "&").first.map(String.init) ?? ""
                return q.removingPercentEncoding ?? q
            }
            return ""
        }
        if s.lowercased().hasPrefix("file:") {
            s = s.replacingOccurrences(of: "file://", with: "", options: .caseInsensitive)
            s = s.removingPercentEncoding ?? s
            if s.count >= 3, s.hasPrefix("/"), s.dropFirst().first?.isLetter == true, s.dropFirst().dropFirst().first == ":" {
                s.removeFirst()
            }
            return s
        }
        return s.removingPercentEncoding ?? s
    }

    static func looksLike(_ href: String) -> Bool {
        let t = href.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return false }
        let lower = t.lowercased()
        if lower.hasPrefix("http:") || lower.hasPrefix("https:") || lower.hasPrefix("mailto:") || lower.hasPrefix("tel:") || lower.hasPrefix("data:") || lower.hasPrefix("#") {
            return false
        }
        return previewExts.contains(extOf(decodeHref(t)))
    }

    static func rewrite(_ href: String) -> String {
        guard looksLike(href) else { return href }
        let path = decodeHref(href)
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let enc = path.addingPercentEncoding(withAllowedCharacters: allowed) ?? path
        return "\(scheme)://preview?p=\(enc)"
    }

    static func path(from href: String) -> String? {
        guard looksLike(href) else { return nil }
        let p = decodeHref(href).trimmingCharacters(in: .whitespacesAndNewlines)
        return p.isEmpty ? nil : p
    }

    static func path(from url: URL) -> String? {
        if url.scheme?.lowercased() == scheme {
            let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "p" })?.value
            let p = (q ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return p.isEmpty ? nil : p
        }
        return path(from: url.absoluteString)
    }
}

enum MarkdownHeight {
    /// Last content box, not the WKWebView frame. `documentElement.scrollHeight`
    /// tracks the viewport so a later short reply keeps the previous page.
    /// `body.offsetHeight` drops collapsed trailing margin and late reflow.
    /// Trailing script/style (mermaid) have no box, so walk back to the last content block.
    /// Keep in sync with Android `MarkdownHtml.MEASURE_JS` and `mobile/markdown-measure.ts`.
    static let measureJavaScript =
        "(function(){var b=document.body;if(!b)return 1;var root=(b.querySelector&&b.querySelector('.md-viewport'))||b;if(!root.lastElementChild)return 1;var last=root.lastElementChild;while(last&&(last.tagName==='SCRIPT'||last.tagName==='STYLE'))last=last.previousElementSibling;if(!last)return 1;var mb=parseFloat(getComputedStyle(last).marginBottom)||0;var top=(root.getBoundingClientRect&&root.getBoundingClientRect().top)||0;return Math.ceil(Math.max(last.getBoundingClientRect().bottom+mb-top+(root.scrollTop||0),1));})()"

    static func viewportOverflowJavaScript(scrollEnabled: Bool) -> String {
        viewportSizeJavaScript(viewportPx: 0, scrollEnabled: scrollEnabled)
    }

    /// Skip a 0px assignment so a not-yet-laid-out web view cannot hide the text.
    static func viewportSizeJavaScript(viewportPx: CGFloat, scrollEnabled: Bool) -> String {
        let mode = scrollEnabled ? "auto" : "hidden"
        let px = Int(viewportPx.rounded())
        let setVar = px > 0 ? "document.documentElement.style.setProperty('--armada-vh','\(px)px');" : ""
        return "(function(){\(setVar)var v=document.querySelector('.md-viewport');if(!v)return;v.style.overflowY='\(mode)';if('\(mode)'==='hidden')v.scrollTop=0;})()"
    }
}

final class MarkdownMeasuringWebView: WKWebView {
    var onLayoutWidth: ((WKWebView) -> Void)?
    private var lastWidth: CGFloat = -1
    private var lastHeight: CGFloat = -1

    override func layoutSubviews() {
        super.layoutSubviews()
        let w = bounds.width
        let h = bounds.height
        let widthChanged = w > 0 && abs(w - lastWidth) > 0.5
        let heightChanged = h > 0 && abs(h - lastHeight) > 0.5
        guard widthChanged || heightChanged else { return }
        if widthChanged { lastWidth = w }
        if heightChanged { lastHeight = h }
        onLayoutWidth?(self)
    }
}

/// Serves the offline mermaid bundle. `loadHTMLString` cannot load `file:` scripts.
final class MermaidAssetHandler: NSObject, WKURLSchemeHandler {
    private let lock = NSLock()
    private var stopped = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let id = ObjectIdentifier(urlSchemeTask)
        let name = urlSchemeTask.request.url?.lastPathComponent
        let resource: String?
        switch name {
        case "mermaid.min.js": resource = "mermaid.min"
        case "mermaid-boot.js": resource = "mermaid-boot"
        default: resource = nil
        }
        guard let resource,
              let file = Bundle.main.url(forResource: resource, withExtension: "js"),
              let data = try? Data(contentsOf: file),
              let url = urlSchemeTask.request.url else {
            if !isStopped(id) { urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist)) }
            return
        }
        if isStopped(id) { return }
        let headers = ["Content-Type": "application/javascript", "Content-Length": "\(data.count)"]
        guard let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
            if !isStopped(id) { urlSchemeTask.didFailWithError(URLError(.badServerResponse)) }
            return
        }
        if isStopped(id) { return }
        urlSchemeTask.didReceive(resp)
        if isStopped(id) { return }
        urlSchemeTask.didReceive(data)
        if isStopped(id) { return }
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        lock.lock()
        stopped.insert(ObjectIdentifier(urlSchemeTask))
        lock.unlock()
    }

    private func isStopped(_ id: ObjectIdentifier) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped.contains(id)
    }
}

struct MarkdownWebView: UIViewRepresentable {
    let text: String
    @Binding var height: CGFloat
    var onWorkspaceFile: ((String) -> Void)? = nil
    var scrollEnabled: Bool = false
    var zoomable: Bool = false
    @EnvironmentObject var appearance: Appearance

    func makeCoordinator() -> Coord { Coord() }

    func makeUIView(context: Context) -> MarkdownMeasuringWebView {
        let cfg = WKWebViewConfiguration()
        cfg.defaultWebpagePreferences.preferredContentMode = .mobile
        cfg.setURLSchemeHandler(MermaidAssetHandler(), forURLScheme: "armada-asset")
        cfg.userContentController.add(context.coordinator, name: "mermaidDone")
        let w = MarkdownMeasuringWebView(frame: .zero, configuration: cfg)
        w.navigationDelegate = context.coordinator
        w.scrollView.isScrollEnabled = false
        w.scrollView.bounces = false
        w.scrollView.contentInsetAdjustmentBehavior = .never
        w.scrollView.minimumZoomScale = 1
        w.scrollView.maximumZoomScale = 1
        w.isOpaque = false
        w.backgroundColor = .clear
        w.scrollView.backgroundColor = .clear
        w.onLayoutWidth = { web in
            context.coordinator.measureIfReady(web)
        }
        return w
    }

    static func dismantleUIView(_ webView: MarkdownMeasuringWebView, coordinator: Coord) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "mermaidDone")
    }

    func updateUIView(_ webView: MarkdownMeasuringWebView, context: Context) {
        context.coordinator.height = $height
        context.coordinator.onWorkspaceFile = onWorkspaceFile
        // Document stays viewport-sized; scrolling happens inside .md-viewport, not by growing WKWebView.
        webView.scrollView.isScrollEnabled = zoomable || scrollEnabled
        webView.scrollView.bounces = zoomable
        webView.scrollView.minimumZoomScale = 1
        webView.scrollView.maximumZoomScale = zoomable ? 5 : 1
        if !zoomable, webView.scrollView.contentOffset.y != 0 {
            webView.scrollView.setContentOffset(.zero, animated: false)
        }
        context.coordinator.scrollEnabled = scrollEnabled || zoomable
        context.coordinator.zoomable = zoomable
        // Mermaid must paint at its own height. Capping --armada-vh to the first
        // island frame clips the diagram and leaves a blank tail in the grown frame.
        webView.evaluateJavaScript(MarkdownHeight.viewportSizeJavaScript(viewportPx: 0, scrollEnabled: scrollEnabled || zoomable), completionHandler: nil)
        let key = "\(text)|\(appearance.fontScale)|\(appearance.theme)|\(zoomable)"
        if context.coordinator.lastKey != key {
            context.coordinator.lastKey = key
            context.coordinator.pageReady = false
            webView.loadHTMLString(MarkdownHTML.from(text, fontScale: appearance.fontScale, theme: appearance.theme, viewportPx: nil, zoomable: zoomable), baseURL: nil)
        }
    }

    final class Coord: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var lastKey = ""
        var pageReady = false
        var height: Binding<CGFloat> = .constant(120)
        var onWorkspaceFile: ((String) -> Void)?
        var scrollEnabled = false
        var zoomable = false

        func measureIfReady(_ webView: WKWebView) {
            guard pageReady, webView.bounds.width > 0 else { return }
            webView.evaluateJavaScript("window.armadaPinMermaid && window.armadaPinMermaid()", completionHandler: nil)
            webView.evaluateJavaScript(MarkdownHeight.viewportSizeJavaScript(viewportPx: 0, scrollEnabled: scrollEnabled || zoomable), completionHandler: nil)
            webView.evaluateJavaScript(MarkdownHeight.measureJavaScript) { val, _ in
                let h = CGFloat((val as? NSNumber)?.doubleValue ?? 0)
                DispatchQueue.main.async {
                    self.height.wrappedValue = max(h, 1)
                }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            pageReady = true
            measureIfReady(webView)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "mermaidDone", let web = message.webView else { return }
            measureIfReady(web)
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url {
                if let path = WorkspaceFileLink.path(from: url) {
                    onWorkspaceFile?(path)
                    decisionHandler(.cancel)
                    return
                }
                if url.scheme == "http" || url.scheme == "https" {
                    UIApplication.shared.open(url)
                }
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }
    }
}
