(() => {
  "use strict";

  if (window.__X_FAST_LINK_INSTALLED__) return;
  window.__X_FAST_LINK_INSTALLED__ = true;

  const GMGN_X_FAST_EVENT = "GMGN_X_FAST_OPEN_V2";
  const isGmgnPage = /(^|\.)gmgn\.ai$/i.test(location.hostname);
  let lastRequestUrl = "";
  let lastRequestAt = 0;

  if (isGmgnPage) {
    document.addEventListener(GMGN_X_FAST_EVENT, handleGmgnXFastOpen, true);
  } else {
    window.addEventListener("click", handleXLinkClick, true);
  }

  function handleGmgnXFastOpen(event) {
    const url = normalizeXUrl(event.detail);
    if (url) requestXTab(url);
  }

  function handleXLinkClick(event) {
    if (
      !event.isTrusted ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    const link = findLink(event);
    if (!link) return;

    const url = normalizeXUrl(link.href);
    if (!url) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    requestXTab(url);
  }

  function requestXTab(url) {
    const now = Date.now();
    if (url === lastRequestUrl && now - lastRequestAt < 500) return;
    lastRequestUrl = url;
    lastRequestAt = now;

    try {
      const runtime = globalThis.chrome?.runtime;
      if (typeof runtime?.sendMessage !== "function") return;
      runtime.sendMessage({ type: "OPEN_X_FAST", url }, () => {
        // 读取 lastError 可避免扩展重载或页面关闭时产生未处理的控制台错误。
        void runtime.lastError;
      });
    } catch (_) {
      // 来源页必须保持不动；后台不可用时不再触发页面跳转或 window.open 回退。
    }
  }

  function findLink(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const node of path) {
      if (node instanceof HTMLAnchorElement && node.href) return node;
    }

    const target = event.target instanceof Element ? event.target : null;
    return target?.closest("a[href]") || null;
  }

  function normalizeXUrl(value) {
    try {
      const url = new URL(String(value || ""), location.href);
      if (url.protocol !== "https:") return "";
      if (!/(^|\.)(?:x\.com|twitter\.com)$/i.test(url.hostname)) return "";
      url.hostname = "x.com";
      return url.href;
    } catch (_) {
      return "";
    }
  }
})();
