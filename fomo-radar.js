(() => {
  "use strict";

  if (window.__GMGN_FOMO_RADAR_INSTALLED__) return;
  window.__GMGN_FOMO_RADAR_INSTALLED__ = true;

  const POLL_MESSAGE = "POLL_GMGN_FOMO_OFFICIAL_MONITOR";
  const MARKET_METADATA_MESSAGE = "GMGN_HELPER_FOMO_MARKET_METADATA_V1";
  const UPDATE_METADATA_MESSAGE = "UPDATE_GMGN_FOMO_TOKEN_METADATA";
  const TOKEN_NAVIGATION_REQUEST_TYPE = "GMGN_HELPER_TOKEN_NAVIGATE_V1";
  const OFFICIAL_SOURCE = "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f";
  const HOST_ID = "gmgn-fomo-radar-host";
  const POSITION_STORAGE_KEY = "gmgnFomoRadarPositionV1";
  const DRAG_THRESHOLD_PX = 4;
  const VIEWPORT_MARGIN_PX = 8;
  const POLL_INTERVAL_MS = 3000;
  const ALERT_MAX_MARKET_CAP_USD = 5_000_000;
  // service worker 刚唤醒时可能需要恢复主账本；一次响应变慢不能被页面误报
  // 成 WebSocket 重连，更不能清空已经展示的本地快照。
  const POLL_TIMEOUT_MS = 6500;
  const NOTICE_TTL_MS = 15000;
  const pendingCandidates = new Map();
  const marketMetadata = new Map();
  const persistedMarketMetadata = new Map();
  const shownAlerts = new Map();
  let expanded = false;
  let showObservations = false;
  let soundEnabled = true;
  let monitorStatus = "starting";
  let lastBlock = 0;
  let lastEventAt = 0;
  let ledgerStartedAt = 0;
  let lastCatchupAt = 0;
  let lastCatchupErrorAt = 0;
  let lastCatchupError = "";
  let lastSocketMessageAt = 0;
  let lastBalanceRefreshAt = 0;
  let catchupRunning = false;
  let balanceRefreshRunning = false;
  let polling = false;
  let pollRequestId = 0;
  let activePollRequestId = 0;
  let pollWatchdogTimer = 0;
  let host = null;
  let shadow = null;
  let listScrollState = null;
  let pollTimer = 0;
  let noticeTimer = 0;
  let recentNotice = null;
  let contextInvalidated = false;
  let radarPosition = null;
  let radarPositionDirty = false;
  let dragState = null;
  let suppressToggleClickUntil = 0;

  function normalizeText(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function normalizeRadarPosition(value) {
    const x = Number(value?.x);
    const y = Number(value?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: Math.round(x), y: Math.round(y) };
  }

  function fallbackStoredPosition() {
    try {
      return normalizeRadarPosition(JSON.parse(localStorage.getItem(POSITION_STORAGE_KEY) || "null"));
    } catch (_) {
      return null;
    }
  }

  async function loadRadarPosition() {
    try {
      const local = globalThis.chrome?.storage?.local;
      if (typeof local?.get === "function") {
        const stored = await local.get(POSITION_STORAGE_KEY);
        return normalizeRadarPosition(stored?.[POSITION_STORAGE_KEY]);
      }
    } catch (_) {
      // 自动化夹具或扩展更新期间存储可能暂时不可用，退回同源本地存储。
    }
    return fallbackStoredPosition();
  }

  function persistRadarPosition(position) {
    const normalized = normalizeRadarPosition(position);
    if (!normalized) return;
    try {
      const local = globalThis.chrome?.storage?.local;
      if (typeof local?.set === "function") {
        Promise.resolve(local.set({ [POSITION_STORAGE_KEY]: normalized })).catch(() => {});
        return;
      }
    } catch (_) {
      // 继续使用同源本地存储，不能因为持久化失败影响拖动本身。
    }
    try {
      localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(normalized));
    } catch (_) {
      // 禁用本地存储时仍保留当前页面内的位置。
    }
  }

  function clampRadarPosition(position, rootElement) {
    const normalized = normalizeRadarPosition(position);
    if (!normalized || !rootElement) return null;
    const bounds = rootElement.getBoundingClientRect();
    const maxX = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - bounds.width - VIEWPORT_MARGIN_PX);
    const maxY = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - bounds.height - VIEWPORT_MARGIN_PX);
    return {
      x: Math.min(Math.max(normalized.x, VIEWPORT_MARGIN_PX), maxX),
      y: Math.min(Math.max(normalized.y, VIEWPORT_MARGIN_PX), maxY)
    };
  }

  function applyRadarPosition() {
    const rootElement = shadow?.querySelector(".root");
    if (!rootElement || !radarPosition) return;
    const position = clampRadarPosition(radarPosition, rootElement);
    if (!position) return;
    rootElement.style.left = `${position.x}px`;
    rootElement.style.top = `${position.y}px`;
    rootElement.style.right = "auto";
  }

  function beginRadarDrag(event, handle, ignoreControls) {
    if (event.button !== 0 || event.isPrimary === false) return;
    if (ignoreControls && event.target instanceof Element && event.target.closest("button")) return;
    const rootElement = shadow?.querySelector(".root");
    if (!rootElement) return;
    const bounds = rootElement.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: bounds.left,
      originY: bounds.top,
      moved: false,
      handle,
      rootElement
    };
    try {
      handle.setPointerCapture(event.pointerId);
    } catch (_) {
      // 不支持捕获时仍可在指针留在拖动条内完成拖动。
    }
  }

  function moveRadarDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const deltaX = event.clientX - dragState.startX;
    const deltaY = event.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD_PX) return;
    dragState.moved = true;
    dragState.handle.classList.add("dragging");
    const position = clampRadarPosition({
      x: dragState.originX + deltaX,
      y: dragState.originY + deltaY
    }, dragState.rootElement);
    if (!position) return;
    radarPosition = position;
    radarPositionDirty = true;
    dragState.rootElement.style.left = `${position.x}px`;
    dragState.rootElement.style.top = `${position.y}px`;
    dragState.rootElement.style.right = "auto";
    event.preventDefault();
    event.stopPropagation();
  }

  function endRadarDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const completed = dragState;
    dragState = null;
    completed.handle.classList.remove("dragging");
    try {
      completed.handle.releasePointerCapture(event.pointerId);
    } catch (_) {
      // 指针捕获可能已由浏览器自动释放。
    }
    if (!completed.moved || !radarPosition) return;
    suppressToggleClickUntil = Date.now() + 350;
    persistRadarPosition(radarPosition);
    event.preventDefault();
    event.stopPropagation();
  }

  function installRadarDragHandle(handle, ignoreControls = false) {
    if (!handle) return;
    handle.addEventListener("pointerdown", (event) => beginRadarDrag(event, handle, ignoreControls));
    handle.addEventListener("pointermove", moveRadarDrag);
    handle.addEventListener("pointerup", endRadarDrag);
    handle.addEventListener("pointercancel", endRadarDrag);
  }

  function stopAfterContextInvalidation() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    polling = false;
    activePollRequestId = 0;
    window.clearTimeout(pollWatchdogTimer);
    pollWatchdogTimer = 0;
    window.clearInterval(pollTimer);
    pollTimer = 0;
    window.clearTimeout(noticeTimer);
    noticeTimer = 0;
    recentNotice = null;
    dragState = null;
    host?.remove();
    host = null;
    shadow = null;
  }

  function sendExtensionMessage(message, callback) {
    if (contextInvalidated) return false;
    try {
      const runtime = globalThis.chrome?.runtime;
      if (typeof runtime?.sendMessage !== "function") return false;
      runtime.sendMessage(message, (response) => {
        try {
          const runtimeError = runtime.lastError || null;
          callback?.(response, runtimeError);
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

  function normalizeAddress(value) {
    const address = normalizeText(value).toLowerCase();
    return /^0x[0-9a-f]{40}$/.test(address) ? address : "";
  }

  function shortAddress(value) {
    return value ? `${value.slice(0, 6)}…${value.slice(-4)}` : "--";
  }

  function safeLabel(item) {
    return normalizeText(item?.symbol || item?.name) || shortAddress(item?.token);
  }

  function activeRecentNotice() {
    if (!recentNotice) return null;
    if (Date.now() - recentNotice.createdAt <= NOTICE_TTL_MS) return recentNotice;
    recentNotice = null;
    return null;
  }

  function setRecentNotice(candidate) {
    const token = normalizeAddress(candidate?.token);
    if (!token) return;
    window.clearTimeout(noticeTimer);
    const currentCount = nullableNonNegativeInteger(candidate?.trackedCount)
      ?? nullableNonNegativeInteger(candidate?.observedHoldingCount)
      ?? Math.max(0, Number(candidate?.recentCount) || 0);
    const currentShare = normalizeShare(candidate?.trackedShare)
      ?? normalizeShare(candidate?.observedHoldingShare)
      ?? normalizeShare(candidate?.recentShare);
    recentNotice = {
      token,
      label: safeLabel(candidate),
      recentCount: Math.max(0, Number(candidate?.recentCount) || 0),
      currentCount,
      currentShare,
      createdAt: Date.now()
    };
    noticeTimer = window.setTimeout(() => {
      noticeTimer = 0;
      recentNotice = null;
      renderNow();
    }, NOTICE_TTL_MS);
  }

  function noticeMarkup(notice, placement) {
    if (!notice) return "";
    const summary = `${notice.label} · 5m ${notice.recentCount}个 · 当前 ${notice.currentCount}个/${formatShare(notice.currentShare)}`;
    return `<button class="notice notice-${placement}" data-token="${notice.token}" type="button" title="在当前页查看 ${escapeHtml(notice.label)}"><strong>新异动</strong><span>${escapeHtml(summary)}</span></button>`;
  }

  function levelRank(level) {
    return level === "strong" ? 3 : level === "warning" ? 2 : level === "accumulating" ? 1 : 0;
  }

  function levelText(level) {
    if (level === "strong") return "强异动";
    if (level === "warning") return "批量进场";
    if (level === "accumulating") return "开始聚集";
    if (level === "rapid") return "快速异动";
    if (level === "distribution") return "大规模分发";
    return "官方转入";
  }

  function candidateVisualLevel(candidate) {
    const count = Math.max(0, Number(candidate?.recentCount) || 0);
    const share = normalizeShare(candidate?.recentShare) ?? 0;
    if (count >= 10 || share >= 0.02) return "strong";
    if (count >= 5 || share >= 0.005) return "warning";
    if (count >= 2 || Number(candidate?.repeatedWalletCount) >= 2) return "accumulating";
    return "watch";
  }

  function isActionableCandidate(candidate) {
    if (!candidate || candidate.balanceSnapshotStale === true) return false;
    const currentMarketCapUsd = normalizeUsd(
      candidate.tokenMarketCapUsd
      ?? marketMetadata.get(normalizeAddress(candidate.token))?.tokenMarketCapUsd
    );
    // 高市值代币继续记录、展示和刷新，只关闭打扰型提醒。市值暂时未知时
    // 保留原判断；一旦页面或本地缓存补到明确市值，立即应用 $5M 上限。
    if (currentMarketCapUsd != null && currentMarketCapUsd >= ALERT_MAX_MARKET_CAP_USD) return false;
    const count = Math.max(0, Number(candidate.recentCount) || 0);
    const share = normalizeShare(candidate.recentShare) ?? 0;
    const repeated = Math.max(0, Number(candidate.repeatedWalletCount) || 0);
    return (count >= 5 && share >= 0.002)
      || (count >= 3 && repeated >= 2 && share >= 0.001);
  }

  function statusText() {
    if (lastBlock <= 0) {
      if (monitorStatus === "live") return "实时流已连接，正在取得首个区块";
      if (monitorStatus === "connecting") return "正在连接 BSC 实时流";
      if (catchupRunning) return "正在建立链上基线";
      if (lastCatchupErrorAt > 0) return "HTTP 基线暂不可用，实时流重试中";
      return "正在建立链上基线";
    }
    if (monitorStatus === "live") return "链上实时监听中";
    if (monitorStatus === "polling" && catchupRunning) return "HTTP 实时补账中";
    if (monitorStatus === "polling") return "链上监听中（HTTP 兜底）";
    if (monitorStatus === "connecting") {
      return lastBlock > 0 ? "本地账本已展示，实时流连接中" : "正在连接 BSC 实时流";
    }
    if (monitorStatus === "recovering") return "链上监听恢复中（本地账本可用）";
    return "本地账本已展示，正在连接 BSC";
  }

  // 网络超时或 service worker 短暂唤醒时只更新连接文案。旧版会在每次失败
  // 后重建整棵 Shadow DOM，导致滚动位置、按钮和已有卡片反复闪断，看起来像
  // “数据丢失/插件卡住”。已展示的数据必须原地保留，等后台恢复后无感替换。
  function updateConnectionStatusOnly() {
    if (!shadow?.querySelector(".root")) {
      renderNow();
      return;
    }
    const status = statusText();
    const headerStatus = shadow.querySelector("header small");
    if (headerStatus) headerStatus.textContent = status;
    const toggleStatus = shadow.querySelector(".toggle span:last-child");
    if (toggleStatus && pendingCandidates.size === 0) {
      toggleStatus.textContent = `FOMO监控 · ${status}`;
    }
    const empty = shadow.querySelector(".empty");
    if (empty && pendingCandidates.size === 0) {
      empty.textContent = `当前没有符合一级口径的官方直转异动 · ${status}`;
    }
  }

  function formatShare(value) {
    if (value == null || value === "") return "--";
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return "--";
    const percent = number * 100;
    if (percent > 0 && percent < 0.01) return "<0.01%";
    return `${percent.toFixed(2)}%`;
  }

  function normalizeUsd(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function normalizeTokenCreatedAt(value) {
    if (value == null || value === "") return null;
    let timestamp = Number(value);
    if (!Number.isFinite(timestamp)) timestamp = Date.parse(String(value));
    if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
    if (timestamp < 1e12) timestamp *= 1000;
    if (timestamp < Date.UTC(2015, 0, 1) || timestamp > Date.now() + 24 * 60 * 60 * 1000) return null;
    return Math.floor(timestamp);
  }

  function formatTokenAge(value) {
    const timestamp = normalizeTokenCreatedAt(value);
    if (timestamp == null) return "--";
    const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d`;
    if (days < 365) return `${Math.floor(days / 30)}mo`;
    const years = days / 365;
    return `${years >= 10 ? Math.floor(years) : years.toFixed(1).replace(/\.0$/, "")}y`;
  }

  function formatUsd(value) {
    const number = normalizeUsd(value);
    if (number == null) return "--";
    if (number >= 1e9) return `$${(number / 1e9).toFixed(number >= 1e10 ? 1 : 2).replace(/\.0+$/, "")}B`;
    if (number >= 1e6) return `$${(number / 1e6).toFixed(number >= 1e7 ? 1 : 2).replace(/\.0+$/, "")}M`;
    if (number >= 1e3) return `$${(number / 1e3).toFixed(number >= 1e4 ? 1 : 2).replace(/\.0+$/, "")}K`;
    if (number >= 1) return `$${number.toFixed(number >= 100 ? 0 : 2).replace(/\.0+$/, "")}`;
    return `$${number.toPrecision(3)}`;
  }

  function normalizeShare(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function nullableNonNegativeInteger(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 ? number : null;
  }

  function highestUsd(...values) {
    let highest = null;
    for (const value of values) {
      const number = normalizeUsd(value);
      if (number == null) continue;
      highest = highest == null ? number : Math.max(highest, number);
    }
    return highest;
  }

  function normalizedMarketMetadata(raw) {
    const token = normalizeAddress(raw?.token);
    if (!token) return null;
    const symbol = normalizeText(raw?.symbol).slice(0, 32);
    const name = normalizeText(raw?.name).slice(0, 80);
    const tokenMarketCapUsd = normalizeUsd(raw?.tokenMarketCapUsd);
    // 任意一次可靠的当前市值都是已观察峰值的下限。峰值只按完整 CA
    // 聚合，绝不能按 symbol/name 合并，否则同名代币会互相污染。
    const peakTokenMarketCapUsd = highestUsd(raw?.peakTokenMarketCapUsd, tokenMarketCapUsd);
    const tokenCreatedAt = normalizeTokenCreatedAt(raw?.tokenCreatedAt);
    if (!symbol && !name && tokenMarketCapUsd == null && peakTokenMarketCapUsd == null && tokenCreatedAt == null) return null;
    return { token, symbol, name, tokenMarketCapUsd, peakTokenMarketCapUsd, tokenCreatedAt };
  }

  function mergeMarketMetadata(raw) {
    const info = normalizedMarketMetadata(raw);
    if (!info) return null;
    const previous = marketMetadata.get(info.token) || {};
    const merged = {
      token: info.token,
      symbol: info.symbol || previous.symbol || "",
      name: info.name || previous.name || "",
      tokenMarketCapUsd: info.tokenMarketCapUsd ?? previous.tokenMarketCapUsd ?? null,
      peakTokenMarketCapUsd: highestUsd(
        previous.peakTokenMarketCapUsd,
        previous.tokenMarketCapUsd,
        info.peakTokenMarketCapUsd,
        info.tokenMarketCapUsd
      ),
      tokenCreatedAt: info.tokenCreatedAt != null
        ? Math.min(info.tokenCreatedAt, previous.tokenCreatedAt ?? info.tokenCreatedAt)
        : previous.tokenCreatedAt ?? null
    };
    const before = `${previous.symbol || ""}|${previous.name || ""}|${previous.tokenMarketCapUsd ?? ""}|${previous.peakTokenMarketCapUsd ?? ""}|${previous.tokenCreatedAt ?? ""}`;
    const after = `${merged.symbol}|${merged.name}|${merged.tokenMarketCapUsd ?? ""}|${merged.peakTokenMarketCapUsd ?? ""}|${merged.tokenCreatedAt ?? ""}`;
    marketMetadata.set(info.token, merged);
    return { merged, changed: before !== after };
  }

  function resolvedRepeatedToken(raw) {
    const token = normalizeAddress(raw?.token);
    if (!token) return null;
    const central = marketMetadata.get(token) || {};
    const symbol = normalizeText(raw?.symbol || central.symbol).slice(0, 32);
    const name = normalizeText(raw?.name || central.name).slice(0, 80);
    const currentMarketCapUsd = normalizeUsd(raw?.currentMarketCapUsd ?? central.tokenMarketCapUsd);
    return {
      ...raw,
      token,
      symbol,
      name,
      currentMarketCapUsd,
      peakMarketCapUsd: highestUsd(
        raw?.peakMarketCapUsd,
        raw?.currentMarketCapUsd,
        central.peakTokenMarketCapUsd,
        central.tokenMarketCapUsd
      )
    };
  }

  function persistMarketMetadata(info) {
    if (!info || contextInvalidated) return;
    const signature = `${info.symbol || ""}|${info.name || ""}|${info.tokenMarketCapUsd ?? ""}|${info.peakTokenMarketCapUsd ?? ""}|${info.tokenCreatedAt ?? ""}`;
    if (persistedMarketMetadata.get(info.token) === signature) return;
    persistedMarketMetadata.set(info.token, signature);
    sendExtensionMessage({
      type: UPDATE_METADATA_MESSAGE,
      ...info
    });
  }

  function applyMarketMetadataList(values) {
    let changed = false;
    for (const raw of Array.isArray(values) ? values : []) {
      const result = mergeMarketMetadata(raw);
      if (!result) continue;
      const { merged } = result;
      if (result.changed) {
        changed = true;
        persistMarketMetadata(merged);
      }
      const candidate = pendingCandidates.get(merged.token);
      if (!candidate) continue;
      const before = `${candidate.symbol}|${candidate.name}|${candidate.tokenMarketCapUsd}|${candidate.tokenCreatedAt}`;
      candidate.symbol = merged.symbol || candidate.symbol;
      candidate.name = merged.name || candidate.name;
      candidate.tokenMarketCapUsd = merged.tokenMarketCapUsd ?? candidate.tokenMarketCapUsd;
      candidate.tokenCreatedAt = merged.tokenCreatedAt ?? candidate.tokenCreatedAt;
      const after = `${candidate.symbol}|${candidate.name}|${candidate.tokenMarketCapUsd}|${candidate.tokenCreatedAt}`;
      if (before !== after) changed = true;
    }
    if (changed) renderNow();
  }

  function formatTime(value) {
    const timestamp = Number(value);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return "--";
    const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (seconds < 60) return `${seconds}秒前`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}分钟前`;
    return `${Math.floor(seconds / 3600)}小时前`;
  }

  function gmgnTokenUrl(token) {
    return `https://gmgn.ai/bsc/token/${encodeURIComponent(token)}`;
  }

  function navigateTokenInCurrentPage(token) {
    const normalized = normalizeAddress(token);
    if (!normalized) return false;
    window.postMessage({
      type: TOKEN_NAVIGATION_REQUEST_TYPE,
      token: normalized,
      requestId: `${Date.now()}-${Math.random().toString(36).slice(2)}`
    }, location.origin);
    return true;
  }

  function gmgnWalletUrl(wallet) {
    return `https://gmgn.ai/bsc/address/${encodeURIComponent(wallet)}`;
  }

  function openUrl(url) {
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function copyAddress(address, button) {
    const normalized = normalizeAddress(address);
    if (!normalized) return;
    try {
      await navigator.clipboard.writeText(normalized);
    } catch {
      const input = document.createElement("textarea");
      input.value = normalized;
      input.style.position = "fixed";
      input.style.opacity = "0";
      (document.body || document.documentElement).appendChild(input);
      input.select();
      document.execCommand("copy");
      input.remove();
    }
    if (!button?.isConnected) return;
    const text = button.textContent;
    button.textContent = "已复制";
    setTimeout(() => {
      if (button.isConnected) button.textContent = text;
    }, 900);
  }

  function installHost() {
    if (host?.isConnected) return;
    host = document.getElementById(HOST_ID) || document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("data-gmgn-helper-owned", "true");
    // GMGN 使用 document 级委托点击处理 SPA 跳转。Shadow DOM 事件仍会以
    // composed 事件穿出宿主；插件按钮若继续冒泡，会被 GMGN 当成页面卡片
    // 点击，造成当前标签导航、内容脚本重建和监听中断。
    if (host.dataset.gmgnHelperEventIsolation !== "true") {
      host.dataset.gmgnHelperEventIsolation = "true";
      for (const type of ["click", "dblclick", "pointerdown", "pointerup", "mousedown", "mouseup", "contextmenu", "keydown", "keyup"]) {
        host.addEventListener(type, (event) => event.stopPropagation());
      }
    }
    shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    if (!host.isConnected) (document.body || document.documentElement).appendChild(host);
  }

  function isProminentChainCandidate(candidate) {
    if (!candidate) return false;
    return Number(candidate.rapidCount) >= 2
      || Number(candidate.earlyCount) >= 2
      || Number(candidate.recentCount) >= 2
      || Number(candidate.confirmationCount) >= 3
      || Number(candidate.repeatedWalletCount) >= 2;
  }

  function sortedChainCandidates() {
    return [...pendingCandidates.values()]
      .filter((candidate) => Array.isArray(candidate.officialWallets) && candidate.officialWallets.length > 0)
      .sort((left, right) => Number(right.recentCount) - Number(left.recentCount)
        || (normalizeShare(right.recentShare) ?? -1) - (normalizeShare(left.recentShare) ?? -1)
        || Number(right.rapidCount) - Number(left.rapidCount)
        || Number(right.repeatedWalletCount) - Number(left.repeatedWalletCount)
        || Number(right.maxCohortOverlap) - Number(left.maxCohortOverlap)
        || Number(right.trackedCount) - Number(left.trackedCount)
        || (normalizeShare(right.trackedShare) ?? -1) - (normalizeShare(left.trackedShare) ?? -1)
        || Number(right.observedAt) - Number(left.observedAt));
  }

  function visibleChainCandidates(allCandidates = sortedChainCandidates()) {
    return allCandidates
      .filter((candidate) => isProminentChainCandidate(candidate) || showObservations)
      .slice(0, 24);
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function walletButtons(item) {
    return (Array.isArray(item.wallets) ? item.wallets : []).slice(0, 5).map((wallet) => `
      <button class="wallet" type="button" data-wallet="${wallet.address}" title="新窗口打开钱包 ${wallet.address}">${shortAddress(wallet.address)}</button>
    `).join("");
  }

  function chainVerificationText(candidate) {
    if (candidate?.status === "chain-confirmed") {
      return "链上一级确认：官方地址直接转入、首次建仓、EOA、当前仍有余额";
    }
    return "链上正在确认接收方余额和钱包类型";
  }

  function totalSummaryHtml(item) {
    const officialCount = nullableNonNegativeInteger(item?.officialCount) ?? 0;
    const trackedCountValue = nullableNonNegativeInteger(item?.trackedCount);
    const observedCountValue = nullableNonNegativeInteger(item?.observedHoldingCount);
    const observedShare = normalizeShare(item?.observedHoldingShare);
    const trackedCount = trackedCountValue != null
      ? `${trackedCountValue}个`
      : (observedCountValue != null ? `已核${observedCountValue}/${officialCount}个` : "核对中");
    const trackedShare = normalizeShare(item?.trackedShare) ?? observedShare;
    const exitedShare = normalizeShare(item?.exitedShare) ?? normalizeShare(item?.observedExitedShare);
    const exitRate = normalizeShare(item?.exitRate);
    const officialTransferredShare = normalizeShare(item?.officialTransferredShare);
    const exitedCountValue = nullableNonNegativeInteger(item?.exitedCount);
    const observedExitedCountValue = nullableNonNegativeInteger(item?.observedExitedCount);
    const resolvedExitedCount = exitedCountValue ?? observedExitedCountValue;
    const exitedCount = exitedShare != null
      && resolvedExitedCount != null
      ? `${resolvedExitedCount}个钱包`
      : "--";
    const exitedSummary = exitedShare != null
      ? `${exitedCount} · 转出率 ${formatShare(exitRate)}（占供应 ${formatShare(exitedShare)}）`
      : "--";
    const marketCap = normalizeUsd(item?.tokenMarketCapUsd);
    const tokenCreatedAt = normalizeTokenCreatedAt(item?.tokenCreatedAt);
    const tokenAge = formatTokenAge(tokenCreatedAt);
    const holdingValue = marketCap != null && trackedShare != null
      ? marketCap * trackedShare
      : null;
    const holdingValueText = holdingValue != null ? `（约 ${formatUsd(holdingValue)}）` : "";
    const createdAtTitle = tokenCreatedAt != null
      ? `GMGN 返回的代币创建/开盘时间：${new Date(tokenCreatedAt).toLocaleString()}`
      : "GMGN 当前页面响应尚未返回可靠的代币创建/开盘时间";
    return `<span class="summary" title="当前 FOMO 是官方地址直转且当前仍持仓的钱包；转出率=这些钱包累计离开原钱包的代币/官方累计转入代币，可能是卖出或转往其他钱包；累计直转占供应 ${escapeHtml(formatShare(officialTransferredShare))}；${escapeHtml(createdAtTitle)}">市值 <b>${escapeHtml(formatUsd(marketCap))}</b> · 创建 <b>${escapeHtml(tokenAge)}</b> · 当前 FOMO <b>${trackedCount} / ${escapeHtml(formatShare(trackedShare))}</b>${escapeHtml(holdingValueText)} · 已撤出 <b>${escapeHtml(exitedSummary)}</b> · 累计直转 <b>${officialCount}个 / ${escapeHtml(formatShare(officialTransferredShare))}</b></span>`;
  }

  function repeatedTokensHtml(candidate) {
    // candidate.repeatedTokens 是快照副本，可能早于同一 CA 的另一张卡片采到峰值。
    // 每次渲染都回到按 CA 统一的 marketMetadata 解析，避免一处有峰值、
    // 另一处仍显示“未采集”。
    const repeatedTokens = (Array.isArray(candidate?.repeatedTokens) ? candidate.repeatedTokens : [])
      .map(resolvedRepeatedToken)
      .filter(Boolean)
      .sort((left, right) => (
        (Number(right.overlapCount) || 0) - (Number(left.overlapCount) || 0)
        || (right.peakMarketCapUsd ?? -1) - (left.peakMarketCapUsd ?? -1)
        || left.token.localeCompare(right.token)
      ));
    if (!repeatedTokens.length) return "";
    const visible = repeatedTokens.slice(0, 12);
    const highest = repeatedTokens.reduce((best, item) => {
      const peak = normalizeUsd(item?.peakMarketCapUsd);
      if (peak == null) return best;
      return !best || peak > best.peak ? { item, peak } : best;
    }, null);
    const chips = visible.map((item) => {
      const label = safeLabel(item);
      const peak = normalizeUsd(item.peakMarketCapUsd);
      const current = normalizeUsd(item.currentMarketCapUsd);
      const details = [
        item.name && item.name !== label ? item.name : "",
        item.token,
        `同批钱包重合 ${Number(item.overlapCount) || 0} 个`,
        `当前市值 ${formatUsd(current)}`,
        `本机观察峰值 ${formatUsd(peak)}`
      ].filter(Boolean).join(" · ");
      return `<button class="cohort-token" type="button" data-token="${item.token}" title="${escapeHtml(details)}">${escapeHtml(label)}<small>重合${Number(item.overlapCount) || 0} · 峰值${escapeHtml(peak == null ? "未采集" : formatUsd(peak))}</small></button>`;
    }).join("");
    const more = repeatedTokens.length > visible.length
      ? `<span class="cohort-more">另 ${repeatedTokens.length - visible.length} 个</span>`
      : "";
    const highestHtml = highest
      ? `<span class="cohort-highest">本机观察峰值最高：<button class="cohort-highest-token" type="button" data-token="${highest.item.token}" title="打开 ${escapeHtml(highest.item.token)}">${escapeHtml(safeLabel(highest.item))} ${escapeHtml(formatUsd(highest.peak))}</button></span>`
      : `<span class="cohort-highest">历史市值尚未采集；后续打开对应代币页面后自动补全</span>`;
    return `<span class="cohort-history"><span class="cohort-title">同批复现代币（${repeatedTokens.length}）：</span><span class="cohort-list">${chips}${more}</span>${highestHtml}</span>`;
  }

  function chainRowHtml(candidate) {
    const visualLevel = candidateVisualLevel(candidate);
    const currentCount = nullableNonNegativeInteger(candidate.trackedCount)
      ?? nullableNonNegativeInteger(candidate.observedHoldingCount)
      ?? 0;
    return `
      <div class="row" data-token="${candidate.token}" data-level="${visualLevel}" data-stage="chain" title="${candidate.token}">
        <span class="heading"><span class="token-tools"><button class="name token-open" data-token="${candidate.token}" type="button" title="在当前页查看 ${escapeHtml(candidate.token)}">${escapeHtml(safeLabel(candidate))}</button><button class="action action-copy title-copy" data-token="${candidate.token}" type="button" title="复制完整 CA">复制 CA</button></span>${totalSummaryHtml(candidate)}</span><span class="level">5分钟进入 ${Number(candidate.recentCount) || 0}个</span>
        <span class="meta">近期进入且仍持仓：2分钟 <b>${Number(candidate.rapidCount) || 0}</b> 个 · 3分钟 <b>${Number(candidate.earlyCount) || 0}</b> 个 · 5分钟 <b>${Number(candidate.recentCount) || 0}</b> 个 / <b>${escapeHtml(formatShare(candidate.recentShare))}</b> · 10分钟 <b>${Number(candidate.confirmationCount) || 0}</b> 个 / <b>${escapeHtml(formatShare(candidate.confirmationShare))}</b></span>
        <span class="history-quality">当前 <b>${currentCount}</b> 个 FOMO 持仓钱包中：跨币出现 <b>${Number(candidate.repeatedWalletCount) || 0}</b> 个 · 复现代币 <b>${Number(candidate.repeatedTokenCount) || 0}</b> 个 · 单币最多重合 <b>${Number(candidate.maxCohortOverlap) || 0}</b> 个</span>
        ${candidate.balanceSnapshotStale === true
          ? '<span class="snapshot-stale">上次完整快照仍在展示，后台静默更新中</span>'
          : ""}
        ${repeatedTokensHtml(candidate)}
        <span class="chain-status">${escapeHtml(chainVerificationText(candidate))}</span>
        <span class="wallets">${walletButtons({ wallets: candidate.officialWallets })}</span>
      </div>`;
  }

  function captureListScroll() {
    const container = shadow?.querySelector(".rows");
    const panel = shadow?.querySelector(".panel");
    if (!container || panel?.hidden || container.clientHeight <= 0) return;
    const bounds = container.getBoundingClientRect();
    const anchor = [...container.querySelectorAll(".row")].find((row) => (
      row.getBoundingClientRect().bottom > bounds.top + 1
    ));
    listScrollState = {
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      tokenOrder: [...container.querySelectorAll(".row")]
        .map((row) => normalizeAddress(row.dataset.token))
        .filter(Boolean)
        .join("|"),
      atBottom: container.scrollHeight - container.clientHeight - container.scrollTop <= 2,
      anchorToken: normalizeAddress(anchor?.dataset.token),
      anchorOffset: anchor ? anchor.getBoundingClientRect().top - bounds.top : 0
    };
  }

  function restoreListScroll() {
    if (!expanded || !listScrollState) return;
    const container = shadow?.querySelector(".rows");
    if (!container) return;
    if (listScrollState.atBottom) {
      container.scrollTop = container.scrollHeight;
      return;
    }
    const currentTokenOrder = [...container.querySelectorAll(".row")]
      .map((row) => normalizeAddress(row.dataset.token))
      .filter(Boolean)
      .join("|");
    if (currentTokenOrder === listScrollState.tokenOrder) {
      container.scrollTop = Math.min(
        listScrollState.scrollTop,
        Math.max(0, container.scrollHeight - container.clientHeight)
      );
      return;
    }
    container.scrollTop = Math.min(
      listScrollState.scrollTop,
      Math.max(0, container.scrollHeight - container.clientHeight)
    );
    if (!listScrollState.anchorToken) return;
    const anchor = [...container.querySelectorAll(".row")].find((row) => (
      row.dataset.token === listScrollState.anchorToken
    ));
    if (!anchor) return;
    const bounds = container.getBoundingClientRect();
    container.scrollTop += anchor.getBoundingClientRect().top - bounds.top - listScrollState.anchorOffset;
  }

  function renderNow() {
    installHost();
    if (!shadow) return;
    captureListScroll();
    const allChainCandidates = sortedChainCandidates();
    const chainList = visibleChainCandidates(allChainCandidates);
    const list = chainList.slice(0, 24).map(chainRowHtml);
    const prominentChainCount = allChainCandidates.filter(isProminentChainCandidate).length;
    const hiddenChainCount = allChainCandidates.filter((candidate) => !isProminentChainCandidate(candidate)).length;
    const alertCount = allChainCandidates.filter(isActionableCandidate).length;
    const observationCount = hiddenChainCount;
    const validatingCount = [...pendingCandidates.values()].filter((candidate) => candidate.status === "chain-validating").length;
    const notice = activeRecentNotice();
    const floatingNotice = noticeMarkup(notice, "floating");
    const panelNotice = noticeMarkup(notice, "panel");
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        *, *::before, *::after { box-sizing: border-box; }
        .root { position: fixed; top: 82px; right: 14px; width: min(430px, calc(100vw - 28px)); z-index: 2147483000; color: #edf3f0; font: 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; pointer-events: none; }
        .root[data-expanded="false"] { width: max-content; max-width: calc(100vw - 16px); }
        button { font: inherit; }
        .toggle { pointer-events: auto; display: flex; align-items: center; gap: 7px; max-width: min(360px, 100%); margin-left: 0; padding: 8px 10px; border: 1px solid ${alertCount ? "#e1ad27" : "#2e5c4b"}; border-radius: 10px; background: rgba(17,24,22,.97); color: ${alertCount ? "#ffd45d" : "#66e0a3"}; box-shadow: 0 8px 24px rgba(0,0,0,.34); cursor: grab; touch-action: none; user-select: none; }
        .toggle.dragging, header.dragging { cursor: grabbing; }
        .toggle[hidden] { display: none; }
        .toggle span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; box-shadow: 0 0 9px currentColor; }
        .panel { pointer-events: auto; display: flex; flex-direction: column; width: 100%; max-height: min(680px, calc(100vh - 96px)); overflow: hidden; border: 1px solid #34413c; border-radius: 14px; background: rgba(15,18,17,.98); box-shadow: 0 16px 44px rgba(0,0,0,.52); }
        .panel[hidden] { display: none; }
        .notice { pointer-events: auto; display: grid; grid-template-columns: auto minmax(0,1fr); align-items: center; gap: 8px; width: 100%; border: 1px solid #705520; border-radius: 10px; padding: 8px 10px; background: rgba(37,28,10,.97); color: #d9e1dd; box-shadow: 0 8px 24px rgba(0,0,0,.32); cursor: pointer; text-align: left; }
        .notice strong { color: #ffd45d; white-space: nowrap; font-size: 11px; }
        .notice span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .notice:hover, .notice:focus-visible { border-color: #d1a736; background: rgba(48,36,12,.98); outline: none; }
        .notice-floating { max-width: min(360px, 100%); margin: 8px 0 0 auto; }
        .notice-panel { flex: 0 0 auto; width: auto; margin: 8px 10px 0; box-shadow: none; }
        header { flex: 0 0 auto; display: flex; align-items: center; gap: 9px; padding: 12px 13px; border-bottom: 1px solid #29322f; cursor: grab; touch-action: none; user-select: none; }
        header strong { color: #f4f7f5; font-size: 14px; }
        header small { flex: 1; color: #829089; }
        .observations { border: 1px solid #394640; border-radius: 8px; padding: 4px 7px; background: ${showObservations ? "#2b2439" : "#1a211f"}; color: ${showObservations ? "#d0b5ff" : "#aab5b0"}; cursor: pointer; white-space: nowrap; }
        .observations:disabled { opacity: .45; cursor: default; }
        .sound { border: 1px solid #394640; border-radius: 8px; padding: 4px 7px; background: #1a211f; color: #cbd5d1; cursor: pointer; }
        .close { display: inline-flex; align-items: center; justify-content: center; width: 29px; height: 29px; border: 1px solid #46534e; border-radius: 8px; padding: 0; background: #202624; color: #e2e8e5; font-size: 20px; line-height: 1; cursor: pointer; }
        .close:hover { border-color: #76847e; background: #2b3230; color: #fff; }
        .source { flex: 0 0 auto; padding: 8px 12px; color: #7f8b86; border-bottom: 1px solid #252e2a; font-size: 12px; }
        .source b { color: #58d998; font-weight: 600; }
        .rows { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 6px 6px 12px; }
        .empty { padding: 24px 12px; color: #87928e; text-align: center; }
        .row { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 4px 10px; padding: 10px; border: 1px solid #252d2a; border-radius: 10px; background: rgba(255,255,255,.015); }
        .row + .row { margin-top: 5px; }
        .row[data-level="strong"] { border-color: #ff713e; background: rgba(255,91,44,.12); }
        .row[data-level="warning"] { border-color: #d3a11f; background: rgba(222,169,30,.10); }
        .row[data-level="accumulating"] { border-color: #8e6bd8; background: rgba(128,88,210,.11); }
        .row[data-level="rapid"] { border-color: #2d8e79; background: rgba(45,142,121,.09); }
        .row[data-stage="chain"] { border-color: #28745d; background: rgba(34,113,87,.09); }
        .row[data-stage="chain"][data-level="distribution"] { border-color: #52615b; background: rgba(92,106,100,.07); }
        .heading { min-width: 0; display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 9px; }
        .token-tools { min-width: 0; max-width: 100%; display: inline-flex; align-items: center; gap: 6px; }
        .name { min-width: 0; max-width: 210px; color: #f0f4f2; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .token-open { border: 0; padding: 0; background: transparent; font: inherit; line-height: inherit; text-align: left; cursor: pointer; }
        .token-open:hover, .token-open:focus-visible { color: #72e2c2; text-decoration: underline; text-underline-offset: 2px; outline: none; }
        .summary { min-width: 0; color: #9aa6a1; font-size: 11px; font-weight: 500; white-space: normal; }
        .summary b { color: #65dfa2; font-weight: 650; }
        .level { color: #9da9a4; }
        .row[data-level="strong"] .level { color: #ff9662; }
        .row[data-level="warning"] .level { color: #ffd05a; }
        .row[data-level="accumulating"] .level { color: #c4a8ff; }
        .row[data-level="rapid"] .level { color: #72e2c2; }
        .meta { grid-column: 1 / -1; color: #9aa6a1; }
        .meta b { color: #62dda0; font-weight: 650; }
        .history-quality { grid-column: 1 / -1; color: #9aa6a1; font-size: 12px; }
        .history-quality b { color: #efc85c; font-weight: 650; }
        .snapshot-stale { grid-column: 1 / -1; color: #91a09a; font-size: 11px; }
        .cohort-history { grid-column: 1 / -1; display: grid; gap: 5px; padding: 7px; border: 1px solid #39413e; border-radius: 8px; background: rgba(0,0,0,.13); }
        .cohort-title { color: #b6c2bd; font-size: 12px; }
        .cohort-list { display: flex; flex-wrap: wrap; gap: 5px; }
        .cohort-token { min-width: 0; max-width: 100%; display: inline-flex; align-items: center; gap: 5px; border: 1px solid #40544b; border-radius: 7px; padding: 3px 6px; background: #18211e; color: #8ac6ff; cursor: pointer; }
        .cohort-token small { color: #9da9a4; font-size: 10px; white-space: nowrap; }
        .cohort-token:hover, .cohort-highest-token:hover { border-color: #65dfa2; color: #8bf2b9; }
        .cohort-more { align-self: center; color: #87928e; font-size: 11px; }
        .cohort-highest { color: #efc85c; font-size: 11px; }
        .cohort-highest-token { border: 1px solid #725d24; border-radius: 6px; padding: 2px 5px; background: #261f0e; color: #ffd45d; cursor: pointer; }
        .chain-status { grid-column: 1 / -1; color: #73d9b0; font-size: 12px; }
        .wallets { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 5px; min-height: 1px; }
        .wallet { border: 0; padding: 1px 0; background: transparent; color: #72b6ff; cursor: pointer; }
        .action { border: 1px solid #405049; border-radius: 7px; padding: 4px 8px; background: #1a211f; color: #cbd6d1; cursor: pointer; }
        .title-copy { flex: 0 0 auto; padding: 2px 6px; font-size: 10px; line-height: 1.35; }
        @media (max-width: 600px) {
          .root { top: 70px; right: 8px; width: calc(100vw - 16px); }
          .panel { max-height: calc(100vh - 84px); }
        }
      </style>
      <div class="root" data-expanded="${expanded}">
        <button class="toggle" type="button" aria-expanded="${expanded}" title="拖动可移动，点击打开 FOMO 面板" ${expanded ? "hidden" : ""}><span class="dot"></span><span>FOMO监控 · ${alertCount ? `${alertCount} 个链上异动` : (prominentChainCount ? `链上确认 ${prominentChainCount}` : (validatingCount ? `链上确认中 ${validatingCount}` : statusText()))}</span></button>
        ${expanded ? "" : floatingNotice}
        <div class="panel" ${expanded ? "" : "hidden"}>
          <header title="拖动标题栏可移动面板"><strong>FOMO 链上监控</strong><small>${statusText()}</small><button class="observations" type="button" aria-pressed="${showObservations}" ${observationCount ? "" : "disabled"}>观察 ${observationCount}</button><button class="sound" type="button">${soundEnabled ? "声音开" : "声音关"}</button><button class="close" type="button" aria-label="快速关闭 FOMO 面板" title="关闭（Esc）">×</button></header>
          ${expanded ? panelNotice : ""}
          <div class="source"><b>本地账本</b>：从插件本次账本启用后持续监听官方地址转入，并保存在 Chrome 本地存储；不补算启用前历史。卡片只展示可核对的官方转入、当前持仓、净转出和同批复现数据；余额下降仅表示离开原钱包，不等同已确认卖出。${ledgerStartedAt ? ` · 账本始于 ${formatTime(ledgerStartedAt)}` : " · 正在建立首个区块基线"}${validatingCount ? ` · 链上确认中 ${validatingCount}` : ""}${lastEventAt ? ` · 最近事件 ${formatTime(lastEventAt)}` : ""}</div>
          <div class="rows">
            ${list.length ? list.join("") : `<div class="empty">当前没有符合一级口径的官方直转异动${validatingCount ? `<br>${validatingCount} 个链上事件正在确认接收方余额和钱包类型` : `<br>${statusText()}`}</div>`}
          </div>
        </div>
      </div>`;

    applyRadarPosition();
    const toggle = shadow.querySelector(".toggle");
    const panelHeader = shadow.querySelector("header");
    installRadarDragHandle(toggle);
    installRadarDragHandle(panelHeader, true);
    toggle?.addEventListener("click", (event) => {
      if (Date.now() < suppressToggleClickUntil) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      expanded = !expanded;
      renderNow();
    });
    shadow.querySelector(".sound")?.addEventListener("click", () => {
      soundEnabled = !soundEnabled;
      renderNow();
    });
    shadow.querySelector(".observations")?.addEventListener("click", () => {
      showObservations = !showObservations;
      renderNow();
    });
    shadow.querySelector(".close")?.addEventListener("click", () => {
      expanded = false;
      renderNow();
    });
    shadow.querySelectorAll(".notice").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.clearTimeout(noticeTimer);
        noticeTimer = 0;
        recentNotice = null;
        navigateTokenInCurrentPage(button.dataset.token);
      });
    });
    shadow.querySelectorAll(".token-open").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        navigateTokenInCurrentPage(button.dataset.token);
      });
    });
    shadow.querySelectorAll(".action-copy").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        copyAddress(button.dataset.token, button);
      });
    });
    shadow.querySelectorAll(".wallet").forEach((button) => {
      button.addEventListener("click", () => openUrl(gmgnWalletUrl(button.dataset.wallet)));
      button.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        copyAddress(button.dataset.wallet, button);
      });
    });
    shadow.querySelectorAll(".cohort-token, .cohort-highest-token").forEach((button) => {
      button.addEventListener("click", () => openUrl(gmgnTokenUrl(button.dataset.token)));
    });
    restoreListScroll();
  }

  function beep(level) {
    if (!soundEnabled || navigator.userActivation?.hasBeenActive !== true) return;
    try {
      const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioContext) return;
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = level === "strong" ? 940 : 740;
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.08, context.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.24);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.26);
      oscillator.addEventListener("ended", () => context.close().catch(() => {}), { once: true });
    } catch {
      // Chrome 禁止自动播放时仍保留页面和系统通知。
    }
  }

  function applySnapshot(response) {
    if (!response || response.source !== "bsc-official-transfer-stream") return;
    if (response.ok !== true) {
      monitorStatus = lastBlock > 0 ? "polling" : "starting";
      updateConnectionStatusOnly();
      return;
    }
    monitorStatus = normalizeText(response.status) || "recovering";
    lastBlock = Math.max(0, Number(response.lastBlock) || 0);
    lastEventAt = Math.max(0, Number(response.lastEventAt) || 0);
    ledgerStartedAt = Math.max(0, Number(response.ledgerStartedAt) || 0);
    lastCatchupAt = Math.max(0, Number(response.lastCatchupAt) || 0);
    lastCatchupErrorAt = Math.max(0, Number(response.lastCatchupErrorAt) || 0);
    lastCatchupError = normalizeText(response.lastCatchupError);
    lastSocketMessageAt = Math.max(0, Number(response.lastSocketMessageAt) || 0);
    lastBalanceRefreshAt = Math.max(0, Number(response.lastBalanceRefreshAt) || 0);
    catchupRunning = response.catchupRunning === true;
    balanceRefreshRunning = response.balanceRefreshRunning === true;
    const received = new Set();
    const groupAlerts = [];
    for (const raw of Array.isArray(response.items) ? response.items : []) {
      const token = normalizeAddress(raw?.token);
      if (!token) continue;
      const officialWalletsByAddress = new Map();
      const rawOfficialWallets = Array.isArray(raw?.officialWallets) && raw.officialWallets.length
        ? raw.officialWallets
        : (Array.isArray(raw?.wallets) ? raw.wallets : []);
      for (const wallet of rawOfficialWallets) {
        const address = normalizeAddress(wallet?.address ?? wallet);
        if (!address) continue;
        officialWalletsByAddress.set(address, {
          address,
          entryAt: Math.max(0, Number(wallet?.entryAt) || 0) || null,
          txHash: /^0x[0-9a-f]{64}$/i.test(String(wallet?.txHash || ""))
            ? String(wallet.txHash).toLowerCase()
            : "",
          percentage: Number.isFinite(Number(wallet?.percentage)) ? Number(wallet.percentage) : null,
          currentHolding: wallet?.currentHolding === true
            || (wallet?.currentHolding == null && normalizeShare(wallet?.percentage) > 0),
          exitRate: normalizeShare(wallet?.exitRate),
          firstExitAt: Math.max(0, Number(wallet?.firstExitAt) || 0),
          fullyExitedAt: Math.max(0, Number(wallet?.fullyExitedAt) || 0),
          verificationSource: normalizeText(wallet?.verificationSource),
          walletType: normalizeText(wallet?.walletType),
          officialPercentage: normalizeShare(wallet?.officialPercentage),
          exitedPercentage: normalizeShare(wallet?.exitedPercentage),
          exitKnown: wallet?.exitKnown === true
        });
      }
      const officialWallets = [...officialWalletsByAddress.values()];
      const previousCandidate = pendingCandidates.get(token);
      const passiveMarket = marketMetadata.get(token);
      const walletSignature = officialWallets.map((wallet) => wallet.address).sort().join(",");
      const repeatedTokens = (Array.isArray(raw.repeatedTokens) ? raw.repeatedTokens : []).map((item) => {
        const repeatedToken = normalizeAddress(item?.token);
        if (!repeatedToken || repeatedToken === token) return null;
        const rawRepeated = {
          token: repeatedToken,
          symbol: normalizeText(item?.symbol).slice(0, 32),
          name: normalizeText(item?.name).slice(0, 80),
          overlapCount: Math.max(0, Number(item?.overlapCount) || 0),
          currentMarketCapUsd: normalizeUsd(item?.currentMarketCapUsd),
          peakMarketCapUsd: normalizeUsd(item?.peakMarketCapUsd)
        };
        // 把后台快照里已知的峰值同步进中央 CA 缓存。即使另一个候选项
        // 携带的是旧副本，后续渲染也会读取这里的最新值。
        mergeMarketMetadata({
          token: repeatedToken,
          symbol: rawRepeated.symbol,
          name: rawRepeated.name,
          tokenMarketCapUsd: rawRepeated.currentMarketCapUsd,
          peakTokenMarketCapUsd: rawRepeated.peakMarketCapUsd
        });
        return resolvedRepeatedToken(rawRepeated);
      }).filter(Boolean).sort((left, right) => (
        right.overlapCount - left.overlapCount
        || (right.peakMarketCapUsd ?? -1) - (left.peakMarketCapUsd ?? -1)
        || left.token.localeCompare(right.token)
      )).slice(0, 50);
      const candidate = {
        token,
        symbol: normalizeText(raw.symbol) || passiveMarket?.symbol || "",
        name: normalizeText(raw.name) || passiveMarket?.name || "",
        observedAt: Math.max(0, Number(raw.observedAt) || Number(response.observedAt) || Date.now()),
        officialWallets,
        rapidCount: Math.max(0, Number(raw.rapidCount) || 0),
        rapidShare: normalizeShare(raw.rapidShare),
        earlyCount: Math.max(0, Number(raw.earlyCount) || 0),
        earlyShare: normalizeShare(raw.earlyShare),
        recentCount: Math.max(0, Number(raw.recentCount) || 0),
        recentShare: normalizeShare(raw.recentShare),
        confirmationCount: Math.max(0, Number(raw.confirmationCount) || 0),
        confirmationShare: normalizeShare(raw.confirmationShare),
        trackedCount: nullableNonNegativeInteger(raw.trackedCount),
        trackedShare: normalizeShare(raw.trackedShare),
        officialCount: Math.max(0, Number(raw.officialCount) || officialWallets.length),
        holdingCount: nullableNonNegativeInteger(raw.holdingCount),
        holdingShare: normalizeShare(raw.holdingShare),
        exitedCount: nullableNonNegativeInteger(raw.exitedCount),
        exitedShare: normalizeShare(raw.exitedShare),
        exitRate: normalizeShare(raw.exitRate),
        officialTransferredShare: normalizeShare(raw.officialTransferredShare),
        tokenMarketCapUsd: normalizeUsd(
          raw.tokenMarketCapUsd
          ?? passiveMarket?.tokenMarketCapUsd
          ?? previousCandidate?.tokenMarketCapUsd
        ),
        peakTokenMarketCapUsd: highestUsd(
          raw.peakTokenMarketCapUsd,
          raw.tokenMarketCapUsd,
          passiveMarket?.peakTokenMarketCapUsd,
          passiveMarket?.tokenMarketCapUsd,
          previousCandidate?.peakTokenMarketCapUsd,
          previousCandidate?.tokenMarketCapUsd
        ),
        tokenCreatedAt: normalizeTokenCreatedAt(
          raw.tokenCreatedAt
          ?? passiveMarket?.tokenCreatedAt
          ?? previousCandidate?.tokenCreatedAt
        ),
        level: normalizeText(raw.level) || "watch",
        massDistribution: raw.massDistribution === true,
        concentratedDistribution: raw.concentratedDistribution === true,
        groupLevel: normalizeText(raw.groupLevel) || (raw.massDistribution === true ? "distribution" : "direct"),
        groupScore: Math.max(0, Math.min(100, Number(raw.groupScore) || 0)),
        groupReasons: Array.isArray(raw.groupReasons) ? raw.groupReasons.map(normalizeText).filter(Boolean).slice(0, 6) : [],
        repeatedWalletCount: Math.max(0, Number(raw.repeatedWalletCount) || 0),
        repeatedTokenCount: Math.max(0, Number(raw.repeatedTokenCount) || 0),
        cohortTokenCount: Math.max(0, Number(raw.cohortTokenCount) || 0),
        maxCohortOverlap: Math.max(0, Number(raw.maxCohortOverlap) || 0),
        repeatedTokens,
        balanceDataComplete: raw.balanceDataComplete === true,
        balanceSnapshotStale: raw.balanceSnapshotStale === true,
        balanceExpectedCount: nullableNonNegativeInteger(raw.balanceExpectedCount),
        balanceObservedCount: nullableNonNegativeInteger(raw.balanceObservedCount),
        balanceFreshCount: nullableNonNegativeInteger(raw.balanceFreshCount),
        observedHoldingCount: nullableNonNegativeInteger(raw.observedHoldingCount),
        observedHoldingShare: normalizeShare(raw.observedHoldingShare),
        observedExitedCount: nullableNonNegativeInteger(raw.observedExitedCount),
        observedExitedShare: normalizeShare(raw.observedExitedShare),
        balanceSnapshotAt: Math.max(0, Number(raw.balanceSnapshotAt) || 0),
        pendingValidationCount: Math.max(0, Number(raw.pendingCount) || 0),
        walletSignature,
        status: officialWallets.length === 0 ? "chain-validating" : "chain-confirmed",
        lastReceivedAt: Date.now()
      };
      // 后台校验期间绝不能用临时不完整响应清空已经展示的完整结果。
      // 即使新增了官方直转钱包，也保留最后一次完整快照，待新快照完成后无感替换；
      // stale 快照只展示、不参与新提醒。
      if (candidate.balanceDataComplete !== true
        && previousCandidate?.balanceDataComplete === true) {
        for (const field of [
          "trackedCount", "trackedShare", "holdingCount", "holdingShare",
          "exitedCount", "exitedShare", "exitRate", "officialTransferredShare",
          "balanceObservedCount", "observedHoldingCount", "observedHoldingShare",
          "observedExitedCount", "observedExitedShare"
        ]) {
          candidate[field] = previousCandidate[field];
        }
        candidate.balanceDataComplete = true;
        candidate.balanceSnapshotStale = true;
        candidate.balanceSnapshotAt = previousCandidate.balanceSnapshotAt;
      }
      received.add(token);
      pendingCandidates.set(token, candidate);
      const candidateMarket = normalizedMarketMetadata(candidate);
      if (candidateMarket) {
        const result = mergeMarketMetadata(candidateMarket);
        if (result?.changed) persistMarketMetadata(result.merged);
      }
      const groupAlert = isActionableCandidate(candidate);
      if (groupAlert) {
        // 同一代币只在近期进入人数或历史同批钱包跨过新档位时提醒；
        // 持仓的小幅实时变化不会反复打扰用户。
        const countBucket = candidate.recentCount >= 10 ? 10 : (candidate.recentCount >= 5 ? 5 : 3);
        const overlapBucket = candidate.repeatedWalletCount >= 5 ? 5 : (candidate.repeatedWalletCount >= 2 ? 2 : 0);
        const alertSignature = `${countBucket}:${overlapBucket}`;
        if (shownAlerts.get(`group:${token}`) !== alertSignature) {
          groupAlerts.push({ candidate, alertSignature });
        }
      }
    }
    // 后台偶发漏一枚 token 或正在分块补账时，不应让用户正在看的卡片瞬间
    // 消失再出现。只淘汰已连续 30 分钟没有被后台返回的旧候选。
    const now = Date.now();
    for (const [token, candidate] of pendingCandidates) {
      if (!received.has(token)
        && now - Math.max(0, Number(candidate?.lastReceivedAt) || 0) > 30 * 60 * 1000) {
        pendingCandidates.delete(token);
      }
    }
    if (groupAlerts.length) {
      groupAlerts.sort((left, right) => (
        Number(right.candidate.recentCount) - Number(left.candidate.recentCount)
        || (normalizeShare(right.candidate.recentShare) ?? -1) - (normalizeShare(left.candidate.recentShare) ?? -1)
        || Number(right.candidate.repeatedWalletCount) - Number(left.candidate.repeatedWalletCount)
      ));
      const selected = groupAlerts[0];
      shownAlerts.set(`group:${selected.candidate.token}`, selected.alertSignature);
      // 页面只显示一条短时紧凑提醒：面板关闭时跟随右上角启动器，
      // 面板打开时位于标题下方；不再覆盖 GMGN 顶部导航或底部交易区。
      setRecentNotice(selected.candidate);
      beep("strong");
    }
    renderNow();
  }

  function poll() {
    if (polling || contextInvalidated) return;
    polling = true;
    const requestId = pollRequestId += 1;
    activePollRequestId = requestId;
    window.clearTimeout(pollWatchdogTimer);
    pollWatchdogTimer = window.setTimeout(() => {
      if (activePollRequestId !== requestId) return;
      activePollRequestId = 0;
      polling = false;
      monitorStatus = lastBlock > 0 ? "polling" : "starting";
      updateConnectionStatusOnly();
    }, POLL_TIMEOUT_MS);
    const sent = sendExtensionMessage({
      type: POLL_MESSAGE,
      officialSourceAddress: OFFICIAL_SOURCE
    }, (response, runtimeError) => {
      if (activePollRequestId !== requestId) return;
      activePollRequestId = 0;
      window.clearTimeout(pollWatchdogTimer);
      pollWatchdogTimer = 0;
      polling = false;
      if (runtimeError) {
        monitorStatus = lastBlock > 0 ? "polling" : "starting";
        updateConnectionStatusOnly();
        return;
      }
      applySnapshot(response);
    });
    if (!sent) {
      activePollRequestId = 0;
      window.clearTimeout(pollWatchdogTimer);
      pollWatchdogTimer = 0;
      polling = false;
      if (!contextInvalidated) {
        monitorStatus = lastBlock > 0 ? "polling" : "starting";
        updateConnectionStatusOnly();
      }
    }
  }

  installHost();
  renderNow();
  loadRadarPosition().then((position) => {
    if (!position || radarPositionDirty || contextInvalidated) return;
    radarPosition = position;
    applyRadarPosition();
  }).catch(() => {});
  window.addEventListener("resize", () => applyRadarPosition(), { passive: true });
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || (event.source && event.source !== window)) return;
    if (event.data?.type !== MARKET_METADATA_MESSAGE) return;
    applyMarketMetadataList(event.data.tokens);
  }, false);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || !expanded) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    expanded = false;
    renderNow();
  }, true);
  poll();
  pollTimer = window.setInterval(poll, POLL_INTERVAL_MS);
})();
