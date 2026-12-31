// Website chat button. Usage: <script src="https://HOST/widget.js" data-agent="AGENT_ID" async></script>
// It adds one button and, once opened, one iframe. The chat runs inside the iframe, so it can't read
// the page around it and the page can't read the chat.
(function () {
  "use strict";
  var tag = document.currentScript;
  var agent = tag && tag.getAttribute("data-agent");
  if (!agent || window.__siteChat) return;
  window.__siteChat = true;
  var base = new URL(tag.src).origin;

  function start(c) {
    var side = c.position === "left" ? "left" : "right", small = window.matchMedia("(max-width: 520px)");
    var host = document.createElement("div"), root = host.attachShadow({ mode: "open" });
    host.style.cssText = "position:fixed;z-index:2147483000;bottom:0;" + side + ":0;width:0;height:0";
    var css = document.createElement("style");
    css.textContent =
      "button{position:fixed;bottom:20px;" + side + ":20px;width:56px;height:56px;padding:0;border:0;border-radius:50%;cursor:pointer;background:" + c.color + ";color:" + ink(c.color) + ";box-shadow:0 4px 14px rgba(0,0,0,.22);display:grid;place-items:center}" +
      "button:focus-visible{outline:3px solid " + ink(c.color) + ";outline-offset:-6px}" +
      "svg{width:26px;height:26px}" +
      "b{position:absolute;top:-4px;right:-4px;min-width:22px;height:22px;box-sizing:border-box;padding:0 6px;border-radius:11px;background:#b3261e;color:#fff;font:600 13px/22px system-ui,sans-serif}" +
      "b:empty{display:none}" +
      "iframe{position:fixed;bottom:88px;" + side + ":20px;width:390px;height:min(640px,calc(100dvh - 108px));border:0;border-radius:14px;background:#fff;box-shadow:0 10px 40px rgba(0,0,0,.24);color-scheme:light}" +
      "iframe[hidden]{display:none}" +
      "@media (max-width:520px){iframe{inset:0;width:100%;height:100%;border-radius:0}button.open{display:none}}";
    var btn = document.createElement("button"), badge = document.createElement("b"), frame = null;
    btn.type = "button";
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path/></svg>';
    btn.appendChild(badge);
    root.append(css, btn);

    function show(open) {
      if (open && !frame) {
        frame = document.createElement("iframe");
        frame.title = c.title;
        // The path only. A query string can hold private links.
        frame.src = base + "/widget/" + encodeURIComponent(agent) + "#page=" + encodeURIComponent(location.origin + location.pathname);
        root.append(frame);
      }
      if (frame) frame.hidden = !open;
      btn.className = open ? "open" : "";
      btn.setAttribute("aria-expanded", String(open));
      btn.setAttribute("aria-label", c.title);
      btn.querySelector("path").setAttribute("d", open ? "M18 6 6 18M6 6l12 12" : "M21 12a8 8 0 0 1-8 8H4l2-3.5A8 8 0 1 1 21 12Z");
      document.documentElement.style.overflow = open && small.matches ? "hidden" : "";
      if (open) badge.textContent = "";
      tell(open);
      if (open) frame.focus(); else if (frame) btn.focus();
    }
    function tell(open) { if (frame && frame.contentWindow) frame.contentWindow.postMessage({ chat: open ? "opened" : "closed" }, base); }
    btn.onclick = function () { show(!frame || frame.hidden); };
    window.addEventListener("message", function (e) {
      if (!frame || e.source !== frame.contentWindow || e.origin !== base || !e.data) return;
      if (e.data.chat === "close") show(false);
      if (e.data.chat === "ready") tell(!frame.hidden);
      if (e.data.chat === "unread" && frame.hidden) badge.textContent = e.data.count > 9 ? "9+" : e.data.count > 0 ? String(e.data.count) : "";
    });
    show(false);
    document.body.appendChild(host);
  }
  function ink(hex) {
    var l = [1, 3, 5].map(function (i) { var v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.179 ? "#000" : "#fff";
  }
  fetch(base + "/api/v1/widget/" + encodeURIComponent(agent) + "/config")
    .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("This chat isn't available on this website. Check that it is turned on and that this site is on its list.")); })
    .then(function (c) { if (document.body) start(c); else document.addEventListener("DOMContentLoaded", function () { start(c); }); })
    .catch(function (e) { console.warn("[chat] " + e.message); });
})();
