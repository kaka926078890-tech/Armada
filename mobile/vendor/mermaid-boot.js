/* Keep initialize options in sync with hub/web/src/components/MermaidChart.tsx */
(function () {
  var root = document.documentElement;
  var dark = !root || root.getAttribute("data-theme") !== "light";
  function notify() {
    try { window.webkit.messageHandlers.mermaidDone.postMessage("ok"); } catch (e) {}
    try {
      if (window.ArmadaMermaid && window.ArmadaMermaid.done) window.ArmadaMermaid.done();
    } catch (e2) {}
  }
  /* mermaid 12 writes width="100%" and no height. Without a viewBox size the
     island CSS can collapse the SVG or shrink it to the first 80px frame. */
  function pinSvg(svg) {
    if (!svg || !svg.viewBox || !svg.viewBox.baseVal) return;
    var box = svg.viewBox.baseVal;
    if (!(box.width > 0) || !(box.height > 0)) return;
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    svg.setAttribute("width", String(box.width));
    svg.setAttribute("height", String(box.height));
    svg.style.maxWidth = "100%";
    svg.style.height = "auto";
    svg.style.maxHeight = "none";
    svg.style.width = "auto";
  }
  function pinAll() {
    var nodes = document.querySelectorAll(".mermaid svg");
    for (var i = 0; i < nodes.length; i++) pinSvg(nodes[i]);
  }
  function go() {
    if (!window.mermaid) { notify(); return; }
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      htmlLabels: false,
      suppressErrorRendering: true,
      theme: dark ? "dark" : "default",
      themeVariables: {
        background: "transparent",
        fontFamily: "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, sans-serif"
      },
      flowchart: { useMaxWidth: true },
      sequence: { useMaxWidth: true }
    });
    Promise.resolve(window.mermaid.run({ querySelector: ".mermaid", suppressErrors: true })).then(function () {
      pinAll();
      notify();
    }, function () {
      pinAll();
      notify();
    });
  }
  go();
})();
