(() => {
  "use strict";

  if (window.__GMGN_WALLET_SOURCE_STATS_INSTALLED__) return;
  window.__GMGN_WALLET_SOURCE_STATS_INSTALLED__ = true;

  const PANEL_ID = "gmgn-fomo-wallet-stats";
  const CURRENT_TRIGGER_ID = "gmgn-fomo-current-trigger";
  const CURRENT_OVERLAY_ID = "gmgn-fomo-current-overlay";
  const CURRENT_PANEL_ID = "gmgn-fomo-current-panel";
  const HISTORY_OVERLAY_ID = "gmgn-fomo-history-overlay";
  const HISTORY_PANEL_ID = "gmgn-fomo-history-panel";
  const HOLDER_STATS_MESSAGE = "GMGN_HELPER_HOLDER_STATS_V1";
  const FOMO_RECORD_MESSAGE = "RECORD_GMGN_FOMO_APPEARANCES";
  const FOMO_HISTORY_MESSAGE = "GET_GMGN_FOMO_HISTORY";
  const FOMO_TOKEN_WALLETS_MESSAGE = "GET_GMGN_FOMO_TOKEN_WALLETS";
  const CHAIN_REQUEST_TIMEOUT_MS = 5000;
  const FOMO_OFFICIAL_SOURCE = "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f";
  const SOURCE_HEADER_PATTERN = /^(?:资金来源(?:\s*\/\s*(?:转入金额|TF\s*时间))?|来源(?:\s*\/\s*TF\s*时间)?|Source(?:\s*of\s*funds)?(?:\s*\/\s*(?:transfer\s*in|TF\s*time))?)$/i;
  const MODE_PATTERN = /^(?:交易者|Traders?|持有(?:人|者)|Holders?)(?:\s|$)/i;
  const HOLDER_CELL_SELECTOR = '[data-testid="table-cell-holder"]';
  const EVM_FULL_PATTERN = /0x[a-f0-9]{40}/i;
  const EVM_SHORT_PATTERN = /0x[a-f0-9]{2,}(?:\.{2,}|…)[a-f0-9]{3,}/i;
  const BASE58_SHORT_PATTERN = /[1-9A-HJ-NP-Za-km-z]{3,}(?:\.{2,}|…)[1-9A-HJ-NP-Za-km-z]{3,}/;
  const state = {
    routeKey: "",
    tableRoot: null,
    anchor: null,
    remoteByRoute: new Map(),
    chainByToken: new Map(),
    chainRequestInFlight: false,
    chainRequestSequence: 0,
    chainRequestTimeout: 0,
    chainInterval: 0,
    scanTimer: 0,
    interval: 0,
    observer: null,
    historyRequestSequence: 0,
    contextInvalidated: false
  };

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function stopAfterContextInvalidation() {
    if (state.contextInvalidated) return;
    state.contextInvalidated = true;
    window.clearTimeout(state.scanTimer);
    window.clearInterval(state.interval);
    window.clearInterval(state.chainInterval);
    window.clearTimeout(state.chainRequestTimeout);
    state.scanTimer = 0;
    state.interval = 0;
    state.chainInterval = 0;
    state.chainRequestTimeout = 0;
    state.chainRequestInFlight = false;
    state.chainRequestSequence += 1;
    state.observer?.disconnect();
    state.observer = null;
    removePanel();
  }

  function sendExtensionMessage(message, callback) {
    if (state.contextInvalidated) return false;
    try {
      const runtime = globalThis.chrome?.runtime;
      if (typeof runtime?.sendMessage !== "function") return false;
      runtime.sendMessage(message, (response) => {
        try {
          if (runtime.lastError) return;
          callback?.(response);
        } catch (error) {
          if (/extension context invalidated/i.test(String(error?.message || error))) {
            stopAfterContextInvalidation();
          }
        }
      });
      return true;
    } catch (error) {
      if (/extension context invalidated/i.test(String(error?.message || error))) {
        stopAfterContextInvalidation();
      }
      return false;
    }
  }

  function isVisible(element) {
    if (!(element instanceof Element) || !element.isConnected) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function isTokenDetailRoute() {
    const path = location.pathname.toLowerCase();
    return /\/(?:token|pair)\//.test(path);
  }

  function elementOwnText(element) {
    if (!(element instanceof Element)) return "";
    let value = "";
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) value += ` ${node.nodeValue || ""}`;
    }
    return normalizeText(value);
  }

  function findVisibleExact(pattern, root = document) {
    const matches = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let current = walker.currentNode;
    while (current) {
      if (current instanceof Element && pattern.test(elementOwnText(current)) && isVisible(current)) {
        matches.push(current);
      }
      current = walker.nextNode();
    }
    return matches;
  }

  function extractWalletKey(element) {
    if (!(element instanceof Element)) return "";

    const attributeValues = [
      element.getAttribute("data-address"),
      element.getAttribute("data-wallet-address"),
      element.getAttribute("data-account"),
      element.getAttribute("href")
    ].filter(Boolean);

    for (const value of attributeValues) {
      const decoded = (() => {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      })();
      const evm = decoded.match(EVM_FULL_PATTERN)?.[0];
      if (evm) return evm.toLowerCase();

      const pathAddress = decoded.match(/\/(?:address|wallet|account)\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/i)?.[1];
      if (pathAddress) return pathAddress;
    }

    const text = normalizeText(element.textContent);
    const full = text.match(EVM_FULL_PATTERN)?.[0];
    if (full) return full.toLowerCase();
    const shortEvm = text.match(EVM_SHORT_PATTERN)?.[0];
    if (shortEvm) return shortEvm.toLowerCase().replace(/…/g, "...");
    const shortBase58 = text.match(BASE58_SHORT_PATTERN)?.[0];
    return shortBase58 ? shortBase58.replace(/…/g, "...") : "";
  }

  function collectWalletSeeds(root) {
    if (!(root instanceof Element) && root !== document) return [];
    const seeds = [];
    const seen = new Set();
    const selectors = [
      "a[href*='/address/']",
      "a[href*='/wallet/']",
      "a[href*='/account/']",
      "[data-address]",
      "[data-wallet-address]",
      "[data-account]"
    ];

    for (const element of root.querySelectorAll(selectors.join(","))) {
      const key = extractWalletKey(element);
      if (!key || seen.has(element)) continue;
      seen.add(element);
      seeds.push({ element, key });
    }

    if (seeds.length) return seeds;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const text = normalizeText(node.nodeValue);
        return EVM_FULL_PATTERN.test(text) || EVM_SHORT_PATTERN.test(text) || BASE58_SHORT_PATTERN.test(text)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      }
    });
    let node = walker.nextNode();
    while (node) {
      const element = node.parentElement;
      const key = extractWalletKey(element);
      if (element && key && !seen.has(element)) {
        seen.add(element);
        seeds.push({ element, key });
      }
      node = walker.nextNode();
    }
    return seeds;
  }

  function countDistinctWallets(root) {
    return new Set(collectWalletSeeds(root).map((item) => item.key)).size;
  }

  function findGmgnHolderRow(holderCell, tableRoot) {
    if (!(holderCell instanceof Element)) return null;
    const semanticRow = holderCell.closest("tr,[role='row'],[data-row-key],[data-index]");
    if (semanticRow && tableRoot.contains(semanticRow)) return semanticRow;

    let current = holderCell;
    for (let depth = 0; current && current !== tableRoot && depth < 8; depth += 1) {
      const parent = current.parentElement;
      if (!parent) break;
      const directHolderCell = Array.from(parent.children).some((child) => (
        child === holderCell || child.matches?.(HOLDER_CELL_SELECTOR) || child.contains(holderCell)
      ));
      if (directHolderCell && parent.children.length >= 5) return parent;
      current = parent;
    }
    return null;
  }

  function findTableRoot() {
    const headers = findVisibleExact(SOURCE_HEADER_PATTERN);
    let best = null;
    let bestDepth = Number.POSITIVE_INFINITY;
    let bestGmgnCount = 0;
    let bestFallbackCount = 0;

    for (const header of headers) {
      let current = header.parentElement;
      let depth = 0;
      while (current && current !== document.body && depth < 12) {
        const gmgnHolderCells = current.querySelectorAll(HOLDER_CELL_SELECTOR).length;
        const fallbackCount = gmgnHolderCells ? 0 : countDistinctWallets(current);
        const betterGmgnRoot = gmgnHolderCells > bestGmgnCount || (
          gmgnHolderCells > 0 && gmgnHolderCells === bestGmgnCount && depth < bestDepth
        );
        const betterFallbackRoot = bestGmgnCount === 0 && fallbackCount > 0 && (
          fallbackCount > bestFallbackCount || (fallbackCount === bestFallbackCount && depth < bestDepth)
        );
        if (betterGmgnRoot || betterFallbackRoot) {
          best = { root: current, header };
          bestDepth = depth;
          bestGmgnCount = gmgnHolderCells;
          bestFallbackCount = fallbackCount;
        }
        current = current.parentElement;
        depth += 1;
      }
    }

    return best;
  }

  function findWalletRow(seed, tableRoot) {
    const semanticRow = seed.closest("tr,[role='row'],[data-row-key],[data-index]");
    if (semanticRow && tableRoot.contains(semanticRow)) return semanticRow;

    let current = seed;
    let best = seed.parentElement || seed;
    for (let depth = 0; current && current !== tableRoot && depth < 12; depth += 1) {
      const walletCount = countDistinctWallets(current);
      if (walletCount > 1) break;
      if (walletCount === 1) best = current;
      current = current.parentElement;
    }
    return best instanceof Element ? best : null;
  }

  function collectRows(tableRoot) {
    const rows = new Map();

    for (const holderCell of tableRoot.querySelectorAll(HOLDER_CELL_SELECTOR)) {
      const key = extractWalletKey(holderCell);
      if (!key || rows.has(key)) continue;
      const row = findGmgnHolderRow(holderCell, tableRoot);
      if (row) rows.set(key, row);
    }

    if (rows.size) return rows;

    for (const { element, key } of collectWalletSeeds(tableRoot)) {
      const row = findWalletRow(element, tableRoot);
      if (row && tableRoot.contains(row) && !rows.has(key)) rows.set(key, row);
    }
    return rows;
  }

  function canonicalModeName(value) {
    const text = normalizeText(value);
    if (/^(?:持有(?:人|者)|Holders?)(?:\s|$)/i.test(text)) return "holders";
    if (/^(?:交易者|Traders?)(?:\s|$)/i.test(text)) return "traders";
    return "";
  }

  function activeModeName(tableRoot) {
    const activeSelectors = [
      "[role='tab'][aria-selected='true']",
      "[role='tab'][data-state='active']",
      "[data-state='active']"
    ];
    for (const element of document.querySelectorAll(activeSelectors.join(","))) {
      const text = normalizeText(elementOwnText(element) || element.textContent);
      const mode = canonicalModeName(text);
      if (mode && isVisible(element)) return mode;
    }

    const labels = findVisibleExact(MODE_PATTERN);
    let closest = null;
    let closestDistance = Number.POSITIVE_INFINITY;
    for (const label of labels) {
      let current = tableRoot;
      let distance = 0;
      while (current && !current.contains(label) && distance < 15) {
        current = current.parentElement;
        distance += 1;
      }
      if (current && distance < closestDistance) {
        closest = label;
        closestDistance = distance;
      }
    }
    return canonicalModeName(closest?.textContent) || "wallets";
  }

  function routeKeyFor(tableRoot) {
    return `${location.pathname}|${activeModeName(tableRoot)}`;
  }

  function currentRemoteStats() {
    return state.remoteByRoute.get(location.pathname.toLowerCase()) || null;
  }

  function currentTokenAddress() {
    return location.pathname.match(/\/(?:bsc)\/(?:token|pair)\/(0x[0-9a-f]{40})(?:\/|$)/i)?.[1]?.toLowerCase() || "";
  }

  function currentChainStats() {
    return state.chainByToken.get(currentTokenAddress()) || null;
  }

  function normalizedRawTokenAmount(value) {
    const text = String(value ?? "").trim();
    return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, "") : "";
  }

  function normalizedTokenDecimals(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 && number <= 255 ? number : null;
  }

  function sanitizeTokenSymbol(value) {
    const raw = String(value ?? "");
    if (raw.includes("\\")
      || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(raw)) return "";
    const symbol = raw.normalize("NFKC").replace(/\s+/gu, " ").trim();
    if (!symbol || symbol.length > 16 || /^0x[0-9a-f]+$/iu.test(symbol)) return "";
    return symbol;
  }

  function formatRawTokenQuantityCompact(rawValue, decimals) {
    const raw = normalizedRawTokenAmount(rawValue);
    const normalizedDecimals = normalizedTokenDecimals(decimals);
    if (!raw || normalizedDecimals === null) return "--";

    const padded = raw.padStart(normalizedDecimals + 1, "0");
    const integer = (normalizedDecimals > 0 ? padded.slice(0, -normalizedDecimals) : padded)
      .replace(/^0+(?=\d)/u, "") || "0";
    const fraction = normalizedDecimals > 0
      ? padded.slice(-normalizedDecimals).replace(/0+$/u, "")
      : "";
    const units = [[15, "Q"], [12, "T"], [9, "B"], [6, "M"], [3, "K"]];

    for (const [power, suffix] of units) {
      if (integer.length <= power) continue;
      const whole = integer.slice(0, -power);
      const compactFraction = `${integer.slice(-power)}${fraction}`.slice(0, 2).replace(/0+$/u, "");
      return `${whole}${compactFraction ? `.${compactFraction}` : ""}${suffix}`;
    }

    if (!fraction) return integer;
    return `${integer}.${fraction.slice(0, 4).replace(/0+$/u, "")}`.replace(/\.$/u, "");
  }

  function normalizeChainSnapshot(response) {
    if (!response || response.ok !== true) return null;
    const item = response.item && typeof response.item === "object" ? response.item : null;
    const wallets = [];
    const rawWallets = Array.isArray(item?.officialWallets) ? item.officialWallets : item?.wallets;
    for (const raw of Array.isArray(rawWallets) ? rawWallets : []) {
      const address = String(raw?.address || "").toLowerCase();
      const percentage = Number(raw?.percentage);
      if (!/^0x[0-9a-f]{40}$/.test(address)
        || raw?.verificationSource !== "bsc-official-transfer"
        || !Number.isFinite(percentage)
        || percentage < 0) continue;
      let balancePositive = false;
      try {
        balancePositive = BigInt(raw?.balance || 0) > 0n;
      } catch {}
      const currentHolding = typeof raw?.currentHolding === "boolean"
        ? raw.currentHolding
        : (balancePositive || percentage > 0);
      wallets.push({
        address,
        balance: normalizedRawTokenAmount(raw?.balance),
        officialBalance: normalizedRawTokenAmount(raw?.officialBalance),
        exitedBalance: normalizedRawTokenAmount(raw?.exitedBalance),
        percentage,
        currentHolding,
        entryAt: Number(raw?.entryAt) > 0 ? Number(raw.entryAt) : null,
        lastOfficialTransferAt: Number(raw?.lastOfficialTransferAt) > 0
          ? Number(raw.lastOfficialTransferAt)
          : (Number(raw?.entryAt) > 0 ? Number(raw.entryAt) : null),
        officialTransferCount: Math.max(1, Number(raw?.officialTransferCount) || 1),
        txHash: /^0x[0-9a-f]{64}$/i.test(String(raw?.txHash || ""))
          ? String(raw.txHash).toLowerCase()
          : "",
        officialPercentage: raw?.officialPercentage != null && raw.officialPercentage !== "" && Number.isFinite(Number(raw.officialPercentage))
          ? Math.max(0, Number(raw.officialPercentage))
          : null,
        entryPercentage: raw?.entryPercentage != null && raw.entryPercentage !== "" && Number.isFinite(Number(raw.entryPercentage))
          ? Math.max(0, Number(raw.entryPercentage))
          : null,
        peakPercentage: raw?.peakPercentage != null && raw.peakPercentage !== "" && Number.isFinite(Number(raw.peakPercentage))
          ? Math.max(0, Number(raw.peakPercentage))
          : null,
        exitedPercentage: raw?.exitedPercentage != null && raw.exitedPercentage !== "" && Number.isFinite(Number(raw.exitedPercentage))
          ? Math.max(0, Number(raw.exitedPercentage))
          : null,
        exitRate: raw?.exitRate != null && raw.exitRate !== "" && Number.isFinite(Number(raw.exitRate))
          ? Math.max(0, Math.min(1, Number(raw.exitRate)))
          : null,
        exitKnown: raw?.exitKnown === true,
        walletType: String(raw?.walletType || ""),
        withinPrimaryWindow: raw?.withinPrimaryWindow === true,
        withinConfirmationWindow: raw?.withinConfirmationWindow === true
      });
    }
    const currentWallets = wallets.filter((wallet) => wallet.currentHolding === true);
    const rowShare = currentWallets.reduce((sum, wallet) => sum + wallet.percentage, 0);
    const explicitShare = item?.holdingShare != null ? Number(item.holdingShare) : Number(item?.trackedShare);
    // 钱包明细和顶部汇总必须来自同一份快照。只要响应里已有明细行，顶部
    // 就直接求和，不能再读取另一份可能滞后的 aggregate 字段。
    const share = wallets.length
      ? Math.max(0, rowShare)
      : (Number.isFinite(explicitShare) ? Math.max(0, explicitShare) : 0);
    const explicitExitedShare = item?.exitedShare != null ? Number(item.exitedShare) : Number.NaN;
    const rowsHaveExitSnapshot = wallets.length > 0 && wallets.every((wallet) => wallet.exitKnown === true);
    const exitedShare = rowsHaveExitSnapshot
      ? wallets.reduce((sum, wallet) => sum + Number(wallet.exitedPercentage || 0), 0)
      : (Number.isFinite(explicitExitedShare) ? Math.max(0, explicitExitedShare) : null);
    return {
      ready: true,
      status: String(response.status || ""),
      observedAt: Number(response.observedAt) || Date.now(),
      pendingCount: Math.max(0, Number(item?.pendingCount) || 0),
      decimals: normalizedTokenDecimals(item?.decimals),
      symbol: sanitizeTokenSymbol(item?.symbol),
      wallets,
      count: currentWallets.length,
      totalCount: Math.max(wallets.length, Number(item?.officialCount) || 0),
      exitedCount: Math.max(0, Number(item?.exitedCount) || wallets.filter((wallet) => Number(wallet.exitRate) > 0).length),
      exitedShare,
      share
    };
  }

  function pollCurrentToken() {
    if (state.contextInvalidated || state.chainRequestInFlight || !isTokenDetailRoute()) return;
    const token = currentTokenAddress();
    if (!token) return;
    const requestSequence = state.chainRequestSequence += 1;
    state.chainRequestInFlight = true;
    window.clearTimeout(state.chainRequestTimeout);
    state.chainRequestTimeout = window.setTimeout(() => {
      if (requestSequence !== state.chainRequestSequence) return;
      state.chainRequestTimeout = 0;
      state.chainRequestInFlight = false;
    }, CHAIN_REQUEST_TIMEOUT_MS);
    const sent = sendExtensionMessage({ type: FOMO_TOKEN_WALLETS_MESSAGE, token }, (response) => {
      if (requestSequence !== state.chainRequestSequence) return;
      window.clearTimeout(state.chainRequestTimeout);
      state.chainRequestTimeout = 0;
      state.chainRequestInFlight = false;
      const snapshot = normalizeChainSnapshot(response);
      if (!snapshot) return;
      state.chainByToken.set(token, snapshot);
      if (state.chainByToken.size > 8) state.chainByToken.delete(state.chainByToken.keys().next().value);
      renderCurrentWalletList();
      scheduleScan(0);
    });
    if (!sent) {
      window.clearTimeout(state.chainRequestTimeout);
      state.chainRequestTimeout = 0;
      state.chainRequestInFlight = false;
    }
  }

  function routeTokenAddress(route) {
    return String(route || "").match(/\/(?:bsc)\/(?:token|pair)\/(0x[0-9a-f]{40})(?:\/|$)/i)?.[1]?.toLowerCase() || "";
  }

  function isStrictFomoVerificationSource(value) {
    return value === "gmgn-wallet-activity" || value === "chain-official-transfer+gmgn-top100";
  }

  function aggregateRemoteSnapshot(data) {
    const holders = Array.isArray(data.holders) ? data.holders : [];
    let fomoCount = 0;
    let fomoShare = 0;
    let shareKnown = true;
    let unresolved = 0;
    const confirmedFomoWallets = [];

    for (const holder of holders) {
      const address = String(holder?.address || "").toLowerCase();
      // 只接受 GMGN wallet_activity 返回的完整四元组证据；Top100 图标、标签、
      // 最近转入提示以及后台 RPC 猜测都不能把地址提升为 FOMO。
      const strictOfficialEvidence = holder?.status === true
        && holder?.noBuy === true
        && holder?.excludedLiquidityPool !== true
        && String(holder?.sourceAddress || "").toLowerCase() === FOMO_OFFICIAL_SOURCE
        && isStrictFomoVerificationSource(holder?.verificationSource);
      const status = strictOfficialEvidence
        ? true
        : (holder?.status === false || holder?.noBuy !== true || holder?.excludedLiquidityPool === true ? false : null);
      const needsVerification = status == null && /^0x[0-9a-f]{40}$/.test(address);
      if (needsVerification) unresolved += 1;

      // 严格只统计已经确认的“官方分发合约 -> 当前持有人”。页面的 FOMO
      // 名称、图标和 marker 只表示候选，绝不能在回执返回前先计入。
      if (status !== true) continue;
      fomoCount += 1;
      const percentage = Number(holder?.percentage);
      if (!Number.isFinite(percentage) || percentage < 0) shareKnown = false;
      else fomoShare += percentage;
      if (status === true && /^0x[0-9a-f]{40}$/.test(address)) {
        confirmedFomoWallets.push({
          address,
          percentage: Number.isFinite(percentage) && percentage >= 0 ? percentage : null,
          sourceAddress: FOMO_OFFICIAL_SOURCE,
          verificationSource: holder.verificationSource,
          entryAt: Number(holder?.entryAt) > 0 ? Number(holder.entryAt) : null,
          entryPriceUsd: Number(holder?.entryPriceUsd) > 0 ? Number(holder.entryPriceUsd) : null,
          entryMarketCapUsd: Number(holder?.entryMarketCapUsd) > 0 ? Number(holder.entryMarketCapUsd) : null,
          totalSupply: Number(holder?.totalSupply) > 0 ? Number(holder.totalSupply) : null,
          tokenAmount: Number(holder?.tokenAmount) > 0 ? Number(holder.tokenAmount) : null,
          txHash: /^0x[0-9a-f]{64}$/i.test(String(holder?.txHash || ""))
            ? String(holder.txHash).toLowerCase()
            : "",
          officialTransferCount: Math.max(1, Number(holder?.officialTransferCount) || 1),
          historyComplete: holder?.historyComplete === true,
          entryComplete: holder?.entryComplete === true
        });
      }
    }

    const dataComplete = data.dataComplete === true;
    return {
      fomoCount,
      fomoShare: shareKnown ? fomoShare : null,
      scanned: Math.max(0, Number(data.scanned) || holders.length),
      dataComplete,
      complete: dataComplete && unresolved === 0,
      unresolved,
      identification: dataComplete && unresolved === 0
        ? "official-token-transfer-in"
        : "official-token-transfer-verifying",
      officialSourceAddress: String(data.officialSourceAddress || "").toLowerCase(),
      requestedLimit: Number(data.requestedLimit) || 0,
      tokenMarketCapUsd: Number.isFinite(Number(data.tokenMarketCapUsd)) && Number(data.tokenMarketCapUsd) > 0
        ? Number(data.tokenMarketCapUsd)
        : null,
      tokenPriceUsd: Number.isFinite(Number(data.tokenPriceUsd)) && Number(data.tokenPriceUsd) > 0
        ? Number(data.tokenPriceUsd)
        : null,
      confirmedFomoWallets
    };
  }

  function recordRemoteSnapshot(route, snapshot) {
    const token = routeTokenAddress(route);
    if (!token || snapshot?.dataComplete !== true) return;

    const identity = currentTokenIdentity();

    sendExtensionMessage({
      type: FOMO_RECORD_MESSAGE,
      chain: "bsc",
      token,
      tokenSymbol: snapshot.tokenSymbol || identity.tokenSymbol,
      tokenName: snapshot.tokenName || identity.tokenName,
      observedAt: Date.now(),
      tokenMarketCapUsd: snapshot.tokenMarketCapUsd,
      tokenPriceUsd: snapshot.tokenPriceUsd,
      strictComplete: snapshot.complete === true,
      strictUnresolved: Math.max(0, Number(snapshot.unresolved) || 0),
      appearances: snapshot.confirmedFomoWallets
    }, (response) => {
      if (!response?.ok || !response?.insights) return;
      snapshot.insights = response.insights;
      scheduleScan(0);
    });
  }

  function removePanel() {
    document.getElementById(PANEL_ID)?.remove();
    document.getElementById(CURRENT_TRIGGER_ID)?.remove();
    document.getElementById(CURRENT_OVERLAY_ID)?.remove();
    document.getElementById(HISTORY_OVERLAY_ID)?.remove();
    state.anchor = null;
  }

  function reset(nextRouteKey = "", nextRoot = null) {
    const previousToken = routeTokenAddress(state.routeKey);
    const nextToken = routeTokenAddress(nextRouteKey);
    // 首次扫描会从空 routeKey 建立当前详情页结构，不能因此取消刚刚发出的
    // 首个链上快照请求。只有真正离开当前 CA（或切到另一个 CA）时才作废旧响应。
    if (previousToken && previousToken !== nextToken) {
      state.chainRequestSequence += 1;
      state.chainRequestInFlight = false;
      window.clearTimeout(state.chainRequestTimeout);
      state.chainRequestTimeout = 0;
    }
    state.routeKey = nextRouteKey;
    state.tableRoot = nextRoot;
    removePanel();
  }

  function choosePanelAnchor(tableRoot, header) {
    const activeTabs = Array.from(document.querySelectorAll("[role='tab'][aria-selected='true'],[role='tab'][data-state='active']"))
      .filter((element) => canonicalModeName(element.textContent) === "holders" && isVisible(element));
    if (activeTabs.length) return activeTabs[0];

    const labels = findVisibleExact(MODE_PATTERN).filter((element) => canonicalModeName(elementOwnText(element) || element.textContent) === "holders");
    if (labels.length) {
      let best = labels[0];
      let bestScore = Number.POSITIVE_INFINITY;
      for (const label of labels) {
        let group = label.parentElement;
        let groupDistance = 0;
        while (group && groupDistance < 6) {
          const modeCount = findVisibleExact(MODE_PATTERN, group).length;
          if (modeCount >= 2) break;
          group = group.parentElement;
          groupDistance += 1;
        }
        if (!group || groupDistance >= 6) groupDistance = 20;

        let current = tableRoot;
        let distance = 0;
        while (current && !current.contains(label) && distance < 15) {
          current = current.parentElement;
          distance += 1;
        }
        const score = groupDistance * 20 + distance;
        if (current && score < bestScore) {
          best = label;
          bestScore = score;
        }
      }
      return best;
    }
    return header;
  }

  function chooseCurrentTriggerAnchor(tableRoot) {
    const labels = findVisibleExact(/^(?:钓鱼钱包|Sniper Wallets?)(?:\s*\d+)?$/i)
      .filter((element) => !element.closest(`#${CURRENT_OVERLAY_ID},#${HISTORY_OVERLAY_ID}`));
    if (!labels.length) return null;
    let best = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const label of labels) {
      const clickable = label.closest("button,[role='tab'],[role='button']") || label;
      let current = tableRoot;
      let distance = 0;
      while (current && !current.contains(clickable) && !clickable.contains(current) && distance < 18) {
        current = current.parentElement;
        distance += 1;
      }
      if (current && distance < bestDistance) {
        best = clickable;
        bestDistance = distance;
      }
    }
    return best || (labels[0].closest("button,[role='tab'],[role='button']") || labels[0]);
  }

  function ensureCurrentTrigger(tableRoot, fallbackAnchor) {
    let trigger = document.getElementById(CURRENT_TRIGGER_ID);
    const anchor = chooseCurrentTriggerAnchor(tableRoot) || fallbackAnchor;
    if (!anchor?.parentElement) return null;
    if (!trigger) {
      trigger = document.createElement("button");
      trigger.id = CURRENT_TRIGGER_ID;
      trigger.type = "button";
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.title = "查看 FOMO 官方地址直接转入且当前仍持仓的钱包";
      trigger.addEventListener("click", toggleCurrentWalletList);
    }
    if (trigger.parentElement !== anchor.parentElement || trigger.previousElementSibling !== anchor) {
      anchor.insertAdjacentElement("afterend", trigger);
    }
    return trigger;
  }

  function shortAddress(value) {
    const address = String(value || "");
    return address.length > 13 ? `${address.slice(0, 6)}…${address.slice(-5)}` : address;
  }

  function isGmgnPlatformLabel(value) {
    const label = normalizeText(value).toLowerCase();
    return /the fastest multi[\s-]*chain meme trading terminal/.test(label)
      || /gmgn\.ai\s*[|｜·-]/.test(label)
      || /(?:^|\s)bsc\s*战壕(?:\s|$)/.test(label);
  }

  function safeTokenLabel(value, maxLength = 80) {
    const label = normalizeText(value).replace(/[\u0000-\u001f\u007f]/g, "");
    if (!label || label.length > maxLength || EVM_FULL_PATTERN.test(label) || isGmgnPlatformLabel(label)) return "";
    if (/^(?:gmgn(?:\.ai)?|bsc|bnb|token|代币|持有者?|交易者?|holders?|traders?)$/i.test(label)) return "";
    return label;
  }

  function safeTokenSymbol(value) {
    return safeTokenLabel(value, 32);
  }

  function labelFromTitle(value) {
    const title = safeTokenLabel(value, 160);
    if (!title) return "";
    const candidates = title
      .split(/\s+(?:[|｜—–-]|·)\s+|\s+[|｜—–]\s*/)
      .map((part) => safeTokenLabel(part, 80))
      .filter(Boolean)
      .filter((part) => !/^(?:gmgn(?:\.ai)?|bsc|bnb chain)$/i.test(part));
    return candidates[0] || "";
  }

  function currentTokenIdentity() {
    const selectors = [
      '[data-testid="token-symbol"]',
      '[data-testid="token-name"]',
      '[data-token-symbol]',
      '[data-token-name]',
      "main h1",
      "h1"
    ];
    const labels = [];
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        if (!isVisible(element)) continue;
        const label = safeTokenLabel(
          element.getAttribute("data-token-symbol")
            || element.getAttribute("data-token-name")
            || elementOwnText(element)
            || element.textContent,
          80
        );
        if (label) labels.push(label);
      }
      if (labels.length) break;
    }

    const metaTitle = document.querySelector('meta[property="og:title"],meta[name="twitter:title"]')?.getAttribute("content");
    const titleLabel = labelFromTitle(metaTitle) || labelFromTitle(document.title);
    const tokenSymbol = safeTokenSymbol(labels[0]);
    const tokenName = safeTokenLabel(labels[1], 80) || titleLabel || tokenSymbol;
    return { tokenSymbol, tokenName };
  }

  function gmgnTokenUrl(token) {
    return `https://gmgn.ai/bsc/token/${encodeURIComponent(String(token || ""))}`;
  }

  function gmgnWalletUrl(wallet) {
    return `https://gmgn.ai/bsc/address/${encodeURIComponent(String(wallet || ""))}`;
  }

  async function copyHistoryAddress(value, button, label) {
    const text = String(value || "");
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else throw new Error("clipboard unavailable");
    } catch {
      const input = document.createElement("textarea");
      input.value = text;
      input.setAttribute("readonly", "");
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      input.remove();
    }
    const original = button.textContent;
    button.textContent = "已复制";
    button.setAttribute("aria-label", `${label}已复制`);
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.textContent = original;
      button.setAttribute("aria-label", `复制${label}`);
    }, 1200);
  }

  function formatMoney(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return "--";
    if (number >= 1e9) return `$${(number / 1e9).toFixed(2)}B`;
    if (number >= 1e6) return `$${(number / 1e6).toFixed(2)}M`;
    if (number >= 1e3) return `$${(number / 1e3).toFixed(2)}K`;
    return `$${number.toFixed(number >= 1 ? 2 : 6)}`;
  }

  function formatDateTime(value) {
    const time = Number(value);
    if (!Number.isFinite(time) || time <= 0) return "--";
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(time));
  }

  function currentTokenMarketCapUsd() {
    const remote = currentRemoteStats();
    const value = Number(remote?.tokenMarketCapUsd);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  function currentWalletListSnapshot() {
    const chain = currentChainStats();
    if (chain?.ready === true) return chain;
    return {
      ready: false,
      pendingCount: 0,
      wallets: [],
      count: 0,
      totalCount: 0,
      share: null,
      exitedCount: 0,
      exitedShare: null
    };
  }

  function formatWalletShare(value) {
    const percentage = Number(value);
    return Number.isFinite(percentage) && percentage >= 0
      ? `${(percentage * 100).toFixed(2)}%`
      : "--";
  }

  function formatWalletMoney(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return "--";
    if (number === 0) return "$0.00";
    return formatMoney(number);
  }

  function groupedInteger(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function formatRawTokenQuantity(rawValue, decimals) {
    const text = normalizedRawTokenAmount(rawValue);
    const places = normalizedTokenDecimals(decimals);
    if (!text || places == null) return "--";
    const raw = BigInt(text);
    const base = 10n ** BigInt(places);
    const units = [
      { factor: 1000000000000000n, suffix: "Q" },
      { factor: 1000000000000n, suffix: "T" },
      { factor: 1000000000n, suffix: "B" },
      { factor: 1000000n, suffix: "M" },
      { factor: 1000n, suffix: "K" }
    ];
    for (const { factor, suffix } of units) {
      if (raw < base * factor) continue;
      const hundredths = (raw * 100n) / (base * factor);
      const whole = hundredths / 100n;
      const fraction = (hundredths % 100n).toString().padStart(2, "0").replace(/0+$/, "");
      return `${groupedInteger(whole)}${fraction ? `.${fraction}` : ""}${suffix}`;
    }
    const whole = raw / base;
    if (places === 0) return groupedInteger(whole);
    const remainder = raw % base;
    const shownPlaces = Math.min(6, places);
    const fraction = remainder.toString().padStart(places, "0").slice(0, shownPlaces).replace(/0+$/, "");
    if (whole === 0n && raw > 0n && !fraction) {
      return `<0.${"0".repeat(Math.max(0, shownPlaces - 1))}1`;
    }
    return `${groupedInteger(whole)}${fraction ? `.${fraction}` : ""}`;
  }

  function appendWalletTokenAmount(parent, label, rawValue, decimals, symbol) {
    const amount = formatRawTokenQuantityCompact(rawValue, decimals);
    const safeSymbol = sanitizeTokenSymbol(symbol);
    const line = document.createElement("em");
    line.className = "gmgn-fomo-current-token-amount";
    line.textContent = amount === "--"
      ? `${label} --`
      : `${label} ${amount}${safeSymbol ? ` ${safeSymbol}` : ""}`;
    parent.append(line);
  }

  function walletExitVisualLevel(exitKnown, rawExitRate) {
    if (exitKnown !== true) return "unknown";
    const exitRate = Number(rawExitRate);
    if (!Number.isFinite(exitRate)) return "unknown";
    if (exitRate <= 0) return "none";
    if (exitRate < 0.25) return "low";
    if (exitRate < 0.5) return "medium";
    if (exitRate < 0.8) return "high";
    return "critical";
  }

  function renderCurrentWalletRows(container) {
    if (!container) return;
    const snapshot = currentWalletListSnapshot();
    const wallets = Array.isArray(snapshot.wallets) ? snapshot.wallets : [];
    const marketCap = currentTokenMarketCapUsd();
    container.replaceChildren();
    if (!wallets.length) {
      const empty = document.createElement("div");
      empty.className = "gmgn-fomo-current-empty";
      empty.textContent = snapshot.pendingCount > 0
        ? `已有 ${snapshot.pendingCount} 个官方直转正在做链上余额校验`
        : (snapshot.ready ? "当前没有仍持仓的 FOMO 官方直转钱包" : "正在读取链上官方直转钱包…");
      container.appendChild(empty);
      return;
    }

    const ordered = [...wallets].sort((a, b) => (
      Number(b.currentHolding) - Number(a.currentHolding)
      || Number(b.percentage) - Number(a.percentage)
      || Number(b.exitedPercentage) - Number(a.exitedPercentage)
    ));
    for (const wallet of ordered) {
      const row = document.createElement("a");
      row.className = "gmgn-fomo-current-row";
      row.href = gmgnWalletUrl(wallet.address);
      row.target = "_blank";
      row.rel = "noopener noreferrer";
      row.title = `在 GMGN 打开钱包详情\n${wallet.address}`;

      const identity = document.createElement("span");
      identity.className = "gmgn-fomo-current-wallet";
      const address = document.createElement("strong");
      address.textContent = shortAddress(wallet.address);
      const evidence = document.createElement("small");
      evidence.textContent = `FOMO 官方直转${wallet.currentHolding ? "" : " · 当前已清仓"}`;
      identity.append(address, evidence);

      const holding = document.createElement("span");
      holding.className = "gmgn-fomo-current-value";
      holding.innerHTML = `<small>当前持仓</small><strong>${marketCap ? formatWalletMoney(marketCap * Number(wallet.percentage)) : "--"}</strong>`;
      appendWalletTokenAmount(holding, "代币数量", wallet.balance, snapshot.decimals, snapshot.symbol);

      const share = document.createElement("span");
      share.className = "gmgn-fomo-current-value is-share";
      share.innerHTML = `<small>当前 / 官方累计转入</small><strong>${formatWalletShare(wallet.percentage)} / ${formatWalletShare(wallet.officialPercentage)}</strong>`;

      const exit = document.createElement("span");
      exit.className = "gmgn-fomo-current-value is-exit";
      const exitRate = Number(wallet.exitRate);
      exit.dataset.exitLevel = walletExitVisualLevel(wallet.exitKnown, exitRate);
      const exitText = wallet.exitKnown === true && Number.isFinite(exitRate)
        ? `${formatWalletShare(wallet.exitedPercentage)} · 撤出 ${(exitRate * 100).toFixed(0)}%`
        : "--";
      exit.innerHTML = `<small>净撤出（相对官方转入）</small><strong>${exitText}</strong>`;
      appendWalletTokenAmount(exit, "转出数量", wallet.exitedBalance, snapshot.decimals, snapshot.symbol);

      const time = document.createElement("span");
      time.className = "gmgn-fomo-current-value is-time";
      time.innerHTML = `<small>最近官方转入</small><strong>${formatDateTime(wallet.lastOfficialTransferAt || wallet.entryAt)}</strong>`;
      row.append(identity, holding, share, exit, time);
      container.appendChild(row);
    }
  }

  function renderCurrentWalletList() {
    const overlay = document.getElementById(CURRENT_OVERLAY_ID);
    if (!overlay) return;
    const snapshot = currentWalletListSnapshot();
    const total = overlay.querySelector(".gmgn-fomo-current-summary");
    if (total) {
      const share = Number(snapshot.share);
      const exitedShare = Number(snapshot.exitedShare);
      total.textContent = snapshot.ready
        ? `${snapshot.totalCount} 个官方直转 · 仍持仓 ${snapshot.count} 个 / ${Number.isFinite(share) ? formatWalletShare(share) : "--"} · 已撤出 ${Number.isFinite(exitedShare) ? formatWalletShare(exitedShare) : "--"}`
        : "正在读取插件链上监控快照…";
    }
    renderCurrentWalletRows(overlay.querySelector(".gmgn-fomo-current-rows"));
  }

  function openCurrentWalletList() {
    document.getElementById(CURRENT_OVERLAY_ID)?.remove();
    const overlay = document.createElement("div");
    overlay.id = CURRENT_OVERLAY_ID;
    overlay.setAttribute("role", "presentation");
    const dialog = document.createElement("section");
    dialog.id = CURRENT_PANEL_ID;
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "FOMO 官方直转钱包列表");

    const header = document.createElement("header");
    const heading = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = "FOMO钱包";
    const summary = document.createElement("span");
    summary.className = "gmgn-fomo-current-summary";
    heading.append(title, summary);
    const history = document.createElement("button");
    history.type = "button";
    history.className = "gmgn-fomo-current-history";
    history.textContent = "出现记录";
    history.addEventListener("click", (event) => {
      event.stopPropagation();
      overlay.remove();
      openHistoryPanel();
    });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "gmgn-fomo-current-close";
    close.setAttribute("aria-label", "关闭 FOMO 钱包列表");
    close.textContent = "×";
    close.addEventListener("click", () => overlay.remove());
    header.append(heading, history, close);

    const note = document.createElement("p");
    note.className = "gmgn-fomo-current-note";
    note.textContent = "唯一口径：插件监控确认 FOMO 官方地址直接转入、转入前余额为 0，且接收方不是普通合约/池子。净撤出=插件捕获到的官方累计直转−当前余额；卖出和转账都会计入。点击钱包打开 GMGN 详情。";
    const rows = document.createElement("div");
    rows.className = "gmgn-fomo-current-rows";
    dialog.append(header, note, rows);
    overlay.appendChild(dialog);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
    renderCurrentWalletList();
    pollCurrentToken();
    close.focus({ preventScroll: true });
  }

  function toggleCurrentWalletList(event) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    const existing = document.getElementById(CURRENT_OVERLAY_ID);
    if (existing) existing.remove();
    else openCurrentWalletList();
  }

  function performanceFor(record) {
    const firstPrice = Number(record?.entryPriceUsd);
    const latestPrice = Number(record?.latestPriceUsd);
    if (firstPrice > 0 && latestPrice > 0) {
      return { label: "价格", value: ((latestPrice / firstPrice) - 1) * 100 };
    }
    const firstMarketCap = Number(record?.entryMarketCapUsd);
    const latestMarketCap = Number(record?.latestMarketCapUsd);
    if (firstMarketCap > 0 && latestMarketCap > 0) {
      return { label: "市值", value: ((latestMarketCap / firstMarketCap) - 1) * 100 };
    }
    return { label: "行情", value: null };
  }

  function appendHistoryCell(row, label, value, className = "") {
    const cell = document.createElement("div");
    cell.className = `gmgn-fomo-history-cell ${className}`.trim();
    const caption = document.createElement("span");
    caption.className = "gmgn-fomo-history-caption";
    caption.textContent = label;
    const content = document.createElement("span");
    content.className = "gmgn-fomo-history-value";
    content.textContent = value;
    cell.append(caption, content);
    row.appendChild(cell);
  }

  function appendHistoryIdentityCell(row, record) {
    const cell = document.createElement("div");
    cell.className = "gmgn-fomo-history-cell gmgn-fomo-history-identity";
    const caption = document.createElement("span");
    caption.className = "gmgn-fomo-history-caption";
    caption.textContent = "代币 / 钱包";

    const tokenLine = document.createElement("div");
    tokenLine.className = "gmgn-fomo-history-address-line";
    const tokenLink = document.createElement("a");
    tokenLink.className = "gmgn-fomo-history-link";
    tokenLink.href = gmgnTokenUrl(record.token);
    tokenLink.target = "_blank";
    tokenLink.rel = "noopener noreferrer";
    const tokenLabel = safeTokenSymbol(record.tokenSymbol)
      || safeTokenLabel(record.tokenName, 80)
      || "未知代币";
    tokenLink.textContent = `${tokenLabel} · ${shortAddress(record.token)}`;
    tokenLink.title = `新标签打开代币 ${record.token}`;
    const copyToken = document.createElement("button");
    copyToken.type = "button";
    copyToken.className = "gmgn-fomo-history-copy";
    copyToken.textContent = "复制 CA";
    copyToken.setAttribute("aria-label", "复制 CA");
    copyToken.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      copyHistoryAddress(record.token, copyToken, "CA");
    });
    tokenLine.append(tokenLink, copyToken);

    const walletLine = document.createElement("div");
    walletLine.className = "gmgn-fomo-history-address-line";
    const walletLink = document.createElement("a");
    walletLink.className = "gmgn-fomo-history-link is-wallet";
    walletLink.href = gmgnWalletUrl(record.wallet);
    walletLink.target = "_blank";
    walletLink.rel = "noopener noreferrer";
    walletLink.textContent = `钱包 ${shortAddress(record.wallet)}`;
    walletLink.title = `新标签打开钱包 ${record.wallet}`;
    const copyWallet = document.createElement("button");
    copyWallet.type = "button";
    copyWallet.className = "gmgn-fomo-history-copy";
    copyWallet.textContent = "复制钱包";
    copyWallet.setAttribute("aria-label", "复制钱包");
    copyWallet.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      copyHistoryAddress(record.wallet, copyWallet, "钱包");
    });
    walletLine.append(walletLink, copyWallet);
    cell.append(caption, tokenLine, walletLine);
    row.appendChild(cell);
  }

  function renderHistoryRecords(container, records) {
    container.replaceChildren();
    if (!records.length) {
      const empty = document.createElement("div");
      empty.className = "gmgn-fomo-history-empty";
      empty.textContent = "还没有已确认的 FOMO 钱包记录。打开代币详情并等待 Top100 核验完成后会自动记录。";
      container.appendChild(empty);
      return;
    }

    for (const record of records.slice(0, 200)) {
      const row = document.createElement("div");
      row.className = "gmgn-fomo-history-row";
      const performance = performanceFor(record);
      const performanceText = Number.isFinite(performance.value)
        ? `${performance.value >= 0 ? "+" : ""}${performance.value.toFixed(2)}%`
        : "待获取";
      const performanceClass = Number.isFinite(performance.value)
        ? (performance.value >= 0 ? "is-up" : "is-down")
        : "is-waiting";
      const share = Number(record.latestHolderPercentage);

      appendHistoryIdentityCell(row, record);
      const entryStatus = record.entryComplete === true ? "完整核验" : "进场行情待补全";
      appendHistoryCell(row, "官方首次转入", `${formatDateTime(record.entryAt)} · 持仓 ${Number.isFinite(share) ? `${(share * 100).toFixed(2)}%` : "--"}`);
      appendHistoryCell(row, "转入 → 最新市值", `${formatMoney(record.entryMarketCapUsd)} → ${formatMoney(record.latestMarketCapUsd)}`);
      appendHistoryCell(row, performance.label, performanceText, performanceClass);
      row.title = `代币 ${record.token}\n钱包 ${record.wallet}\n证据 ${entryStatus}`;
      container.appendChild(row);
    }
  }

  function renderHistoryInsights(container, insights) {
    if (!container) return;
    if (!insights || typeof insights !== "object") {
      container.textContent = "跨币钱包样本仍在本机积累";
      container.dataset.candidate = "false";
      return;
    }
    const currentVerified = Math.max(0, Number(insights.currentVerifiedWalletCount) || 0);
    const synchronized = Math.max(0, Number(insights.synchronizedEntryCount) || 0);
    const repeated = Math.max(0, Number(insights.currentRepeatWalletCount) || 0);
    const strong = Math.max(0, Number(insights.currentStrongWalletCount) || 0);
    const prefix = insights.groupCandidate === true ? "组局候选" : "本地样本";
    container.textContent = `${prefix} · 当前官方直转 ${currentVerified} · 10分钟同步 ${synchronized} · 跨币重复 ${repeated} · 历史强势 ${strong}`;
    container.dataset.candidate = insights.groupCandidate === true ? "true" : "false";
    container.title = "组局候选只表示本地重复钱包和同步转入特征，不代表必涨或投资建议";
  }

  function openHistoryPanel() {
    document.getElementById(HISTORY_OVERLAY_ID)?.remove();
    const requestSequence = ++state.historyRequestSequence;
    const overlay = document.createElement("div");
    overlay.id = HISTORY_OVERLAY_ID;
    overlay.setAttribute("role", "presentation");

    const dialog = document.createElement("section");
    dialog.id = HISTORY_PANEL_ID;
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "FOMO 钱包出现记录");

    const header = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = "FOMO 钱包出现记录";
    const subtitle = document.createElement("span");
    subtitle.textContent = "本地保存 · 点击代币或钱包可在新标签打开，地址可直接复制";
    const close = document.createElement("button");
    close.type = "button";
    close.setAttribute("aria-label", "关闭 FOMO 记录");
    close.textContent = "×";
    close.addEventListener("click", () => overlay.remove());
    header.append(title, subtitle, close);

    const records = document.createElement("div");
    records.className = "gmgn-fomo-history-records";
    records.textContent = "正在读取本地记录…";
    const insights = document.createElement("div");
    insights.className = "gmgn-fomo-history-insights";
    insights.textContent = "正在汇总跨币钱包样本…";
    dialog.append(header, insights, records);
    overlay.appendChild(dialog);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
    close.focus({ preventScroll: true });

    const sent = sendExtensionMessage({ type: FOMO_HISTORY_MESSAGE, token: currentTokenAddress() }, (response) => {
      if (requestSequence !== state.historyRequestSequence || !overlay.isConnected) return;
      renderHistoryInsights(insights, response?.ok ? response.insights : null);
      renderHistoryRecords(records, response?.ok && Array.isArray(response.records) ? response.records : []);
    });
    if (!sent) {
      renderHistoryRecords(records, []);
    }
  }

  function toggleHistoryPanel() {
    const existing = document.getElementById(HISTORY_OVERLAY_ID);
    if (existing) existing.remove();
    else openHistoryPanel();
  }

  function ensurePanel(tableRoot, header) {
    let panel = document.getElementById(PANEL_ID);
    const anchor = choosePanelAnchor(tableRoot, header);
    if (!anchor?.parentElement) return null;

    if (!panel) {
      panel = document.createElement("span");
      panel.id = PANEL_ID;
      panel.setAttribute("role", "button");
      panel.setAttribute("tabindex", "0");
      panel.setAttribute("aria-live", "polite");
      panel.title = "当前持仓、无买入记录且由 FOMO 官方地址直接转入的钱包数量及合计持仓占比";
      panel.addEventListener("click", toggleCurrentWalletList);
      panel.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        toggleCurrentWalletList(event);
      });
    }
    if (panel.parentElement !== anchor.parentElement || panel.previousElementSibling !== anchor) {
      anchor.insertAdjacentElement("afterend", panel);
    }
    state.anchor = anchor;
    return panel;
  }

  function render(tableRoot, header) {
    const panel = ensurePanel(tableRoot, header);
    if (!panel) return;
    const trigger = ensureCurrentTrigger(tableRoot, panel);
    const chain = currentChainStats();
    const remote = currentRemoteStats();
    const usingChain = chain?.ready === true;
    // 数量和持仓从首次渲染开始只认插件链上监控快照。GMGN 响应只补充
    // 市值等元数据，绝不能先显示一套 Top100 数字、随后再被监控数字覆盖。
    const fomo = usingChain ? chain.count : 0;
    const share = usingChain ? chain.share : null;
    const nextText = usingChain
      ? `FOMO ${fomo} · 持仓 ${Number.isFinite(share) ? `${(share * 100).toFixed(2)}%` : "--"}`
      : "FOMO … · 监控读取中";
    if (panel.textContent !== nextText) panel.textContent = nextText;
    panel.dataset.hasFomo = fomo > 0 ? "true" : "false";
    panel.dataset.complete = usingChain ? "true" : "false";
    panel.dataset.groupCandidate = remote?.insights?.groupCandidate === true ? "true" : "false";
    panel.dataset.identification = usingChain ? "bsc-official-transfer-current-balance" : "waiting-monitor-snapshot";
    panel.title = usingChain
      ? `插件链上监控确认由 FOMO 官方地址 0xb92f…fff4f 直接转入、转入前余额为 0 且当前仍持仓的钱包：${fomo} 个，合计持仓 ${Number.isFinite(share) ? `${(share * 100).toFixed(2)}%` : "暂无占比"}${chain.pendingCount > 0 ? `；另有 ${chain.pendingCount} 个正在链上校验` : ""}`
      : "正在读取插件链上监控快照；GMGN Top100 不参与 FOMO 数量和持仓口径";
    if (trigger) {
      trigger.textContent = usingChain ? `FOMO钱包 ${fomo}` : "FOMO钱包 …";
      trigger.dataset.hasFomo = fomo > 0 ? "true" : "false";
      trigger.dataset.pending = usingChain && chain.pendingCount > 0 ? String(chain.pendingCount) : "0";
    }
    if (remote?.insights) {
      panel.title += `\n本地跨币样本：当前重复钱包 ${Number(remote.insights.currentRepeatWalletCount) || 0} 个，10 分钟同步转入 ${Number(remote.insights.synchronizedEntryCount) || 0} 个`;
    }
  }

  function scan() {
    clearTimeout(state.scanTimer);
    state.scanTimer = 0;

    if (!isTokenDetailRoute()) {
      if (state.routeKey || document.getElementById(PANEL_ID)) reset();
      return;
    }

    const found = findTableRoot();
    if (!found) {
      if (state.tableRoot && !state.tableRoot.isConnected) reset();
      return;
    }

    const nextRouteKey = routeKeyFor(found.root);
    const changedTable = state.tableRoot && state.tableRoot !== found.root
      && !state.tableRoot.contains(found.root)
      && !found.root.contains(state.tableRoot);
    if (state.routeKey !== nextRouteKey || changedTable) reset(nextRouteKey, found.root);
    else state.tableRoot = found.root;

    render(found.root, found.header);
  }

  function scheduleScan(delay = 100) {
    if (state.scanTimer) return;
    state.scanTimer = window.setTimeout(scan, delay);
  }

  function handleMutations(mutations) {
    let relevant = false;
    for (const mutation of mutations) {
      if (mutation.target instanceof Element && mutation.target.closest(`#${PANEL_ID},#${CURRENT_TRIGGER_ID},#${CURRENT_OVERLAY_ID},#${HISTORY_OVERLAY_ID}`)) continue;
      relevant = true;
    }
    if (relevant) scheduleScan(160);
  }

  function receiveHolderStats(event) {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.type !== HOLDER_STATS_MESSAGE || typeof data.routeKey !== "string") return;
    if (!Number.isInteger(data.fomoCount) || !Number.isInteger(data.scanned)) return;

    const route = data.routeKey.toLowerCase();
    const snapshot = aggregateRemoteSnapshot(data);
    state.remoteByRoute.set(route, snapshot);
    recordRemoteSnapshot(route, snapshot);
    if (state.remoteByRoute.size > 8) {
      const firstKey = state.remoteByRoute.keys().next().value;
      state.remoteByRoute.delete(firstKey);
    }
    // 新行情/持有人响应只用于元数据；立即向后台读取同一 CA 的监控快照，
    // 但绝不把本次 GMGN Top100 结果临时渲染成 FOMO 数量。
    window.setTimeout(pollCurrentToken, 0);
    scheduleScan(0);
  }

  function install() {
    if (!document.documentElement) {
      document.addEventListener("DOMContentLoaded", install, { once: true });
      return;
    }
    window.addEventListener("message", receiveHolderStats);
    state.observer = new MutationObserver(handleMutations);
    state.observer.observe(document.documentElement, { childList: true, subtree: true });
    state.interval = window.setInterval(() => scheduleScan(0), 1200);
    state.chainInterval = window.setInterval(pollCurrentToken, 3000);
    pollCurrentToken();
    scheduleScan(0);
  }

  install();
})();
