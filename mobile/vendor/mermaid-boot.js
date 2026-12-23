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
  /* mermaid 12 writes width="100%" and no height. Pin a pixel size from the
     viewBox, scaled to the island width, so the SVG keeps its aspect ratio
     and the native frame can follow the painted height. */
  function pinSvg(svg) {
    if (!svg || !svg.viewBox || !svg.viewBox.baseVal) return;
    var box = svg.viewBox.baseVal;
    if (!(box.width > 0) || !(box.height > 0)) return;
    var parent = svg.parentElement;
    var avail = 0;
    if (parent && parent.clientWidth > 0) avail = parent.clientWidth;
    else if (root && root.clientWidth > 0) avail = root.clientWidth;
    var w = box.width;
    if (avail > 0 && w > avail) w = avail;
    var h = box.height * (w / box.width);
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
    svg.style.width = w + "px";
    svg.style.height = h + "px";
    svg.style.maxWidth = "100%";
    svg.style.maxHeight = "none";
  }
  function pinAll() {
    var nodes = document.querySelectorAll(".mermaid svg");
    for (var i = 0; i < nodes.length; i++) pinSvg(nodes[i]);
  }
  window.armadaPinMermaid = pinAll;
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
