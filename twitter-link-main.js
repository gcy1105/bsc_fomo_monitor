(() => {
  "use strict";

  if (window.__GMGN_X_FAST_MAIN_INSTALLED__) return;
  window.__GMGN_X_FAST_MAIN_INSTALLED__ = true;

  const GMGN_X_FAST_EVENT = "GMGN_X_FAST_OPEN_V2";

  // content.js 的 window 捕获监听必须先有机会处理“推特监控正文快捷搜索”；
  // 其余 X 入口到达 document 捕获阶段后，再阻止 GMGN 的目标/冒泡处理器。
  document.addEventListener("click", handleGmgnXLinkClick, true);

  function handleGmgnXLinkClick(event) {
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

    // 在 GMGN 自己的 React/onclick 处理器之前取消原点击，避免来源页跳转或
    // window.open 与扩展后台打开的标签形成重复导航。
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    document.dispatchEvent(new CustomEvent(GMGN_X_FAST_EVENT, { detail: url }));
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
      const url = new URL(value, location.href);
      if (url.protocol !== "https:") return "";
      if (!/(^|\.)(?:x\.com|twitter\.com)$/i.test(url.hostname)) return "";
      url.hostname = "x.com";
      return url.href;
    } catch (_) {
      return "";
    }
  }
})();
