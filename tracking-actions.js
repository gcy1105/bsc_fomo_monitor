"use strict";

(() => {
  if (window.__GMGN_TRACKING_ACTION_COLORS_INSTALLED__) return;
  window.__GMGN_TRACKING_ACTION_COLORS_INSTALLED__ = true;

  const ROW_SELECTOR = '[data-sentry-component="TableItem"]';
  const ACTION_LABELS = {
    build: "建仓",
    add: "加仓",
    reduce: "减仓",
    clear: "清仓",
    "trade-buy": "买入",
    "trade-sell": "卖出",
    trade: "交易",
    "transfer-in": "转入",
    "transfer-out": "转出",
    burn: "销毁"
  };
  const POSITION_ACTIONS = new Set(["build", "add", "reduce", "clear"]);
  const TRACKING_HINTS = new Set([
    ...Object.keys(ACTION_LABELS),
    "trade-buy",
    "trade-sell",
    "trade"
  ]);
  const ATTRIBUTE_ACTIONS = [
    ["build", /(?:^|[^\p{L}])建仓(?:$|[^\p{L}])|open[_ -]?position/iu],
    ["add", /(?:^|[^\p{L}])加仓(?:$|[^\p{L}])|increase[_ -]?position/iu],
    ["reduce", /(?:^|[^\p{L}])减仓(?:$|[^\p{L}])|reduce[_ -]?position/iu],
    ["clear", /(?:^|[^\p{L}])清仓(?:$|[^\p{L}])|close[_ -]?position/iu],
    ["trade-buy", /(?:^|[^\p{L}])买入(?:$|[^\p{L}])|(?:^|[_ -])(?:trade[_ -]?)?buy(?:$|[_ -])/iu],
    ["trade-sell", /(?:^|[^\p{L}])卖出(?:$|[^\p{L}])|(?:^|[_ -])(?:trade[_ -]?)?sell(?:$|[_ -])/iu],
    ["trade", /(?:^|[_ -])(?:swap|trade)(?:$|[_ -])/iu],
    ["transfer-in", /(?:^|[^\p{L}])转入(?:$|[^\p{L}])|transfer[_ -]?in/iu],
    ["transfer-out", /(?:^|[^\p{L}])转出(?:$|[^\p{L}])|transfer[_ -]?out/iu],
    ["burn", /(?:^|[^\p{L}])销毁(?:$|[^\p{L}])|(?:^|[_ -])burn(?:$|[_ -])/iu]
  ];
  const TRACKING_MESSAGE_TYPE = "GMGN_HELPER_TRACKING_ACTIONS_V1";
  const TRACKING_REQUEST_TYPE = "GMGN_HELPER_TRACKING_ACTIONS_REQUEST_V1";
  // 公共 BSC RPC 对突发并发很敏感。限制同时校验数量，避免刷新时几十条记录
  // 一起请求导致随机超时，从而出现“这次有标签、下次刷新又没有”。
  const MAX_CONCURRENT_REQUESTS = 4;
  const RESULT_CACHE_LIMIT = 1000;
  const queue = [];
  const fastHintByTx = new Map();
  const resultCache = new Map();
  const retryCountByStableKey = new Map();
  let activeRequests = 0;
  let scanScheduled = false;

  function isFollowRoute() {
    return location.pathname === "/follow" || location.pathname.startsWith("/follow/");
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      scanRows();
    });
  }

  function scanRows() {
    if (!isFollowRoute()) {
      clearAllMarks();
      return;
    }

    for (const row of document.querySelectorAll(ROW_SELECTOR)) {
      if (!isTrackingRow(row)) continue;
      scanRow(row);
    }
  }

  function isTrackingRow(row) {
    return row instanceof HTMLElement &&
      row.matches(ROW_SELECTOR) &&
      row.querySelector('[data-testid="follow-tracking-row-maker"]') &&
      row.querySelector('[data-testid="follow-tracking-row-symbol"]') &&
      row.querySelector('[data-testid="follow-tracking-row-amount"]');
  }

  function scanRow(row) {
    const embeddedHint = readEmbeddedAction(row);
    const txHash = readRowTxHash(row);
    const bridgeHint = txHash ? (fastHintByTx.get(txHash) || null) : null;
    const amountDirectionHint = readAmountDirection(row);
    // GMGN 接口或行 DOM 的明确动作优先；金额红绿只在没有明确动作时保底，
    // 避免“转出金额为绿色”一类记录被颜色启发式抢先误标为买入。
    const hint = selectPreferredHint([embeddedHint, bridgeHint]) || amountDirectionHint;
    const details = readRowDetails(row, txHash);
    if (!details) {
      clearRowMark(row);
      // 某些 GMGN 虚拟行会先渲染操作类型，稍后才补齐钱包、代币或交易链接。
      // 此时先显示接口/DOM 已明确给出的类型，不让记录整行空白。
      if (hint && ACTION_LABELS[hint]) {
        applyAction(row, hint, "gmgn-data-provisional");
        row.dataset.gmgnTrackingRequestState = "awaiting-details";
      }
      return;
    }

    const stableKey = `${details.chain}:${details.txHash}:${details.wallet}:${details.token}`;
    const key = `${stableKey}:${hint || ""}`;
    if (row.dataset.gmgnTrackingRequestKey === key) return;
    clearRowMark(row);
    row.dataset.gmgnTrackingRequestKey = key;
    const cachedResult = resultCache.get(stableKey);
    if (cachedResult?.action && ACTION_LABELS[cachedResult.action]) {
      row.dataset.gmgnTrackingRequestState = "cached";
      applyAction(row, cachedResult.action, cachedResult.confidence || "cache");
      return;
    }
    if (hint && ACTION_LABELS[hint]) {
      // 第一层：GMGN 接口类型立即显示；第二层：RPC 在后台把买入/卖出
      // 进一步细分为建仓/加仓/减仓/清仓，并可纠正转账提示。
      applyAction(row, hint, POSITION_ACTIONS.has(hint) ? "gmgn-data" : "gmgn-data-provisional");
      row.dataset.gmgnTrackingRequestState = "verifying";
    } else {
      row.dataset.gmgnTrackingRequestState = "queued";
    }
    enqueue(row, key, { ...details, hint, stableKey });
  }

  function selectPreferredHint(hints) {
    const valid = hints.filter((hint) => TRACKING_HINTS.has(hint));
    return valid.find((hint) => POSITION_ACTIONS.has(hint)) ||
      valid.find((hint) => hint === "trade-buy" || hint === "trade-sell") ||
      valid.find((hint) => hint === "trade") ||
      valid[0] ||
      null;
  }

  function readEmbeddedAction(row) {
    const candidates = [row];
    candidates.push(...row.querySelectorAll(
      "[data-action], [data-operation], [data-type], [data-event-type], " +
      "[data-action-type], [data-operation-type], [data-activity-type], [data-tx-type], [data-side], " +
      "[data-testid*='action'], [data-testid*='operation'], [data-testid*='event']"
    ));

    const hints = [];
    for (const node of candidates) {
      const values = [
        node.getAttribute("data-action"),
        node.getAttribute("data-operation"),
        node.getAttribute("data-type"),
        node.getAttribute("data-event-type"),
        node.getAttribute("data-action-type"),
        node.getAttribute("data-operation-type"),
        node.getAttribute("data-activity-type"),
        node.getAttribute("data-tx-type"),
        node.getAttribute("data-side"),
        node.getAttribute("data-testid"),
        node.matches("[data-testid*='action'], [data-testid*='operation'], [data-testid*='event']")
          ? node.getAttribute("aria-label")
          : null,
        node.matches("[data-testid*='action'], [data-testid*='operation'], [data-testid*='event']")
          ? node.getAttribute("title")
          : null
      ].filter(Boolean);
      for (const value of values) {
        const match = ATTRIBUTE_ACTIONS.find(([, pattern]) => pattern.test(value));
        if (match) hints.push(match[0]);
      }
    }
    return selectPreferredHint(hints);
  }

  function readAmountDirection(row) {
    const amountCell = row.querySelector('[data-testid="follow-tracking-row-amount"]');
    if (!(amountCell instanceof HTMLElement)) return null;

    const candidates = [amountCell, ...amountCell.querySelectorAll("span,div")];
    for (const node of candidates) {
      if (!(node instanceof HTMLElement)) continue;
      const semantic = [
        node.getAttribute("data-side"),
        node.getAttribute("data-direction"),
        node.getAttribute("data-type"),
        node.getAttribute("class")
      ].filter(Boolean).join(" ");
      const semanticMatch = ATTRIBUTE_ACTIONS.find(([action, pattern]) => (
        (action === "trade-buy" || action === "trade-sell") && pattern.test(semantic)
      ));
      if (semanticMatch) return semanticMatch[0];

      const color = getComputedStyle(node).color.match(/rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/i);
      if (!color) continue;
      const red = Number(color[1]);
      const green = Number(color[2]);
      const blue = Number(color[3]);
      if (green >= red + 28 && green >= blue + 18) return "trade-buy";
      if (red >= green + 28 && red >= blue + 18) return "trade-sell";
    }

    // 追踪接口与颜色语义都尚未到达时，至少先明确这是一条交易记录，
    // 避免首屏出现无标签空白；RPC 或接口提示到达后会立刻覆盖为精确类型。
    return amountCell.textContent?.trim() ? "trade" : null;
  }

  function readRowTxHash(row) {
    const txLink = row.querySelector(
      'a[href*="scan.com/tx/"], a[href*="bscscan.com/tx/"], a[href*="/tx/"]'
    );
    const txUrl = toUrl(txLink?.getAttribute("href"));
    const txParts = txUrl?.pathname.split("/").filter(Boolean) || [];
    const txIndex = txParts.indexOf("tx");
    const txHash = txParts[txIndex + 1]?.toLowerCase();
    return isTxHash(txHash) ? txHash : null;
  }

  function readRowDetails(row, knownTxHash = null) {
    const tokenLink = row.matches('a[href*="/token/"]')
      ? row
      : row.querySelector('a[href*="/token/"]');
    const tokenUrl = toUrl(tokenLink?.getAttribute("href"));
    const walletLink = row.querySelector('a[href*="/address/"]');
    const walletUrl = toUrl(walletLink?.getAttribute("href"));
    if (!tokenUrl || !walletUrl || !knownTxHash) return null;

    const tokenParts = tokenUrl.pathname.split("/").filter(Boolean);
    const walletParts = walletUrl.pathname.split("/").filter(Boolean);
    const tokenIndex = tokenParts.indexOf("token");
    const walletIndex = walletParts.indexOf("address");
    const chain = tokenIndex > 0 ? tokenParts[tokenIndex - 1].toLowerCase() : "";
    const token = tokenParts[tokenIndex + 1]?.toLowerCase();
    const wallet = walletParts[walletIndex + 1]?.toLowerCase();
    const txHash = knownTxHash;

    if (chain !== "bsc" || !isAddress(token) || !isAddress(wallet) || !isTxHash(txHash)) {
      return null;
    }
    return { chain, token, wallet, txHash };
  }

  function toUrl(value) {
    if (!value) return null;
    try {
      return new URL(value, location.href);
    } catch (_) {
      return null;
    }
  }

  function isAddress(value) {
    return /^0x[0-9a-f]{40}$/i.test(value || "");
  }

  function isTxHash(value) {
    return /^0x[0-9a-f]{64}$/i.test(value || "");
  }

  function enqueue(row, key, details) {
    queue.push({ row, key, details });
    drainQueue();
  }

  function drainQueue() {
    while (activeRequests < MAX_CONCURRENT_REQUESTS && queue.length) {
      const task = queue.shift();
      if (!isCurrentTask(task)) continue;
      activeRequests += 1;
      classify(task.details)
        .then((result) => finishTask(task, result))
        .catch(() => finishTask(task, null))
        .finally(() => {
          activeRequests -= 1;
          drainQueue();
        });
    }
  }

  function isCurrentTask({ row, key }) {
    return row.isConnected &&
      isFollowRoute() &&
      row.dataset.gmgnTrackingRequestKey === key;
  }

  function classify(details) {
    return new Promise((resolve) => {
      if (!globalThis.chrome?.runtime?.sendMessage) {
        resolve({ action: null, confidence: "runtime-unavailable", retry: true });
        return;
      }

      try {
        chrome.runtime.sendMessage(
          { type: "CLASSIFY_GMGN_TRACKING_ACTION", ...details },
          (response) => {
            let runtimeError = null;
            try {
              runtimeError = globalThis.chrome?.runtime?.lastError || null;
            } catch (_) {
              runtimeError = new Error("Extension context invalidated");
            }
            if (runtimeError || !response?.ok) {
              resolve({ action: null, confidence: "rpc-unavailable", retry: true });
              return;
            }
            resolve(response);
          }
        );
      } catch (_) {
        resolve({ action: null, confidence: "runtime-error", retry: true });
      }
    });
  }

  function finishTask(task, result) {
    if (!isCurrentTask(task)) return;
    task.row.dataset.gmgnTrackingRequestState = "done";
    if (result?.action && ACTION_LABELS[result.action]) {
      retryCountByStableKey.delete(task.details.stableKey);
      cacheResult(task.details.stableKey, result);
      applyAction(task.row, result.action, result.confidence || "chain");
      return;
    }

    if (result?.retry) {
      task.row.dataset.gmgnTrackingRequestState = "retry";
      const attempts = (retryCountByStableKey.get(task.details.stableKey) || 0) + 1;
      retryCountByStableKey.delete(task.details.stableKey);
      retryCountByStableKey.set(task.details.stableKey, attempts);
      while (retryCountByStableKey.size > RESULT_CACHE_LIMIT) {
        retryCountByStableKey.delete(retryCountByStableKey.keys().next().value);
      }
      const retryDelay = Math.min(12000, 750 * (2 ** Math.min(attempts - 1, 4)));
      setTimeout(() => {
        if (!isCurrentTask(task)) return;
        delete task.row.dataset.gmgnTrackingRequestKey;
        scanRow(task.row);
      }, retryDelay);
    }
  }

  function cacheResult(key, result) {
    resultCache.delete(key);
    resultCache.set(key, {
      action: result.action,
      confidence: result.confidence || "chain"
    });
    while (resultCache.size > RESULT_CACHE_LIMIT) {
      resultCache.delete(resultCache.keys().next().value);
    }
  }

  function receiveFastActions(event) {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (message?.type !== TRACKING_MESSAGE_TYPE || !Array.isArray(message.actions)) return;

    let changed = false;
    for (const item of message.actions) {
      const txHash = String(item?.txHash || "").toLowerCase();
      const hint = String(item?.hint || item?.action || "");
      if (!isTxHash(txHash) || !TRACKING_HINTS.has(hint)) continue;
      fastHintByTx.delete(txHash);
      fastHintByTx.set(txHash, hint);
      changed = true;
    }
    while (fastHintByTx.size > RESULT_CACHE_LIMIT) {
      fastHintByTx.delete(fastHintByTx.keys().next().value);
    }
    if (changed && isFollowRoute()) scanRows();
  }

  function applyAction(row, action, source) {
    row.dataset.gmgnTrackingAction = action;
    row.dataset.gmgnTrackingActionSource = source;
    const amountCell = row.querySelector('[data-testid="follow-tracking-row-amount"]');
    if (amountCell) amountCell.dataset.gmgnActionLabel = ACTION_LABELS[action];
  }

  function clearRowMark(row) {
    for (const node of row.querySelectorAll("[data-gmgn-action-label]")) {
      delete node.dataset.gmgnActionLabel;
    }
    delete row.dataset.gmgnTrackingAction;
    delete row.dataset.gmgnTrackingActionSource;
    delete row.dataset.gmgnTrackingRequestKey;
    delete row.dataset.gmgnTrackingRequestState;
  }

  function clearAllMarks() {
    queue.length = 0;
    for (const row of document.querySelectorAll("[data-gmgn-tracking-action], [data-gmgn-tracking-request-key]")) {
      clearRowMark(row);
    }
  }

  const observer = new MutationObserver(scheduleScan);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      "href",
      "title",
      "aria-label",
      "data-action",
      "data-operation",
      "data-type",
      "data-event-type",
      "data-action-type",
      "data-operation-type",
      "data-activity-type",
      "data-tx-type",
      "data-side",
      "data-direction",
      "class",
      "style"
    ]
  });
  addEventListener("message", receiveFastActions, false);
  window.postMessage({ type: TRACKING_REQUEST_TYPE }, location.origin);
  addEventListener("popstate", scheduleScan, true);
  addEventListener("hashchange", scheduleScan, true);
  setInterval(scheduleScan, 1200);
  scheduleScan();
})();
