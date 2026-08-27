"use strict";

if (typeof importScripts === "function") importScripts("fomo-monitor-background.js");

const X_TAB_STORAGE_PREFIX = "xFastDedicatedTab";
const dedicatedTabTasks = new Map();
const trackingActionTasks = new Map();
const TRACKING_ACTION_CACHE_LIMIT = 500;
const TRACKING_RESULT_STORAGE_KEY = "gmgnTrackingActionResultsV2";
const FOMO_OFFICIAL_SOURCE = "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f";
const FOMO_STRICT_VERIFICATION_SOURCES = new Set([
  "gmgn-wallet-activity",
  "chain-official-transfer+gmgn-top100"
]);
const FOMO_RECEIPT_CACHE_LIMIT = 1000;
const FOMO_LOG_CACHE_LIMIT = 100;
const FOMO_POOL_CACHE_LIMIT = 1000;
const FOMO_LOG_LOOKBACK_BLOCKS = 9000;
const FOMO_LOG_CHUNK_BLOCKS = 4000;
const FOMO_LOG_CACHE_TTL_MS = 2500;
const FOMO_HISTORY_STORAGE_KEY = "gmgnFomoAppearanceHistoryV2";
const FOMO_HISTORY_LIMIT = 5000;
const FOMO_HISTORY_PERSIST_INTERVAL_MS = 15000;
const FOMO_HISTORY_HIGH_MARKET_CAP_USD = 500000;
const FOMO_HISTORY_VERY_HIGH_MARKET_CAP_USD = 1000000;
const FOMO_CURRENT_STRICT_SNAPSHOT_TTL_MS = 15000;
const FOMO_RADAR_ALERT_STORAGE_KEY = "gmgnFomoRadarAlertStateV1";
const FOMO_RADAR_ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const FOMO_RADAR_ALERT_MAX_MARKET_CAP_USD = 5_000_000;
const FOMO_RADAR_RAPID_WINDOW_MS = 2 * 60 * 1000;
const FOMO_RADAR_EARLY_WINDOW_MS = 3 * 60 * 1000;
const FOMO_RADAR_PRIMARY_WINDOW_MS = 5 * 60 * 1000;
const FOMO_RADAR_WINDOW_MS = 10 * 60 * 1000;
const FOMO_RADAR_ACCUMULATING_MIN_WALLETS = 2;
const FOMO_RADAR_ACCUMULATING_MIN_SHARE = 0.005;
const fomoReceiptResults = new Map();
const fomoLogScans = new Map();
const fomoLogScanTasks = new Map();
const fomoPoolResults = new Map();
const fomoHistoryRecords = new Map();
const fomoCurrentStrictSnapshots = new Map();
let fomoHistoryLoaded = false;
let fomoHistoryLoadTask = null;
let fomoHistoryWriteTask = Promise.resolve();
let fomoHistoryLastPersistedAt = 0;
const fomoRadarAlertStates = new Map();
let fomoRadarAlertStatesLoaded = false;
let fomoRadarAlertStatesLoadTask = null;
const trackingActionResults = new Map();
let trackingActionResultsLoaded = false;
let trackingActionResultsLoadTask = null;
let trackingActionResultsFlushTimer = null;
const TRACKING_HINTS = new Set([
  "build",
  "add",
  "reduce",
  "clear",
  "transfer-in",
  "transfer-out",
  "burn",
  "trade-buy",
  "trade-sell",
  "trade"
]);
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TOKEN0_SELECTOR = "0x0dfe1681";
const TOKEN1_SELECTOR = "0xd21220a7";
const SWAP_TOPICS = new Set([
  // Uniswap/Pancake V2 Pair: Swap(address,uint256,uint256,uint256,uint256,address)
  "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822",
  // Uniswap/Pancake V3 Pool: Swap(address,address,int256,int256,uint160,uint128,int24)
  "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67"
]);
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const BURN_ADDRESSES = new Set([
  ZERO_ADDRESS,
  "0x000000000000000000000000000000000000dead"
]);

function isStrictFomoVerificationSource(value) {
  return FOMO_STRICT_VERIFICATION_SOURCES.has(String(value || ""));
}

function syncFomoCoordinationHistory(records) {
  const accepted = (Array.isArray(records) ? records : []).filter((record) => (
    normalizeAddress(record?.token)
    && normalizeAddress(record?.wallet)
    && normalizeAddress(record?.sourceAddress) === FOMO_OFFICIAL_SOURCE
    && isStrictFomoVerificationSource(record?.verificationSource)
  ));
  globalThis.GmgnFomoMonitor?.addCoordinationHistoryRecords?.(accepted);
}
const TRACKING_RPC_ENDPOINTS = {
  bsc: [
    "https://bsc-dataseed.bnbchain.org",
    "https://bsc-dataseed-public.bnbchain.org"
  ]
};
const FOMO_LOG_RPC_ENDPOINTS = {
  // BNB Chain 官方公共 RPC 明确禁用了 eth_getLogs。FOMO 扫描单独使用
  // 支持日志过滤的公共节点；交易回执和余额读取仍保留上面的官方节点兜底。
  bsc: ["https://bsc-rpc.publicnode.com"]
};

const BENIGN_EVENT_ERROR_PATTERN = /extension context invalidated|message port closed|receiving end does not exist|could not establish connection/i;

function eventErrorMessage(error) {
  return String(error?.message || error || "");
}

function reportChromeEventError(eventName, error) {
  if (BENIGN_EVENT_ERROR_PATTERN.test(eventErrorMessage(error))) return;
  console.warn(`[GMGN Helper:${eventName}]`, error);
}

function safeChromeEventHandler(eventName, handler) {
  return (...args) => {
    try {
      const result = handler(...args);
      if (result && typeof result.then === "function") {
        Promise.resolve(result).catch((error) => reportChromeEventError(eventName, error));
      }
      return result;
    } catch (error) {
      reportChromeEventError(eventName, error);
      return false;
    }
  };
}

function safeSendResponse(sendResponse, payload) {
  try {
    sendResponse(payload);
    return true;
  } catch (error) {
    reportChromeEventError("runtime.onMessage.sendResponse", error);
    return false;
  }
}

function runFomoMonitor(method, ...args) {
  try {
    const fn = globalThis.GmgnFomoMonitor?.[method];
    if (typeof fn !== "function") return Promise.resolve(null);
    return Promise.resolve(fn.apply(globalThis.GmgnFomoMonitor, args));
  } catch (error) {
    return Promise.reject(error);
  }
}

chrome.runtime.onInstalled.addListener(safeChromeEventHandler("runtime.onInstalled", () => {
  runFomoMonitor("start").catch((error) => reportChromeEventError("fomo.start", error));
}));

chrome.runtime.onStartup.addListener(safeChromeEventHandler("runtime.onStartup", () => {
  runFomoMonitor("start").catch((error) => reportChromeEventError("fomo.start", error));
}));

if (chrome.alarms?.create) {
  try {
    Promise.resolve(chrome.alarms.create("gmgn-fomo-official-monitor", { periodInMinutes: 0.5 }))
      .catch((error) => reportChromeEventError("alarms.create", error));
  } catch (error) {
    reportChromeEventError("alarms.create", error);
  }
  chrome.alarms.onAlarm.addListener(safeChromeEventHandler("alarms.onAlarm", (alarm) => {
    if (alarm?.name !== "gmgn-fomo-official-monitor") return;
    runFomoMonitor("poll").catch((error) => reportChromeEventError("fomo.poll", error));
  }));
}

if (chrome.notifications?.onClicked) {
  chrome.notifications.onClicked.addListener(safeChromeEventHandler("notifications.onClicked", (notificationId) => {
    const token = globalThis.GmgnFomoMonitor?.notificationToken?.(notificationId);
    if (!token) return;
    Promise.resolve(chrome.tabs.create({
      url: `https://gmgn.ai/bsc/token/${encodeURIComponent(token)}`,
      active: true
    })).catch((error) => reportChromeEventError("notifications.openToken", error));
    Promise.resolve(chrome.notifications.clear(notificationId))
      .catch((error) => reportChromeEventError("notifications.clear", error));
  }));
}

chrome.runtime.onMessage.addListener(safeChromeEventHandler("runtime.onMessage", (message, sender, sendResponse) => {
  if (message?.type === "UPDATE_GMGN_FOMO_TOKEN_METADATA") {
    const updated = globalThis.GmgnFomoMonitor?.updateTokenMetadata?.(message) === true;
    safeSendResponse(sendResponse, { ok: true, updated });
    return false;
  }

  if (message?.type === "GET_GMGN_FOMO_TOKEN_WALLETS") {
    if (!globalThis.GmgnFomoMonitor?.pollToken) {
      safeSendResponse(sendResponse, { ok: false, source: "bsc-official-transfer-stream", item: null });
      return false;
    }
    globalThis.GmgnFomoMonitor.pollToken(message?.token)
      .then((result) => safeSendResponse(sendResponse, result))
      .catch(() => safeSendResponse(sendResponse, {
        ok: false,
        source: "bsc-official-transfer-stream",
        status: "recovering",
        item: null
      }));
    return true;
  }

  if (message?.type === "POLL_GMGN_FOMO_OFFICIAL_MONITOR") {
    if (!globalThis.GmgnFomoMonitor?.poll) {
      safeSendResponse(sendResponse, {
        ok: false,
        source: "bsc-official-transfer-stream",
        status: "recovering",
        items: []
      });
      return false;
    }
    globalThis.GmgnFomoMonitor.poll()
      .then(enrichOfficialMonitorSnapshotWithHistory)
      .then((result) => safeSendResponse(sendResponse, result))
      .catch(() => safeSendResponse(sendResponse, {
        ok: false,
        source: "bsc-official-transfer-stream",
        status: "recovering",
        items: []
      }));
    return true;
  }

  if (message?.type === "RECORD_GMGN_FOMO_APPEARANCES") {
    queueFomoAppearanceRecord(message)
      .then((result) => safeSendResponse(sendResponse, { ok: true, ...result }))
      .catch(() => safeSendResponse(sendResponse, { ok: false }));
    return true;
  }

  if (message?.type === "GET_GMGN_FOMO_HISTORY") {
    getFomoAppearanceHistory()
      .then((records) => safeSendResponse(sendResponse, {
        ok: true,
        records,
        insights: buildFomoHistoryInsights(records, normalizeAddress(message?.token))
      }))
      .catch(() => safeSendResponse(sendResponse, { ok: false, records: [] }));
    return true;
  }

  if (message?.type === "EVALUATE_GMGN_FOMO_RADAR") {
    evaluateFomoRadar(message)
      .then((result) => safeSendResponse(sendResponse, { ok: true, ...result }))
      .catch(() => safeSendResponse(sendResponse, { ok: false, level: "verifying", shouldAlert: false }));
    return true;
  }

  if (message?.type === "CLASSIFY_GMGN_TRACKING_ACTION") {
    classifyTrackingAction(message)
      .then((result) => safeSendResponse(sendResponse, { ok: true, ...result }))
      .catch((error) => {
        reportTrackingError(error);
        // RPC 超时和节点限流是临时状态，让页面按退避策略自动重试。
        safeSendResponse(sendResponse, {
          ok: true,
          action: null,
          confidence: "rpc-unavailable",
          retry: true
        });
      });

    return true;
  }

  if (message?.type !== "OPEN_X_FAST" || !isSafeXUrl(message.url)) {
    return false;
  }

  openXFast(message.url, sender.tab)
    .then((tab) => safeSendResponse(sendResponse, { ok: true, tabId: tab.id }))
    .catch((error) => {
      reportError(error);
      safeSendResponse(sendResponse, {
        ok: false,
        error: String(error?.message || error)
      });
    });

  return true;
}));

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function finitePercentage(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 1 ? number : null;
}

function fomoRecordPeakMarketCap(record) {
  const values = [
    finitePositive(record?.peakMarketCapUsd),
    finitePositive(record?.entryMarketCapUsd),
    finitePositive(record?.latestMarketCapUsd)
  ].filter((value) => value != null);
  return values.length ? Math.max(...values) : null;
}

function currentWalletShare(wallets, matchedWallets) {
  if (!matchedWallets.size) return 0;
  let share = 0;
  for (const wallet of wallets) {
    const address = normalizeAddress(wallet?.address);
    if (!matchedWallets.has(address)) continue;
    const percentage = finitePercentage(wallet?.percentage);
    if (percentage == null) return null;
    share += percentage;
  }
  return share;
}

function buildFomoHistoryIndex(records) {
  const verified = [];
  const sampleTokens = new Set();
  const recordsByWallet = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    const wallet = normalizeAddress(record?.wallet);
    const token = normalizeAddress(record?.token);
    if (!wallet
      || !token
      || normalizeAddress(record?.sourceAddress) !== FOMO_OFFICIAL_SOURCE
      || !isStrictFomoVerificationSource(record?.verificationSource)) continue;
    verified.push(record);
    sampleTokens.add(token);
    const walletRecords = recordsByWallet.get(wallet) || [];
    walletRecords.push(record);
    recordsByWallet.set(wallet, walletRecords);
  }
  return { verified, sampleTokens, recordsByWallet };
}

function buildOfficialMonitorHistoryQuality(records, item, preparedIndex = null) {
  const currentToken = normalizeAddress(item?.token);
  const currentWallets = new Map();
  for (const raw of Array.isArray(item?.wallets) ? item.wallets : []) {
    const address = normalizeAddress(raw?.address);
    if (address) currentWallets.set(address, raw);
  }
  // 同一轮快照的每个候选共享一次历史索引。旧版会对每张卡片都重新扫描
  // 整份本地历史，候选与历史同时增长后会阻塞 service worker 消息响应。
  const historyIndex = preparedIndex || buildFomoHistoryIndex(records);
  const verified = historyIndex.verified;
  const sampleTokens = historyIndex.sampleTokens;
  const priorByWallet = new Map();
  for (const wallet of currentWallets.keys()) {
    for (const record of historyIndex.recordsByWallet.get(wallet) || []) {
      const token = normalizeAddress(record.token);
      if (token === currentToken) continue;
      const priorTokens = priorByWallet.get(wallet) || new Map();
      const peakMarketCapUsd = fomoRecordPeakMarketCap(record);
      const previousPeak = priorTokens.get(token);
      priorTokens.set(token, previousPeak == null
        ? peakMarketCapUsd
        : (peakMarketCapUsd == null ? previousPeak : Math.max(previousPeak, peakMarketCapUsd)));
      priorByWallet.set(wallet, priorTokens);
    }
  }

  const repeatedWallets = new Set();
  const repeatedTokens = new Set();
  const high500kWallets = new Set();
  const high500kTokens = new Set();
  const high1mWallets = new Set();
  const high1mTokens = new Set();
  for (const [wallet, tokenPeaks] of priorByWallet) {
    if (!tokenPeaks.size) continue;
    repeatedWallets.add(wallet);
    for (const [token, peakMarketCapUsd] of tokenPeaks) {
      repeatedTokens.add(token);
      if (peakMarketCapUsd != null && peakMarketCapUsd >= FOMO_HISTORY_HIGH_MARKET_CAP_USD) {
        high500kWallets.add(wallet);
        high500kTokens.add(token);
      }
      if (peakMarketCapUsd != null && peakMarketCapUsd >= FOMO_HISTORY_VERY_HIGH_MARKET_CAP_USD) {
        high1mWallets.add(wallet);
        high1mTokens.add(token);
      }
    }
  }

  const wallets = [...currentWallets.values()];
  return {
    localOnly: true,
    sampleRecordCount: verified.length,
    sampleTokenCount: sampleTokens.size,
    currentWalletCount: currentWallets.size,
    repeatedWalletCount: repeatedWallets.size,
    repeatedTokenCount: repeatedTokens.size,
    repeatedCurrentShare: currentWalletShare(wallets, repeatedWallets),
    high500kWalletCount: high500kWallets.size,
    high500kTokenCount: high500kTokens.size,
    high500kCurrentShare: currentWalletShare(wallets, high500kWallets),
    high1mWalletCount: high1mWallets.size,
    high1mTokenCount: high1mTokens.size,
    high1mCurrentShare: currentWalletShare(wallets, high1mWallets)
  };
}

function enrichOfficialMonitorSnapshotWithHistory(result) {
  if (!result || result.source !== "bsc-official-transfer-stream") return result;
  // 首次轮询必须先把链上监听状态和本地账本交给页面。历史样本最多数千条，
  // 只在后台恢复；读完后的下一轮 poll 会无感补上 historyQuality。
  if (!fomoHistoryLoaded) {
    loadFomoAppearanceHistory().catch(() => {});
    return result;
  }
  const records = [...fomoHistoryRecords.values()];
  const historyIndex = buildFomoHistoryIndex(records);
  return {
    ...result,
    items: (Array.isArray(result.items) ? result.items : []).map((item) => ({
      ...item,
      historyQuality: buildOfficialMonitorHistoryQuality(records, item, historyIndex),
      strictTop100: currentStrictFomoSnapshot(item?.token)
    }))
  };
}

function currentStrictFomoSnapshot(token) {
  const normalizedToken = normalizeAddress(token);
  const snapshot = fomoCurrentStrictSnapshots.get(normalizedToken);
  if (!snapshot) return null;
  if (Date.now() - Number(snapshot.observedAt) > FOMO_CURRENT_STRICT_SNAPSHOT_TTL_MS) {
    fomoCurrentStrictSnapshots.delete(normalizedToken);
    return null;
  }
  return { ...snapshot };
}

function fomoRecordPerformance(record) {
  const entryPrice = finitePositive(record?.entryPriceUsd);
  const latestPrice = finitePositive(record?.latestPriceUsd);
  if (record?.entryComplete === true && entryPrice != null && latestPrice != null) {
    return (latestPrice / entryPrice) - 1;
  }
  const entryMarketCap = finitePositive(record?.entryMarketCapUsd);
  const latestMarketCap = finitePositive(record?.latestMarketCapUsd);
  if (record?.entryComplete === true && entryMarketCap != null && latestMarketCap != null) {
    return (latestMarketCap / entryMarketCap) - 1;
  }
  return null;
}

function medianNumber(values) {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function largestEntryCluster(records, windowMs = 10 * 60 * 1000) {
  const times = records.map((record) => Number(record?.entryAt)).filter((value) => value > 0).sort((a, b) => a - b);
  let best = 0;
  let left = 0;
  for (let right = 0; right < times.length; right += 1) {
    while (times[right] - times[left] > windowMs) left += 1;
    best = Math.max(best, right - left + 1);
  }
  return best;
}

function buildFomoHistoryInsights(records, currentToken = "") {
  const verified = (Array.isArray(records) ? records : []).filter((record) => (
    normalizeAddress(record?.wallet)
    && normalizeAddress(record?.token)
    && normalizeAddress(record?.sourceAddress) === FOMO_OFFICIAL_SOURCE
    && isStrictFomoVerificationSource(record?.verificationSource)
  ));
  const byWallet = new Map();
  for (const record of verified) {
    const wallet = normalizeAddress(record.wallet);
    const token = normalizeAddress(record.token);
    const aggregate = byWallet.get(wallet) || { tokens: new Set(), performances: [] };
    aggregate.tokens.add(token);
    const performance = fomoRecordPerformance(record);
    if (performance != null) aggregate.performances.push(performance);
    byWallet.set(wallet, aggregate);
  }

  const repeatedWallets = new Set();
  const strongWallets = new Set();
  for (const [wallet, aggregate] of byWallet) {
    if (aggregate.tokens.size >= 2) repeatedWallets.add(wallet);
    const medianPerformance = medianNumber(aggregate.performances);
    const positiveRate = aggregate.performances.length
      ? aggregate.performances.filter((value) => value > 0).length / aggregate.performances.length
      : 0;
    if (aggregate.tokens.size >= 2 && aggregate.performances.length >= 2
      && medianPerformance != null && medianPerformance >= 0.5 && positiveRate >= 0.6) {
      strongWallets.add(wallet);
    }
  }

  const currentRecords = currentToken
    ? verified.filter((record) => normalizeAddress(record.token) === currentToken)
    : [];
  const currentWallets = new Set(currentRecords.map((record) => normalizeAddress(record.wallet)));
  const currentRepeatWalletCount = [...currentWallets].filter((wallet) => repeatedWallets.has(wallet)).length;
  // 当前代币刚出现时还没有足够的后续行情，不能让它尚未形成的收益表现
  // 稀释钱包已经在其他代币上形成的历史成绩。当前预警只用“进入本币
  // 之前”的记录判断历史强势钱包；全局 strongWalletCount 仍按全部记录统计。
  const historicalStrongWallets = new Set();
  if (currentToken) {
    const historicalByWallet = new Map();
    for (const record of verified) {
      if (normalizeAddress(record.token) === currentToken) continue;
      const wallet = normalizeAddress(record.wallet);
      const aggregate = historicalByWallet.get(wallet) || { tokens: new Set(), performances: [] };
      aggregate.tokens.add(normalizeAddress(record.token));
      const performance = fomoRecordPerformance(record);
      if (performance != null) aggregate.performances.push(performance);
      historicalByWallet.set(wallet, aggregate);
    }
    for (const [wallet, aggregate] of historicalByWallet) {
      const medianPerformance = medianNumber(aggregate.performances);
      const positiveRate = aggregate.performances.length
        ? aggregate.performances.filter((value) => value > 0).length / aggregate.performances.length
        : 0;
      if (aggregate.tokens.size >= 2 && aggregate.performances.length >= 2
        && medianPerformance != null && medianPerformance >= 0.5 && positiveRate >= 0.6) {
        historicalStrongWallets.add(wallet);
      }
    }
  }
  const currentStrongWalletCount = [...currentWallets]
    .filter((wallet) => historicalStrongWallets.has(wallet)).length;
  const synchronizedEntryCount = largestEntryCluster(currentRecords);
  return {
    verifiedRecords: verified.length,
    distinctWallets: byWallet.size,
    repeatedWalletCount: repeatedWallets.size,
    strongWalletCount: strongWallets.size,
    currentVerifiedWalletCount: currentWallets.size,
    currentRepeatWalletCount,
    currentStrongWalletCount,
    synchronizedEntryCount,
    groupCandidate: synchronizedEntryCount >= 3 && currentRepeatWalletCount >= 1
  };
}

async function loadFomoRadarAlertStates() {
  if (fomoRadarAlertStatesLoaded) return;
  if (!fomoRadarAlertStatesLoadTask) {
    fomoRadarAlertStatesLoadTask = chrome.storage.session.get(FOMO_RADAR_ALERT_STORAGE_KEY)
      .then((stored) => {
        const values = stored?.[FOMO_RADAR_ALERT_STORAGE_KEY];
        if (!values || typeof values !== "object" || Array.isArray(values)) return;
        for (const [token, value] of Object.entries(values)) {
          const normalizedToken = normalizeAddress(token);
          if (!normalizedToken || !value || typeof value !== "object") continue;
          fomoRadarAlertStates.set(normalizedToken, {
            level: ["accumulating", "warning", "strong"].includes(value.level)
              ? value.level
              : "warning",
            alertedAt: Number(value.alertedAt) || 0
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        fomoRadarAlertStatesLoaded = true;
      });
  }
  await fomoRadarAlertStatesLoadTask;
}

async function persistFomoRadarAlertStates() {
  const values = {};
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [token, value] of fomoRadarAlertStates) {
    if (Number(value.alertedAt) < cutoff) continue;
    values[token] = value;
  }
  await chrome.storage.session.set({ [FOMO_RADAR_ALERT_STORAGE_KEY]: values });
}

function radarLevelRank(level) {
  if (level === "strong") return 3;
  if (level === "warning") return 2;
  if (level === "accumulating") return 1;
  return 0;
}

function isGmgnPlatformLabel(value) {
  const label = String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  return /the fastest multi[\s-]*chain meme trading terminal/.test(label)
    || /gmgn\.ai\s*[|｜·-]/.test(label)
    || /(?:^|\s)bsc\s*战壕(?:\s|$)/.test(label);
}

function safeFomoTokenLabel(value, maxLength) {
  const label = String(value || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (!label || label.length > maxLength || /0x[0-9a-f]{40}/i.test(label) || isGmgnPlatformLabel(label)) return "";
  return label;
}

function safeFomoTokenSymbol(value) {
  return safeFomoTokenLabel(value, 32);
}

async function evaluateFomoRadar(message) {
  const chain = String(message?.chain || "").toLowerCase();
  const token = normalizeAddress(message?.token);
  const officialSourceAddress = normalizeAddress(message?.officialSourceAddress);
  if (chain !== "bsc" || !token || officialSourceAddress !== FOMO_OFFICIAL_SOURCE) {
    return { level: "verifying", shouldAlert: false, reason: "invalid-source" };
  }
  if (message?.complete !== true || message?.dataComplete !== true || Number(message?.unresolved) !== 0) {
    return { level: "verifying", shouldAlert: false, reason: "verification-incomplete" };
  }

  const now = Date.now();
  const appearancesByAddress = new Map();
  for (const holder of Array.isArray(message?.holders) ? message.holders.slice(0, 100) : []) {
    const address = normalizeAddress(holder?.address);
    if (!address
      || holder?.status !== true
      || holder?.noBuy !== true
      || holder?.excludedLiquidityPool === true
      || normalizeAddress(holder?.sourceAddress) !== FOMO_OFFICIAL_SOURCE
      || !isStrictFomoVerificationSource(holder?.verificationSource)) continue;
    appearancesByAddress.set(address, {
      ...holder,
      address,
      sourceAddress: FOMO_OFFICIAL_SOURCE,
      verificationSource: String(holder?.verificationSource || "")
    });
  }
  const appearances = [...appearancesByAddress.values()];

  const recordResult = await queueFomoAppearanceRecord({
    chain: "bsc",
    token,
    tokenSymbol: message?.symbol,
    tokenName: message?.name,
    observedAt: message?.observedAt,
    tokenMarketCapUsd: message?.tokenMarketCapUsd,
    tokenPriceUsd: message?.tokenPriceUsd,
    strictComplete: true,
    appearances
  });
  const insights = recordResult?.insights || buildFomoHistoryInsights([...fomoHistoryRecords.values()], token);

  function strictWindowMetrics(windowMs) {
    let count = 0;
    let share = 0;
    let shareKnown = true;
    for (const appearance of appearances) {
      // FOMO 身份已经由精确 GMGN 活动四元组确认；完整分页只决定能否把
      // 该记录作为“首次进场”写入收益统计，不能再阻塞分钟级异动提醒。
      const entryAt = Number(appearance.entryAt);
      if (!Number.isFinite(entryAt) || entryAt <= 0 || entryAt > now + 300000 || now - entryAt > windowMs) continue;
      count += 1;
      const percentage = finitePercentage(appearance.percentage);
      if (percentage == null) shareKnown = false;
      else share += percentage;
    }
    return { count, share: shareKnown ? share : null, shareKnown };
  }

  const rapid = strictWindowMetrics(FOMO_RADAR_RAPID_WINDOW_MS);
  const early = strictWindowMetrics(FOMO_RADAR_EARLY_WINDOW_MS);
  const primary = strictWindowMetrics(FOMO_RADAR_PRIMARY_WINDOW_MS);
  const confirmation = strictWindowMetrics(FOMO_RADAR_WINDOW_MS);
  let strictShare = 0;
  let strictShareKnown = true;
  for (const appearance of appearances) {
    const percentage = finitePercentage(appearance.percentage);
    if (percentage == null) strictShareKnown = false;
    else strictShare += percentage;
  }

  const repeatCount = Math.max(0, Number(insights?.currentRepeatWalletCount) || 0);
  const strongWalletCount = Math.max(0, Number(insights?.currentStrongWalletCount) || 0);
  let level = "watch";
  // 比原来的 3 钱包 / 1.5% 更早提示，但仍必须是至少两个不同的、已经
  // 完成全部活动分页核验的官方直转钱包。单个大户、标签、池子和分页不完整
  // 都不能触发“吸筹”，避免为了速度放宽 FOMO 身份口径。
  if (primary.shareKnown
    && primary.count >= FOMO_RADAR_ACCUMULATING_MIN_WALLETS
    && primary.share >= FOMO_RADAR_ACCUMULATING_MIN_SHARE) level = "accumulating";
  if (primary.shareKnown && primary.count >= 3 && primary.share >= 0.015) level = "warning";
  if (primary.shareKnown && (
    (primary.count >= 5 && primary.share >= 0.03)
    || (primary.count >= 3 && primary.share >= 0.015 && (repeatCount >= 2 || strongWalletCount >= 1))
  )) level = "strong";

  await loadFomoRadarAlertStates();
  const previous = fomoRadarAlertStates.get(token);
  const currentMarketCapUsd = finitePositive(message?.tokenMarketCapUsd);
  const marketCapAllowsAlert = currentMarketCapUsd == null
    || currentMarketCapUsd < FOMO_RADAR_ALERT_MAX_MARKET_CAP_USD;
  const shouldAlert = marketCapAllowsAlert && radarLevelRank(level) > 0 && (
    !previous
    || radarLevelRank(level) > radarLevelRank(previous.level)
    || now - Number(previous.alertedAt) >= FOMO_RADAR_ALERT_COOLDOWN_MS
  );
  if (shouldAlert) {
    fomoRadarAlertStates.set(token, { level, alertedAt: now });
    await persistFomoRadarAlertStates();
    if (globalThis.chrome?.notifications?.create) {
      const label = safeFomoTokenSymbol(message?.symbol)
        || safeFomoTokenLabel(message?.name, 80)
        || `${token.slice(0, 6)}…${token.slice(-4)}`;
      const shareText = primary.share == null ? "--" : `${(primary.share * 100).toFixed(2)}%`;
      await chrome.notifications.create(`gmgn-fomo:${token}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("fomo-icon.svg"),
        title: level === "strong" ? "严格 FOMO 强异动" : (level === "warning" ? "严格 FOMO 批量进场" : "严格 FOMO 开始聚集"),
        message: `${label}：2分钟 ${rapid.count} 个，3分钟 ${early.count} 个，5分钟 ${primary.count} 个/持仓 ${shareText}，10分钟确认 ${confirmation.count} 个`,
        priority: 2
      });
    }
  }

  return {
    level,
    shouldAlert,
    rapidCount: rapid.count,
    rapidShare: rapid.share,
    earlyCount: early.count,
    earlyShare: early.share,
    recentCount: primary.count,
    recentShare: primary.share,
    confirmationCount: confirmation.count,
    confirmationShare: confirmation.share,
    verifiedCount: appearances.length,
    verifiedShare: strictShareKnown ? strictShare : null,
    repeatCount,
    strongWalletCount,
    insights,
    reason: level === "strong"
      ? "verified-batch-strong"
      : (level === "warning"
        ? "verified-batch-warning"
        : (level === "accumulating" ? "verified-batch-accumulating" : "below-threshold"))
  };
}

async function loadFomoAppearanceHistory() {
  if (fomoHistoryLoaded) return;
  if (!fomoHistoryLoadTask) {
    fomoHistoryLoadTask = chrome.storage.local.get(FOMO_HISTORY_STORAGE_KEY)
      .then((stored) => {
        const records = stored?.[FOMO_HISTORY_STORAGE_KEY];
        if (!Array.isArray(records)) return;
        for (const record of records) {
          const token = normalizeAddress(record?.token);
          const wallet = normalizeAddress(record?.wallet);
          if (!token || !wallet) continue;
          const id = `bsc:${token}:${wallet}`;
          fomoHistoryRecords.set(id, {
            ...record,
            id,
            chain: "bsc",
            token,
            wallet,
            // 清理旧版本已写入的 GMGN 网页标题，升级后不再继续展示脏名称。
            tokenSymbol: safeFomoTokenSymbol(record?.tokenSymbol),
            tokenName: safeFomoTokenLabel(record?.tokenName, 80),
            peakMarketCapUsd: fomoRecordPeakMarketCap(record)
          });
        }
        trimFomoAppearanceHistory();
        syncFomoCoordinationHistory([...fomoHistoryRecords.values()]);
      })
      .catch(() => {})
      .finally(() => {
        fomoHistoryLoaded = true;
      });
  }
  await fomoHistoryLoadTask;
}

function trimFomoAppearanceHistory() {
  if (fomoHistoryRecords.size <= FOMO_HISTORY_LIMIT) return;
  const sorted = [...fomoHistoryRecords.values()].sort((left, right) => (
    Number(right.lastObservedAt || right.lastSeenAt) - Number(left.lastObservedAt || left.lastSeenAt)
  ));
  fomoHistoryRecords.clear();
  for (const record of sorted.slice(0, FOMO_HISTORY_LIMIT)) fomoHistoryRecords.set(record.id, record);
}

async function persistFomoAppearanceHistory() {
  trimFomoAppearanceHistory();
  const records = [...fomoHistoryRecords.values()].sort((left, right) => (
    Number(right.entryAt || right.firstObservedAt) - Number(left.entryAt || left.firstObservedAt)
  ));
  await chrome.storage.local.set({ [FOMO_HISTORY_STORAGE_KEY]: records });
  fomoHistoryLastPersistedAt = Date.now();
}

function queueFomoAppearanceRecord(message) {
  fomoHistoryWriteTask = fomoHistoryWriteTask
    .catch(() => {})
    .then(() => recordFomoAppearances(message));
  return fomoHistoryWriteTask;
}

async function recordFomoAppearances(message) {
  const chain = String(message?.chain || "").toLowerCase();
  const token = normalizeAddress(message?.token);
  if (chain !== "bsc" || !token) return { recorded: 0 };
  await loadFomoAppearanceHistory();

  const now = Date.now();
  const observedAt = Number(message?.observedAt);
  const safeObservedAt = Number.isFinite(observedAt) && Math.abs(observedAt - now) < 86400000 ? observedAt : now;
  const tokenMarketCapUsd = finitePositive(message?.tokenMarketCapUsd);
  const tokenPriceUsd = finitePositive(message?.tokenPriceUsd);
  const tokenSymbol = safeFomoTokenSymbol(message?.tokenSymbol);
  const tokenName = safeFomoTokenLabel(message?.tokenName, 80);
  const appearances = Array.isArray(message?.appearances) ? message.appearances.slice(0, 100) : [];
  let added = 0;
  let accepted = 0;
  let metadataChanged = false;
  const strictCurrentWallets = new Map();

  // 只要当前 CA 仍在刷新，就给历史中该代币的所有已出现钱包更新最新行情；
  // 即使某钱包后来离开 Top100，涨跌跟踪也不会停在离开时刻。
  for (const record of fomoHistoryRecords.values()) {
    if (record.token !== token) continue;
    if (tokenSymbol && record.tokenSymbol !== tokenSymbol) {
      record.tokenSymbol = tokenSymbol;
      metadataChanged = true;
    }
    if (tokenName && record.tokenName !== tokenName) {
      record.tokenName = tokenName;
      metadataChanged = true;
    }
    if (tokenMarketCapUsd != null) {
      record.latestMarketCapUsd = tokenMarketCapUsd;
      if (finitePositive(record.peakMarketCapUsd) == null || tokenMarketCapUsd > record.peakMarketCapUsd) {
        record.peakMarketCapUsd = tokenMarketCapUsd;
        metadataChanged = true;
      }
    }
    if (tokenPriceUsd != null) {
      record.latestPriceUsd = tokenPriceUsd;
    }
    record.lastObservedAt = safeObservedAt;
  }

  for (const appearance of appearances) {
    const wallet = normalizeAddress(appearance?.address);
    const sourceAddress = normalizeAddress(appearance?.sourceAddress);
    const verificationSource = String(appearance?.verificationSource || "");
    // 历史记录同样采用失败关闭：只有页面活动接口已经精确确认官方来源的
    // 钱包才能写入。旧版标签、RPC 推测和缺失来源的数据全部忽略。
    if (!wallet || sourceAddress !== FOMO_OFFICIAL_SOURCE || !isStrictFomoVerificationSource(verificationSource)) continue;
    accepted += 1;
    const id = `bsc:${token}:${wallet}`;
    const percentage = finitePercentage(appearance?.percentage);
    strictCurrentWallets.set(wallet, percentage);
    const rawEntryAt = Number(appearance?.entryAt);
    const entryAt = Number.isFinite(rawEntryAt) && rawEntryAt >= 1577836800000 && rawEntryAt <= now + 300000
      ? rawEntryAt
      : null;
    const entryPriceUsd = finitePositive(appearance?.entryPriceUsd);
    const entryMarketCapUsd = finitePositive(appearance?.entryMarketCapUsd);
    const totalSupply = finitePositive(appearance?.totalSupply);
    const tokenAmount = finitePositive(appearance?.tokenAmount);
    const entryComplete = appearance?.entryComplete === true
      && appearance?.historyComplete === true
      && entryAt != null
      && entryPriceUsd != null
      && entryMarketCapUsd != null;
    const txHash = /^0x[0-9a-f]{64}$/i.test(String(appearance?.txHash || ""))
      ? String(appearance.txHash).toLowerCase()
      : "";
    const officialTransferCount = Math.max(1, Number(appearance?.officialTransferCount) || 1);
    const existing = fomoHistoryRecords.get(id);
    if (existing) {
      if (tokenSymbol && existing.tokenSymbol !== tokenSymbol) {
        existing.tokenSymbol = tokenSymbol;
        metadataChanged = true;
      }
      if (tokenName && existing.tokenName !== tokenName) {
        existing.tokenName = tokenName;
        metadataChanged = true;
      }
      existing.lastSeenAt = safeObservedAt;
      existing.lastObservedAt = safeObservedAt;
      if (percentage != null) {
        if (finitePercentage(existing.firstHolderPercentage) == null) existing.firstHolderPercentage = percentage;
        existing.latestHolderPercentage = percentage;
      }
      if (tokenMarketCapUsd != null) {
        existing.latestMarketCapUsd = tokenMarketCapUsd;
        if (finitePositive(existing.peakMarketCapUsd) == null || tokenMarketCapUsd > existing.peakMarketCapUsd) {
          existing.peakMarketCapUsd = tokenMarketCapUsd;
          metadataChanged = true;
        }
      }
      if (tokenPriceUsd != null) existing.latestPriceUsd = tokenPriceUsd;
      const shouldReplaceEntry = entryAt != null && (
        Number(existing.entryAt) <= 0
        || (entryComplete && existing.entryComplete !== true)
        || (entryAt < Number(existing.entryAt) && (entryComplete || existing.entryComplete !== true))
      );
      if (shouldReplaceEntry) {
        existing.entryAt = entryAt;
        existing.entryPriceUsd = entryPriceUsd;
        existing.entryMarketCapUsd = entryMarketCapUsd;
        existing.totalSupply = totalSupply;
        existing.tokenAmount = tokenAmount;
        existing.entryTxHash = txHash;
      }
      existing.entryComplete = existing.entryComplete === true || entryComplete;
      existing.historyComplete = existing.historyComplete === true || appearance?.historyComplete === true;
      existing.officialTransferCount = Math.max(Number(existing.officialTransferCount) || 0, officialTransferCount);
      continue;
    }

    fomoHistoryRecords.set(id, {
      id,
      chain: "bsc",
      token,
      tokenSymbol,
      tokenName,
      wallet,
      firstObservedAt: safeObservedAt,
      lastSeenAt: safeObservedAt,
      lastObservedAt: safeObservedAt,
      firstHolderPercentage: percentage,
      latestHolderPercentage: percentage,
      latestMarketCapUsd: tokenMarketCapUsd,
      peakMarketCapUsd: [tokenMarketCapUsd, entryMarketCapUsd]
        .filter((value) => value != null)
        .reduce((maximum, value) => Math.max(maximum, value), 0) || null,
      latestPriceUsd: tokenPriceUsd,
      sourceAddress: FOMO_OFFICIAL_SOURCE,
      verificationSource,
      entryAt,
      entryPriceUsd,
      entryMarketCapUsd,
      totalSupply,
      tokenAmount,
      entryTxHash: txHash,
      officialTransferCount,
      historyComplete: appearance?.historyComplete === true,
      entryComplete
    });
    added += 1;
  }

  if (message?.strictComplete === true) {
    let strictShare = 0;
    let strictShareKnown = true;
    for (const percentage of strictCurrentWallets.values()) {
      if (percentage == null) strictShareKnown = false;
      else strictShare += percentage;
    }
    fomoCurrentStrictSnapshots.set(token, {
      complete: true,
      count: strictCurrentWallets.size,
      share: strictShareKnown ? strictShare : null,
      observedAt: safeObservedAt
    });
  }

  trimFomoAppearanceHistory();
  if (added > 0 || metadataChanged || now - fomoHistoryLastPersistedAt >= FOMO_HISTORY_PERSIST_INTERVAL_MS) {
    await persistFomoAppearanceHistory();
  }
  const records = [...fomoHistoryRecords.values()];
  syncFomoCoordinationHistory(records);
  return {
    recorded: accepted,
    added,
    total: fomoHistoryRecords.size,
    insights: buildFomoHistoryInsights(records, token)
  };
}

async function getFomoAppearanceHistory() {
  await loadFomoAppearanceHistory();
  return [...fomoHistoryRecords.values()]
    .sort((left, right) => Number(right.entryAt || right.firstObservedAt) - Number(left.entryAt || left.firstObservedAt))
    .slice(0, FOMO_HISTORY_LIMIT);
}

async function verifyFomoHolders(message) {
  const chain = String(message?.chain || "").toLowerCase();
  const token = normalizeAddress(message?.token);
  if (chain !== "bsc" || !token || !Array.isArray(message?.holders)) {
    return { results: [], complete: false, retry: false };
  }

  const unique = new Map();
  for (const holder of message.holders.slice(0, 100)) {
    const address = normalizeAddress(holder?.address);
    const txHash = normalizeHex(holder?.txHash, 64);
    if (!address) continue;
    unique.set(address, {
      address,
      txHash,
      noBuy: holder?.noBuy === true,
      directFomo: holder?.directFomo === true
    });
  }
  if (!unique.size) return { results: [], complete: false, retry: false };

  const receiptResults = new Map();
  const pending = [];
  for (const holder of unique.values()) {
    if (!holder.txHash) continue;
    const key = `${chain}:${token}:${holder.txHash}:${holder.address}`;
    if (fomoReceiptResults.has(key)) {
      receiptResults.set(holder.address, {
        fomo: fomoReceiptResults.get(key),
        txHash: holder.txHash,
        source: "receipt-cache"
      });
    } else {
      pending.push({ ...holder, key });
    }
  }

  const chunks = [];
  for (let index = 0; index < pending.length; index += 20) {
    chunks.push(pending.slice(index, index + 20));
  }
  await Promise.allSettled(chunks.map(async (chunk) => {
    const receipts = await rpcBatch(chain, chunk.map((holder) => ({
      method: "eth_getTransactionReceipt",
      params: [holder.txHash]
    })));
    for (let index = 0; index < chunk.length; index += 1) {
      const holder = chunk[index];
      const receipt = receipts[index];
      if (!receipt) continue;
      const fomo = receiptHasOfficialFomoTransfer(receipt, token, holder.address);
      fomoReceiptResults.set(holder.key, fomo);
      receiptResults.set(holder.address, { fomo, txHash: holder.txHash, source: "receipt" });
    }
  }));

  while (fomoReceiptResults.size > FOMO_RECEIPT_CACHE_LIMIT) {
    fomoReceiptResults.delete(fomoReceiptResults.keys().next().value);
  }

  let logScan = null;
  try {
    logScan = await scanOfficialFomoTransfers(chain, token);
  } catch (_) {
    // 页面仍可使用 GMGN 给出的来源地址和单笔交易回执；日志节点恢复后
    // 下一次 3 秒刷新会自动补齐当前 Top100，不把网络失败误报成 0。
  }

  const probableFomo = [];
  for (const holder of unique.values()) {
    if (!holder.noBuy) continue;
    if (
      holder.directFomo
      || logScan?.recipients?.has(holder.address) === true
      || receiptResults.get(holder.address)?.fomo === true
    ) {
      probableFomo.push(holder.address);
    }
  }
  let poolCheck = { pools: new Set(), checked: new Set() };
  if (probableFomo.length) {
    try {
      poolCheck = await identifyAmmLiquidityPools(chain, token, probableFomo);
    } catch (_) {
      // AMM 池身份未确认时保持“核验中”，不能把池子提前算作 FOMO 钱包。
    }
  }

  const results = [];
  for (const holder of unique.values()) {
    if (!holder.noBuy) {
      results.push({
        address: holder.address,
        txHash: holder.txHash || "",
        fomo: false,
        source: "has-buy-record"
      });
      continue;
    }
    const logMatch = logScan?.recipients?.has(holder.address) === true;
    const receipt = receiptResults.get(holder.address);
    const fomoEvidence = holder.directFomo || logMatch || receipt?.fomo === true;
    if (fomoEvidence && poolCheck.pools.has(holder.address)) {
      results.push({
        address: holder.address,
        txHash: receipt?.txHash || holder.txHash || "",
        fomo: false,
        source: "amm-liquidity-pool"
      });
      continue;
    }
    if (fomoEvidence && poolCheck.checked.has(holder.address)) {
      results.push({
        address: holder.address,
        txHash: receipt?.txHash || holder.txHash || "",
        fomo: true,
        source: logMatch
          ? "official-transfer-log"
          : (receipt?.fomo === true ? receipt.source : "gmgn-official-source")
      });
      continue;
    }
    if (logScan?.complete === true || receipt) {
      results.push({
        address: holder.address,
        txHash: receipt?.txHash || holder.txHash || "",
        fomo: false,
        source: logScan?.complete === true ? "official-transfer-log" : receipt.source
      });
    }
  }

  const complete = logScan?.complete === true || results.length === unique.size;
  return {
    results,
    complete,
    retry: !complete,
    scannedFromBlock: logScan?.fromBlock ?? null,
    scannedToBlock: logScan?.toBlock ?? null,
    source: logScan ? "official-transfer-log" : "transaction-receipt"
  };
}

async function identifyAmmLiquidityPools(chain, token, addresses) {
  const endpoints = FOMO_LOG_RPC_ENDPOINTS[chain] || [];
  if (!endpoints.length) throw new Error("没有可用的 AMM 池核验节点");

  const pools = new Set();
  const checked = new Set();
  const pending = [];
  for (const address of new Set(addresses.map(normalizeAddress).filter(Boolean))) {
    const key = `${chain}:${token}:${address}`;
    if (fomoPoolResults.has(key)) {
      checked.add(address);
      if (fomoPoolResults.get(key) === true) pools.add(address);
    } else {
      pending.push({ address, key });
    }
  }

  if (pending.length) {
    // 公共 RPC 通常限制单批请求数；每批 40 个地址即 80 次 eth_call，
    // 即使 Top100 全部是候选也不会因超过批量上限导致整页一直核验中。
    for (let offset = 0; offset < pending.length; offset += 40) {
      const chunk = pending.slice(offset, offset + 40);
      const calls = chunk.flatMap(({ address }) => ([
        { method: "eth_call", params: [{ to: address, data: TOKEN0_SELECTOR }, "latest"] },
        { method: "eth_call", params: [{ to: address, data: TOKEN1_SELECTOR }, "latest"] }
      ]));
      let responses;
      try {
        responses = await rpcBatch(chain, calls, {
          endpoints,
          timeoutMs: 6000,
          allowErrors: true
        });
      } catch (_) {
        continue;
      }
      for (let index = 0; index < chunk.length; index += 1) {
        const item = chunk[index];
        const token0Raw = responses[index * 2];
        const token1Raw = responses[index * 2 + 1];
        if (typeof token0Raw !== "string" || typeof token1Raw !== "string") continue;
        const isPool = isAmmLiquidityPoolResponse(token0Raw, token1Raw, token);
        fomoPoolResults.set(item.key, isPool);
        checked.add(item.address);
        if (isPool) pools.add(item.address);
      }
    }
  }

  while (fomoPoolResults.size > FOMO_POOL_CACHE_LIMIT) {
    fomoPoolResults.delete(fomoPoolResults.keys().next().value);
  }
  return { pools, checked };
}

function parseAbiAddress(value) {
  const normalized = String(value || "").toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(normalized)) return null;
  return normalizeAddress(`0x${normalized.slice(-40)}`);
}

function isAmmLiquidityPoolResponse(token0Raw, token1Raw, token) {
  const token0 = parseAbiAddress(token0Raw);
  const token1 = parseAbiAddress(token1Raw);
  return Boolean(token0 && token1 && token0 !== token1 && (token0 === token || token1 === token));
}

async function scanOfficialFomoTransfers(chain, token) {
  const now = Date.now();
  const cached = fomoLogScans.get(token);
  if (cached && now - cached.updatedAt < FOMO_LOG_CACHE_TTL_MS) return cached;
  const running = fomoLogScanTasks.get(token);
  if (running) return running;

  const task = loadOfficialFomoTransfers(chain, token, cached)
    .finally(() => {
      if (fomoLogScanTasks.get(token) === task) fomoLogScanTasks.delete(token);
    });
  fomoLogScanTasks.set(token, task);
  return task;
}

async function loadOfficialFomoTransfers(chain, token, previous) {
  const endpoints = FOMO_LOG_RPC_ENDPOINTS[chain] || [];
  if (!endpoints.length) throw new Error("没有支持日志查询的 BSC 节点");

  const [latestHex] = await rpcBatch(chain, [{ method: "eth_blockNumber", params: [] }], {
    endpoints,
    timeoutMs: 6000
  });
  const latest = parseHexQuantity(latestHex);
  if (latest == null) throw new Error("无法读取 BSC 最新区块");

  const recipients = new Set(previous?.recipients || []);
  let historyStartFound = previous?.complete === true;
  let oldestScanned = previous?.fromBlock ?? latest;
  let newestScanned = previous?.toBlock ?? (latest - 1);

  // 已完成首次全量扫描后只补新区块。首次扫描则从最新区块向前查，
  // 一旦看到 FOMO 发射交易中的“官方地址 -> 当前代币合约”标记即可停止。
  let rangeEnd = previous ? latest : latest;
  const rangeFloor = previous
    ? Math.max(0, Number(previous.toBlock) + 1)
    : Math.max(0, latest - FOMO_LOG_LOOKBACK_BLOCKS + 1);

  if (rangeFloor <= rangeEnd) {
    while (rangeEnd >= rangeFloor) {
      const rangeStart = Math.max(rangeFloor, rangeEnd - FOMO_LOG_CHUNK_BLOCKS + 1);
      const [logs] = await rpcBatch(chain, [{
        method: "eth_getLogs",
        params: [{
          address: token,
          fromBlock: `0x${rangeStart.toString(16)}`,
          toBlock: `0x${rangeEnd.toString(16)}`,
          topics: [
            TRANSFER_TOPIC,
            [addressToTopic(FOMO_OFFICIAL_SOURCE), addressToTopic(ZERO_ADDRESS)]
          ]
        }]
      }], { endpoints, timeoutMs: 7000 });

      const summary = summarizeOfficialFomoLogs(logs, token);
      for (const address of summary.recipients) recipients.add(address);
      historyStartFound ||= summary.historyStartFound;
      oldestScanned = Math.min(oldestScanned, rangeStart);
      newestScanned = Math.max(newestScanned, rangeEnd);
      if (historyStartFound && !previous) break;
      rangeEnd = rangeStart - 1;
    }
  }

  const result = {
    recipients,
    complete: historyStartFound,
    fromBlock: oldestScanned,
    toBlock: Math.max(newestScanned, latest),
    updatedAt: Date.now()
  };
  fomoLogScans.delete(token);
  fomoLogScans.set(token, result);
  while (fomoLogScans.size > FOMO_LOG_CACHE_LIMIT) {
    fomoLogScans.delete(fomoLogScans.keys().next().value);
  }
  return result;
}

function summarizeOfficialFomoLogs(logs, token) {
  const recipients = new Set();
  let historyStartFound = false;
  for (const log of Array.isArray(logs) ? logs : []) {
    const transfer = parseTransferLog(log);
    if (!transfer || transfer.token !== token || transfer.value <= 0n) continue;
    if (transfer.from === ZERO_ADDRESS) {
      historyStartFound = true;
      continue;
    }
    if (transfer.from !== FOMO_OFFICIAL_SOURCE) continue;
    // FOMO 发射交易会先把一笔代币记到代币合约自身；它是本次扫描已经
    // 覆盖发射起点的链上标记，但代币合约本身不能算作 FOMO 钱包。
    if (transfer.to === token) {
      historyStartFound = true;
      continue;
    }
    recipients.add(transfer.to);
  }
  return { recipients, historyStartFound };
}

function addressToTopic(address) {
  const normalized = normalizeAddress(address);
  return normalized ? `0x${normalized.slice(2).padStart(64, "0")}` : null;
}

function receiptHasOfficialFomoTransfer(receipt, token, holder) {
  const logs = Array.isArray(receipt?.logs) ? receipt.logs : [];
  return logs.some((log) => {
    const transfer = parseTransferLog(log);
    return transfer
      && transfer.token === token
      && transfer.from === FOMO_OFFICIAL_SOURCE
      && transfer.to === holder
      && transfer.value > 0n;
  });
}

async function openXFast(url, sourceTab) {
  const windowId = sourceTab?.windowId;
  if (windowId == null) {
    throw new Error("无法确定当前浏览器窗口");
  }

  const targetTab = await findOrCreateXTab(
    windowId,
    sourceTab?.incognito === true,
    true,
    url
  );

  let updatedTab = targetTab;
  if (targetTab.active !== true) {
    // 先切到专用标签，再开始加载目标地址，避免用户感觉点击数秒后才跳页。
    updatedTab = await chrome.tabs.update(targetTab.id, { active: true });
  }

  const currentUrl = targetTab.pendingUrl || targetTab.url || "";
  if (currentUrl !== url) {
    updatedTab = await chrome.tabs.update(targetTab.id, { url });
  }
  try {
    await chrome.windows.update(windowId, { focused: true });
  } catch (error) {
    reportError(error);
  }

  return updatedTab;
}

async function findOrCreateXTab(windowId, incognito, active, createUrl) {
  const storageKey = getDedicatedTabStorageKey(windowId, incognito);
  const runningTask = dedicatedTabTasks.get(storageKey);
  if (runningTask) return runningTask;

  const task = loadOrCreateDedicatedXTab(storageKey, windowId, incognito, active, createUrl);
  dedicatedTabTasks.set(storageKey, task);

  try {
    return await task;
  } finally {
    if (dedicatedTabTasks.get(storageKey) === task) {
      dedicatedTabTasks.delete(storageKey);
    }
  }
}

async function loadOrCreateDedicatedXTab(storageKey, windowId, incognito, active, createUrl) {
  const stored = await chrome.storage.session.get(storageKey);
  const storedTabId = stored?.[storageKey];

  if (Number.isInteger(storedTabId)) {
    try {
      const storedTab = await chrome.tabs.get(storedTabId);
      const storedUrl = storedTab.pendingUrl || storedTab.url || "";
      if (
        storedTab.windowId === windowId &&
        storedTab.incognito === incognito &&
        isSafeXUrl(storedUrl)
      ) {
        return storedTab;
      }
    } catch (_) {
      // 标签已关闭；下面创建新的专用标签。
    }

    await chrome.storage.session.remove(storageKey);
  }

  const createdTab = await chrome.tabs.create({
    windowId,
    url: createUrl,
    active
  });
  if (createdTab.id == null) throw new Error("无法创建 X 专用标签页");

  await chrome.storage.session.set({ [storageKey]: createdTab.id });
  return createdTab;
}

function getDedicatedTabStorageKey(windowId, incognito) {
  return `${X_TAB_STORAGE_PREFIX}:${incognito ? "incognito" : "normal"}:${windowId}`;
}

function isSafeXUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)(?:x\.com|twitter\.com)$/i.test(url.hostname);
  } catch (_) {
    return false;
  }
}

function reportError(error) {
  console.warn("[X 加速助手]", error);
}

async function classifyTrackingAction(message) {
  const input = normalizeTrackingInput(message);
  if (!input) return { action: null, confidence: "none" };

  const stableKey = trackingStableKey(input);
  await loadTrackingActionResults();
  const stored = trackingActionResults.get(stableKey);
  if (stored?.action) {
    return {
      action: stored.action,
      confidence: stored.confidence || "session-cache"
    };
  }

  const taskKey = `${stableKey}:${input.hint || ""}`;
  const existing = trackingActionTasks.get(taskKey);
  if (existing) return existing;

  const task = loadTrackingAction(input);
  trackingActionTasks.set(taskKey, task);
  trimTrackingActionCache();

  try {
    const result = await task;
    if (result?.action) rememberTrackingActionResult(stableKey, result);
    if (result?.retry && trackingActionTasks.get(taskKey) === task) {
      trackingActionTasks.delete(taskKey);
    }
    return result;
  } catch (error) {
    if (trackingActionTasks.get(taskKey) === task) {
      trackingActionTasks.delete(taskKey);
    }
    throw error;
  }
}

function trackingStableKey(input) {
  return `${input.chain}:${input.txHash}:${input.wallet}:${input.token}`;
}

async function loadTrackingActionResults() {
  if (trackingActionResultsLoaded) return;
  if (!trackingActionResultsLoadTask) {
    trackingActionResultsLoadTask = chrome.storage.session.get(TRACKING_RESULT_STORAGE_KEY)
      .then((stored) => {
        const values = stored?.[TRACKING_RESULT_STORAGE_KEY];
        if (!values || typeof values !== "object" || Array.isArray(values)) return;
        for (const [key, result] of Object.entries(values)) {
          if (!result || !TRACKING_HINTS.has(result.action)) continue;
          trackingActionResults.set(key, {
            action: result.action,
            confidence: result.confidence || "session-cache",
            updatedAt: Number(result.updatedAt) || 0
          });
        }
        trimTrackingResultCache();
      })
      .catch(() => {})
      .finally(() => {
        trackingActionResultsLoaded = true;
      });
  }
  await trackingActionResultsLoadTask;
}

function rememberTrackingActionResult(key, result) {
  trackingActionResults.delete(key);
  trackingActionResults.set(key, {
    action: result.action,
    confidence: result.confidence || "chain",
    updatedAt: Date.now()
  });
  trimTrackingResultCache();
  scheduleTrackingResultFlush();
}

function trimTrackingResultCache() {
  while (trackingActionResults.size > TRACKING_ACTION_CACHE_LIMIT) {
    trackingActionResults.delete(trackingActionResults.keys().next().value);
  }
}

function scheduleTrackingResultFlush() {
  if (trackingActionResultsFlushTimer != null) return;
  trackingActionResultsFlushTimer = setTimeout(() => {
    trackingActionResultsFlushTimer = null;
    const values = Object.fromEntries(trackingActionResults);
    chrome.storage.session.set({ [TRACKING_RESULT_STORAGE_KEY]: values }).catch(() => {});
  }, 100);
}

function normalizeTrackingInput(message) {
  const chain = String(message?.chain || "").toLowerCase();
  const txHash = normalizeHex(message?.txHash, 64);
  const wallet = normalizeAddress(message?.wallet);
  const token = normalizeAddress(message?.token);
  const hintValue = String(message?.hint || "");
  const hint = TRACKING_HINTS.has(hintValue) ? hintValue : null;

  if (!TRACKING_RPC_ENDPOINTS[chain] || !txHash || !wallet || !token) {
    return null;
  }

  return { chain, txHash, wallet, token, hint };
}

function normalizeHex(value, length) {
  const normalized = String(value || "").toLowerCase();
  return new RegExp(`^0x[0-9a-f]{${length}}$`).test(normalized)
    ? normalized
    : null;
}

function normalizeAddress(value) {
  return normalizeHex(value, 40);
}

async function loadTrackingAction(input) {
  const [receipt, transaction] = await rpcBatch(input.chain, [
    { method: "eth_getTransactionReceipt", params: [input.txHash] },
    { method: "eth_getTransactionByHash", params: [input.txHash] }
  ]);

  if (!receipt || !transaction) {
    return { action: null, confidence: "pending", retry: true };
  }

  const base = classifyActionFromChainData({
    receipt,
    transaction,
    wallet: input.wallet,
    token: input.token,
    hint: input.hint
  });

  if (base.action || !base.balancePhase) {
    return base;
  }

  const blockNumber = parseHexQuantity(receipt.blockNumber);
  if (blockNumber == null) return { action: null, confidence: "none" };

  const blockTag = base.balancePhase === "before"
    ? `0x${Math.max(0, blockNumber - 1).toString(16)}`
    : `0x${blockNumber.toString(16)}`;
  const balance = await readTokenBalance(
    input.chain,
    input.token,
    input.wallet,
    blockTag
  );

  return classifyActionFromChainData({
    receipt,
    transaction,
    wallet: input.wallet,
    token: input.token,
    hint: input.hint,
    balancePhase: base.balancePhase,
    balance
  });
}

function classifyActionFromChainData({
  receipt,
  transaction,
  wallet,
  token,
  hint = null,
  balancePhase = null,
  balance = null
}) {
  wallet = normalizeAddress(wallet);
  token = normalizeAddress(token);
  if (!wallet || !token) return { action: null, confidence: "none" };

  const logs = Array.isArray(receipt?.logs) ? receipt.logs : [];
  const tokenTransfers = logs
    .map(parseTransferLog)
    .filter((entry) => entry && entry.token === token);
  if (!tokenTransfers.length) {
    return { action: null, confidence: "none" };
  }

  let incoming = 0n;
  let outgoing = 0n;
  let burned = 0n;
  for (const transfer of tokenTransfers) {
    if (transfer.to === wallet) incoming += transfer.value;
    if (transfer.from === wallet) outgoing += transfer.value;
    if (transfer.from === wallet && BURN_ADDRESSES.has(transfer.to)) {
      burned += transfer.value;
    }
  }

  if (burned > 0n && incoming === 0n && burned === outgoing) {
    return { action: "burn", confidence: "chain" };
  }

  const direction = incoming > outgoing
    ? "in"
    : outgoing > incoming
      ? "out"
      : null;
  if (!direction) return { action: null, confidence: "none" };

  const isSwap = logs.some((log) => (
    SWAP_TOPICS.has(String(log?.topics?.[0] || "").toLowerCase())
  ));
  const counterflow = hasCounterflow(logs, wallet, token, direction);
  const txFrom = normalizeAddress(transaction?.from);
  const txTo = normalizeAddress(transaction?.to);
  const input = String(transaction?.input || transaction?.data || "").toLowerCase();
  const nativeValue = parseHexBigInt(transaction?.value) || 0n;
  const directTokenTransfer = txTo === token && (
    input.startsWith("0xa9059cbb") || input.startsWith("0x23b872dd")
  );
  const hintSaysBuy = (hint === "trade-buy" || hint === "build" || hint === "add") && direction === "in";
  const hintSaysSell = (hint === "trade-sell" || hint === "reduce" || hint === "clear") && direction === "out";
  const hintSaysTrade = hint === "trade" || hintSaysBuy || hintSaysSell;
  const trade = isSwap || counterflow || hintSaysTrade || (
    direction === "in" && txFrom === wallet && nativeValue > 0n
  );

  if (!trade) {
    if (direction === "in" && txFrom !== wallet) {
      return { action: "transfer-in", confidence: "chain" };
    }
    if (direction === "out" && directTokenTransfer) {
      return { action: "transfer-out", confidence: "chain" };
    }

    // 合约交互且没有 Swap/对价流时可能是桥、质押或发射台操作，宁可不着色，
    // 也不要把它误报成普通转账或买卖。
    return { action: null, confidence: "ambiguous" };
  }

  const wantedPhase = direction === "in" ? "before" : "after";
  if (balancePhase !== wantedPhase || typeof balance !== "bigint") {
    return { action: null, confidence: "chain", balancePhase: wantedPhase };
  }

  if (direction === "in") {
    return {
      action: balance === 0n ? "build" : "add",
      confidence: "chain"
    };
  }

  return {
    action: balance === 0n ? "clear" : "reduce",
    confidence: "chain"
  };
}

function parseTransferLog(log) {
  const topics = Array.isArray(log?.topics) ? log.topics : [];
  if (String(topics[0] || "").toLowerCase() !== TRANSFER_TOPIC || topics.length < 3) {
    return null;
  }

  const token = normalizeAddress(log.address);
  const from = topicToAddress(topics[1]);
  const to = topicToAddress(topics[2]);
  const value = parseHexBigInt(log.data);
  if (!token || !from || !to || value == null) return null;
  return { token, from, to, value };
}

function topicToAddress(topic) {
  const normalized = String(topic || "").toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(normalized)) return null;
  return normalizeAddress(`0x${normalized.slice(-40)}`);
}

function hasCounterflow(logs, wallet, token, direction) {
  for (const log of logs) {
    const transfer = parseTransferLog(log);
    if (!transfer || transfer.token === token) continue;
    if (direction === "in" && transfer.from === wallet && transfer.value > 0n) {
      return true;
    }
    if (direction === "out" && transfer.to === wallet && transfer.value > 0n) {
      return true;
    }
  }
  return false;
}

async function readTokenBalance(chain, token, wallet, blockTag) {
  const data = `0x70a08231${wallet.slice(2).padStart(64, "0")}`;
  const [result] = await rpcBatch(chain, [{
    method: "eth_call",
    params: [{ to: token, data }, blockTag]
  }]);
  const balance = parseHexBigInt(result);
  if (balance == null) throw new Error("无法读取代币余额");
  return balance;
}

async function rpcBatch(chain, calls, options = {}) {
  const endpoints = Array.isArray(options.endpoints)
    ? options.endpoints
    : (TRACKING_RPC_ENDPOINTS[chain] || []);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 4500;
  let lastError = new Error("没有可用的链节点");

  for (const endpoint of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload = calls.map((call, index) => ({
        jsonrpc: "2.0",
        id: index + 1,
        method: call.method,
        params: call.params
      }));
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
      const json = await response.json();
      if (!Array.isArray(json)) throw new Error("RPC 未返回批量结果");
      const byId = new Map(json.map((item) => [Number(item.id), item]));
      return calls.map((_, index) => {
        const item = byId.get(index + 1);
        if (!item || item.error) {
          if (options.allowErrors === true) return null;
          throw new Error(item?.error?.message || "RPC 返回缺少结果");
        }
        return item.result;
      });
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

function parseHexBigInt(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) return null;
  try {
    return BigInt(value);
  } catch (_) {
    return null;
  }
}

function parseHexQuantity(value) {
  const number = parseHexBigInt(value);
  if (number == null || number > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(number);
}

function trimTrackingActionCache() {
  while (trackingActionTasks.size > TRACKING_ACTION_CACHE_LIMIT) {
    const oldestKey = trackingActionTasks.keys().next().value;
    trackingActionTasks.delete(oldestKey);
  }
}

function reportTrackingError(error) {
  const message = String(error?.message || error || "");
  if (/abort|timeout|failed to fetch/i.test(message)) return;
  console.warn("[GMGN 追踪分类]", error);
}
