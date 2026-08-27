"use strict";

globalThis.GmgnFomoMonitor = (() => {
  const BENIGN_EVENT_ERROR_PATTERN = /extension context invalidated|message port closed|receiving end does not exist|could not establish connection/i;

  function eventErrorMessage(error) {
    if (typeof error === "string") return error;
    if (error && typeof error.message === "string") return error.message;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error || "unknown error");
    }
  }

  function reportEventError(eventName, error) {
    const message = eventErrorMessage(error);
    if (BENIGN_EVENT_ERROR_PATTERN.test(message)) return;
    console.warn(`[GMGN FOMO:${eventName}]`, error);
  }

  // WebSocket、计时器等宿主事件一旦同步抛错，Chrome 只会在扩展错误页记成
  // 匿名的 `Error in event handler :0`。所有事件入口都必须在这里终止异常，
  // 既保留可定位日志，也不能让单条坏消息击穿整个 Service Worker。
  function safeEventHandler(eventName, handler) {
    return (...args) => {
      try {
        const result = handler(...args);
        if (result && typeof result.then === "function") {
          Promise.resolve(result).catch((error) => reportEventError(eventName, error));
        }
        return result;
      } catch (error) {
        reportEventError(eventName, error);
        return undefined;
      }
    };
  }

  const OFFICIAL_SOURCE = "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f";
  const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
  const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const OFFICIAL_TOPIC = `0x${OFFICIAL_SOURCE.slice(2).padStart(64, "0")}`;
  const WS_ENDPOINT = "wss://bsc-rpc.publicnode.com";
  // 取最新区块不应复用 eth_getLogs 的受限节点池。Chrome/代理线路下
  // publicnode 或 1rpc 偶发不可达时，旧逻辑永远拿不到首次基线，继而连
  // WebSocket 都不会启动。官方 BSC 节点支持 eth_blockNumber，专门用于
  // 建立/更新区块头；日志补扫仍保留 LOG_ENDPOINTS，避免官方节点禁用
  // eth_getLogs 影响连续账本。
  // 官方公共节点适合 eth_blockNumber / eth_call，但官方文档明确说明
  // 主网公共端点不提供 eth_getLogs。区块、只读调用与日志因此必须拆池，
  // 否则日志限流会拖死余额刷新和首次基线。
  const BLOCK_ENDPOINTS = [
    "https://bsc-dataseed.bnbchain.org",
    "https://bsc-dataseed-public.bnbchain.org",
    "https://bsc-dataseed.nariox.org",
    "https://bsc-dataseed.defibit.io",
    "https://bsc-dataseed.ninicoin.io",
    "https://bsc.nodereal.io"
  ];
  const LOG_ENDPOINTS = ["https://1rpc.io/bnb", "https://bsc-rpc.publicnode.com"];
  const CALL_ENDPOINTS = [
    "https://bsc-dataseed.bnbchain.org",
    "https://bsc-dataseed-public.bnbchain.org",
    "https://bsc-dataseed.nariox.org",
    "https://bsc-dataseed.defibit.io",
    "https://bsc-dataseed.ninicoin.io",
    "https://bsc.nodereal.io"
  ];
  // 免费 RPC 不能靠 Promise.any 同时轰全部节点。按健康度串行轮换；429
  // 尊重 Retry-After 并至少熔断两分钟，403 熔断十分钟，普通网络错误指数
  // 退避。所有节点都冷却时只探测最早恢复的一个，防止重试风暴。
  const RPC_NETWORK_COOLDOWN_BASE_MS = 4000;
  const RPC_MAX_NETWORK_COOLDOWN_MS = 60_000;
  const RPC_RATE_LIMIT_COOLDOWN_MS = 2 * 60_000;
  const RPC_FORBIDDEN_COOLDOWN_MS = 10 * 60_000;
  const rpcEndpointHealth = new Map();
  const rpcPoolCursors = new Map();
  const RAPID_WINDOW_MS = 2 * 60 * 1000;
  const EARLY_WINDOW_MS = 3 * 60 * 1000;
  const PRIMARY_WINDOW_MS = 5 * 60 * 1000;
  const CONFIRMATION_WINDOW_MS = 10 * 60 * 1000;
  // 异动窗口结束后继续观察一段时间，才能区分“持续持有”和“转入后快速撤退”。
  // 大规模分发地址仍会在 refreshBalances 中降级，避免无上限放大 RPC 请求。
  const BALANCE_TRACKING_WINDOW_MS = 30 * 60 * 1000;
  const MIN_FORMAL_ALERT_SHARE = 0.002;
  const MASS_DISTRIBUTION_MIN_WALLETS = 50;
  // 接收方很多不一定只是撒币。只有当前仍持仓的合计占比足够高时，才把
  // 大规模分发反转为“高持仓批量进场”；9.24% 这类历史误报仍继续降级，
  // 而 Petal 这类 5 分钟 11.84% / 10 分钟 34.06% 会被优先提醒。
  const MASS_ACCUMULATION_MIN_PRIMARY_SHARE = 0.10;
  const MASS_ACCUMULATION_MIN_CONFIRMATION_SHARE = 0.20;
  // 异动阈值仍只看 2/3/5/10 分钟；详情页 FOMO 钱包列表则需要在用户
  // 稍后打开 CA 时仍能复用本机已经监听到的官方直转记录。
  // 已确认的官方直转记录需要跨浏览器重启保留，供稍后打开代币详情时恢复
  // FOMO 钱包列表。雷达异动本身仍只按 2/3/5/10 分钟窗口计算，延长这里
  // 不会把旧事件重新当作实时异动。
  const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  // 主运行账本只保留最近两小时真正有官方直转的代币。更早记录压缩到独立
  // 归档，重新打开 CA 时再按需恢复。这样实时启动不再同步反序列化数百枚
  // 代币、数万个钱包和余额快照。
  const ACTIVE_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
  // storage.local 曾因 V3 单对象过大而数分钟不返回。启动最多等待这一小段
  // 时间；超时就按当前区块建立本次运行基线，不能锁死 WebSocket 和页面。
  const STATE_LOAD_TIMEOUT_MS = 250;
  // 主账本会随钱包/代币数量增长；Service Worker 被 Chrome 回收后，读取
  // 大对象偶尔会超过首屏等待上限。把连续区块游标单独保存成极小对象，
  // 即使主账本尚未恢复也能从上次区块继续，不能再次卡在“建立链上基线”。
  const CURSOR_LOAD_TIMEOUT_MS = 500;
  const CATCHUP_INTERVAL_MS = 12000;
  // 首次区块高度若因本机代理、DNS 或公共节点限流失败，不能每次页面轮询都
  // 立刻再发一轮并让界面永久处于 catchupRunning。WebSocket 会并行自行
  // 建立基线；HTTP 失败后短暂退避，仅作为补账兜底。
  const BASELINE_RETRY_MS = 8000;
  // 雷达本身每 3 秒轮询一次。总钱包数和总持仓必须跟随当前链上余额，
  // 不能只保留首次官方直转时的快照。
  const BALANCE_REFRESH_MS = 3000;
  const SOCKET_HEARTBEAT_MS = 15000;
  const SOCKET_STALE_MS = 45000;
  // 公共 BSC RPC 对大 eth_call 批次经常只返回部分结果。之前 57 个钱包
  // 共用一个批次时，一个缺失结果会令整批显示为 0/57。小批次失败后继续
  // 二分拆分，成功的钱包立即写入，不能让单个节点异常污染整枚代币。
  const BALANCE_BATCH_SIZE = 20;
  const MAX_BALANCE_TOKENS_PER_CYCLE = 8;
  // 公共 BSC RPC 支持较大的日志范围。休眠恢复时按 1000 区块补扫，避免
  // 每 40 区块就发起一次 RPC 并完整落盘，把实时监听长期挤在“恢复中”。
  const LOG_CHUNK_BLOCKS = 1000;
  const MAX_TOKENS = 500;
  const MAX_SEEN_LOGS = 6000;
  const MAX_QUEUE = 1000;
  // V4 启用轻量运行账本。旧大账本不能进入首屏启动链路，但其中已经确认的
  // 代币/钱包明细仍应在后台懒迁移进 V4 归档，不能只恢复游标和启用时间。
  const STATE_SCHEMA_VERSION = 4;
  const STATE_STORAGE_KEY = "gmgnFomoOfficialMonitorLedgerV4";
  const CURSOR_SCHEMA_VERSION = 1;
  const CURSOR_STORAGE_KEY = "gmgnFomoOfficialMonitorCursorV1";
  const LEGACY_STATE_STORAGE_KEYS = [
    "gmgnFomoOfficialMonitorStateV1",
    "gmgnFomoOfficialMonitorStateV2",
    "gmgnFomoOfficialMonitorLedgerV3"
  ];
  const LEGACY_MIGRATION_SCHEMA_VERSION = 1;
  const LEGACY_MIGRATION_STORAGE_KEY = "gmgnFomoLegacyLedgerMigrationV1";
  const AUXILIARY_DETAIL_WAIT_MS = 250;
  // 旧 V2 辅助表可能同样包含数千代币/数万条钱包交集。保留旧键但不在实时
  // worker 启动后读取，V4 账本配套使用新的轻量辅助表。
  const TOKEN_ARCHIVE_STORAGE_KEY = "gmgnFomoTokenArchiveV3";
  const COORDINATION_HISTORY_STORAGE_KEY = "gmgnFomoCoordinationHistoryV3";
  const COORDINATION_HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const TOKEN_ARCHIVE_LIMIT = 5000;
  const COORDINATION_HISTORY_LIMIT = 50000;
  // 代币名称只做展示增强，不能占用实时监听的刷新链路。名称请求进入独立
  // 双 worker 小批队列并做短退避，任何公共 RPC 超时都不能阻塞快照。
  const TOKEN_METADATA_RETRY_MS = 15_000;
  const TOKEN_METADATA_WORKER_DELAY_MS = 180;
  const TOKEN_METADATA_QUEUE_LIMIT = 500;
  const TOKEN_METADATA_CONCURRENCY = 2;
  const TOKEN_METADATA_BATCH_SIZE = 8;
  const BALANCE_OF_SELECTOR = "0x70a08231";
  const TOTAL_SUPPLY_SELECTOR = "0x18160ddd";
  const SYMBOL_SELECTOR = "0x95d89b41";
  const NAME_SELECTOR = "0x06fdde03";
  const DECIMALS_SELECTOR = "0x313ce567";
  const SYSTEM_TOKENS = new Set([
    // WBNB / BTCB / ETH / BUSD / USDT / USDC / FDUSD。官方合约在成交时
    // 也会转出这些结算资产，它们不是要监控的 FOMO 代币。
    "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
    "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c",
    "0x2170ed0880ac9a755fd29b2688956bd959f933f8",
    "0xe9e7cea3dedca5984780bafc599bd69add087d56",
    "0x55d398326f99059ff775485246999027b3197955",
    "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
    "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409"
  ]);
  const SYSTEM_SYMBOLS = new Set(["WBNB", "BNB", "BTCB", "ETH", "WETH", "BUSD", "USDT", "USDC", "FDUSD"]);

  const tokens = new Map();
  const tokenRefreshTasks = new Map();
  const tokenMetadataAttempts = new Map();
  const tokenMetadataQueue = [];
  const queuedTokenMetadata = new Set();
  // 最近 500 个代币保留完整活动状态并参与 3 秒余额刷新；超过上限的旧代币
  // 压缩进本地归档，重新打开该 CA 或再次收到官方直转时再恢复成活动状态。
  const tokenArchive = new Map();
  // 这里只保存“链上已确认的官方首转接收方”，用于判断同一批钱包是否在
  // 不同代币中反复同时出现。它不代表当前仍持仓，也不会直接计入 FOMO 数量。
  const coordinationHistory = new Map();
  const seenLogs = new Map();
  const validationQueue = [];
  const queuedValidationKeys = new Set();
  const activeValidationKeys = new Set();
  let activeValidations = 0;
  let socket = null;
  let socketReconnectTimer = 0;
  let socketReconnectAttempt = 0;
  let socketRequestId = 1;
  const socketHeadRequestIds = new Set();
  let socketHeartbeatTimer = 0;
  let socketOpenedAt = 0;
  let lastSocketMessageAt = 0;
  let lastSocketErrorAt = 0;
  let status = "starting";
  let lastBlock = 0;
  let ledgerStartedAt = 0;
  let stateRevision = 0;
  let lastEventAt = 0;
  let lastCatchupAt = 0;
  let lastCatchupStartedAt = 0;
  let lastCatchupErrorAt = 0;
  let lastCatchupError = "";
  let lastBalanceRefreshAt = 0;
  let lastBalanceErrorAt = 0;
  let balanceEndpointCursor = 0;
  let catchupTask = null;
  let refreshTask = null;
  let loadTask = null;
  let hydrationTask = null;
  let durableStateLoaded = false;
  let stateHydrated = false;
  let pendingBaselineBlock = 0;
  const pendingSocketLogs = [];
  let auxiliaryLoadTask = null;
  let auxiliaryLoaded = false;
  let legacyLoadTask = null;
  let legacyLoaded = false;
  let persistTimer = 0;
  let persistTask = null;
  let persistDirty = false;
  let archiveDirty = false;
  let coordinationHistoryDirty = false;
  let legacyMigrationDirty = false;
  let coordinationHistoryIndexDirty = true;
  let coordinationHistoryIndexCache = null;
  let tokenMetadataWorkerTimer = 0;
  let tokenMetadataWorkersActive = 0;

  function normalizeAddress(value) {
    const address = String(value || "").toLowerCase();
    return /^0x[0-9a-f]{40}$/.test(address) ? address : "";
  }

  function topicAddress(value) {
    const topic = String(value || "").toLowerCase();
    return /^0x[0-9a-f]{64}$/.test(topic) ? normalizeAddress(`0x${topic.slice(-40)}`) : "";
  }

  function parseHexBigInt(value) {
    if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) return null;
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }

  function parseHexNumber(value) {
    const number = parseHexBigInt(value);
    if (number == null || number > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(number);
  }

  function normalizedTokenDecimals(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 && number <= 255 ? number : null;
  }

  function establishInitialBaseline(value) {
    const latest = Math.max(0, Number(value) || 0);
    // WebSocket 可以比 storage.local 更快返回。主账本恢复完成前只缓存区块
    // 高度，不能先写 lastBlock 再被旧快照覆盖，也不能因此跳过离线区间。
    if (!stateHydrated) {
      pendingBaselineBlock = Math.max(pendingBaselineBlock, latest);
      return false;
    }
    if (!(latest > 0) || lastBlock > 0) return false;
    // 先同步写入内存游标，再异步持久化。这样 HTTP 与 WebSocket 同时返回时
    // 只有第一个成功结果能建立基线，不会互相覆盖或把游标倒退。
    lastBlock = latest;
    ledgerStartedAt = ledgerStartedAt > 0 ? ledgerStartedAt : Date.now();
    lastCatchupAt = Date.now();
    lastCatchupErrorAt = 0;
    lastCatchupError = "";
    status = socketIsHealthy() ? "live" : "polling";
    schedulePersist(0);
    flushPersist().catch(() => {});
    return true;
  }

  function blockTag(number) {
    return `0x${Math.max(0, Number(number) || 0).toString(16)}`;
  }

  function timestampTag(timestampMs) {
    return `0x${Math.max(0, Math.floor(Number(timestampMs) / 1000) || 0).toString(16)}`;
  }

  function balanceCall(token, wallet) {
    return {
      method: "eth_call",
      params: [{ to: token, data: `${BALANCE_OF_SELECTOR}${wallet.slice(2).padStart(64, "0")}` }, "latest"]
    };
  }

  function balanceAtCall(token, wallet, blockNumber) {
    const call = balanceCall(token, wallet);
    call.params[1] = blockTag(blockNumber);
    return call;
  }

  function tokenCall(token, data) {
    return { method: "eth_call", params: [{ to: token, data }, "latest"] };
  }

  function bigintRatio(value, total) {
    if (typeof value !== "bigint" || typeof total !== "bigint" || value < 0n || total <= 0n) return null;
    return Number((value * 100000000n) / total) / 100000000;
  }

  function decodeAbiString(value) {
    const hex = String(value || "").replace(/^0x/, "");
    if (!hex || !/^[0-9a-f]+$/i.test(hex)) return "";
    try {
      let payload = hex;
      if (hex.length >= 128) {
        const offset = Number.parseInt(hex.slice(0, 64), 16) * 2;
        const length = Number.parseInt(hex.slice(offset, offset + 64), 16) * 2;
        if (Number.isFinite(offset) && Number.isFinite(length) && length >= 0) {
          payload = hex.slice(offset + 64, offset + 64 + length);
        }
      } else {
        payload = hex.slice(0, 64).replace(/(?:00)+$/, "");
      }
      const bytes = new Uint8Array(payload.match(/.{1,2}/g)?.map((part) => Number.parseInt(part, 16)) || []);
      return new TextDecoder().decode(bytes).replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
    } catch {
      return "";
    }
  }

  function endpointHealth(endpoint) {
    if (!rpcEndpointHealth.has(endpoint)) {
      rpcEndpointHealth.set(endpoint, {
        failures: 0,
        cooldownUntil: 0,
        latencyMs: Number.POSITIVE_INFINITY,
        lastSuccessAt: 0
      });
    }
    return rpcEndpointHealth.get(endpoint);
  }

  function orderedHealthyEndpoints(endpointList, requestedOffset = 0) {
    const poolKey = endpointList.join("|");
    const cursor = Math.max(0, Number(rpcPoolCursors.get(poolKey)) || 0);
    rpcPoolCursors.set(poolKey, (cursor + 1) % endpointList.length);
    const offset = (cursor + Math.max(0, Number(requestedOffset) || 0)) % endpointList.length;
    const rotated = endpointList.map((_, index) => endpointList[(offset + index) % endpointList.length]);
    const now = Date.now();
    const ready = rotated.filter((endpoint) => endpointHealth(endpoint).cooldownUntil <= now);
    if (!ready.length) {
      return [rotated.reduce((best, endpoint) => (
        endpointHealth(endpoint).cooldownUntil < endpointHealth(best).cooldownUntil ? endpoint : best
      ))];
    }
    // cursor 每次前移一位，健康节点会真正轮流承担请求；不能再按延迟排序，
    // 否则最快的免费节点会长期独占流量并很快触发 429。冷却中的节点先跳过，
    // 冷却结束后会随着轮询自然重新探测。
    return ready;
  }

  function recordRpcSuccess(endpoint, elapsedMs) {
    const health = endpointHealth(endpoint);
    health.failures = 0;
    health.cooldownUntil = 0;
    health.lastSuccessAt = Date.now();
    health.latencyMs = Number.isFinite(health.latencyMs)
      ? Math.round((health.latencyMs * 0.7) + (elapsedMs * 0.3))
      : elapsedMs;
  }

  function recordRpcFailure(endpoint, error) {
    const health = endpointHealth(endpoint);
    health.failures += 1;
    const now = Date.now();
    const status = Number(error?.rpcStatus) || 0;
    let cooldownMs = Math.min(
      RPC_MAX_NETWORK_COOLDOWN_MS,
      RPC_NETWORK_COOLDOWN_BASE_MS * (2 ** Math.min(health.failures - 1, 4))
    );
    if (status === 429) {
      cooldownMs = Math.max(RPC_RATE_LIMIT_COOLDOWN_MS, Number(error?.retryAfterMs) || 0);
    } else if (status === 403) {
      cooldownMs = RPC_FORBIDDEN_COOLDOWN_MS;
    }
    health.cooldownUntil = Math.max(health.cooldownUntil, now + cooldownMs);
  }

  function responseRetryAfterMs(response) {
    const value = String(response?.headers?.get?.("retry-after") || "").trim();
    if (!value) return 0;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
  }

  async function rpcBatch(endpoints, calls, options = {}) {
    const requests = Array.isArray(calls) ? calls : [];
    if (!requests.length) return [];
    const endpointList = (Array.isArray(endpoints) ? endpoints : []).filter(Boolean);
    if (!endpointList.length) throw new Error("No RPC endpoint available");
    const requiredIndices = Array.isArray(options.requiredIndices)
      ? options.requiredIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < requests.length)
      : [];
    const requestEndpoint = async (endpoint) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(options.timeoutMs) || 6000));
      const startedAt = Date.now();
      try {
        const payload = requests.map((call, index) => ({
          jsonrpc: "2.0",
          id: index + 1,
          method: call.method,
          params: Array.isArray(call.params) ? call.params : []
        }));
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          cache: "no-store",
          signal: controller.signal
        });
        if (!response.ok) {
          const error = new Error(`RPC HTTP ${response.status}`);
          error.rpcStatus = response.status;
          error.retryAfterMs = responseRetryAfterMs(response);
          throw error;
        }
        const body = await response.json();
        const list = Array.isArray(body) ? body : [body];
        const byId = new Map(list.map((item) => [Number(item?.id), item]));
        const results = payload.map((request) => {
          const item = byId.get(request.id);
          if (item && !item.error && Object.hasOwn(item, "result")) return item.result;
          if (options.allowErrors) return null;
          throw new Error(String(item?.error?.message || "RPC result unavailable"));
        });
        if (requiredIndices.some((index) => results[index] == null)) {
          throw new Error("RPC required result unavailable");
        }
        const minResultCount = Math.max(0, Number(options.minResultCount) || 0);
        if (minResultCount > 0 && results.filter((item) => item != null).length < minResultCount) {
          throw new Error("RPC insufficient results");
        }
        recordRpcSuccess(endpoint, Date.now() - startedAt);
        return results;
      } catch (error) {
        recordRpcFailure(endpoint, error);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };
    let lastError = null;
    const ordered = orderedHealthyEndpoints(endpointList, options.endpointOffset);
    for (const endpoint of ordered) {
      try {
        return await requestEndpoint(endpoint);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("All RPC endpoints unavailable");
  }

  function safeLabel(value, maxLength) {
    const label = String(value || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
    return label ? label.slice(0, Math.max(1, Number(maxLength) || label.length)) : "";
  }

  function normalizedMarketCap(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function normalizedTokenCreatedAt(value) {
    if (value == null || value === "") return null;
    let timestamp = Number(value);
    if (!Number.isFinite(timestamp)) {
      timestamp = Date.parse(String(value));
    }
    if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
    if (timestamp < 1e12) timestamp *= 1000;
    if (timestamp < Date.UTC(2015, 0, 1) || timestamp > Date.now() + 24 * 60 * 60 * 1000) return null;
    return Math.floor(timestamp);
  }

  function earliestTokenCreatedAt(...values) {
    const known = values.map(normalizedTokenCreatedAt).filter((value) => value != null);
    return known.length ? Math.min(...known) : null;
  }

  function highestMarketCap(...values) {
    const known = values.map(normalizedMarketCap).filter((value) => value != null);
    return known.length ? Math.max(...known) : null;
  }

  function recipientWalletType(code) {
    if (typeof code !== "string") return "";
    const normalized = code.toLowerCase();
    if (normalized === "0x") return "eoa";
    // EIP-7702 账户的链上代码是 0xef0100 + 20 字节委托实现地址。
    // 它仍是用户钱包，不能和 AMM 池、Router 等普通合约一起排除。
    if (/^0xef0100[0-9a-f]{40}$/.test(normalized)) return "eip7702";
    return "contract";
  }

  function parseOfficialLog(log) {
    const topics = Array.isArray(log?.topics) ? log.topics : [];
    if (String(topics[0] || "").toLowerCase() !== TRANSFER_TOPIC
      || String(topics[1] || "").toLowerCase() !== OFFICIAL_TOPIC
      || log?.removed === true) return null;
    const token = normalizeAddress(log?.address);
    const wallet = topicAddress(topics[2]);
    const amount = parseHexBigInt(log?.data);
    const blockNumber = parseHexNumber(log?.blockNumber);
    const txHash = /^0x[0-9a-f]{64}$/i.test(String(log?.transactionHash || ""))
      ? String(log.transactionHash).toLowerCase()
      : "";
    const logIndex = parseHexNumber(log?.logIndex);
    let entryAt = parseHexNumber(log?.blockTimestamp);
    if (entryAt != null && entryAt < 1e12) entryAt *= 1000;
    // 标准 eth_getLogs 不返回 blockTimestamp。历史日志必须先读取所属区块
    // 的真实 timestamp；缺失时宁可暂缓，也绝不能用当前时间制造假异动。
    if (!token || !wallet || amount == null || amount <= 0n || blockNumber == null || !txHash || logIndex == null || entryAt == null) return null;
    if (SYSTEM_TOKENS.has(token) || wallet === token || wallet === OFFICIAL_SOURCE || wallet === ZERO_ADDRESS) return null;
    return { token, wallet, amount, blockNumber, txHash, logIndex, entryAt };
  }

  function eventKey(event) {
    return `${event.txHash}:${event.logIndex}`;
  }

  function candidateKey(event) {
    return `${event.token}:${event.wallet}`;
  }

  function tokenState(token) {
    let state = tokens.get(token);
    if (!state) state = restoreArchivedToken(token);
    if (!state) {
      state = {
        token,
        symbol: "",
        name: "",
        tokenMarketCapUsd: null,
        tokenCreatedAt: null,
        baselineTokenMarketCapUsd: null,
        baselineMarketCapAt: 0,
        lastMarketCapAt: 0,
        peakTokenMarketCapUsd: null,
        totalSupply: null,
        decimals: null,
        balanceSnapshotComplete: false,
        balanceSnapshotAt: 0,
        balanceSnapshotWalletCount: 0,
        lastBalanceAttemptAt: 0,
        lastBalanceSuccessAt: 0,
        lastBalanceErrorAt: 0,
        wallets: new Map(),
        firstSeenAt: Date.now(),
        lastSeenAt: Date.now(),
        lastAlertAt: 0,
        lastAlertLevel: "watch"
      };
      tokens.set(token, state);
    }
    return state;
  }

  function rememberSeen(key) {
    seenLogs.delete(key);
    seenLogs.set(key, Date.now());
    while (seenLogs.size > MAX_SEEN_LOGS) seenLogs.delete(seenLogs.keys().next().value);
  }

  function consumeLog(log) {
    // 启动时先连 WebSocket、后恢复小账本。极短窗口内到达的日志先排队，
    // 恢复完成后按原顺序重放，避免为追求秒开而丢掉第一批官方直转。
    if (!stateHydrated) {
      pendingSocketLogs.push(log);
      while (pendingSocketLogs.length > MAX_QUEUE) pendingSocketLogs.shift();
      return true;
    }
    const event = parseOfficialLog(log);
    if (!event) return false;
    const key = eventKey(event);
    if (seenLogs.has(key)) return false;
    rememberSeen(key);
    // lastBlock 只表示“已经连续补扫完成”的持久化游标。WebSocket 可能先收到
    // 更高区块，不能直接推进游标，否则中间区块会在重启后被永久跳过。
    lastEventAt = Math.max(lastEventAt, event.entryAt);
    const state = tokenState(event.token);
    state.lastSeenAt = Date.now();
    const existing = state.wallets.get(event.wallet);
    if (existing?.confirmed === true || existing?.pending === true) {
      // 同一个钱包后续再次收到官方地址直转时不新增钱包，但要保留转入次数
      // 和累计数量。净撤出以插件实际捕获到的官方累计直转为基准，后续二次
      // 直转会先增加基线，再由余额刷新计算尚余持仓，避免把新增直转误判成回流。
      existing.officialTransferCount = Math.max(1, Number(existing.officialTransferCount) || 1) + 1;
      existing.officialAmount = (parseHexOrDecimalBigInt(existing.officialAmount || existing.amount) + event.amount).toString();
      existing.lastOfficialTransferAt = Math.max(Number(existing.lastOfficialTransferAt) || 0, event.entryAt);
      // 新的官方直转只会让当前完整快照变旧，不能把上一份已经成功读取的
      // 余额结果清空。新钱包完成验证并拿到余额后，再由原子刷新替换快照。
      schedulePersist();
      return true;
    }
    state.wallets.set(event.wallet, {
      address: event.wallet,
      entryAt: event.entryAt,
      blockNumber: event.blockNumber,
      txHash: event.txHash,
      logIndex: event.logIndex,
      amount: event.amount.toString(),
      officialAmount: event.amount.toString(),
      officialTransferCount: 1,
      lastOfficialTransferAt: event.entryAt,
      balance: "0",
      entryBalance: "",
      entryPercentage: null,
      peakBalance: "",
      peakPercentage: null,
      firstExitAt: 0,
      fullyExitedAt: 0,
      lastBalanceUpdatedAt: 0,
      lastDecreaseAt: 0,
      balanceDecreaseCount: 0,
      totalBalanceDecrease: "0",
      percentage: null,
      confirmed: false,
      pending: true,
      rejected: false,
      reason: "validating",
      retryCount: 0,
      retryAt: 0
    });
    // 保留上一份完整快照。pending 钱包尚未计入 expectedCount，不能因为
    // 后台校验开始就让前台退回“0/N、核对中”。
    enqueueValidation(event);
    schedulePersist();
    return true;
  }

  function finishStateHydration() {
    if (stateHydrated) return;
    stateHydrated = true;
    const baselineBlock = pendingBaselineBlock;
    pendingBaselineBlock = 0;
    if (lastBlock <= 0 && baselineBlock > 0) establishInitialBaseline(baselineBlock);
    const logs = pendingSocketLogs.splice(0);
    for (const log of logs) consumeLog(log);
  }

  async function consumeHistoricalLogs(logs) {
    const list = Array.isArray(logs) ? logs : [];
    const missingBlocks = [...new Set(list
      .filter((log) => parseHexNumber(log?.blockTimestamp) == null)
      .map((log) => String(log?.blockNumber || "").toLowerCase())
      .filter((number) => /^0x[0-9a-f]+$/.test(number)))];
    const blockTimes = new Map();
    if (missingBlocks.length) {
      const blocks = await rpcBatch(LOG_ENDPOINTS, missingBlocks.map((number) => ({
        method: "eth_getBlockByNumber",
        params: [number, false]
      })), {
        timeoutMs: 10000,
        allowErrors: true,
        requiredIndices: missingBlocks.map((_, index) => index)
      });
      for (let index = 0; index < missingBlocks.length; index += 1) {
        const timestamp = blocks[index]?.timestamp;
        if (parseHexNumber(timestamp) == null) throw new Error("historical block timestamp unavailable");
        blockTimes.set(missingBlocks[index], timestamp);
      }
    }
    let consumed = 0;
    for (const log of list) {
      const blockNumber = String(log?.blockNumber || "").toLowerCase();
      const blockTimestamp = log?.blockTimestamp ?? blockTimes.get(blockNumber);
      if (consumeLog({ ...log, blockTimestamp })) consumed += 1;
    }
    return consumed;
  }

  function enqueueValidation(event) {
    const key = candidateKey(event);
    if (queuedValidationKeys.has(key) || activeValidationKeys.has(key)) return;
    queuedValidationKeys.add(key);
    validationQueue.push(event);
    while (validationQueue.length > MAX_QUEUE) {
      const removed = validationQueue.shift();
      if (removed) queuedValidationKeys.delete(candidateKey(removed));
    }
    runValidationQueue();
  }

  function scheduleValidationRetry(event) {
    const state = tokens.get(event.token);
    const wallet = state?.wallets.get(event.wallet);
    if (!wallet) return;
    const retryCount = Math.min(8, Math.max(0, Number(wallet.retryCount) || 0) + 1);
    wallet.pending = true;
    wallet.confirmed = false;
    wallet.rejected = false;
    wallet.reason = "chain-verification-pending";
    wallet.retryCount = retryCount;
    wallet.retryAt = Date.now() + Math.min(30000, 1000 * (2 ** Math.min(retryCount - 1, 5)));
    schedulePersist();
  }

  function enqueueDueValidationRetries() {
    const now = Date.now();
    for (const state of tokens.values()) {
      for (const wallet of state.wallets.values()) {
        if (wallet.pending !== true || wallet.confirmed === true || wallet.rejected === true) continue;
        if (now - Number(wallet.entryAt) > CONFIRMATION_WINDOW_MS + 60000) {
          wallet.pending = false;
          wallet.reason = "verification-window-expired";
          continue;
        }
        if (Number(wallet.retryAt) > now) continue;
        enqueueValidation({
          token: state.token,
          wallet: wallet.address,
          amount: parseHexOrDecimalBigInt(wallet.amount),
          blockNumber: Number(wallet.blockNumber),
          txHash: wallet.txHash,
          logIndex: Number(wallet.logIndex) || 0,
          entryAt: Number(wallet.entryAt)
        });
      }
    }
  }

  function runValidationQueue() {
    while (activeValidations < 4 && validationQueue.length) {
      const event = validationQueue.shift();
      const key = candidateKey(event);
      queuedValidationKeys.delete(key);
      activeValidationKeys.add(key);
      activeValidations += 1;
      validateCandidate(event)
        .catch(() => scheduleValidationRetry(event))
        .finally(() => {
          activeValidationKeys.delete(key);
          activeValidations -= 1;
          runValidationQueue();
        });
    }
  }

  function markCandidate(event, changes) {
    const state = tokens.get(event.token);
    const wallet = state?.wallets.get(event.wallet);
    if (!state || !wallet) return;
    Object.assign(wallet, changes);
    if (changes?.confirmed === true) {
      const confirmed = [...state.wallets.values()].filter((item) => (
        item?.confirmed === true && item?.rejected !== true
      ));
      const observed = confirmed.filter((item) => (
        Number(item?.lastBalanceUpdatedAt) > 0
        && item?.balance != null
        && item.balance !== ""
      ));
      // “完整”表示每个已确认钱包至少成功读取过一次，不等于每一行都必须
      // 在最近 9 秒内刷新。新确认的钱包缺少余额时，只把快照标记为陈旧；
      // 不销毁上一份可展示数据，避免刷新期间数字突然归零。
      if (confirmed.length > 0 && observed.length === confirmed.length) {
        state.balanceSnapshotComplete = true;
        state.balanceSnapshotAt = Math.min(...observed.map((item) => Number(item.lastBalanceUpdatedAt)));
        state.balanceSnapshotWalletCount = confirmed.length;
      }
    }
    state.lastSeenAt = Date.now();
    schedulePersist();
  }

  function coordinationHistoryKey(token, wallet) {
    return `${normalizeAddress(token)}:${normalizeAddress(wallet)}`;
  }

  function invalidateCoordinationHistoryIndex() {
    coordinationHistoryIndexDirty = true;
    coordinationHistoryIndexCache = null;
  }

  function indexedCoordinationHistory(now = Date.now()) {
    if (!coordinationHistoryIndexDirty
      && coordinationHistoryIndexCache
      && now - Number(coordinationHistoryIndexCache.builtAt) < 30_000) {
      return coordinationHistoryIndexCache;
    }
    const tokensByWallet = new Map();
    const walletsByToken = new Map();
    const cutoff = now - COORDINATION_HISTORY_TTL_MS;
    for (const record of coordinationHistory.values()) {
      const token = normalizeAddress(record?.token);
      const wallet = normalizeAddress(record?.wallet);
      const entryAt = Number(record?.entryAt);
      if (!token || !wallet || !Number.isFinite(entryAt) || entryAt < cutoff || entryAt > now + 300000) continue;
      const walletTokens = tokensByWallet.get(wallet) || new Set();
      walletTokens.add(token);
      tokensByWallet.set(wallet, walletTokens);
      const tokenWallets = walletsByToken.get(token) || new Set();
      tokenWallets.add(wallet);
      walletsByToken.set(token, tokenWallets);
    }
    coordinationHistoryIndexCache = { builtAt: now, tokensByWallet, walletsByToken };
    coordinationHistoryIndexDirty = false;
    return coordinationHistoryIndexCache;
  }

  function trimCoordinationHistory(now = Date.now(), markDirty = true) {
    let changed = false;
    const cutoff = now - COORDINATION_HISTORY_TTL_MS;
    for (const [key, record] of coordinationHistory) {
      if (Number(record?.entryAt) < cutoff) {
        coordinationHistory.delete(key);
        changed = true;
      }
    }
    if (coordinationHistory.size > COORDINATION_HISTORY_LIMIT) {
      const sorted = [...coordinationHistory.values()].sort((left, right) => (
        Number(right?.entryAt) - Number(left?.entryAt)
      ));
      coordinationHistory.clear();
      for (const record of sorted.slice(0, COORDINATION_HISTORY_LIMIT)) {
        coordinationHistory.set(coordinationHistoryKey(record.token, record.wallet), record);
      }
      changed = true;
    }
    if (changed) invalidateCoordinationHistoryIndex();
    if (changed && markDirty) coordinationHistoryDirty = true;
    return changed;
  }

  function setCoordinationHistoryRecords(records) {
    coordinationHistory.clear();
    addCoordinationHistoryRecords(records, false);
    invalidateCoordinationHistoryIndex();
    coordinationHistoryDirty = false;
  }

  function addCoordinationHistoryRecords(records, persist = true) {
    let changed = false;
    for (const raw of Array.isArray(records) ? records : []) {
      const token = normalizeAddress(raw?.token);
      const wallet = normalizeAddress(raw?.wallet || raw?.address);
      const entryAt = Number(raw?.entryAt || raw?.firstObservedAt);
      if (!token || !wallet || !Number.isFinite(entryAt) || entryAt <= 0) continue;
      const key = coordinationHistoryKey(token, wallet);
      const existing = coordinationHistory.get(key);
      if (existing && Number(existing.entryAt) <= entryAt) continue;
      coordinationHistory.set(key, {
        token,
        wallet,
        entryAt,
        percentageAtEntry: Number.isFinite(Number(raw?.percentageAtEntry))
          ? Number(raw.percentageAtEntry)
          : null,
        blockNumber: Number(raw?.blockNumber) || 0,
        txHash: /^0x[0-9a-f]{64}$/i.test(String(raw?.txHash || "")) ? String(raw.txHash).toLowerCase() : "",
        logIndex: Number(raw?.logIndex) || 0
      });
      changed = true;
    }
    if (trimCoordinationHistory(Date.now(), persist)) changed = true;
    if (changed) invalidateCoordinationHistoryIndex();
    if (persist && changed) {
      coordinationHistoryDirty = true;
      schedulePersist();
    }
    return changed;
  }

  function recordCoordinationHistory(event, percentageAtEntry) {
    const token = normalizeAddress(event?.token);
    const wallet = normalizeAddress(event?.wallet);
    const entryAt = Number(event?.entryAt);
    if (!token || !wallet || !Number.isFinite(entryAt) || entryAt <= 0) return;
    const key = coordinationHistoryKey(token, wallet);
    const existing = coordinationHistory.get(key);
    if (!existing || entryAt < Number(existing.entryAt)) {
      coordinationHistory.set(key, {
        token,
        wallet,
        entryAt,
        percentageAtEntry: Number.isFinite(Number(percentageAtEntry)) ? Number(percentageAtEntry) : null,
        blockNumber: Number(event?.blockNumber) || 0,
        txHash: /^0x[0-9a-f]{64}$/i.test(String(event?.txHash || "")) ? String(event.txHash).toLowerCase() : "",
        logIndex: Number(event?.logIndex) || 0
      });
      coordinationHistoryDirty = true;
      invalidateCoordinationHistoryIndex();
    }
    trimCoordinationHistory();
  }

  function compactArchivedWallet(wallet) {
    const address = normalizeAddress(wallet?.address || wallet?.wallet);
    if (!address || wallet?.confirmed !== true || wallet?.rejected === true) return null;
    const amount = parseHexOrDecimalBigInt(wallet?.amount);
    const currentBalance = parseHexOrDecimalBigInt(wallet?.balance);
    const entryBalance = parseHexOrDecimalBigInt(wallet?.entryBalance || wallet?.amount);
    const peakBalance = [
      parseHexOrDecimalBigInt(wallet?.peakBalance),
      entryBalance,
      currentBalance
    ].reduce((highest, value) => value > highest ? value : highest, 0n);
    return {
      address,
      entryAt: Number(wallet?.entryAt) || 0,
      blockNumber: Number(wallet?.blockNumber) || 0,
      txHash: /^0x[0-9a-f]{64}$/i.test(String(wallet?.txHash || "")) ? String(wallet.txHash).toLowerCase() : "",
      logIndex: Number(wallet?.logIndex) || 0,
      amount: amount.toString(),
      officialAmount: parseHexOrDecimalBigInt(wallet?.officialAmount || wallet?.amount).toString(),
      officialTransferCount: Math.max(1, Number(wallet?.officialTransferCount) || 1),
      lastOfficialTransferAt: Number(wallet?.lastOfficialTransferAt) || Number(wallet?.entryAt) || 0,
      balance: currentBalance.toString(),
      percentage: wallet?.percentage != null && Number.isFinite(Number(wallet.percentage))
        ? Math.max(0, Number(wallet.percentage))
        : null,
      entryBalance: entryBalance > 0n ? entryBalance.toString() : "",
      entryPercentage: wallet?.entryPercentage != null && Number.isFinite(Number(wallet.entryPercentage))
        ? Math.max(0, Number(wallet.entryPercentage))
        : null,
      peakBalance: peakBalance > 0n ? peakBalance.toString() : "",
      peakPercentage: wallet?.peakPercentage != null && Number.isFinite(Number(wallet.peakPercentage))
        ? Math.max(0, Number(wallet.peakPercentage))
        : null,
      firstExitAt: Math.max(0, Number(wallet?.firstExitAt) || 0),
      fullyExitedAt: Math.max(0, Number(wallet?.fullyExitedAt) || 0),
      lastBalanceUpdatedAt: Math.max(0, Number(wallet?.lastBalanceUpdatedAt) || 0),
      lastDecreaseAt: Math.max(0, Number(wallet?.lastDecreaseAt) || 0),
      balanceDecreaseCount: Math.max(0, Number(wallet?.balanceDecreaseCount) || 0),
      totalBalanceDecrease: parseHexOrDecimalBigInt(wallet?.totalBalanceDecrease).toString(),
      verificationSource: "bsc-official-transfer",
      walletType: wallet?.walletType === "eip7702" ? "eip7702" : "eoa"
    };
  }

  function trimTokenArchive(now = Date.now()) {
    const cutoff = now - TOKEN_TTL_MS;
    let changed = false;
    for (const [token, record] of tokenArchive) {
      if (Number(record?.lastSeenAt) < cutoff) {
        tokenArchive.delete(token);
        changed = true;
      }
    }
    if (tokenArchive.size <= TOKEN_ARCHIVE_LIMIT) {
      if (changed) archiveDirty = true;
      return;
    }
    const sorted = [...tokenArchive.values()].sort((left, right) => (
      Number(right?.lastSeenAt) - Number(left?.lastSeenAt)
    ));
    tokenArchive.clear();
    for (const record of sorted.slice(0, TOKEN_ARCHIVE_LIMIT)) tokenArchive.set(record.token, record);
    archiveDirty = true;
  }

  function archiveState(state, now = Date.now()) {
    const token = normalizeAddress(state?.token);
    if (!token) return;
    const previous = tokenArchive.get(token);
    const walletMap = new Map();
    let historyChanged = false;
    for (const raw of Array.isArray(previous?.wallets) ? previous.wallets : []) {
      const wallet = compactArchivedWallet({ ...raw, confirmed: true, rejected: false });
      if (wallet) walletMap.set(wallet.address, wallet);
    }
    for (const raw of state?.wallets?.values?.() || []) {
      const wallet = compactArchivedWallet(raw);
      if (!wallet) continue;
      walletMap.set(wallet.address, wallet);
      const historyKey = coordinationHistoryKey(token, wallet.address);
      const history = coordinationHistory.get(historyKey);
      coordinationHistory.set(historyKey, {
        token,
        wallet: wallet.address,
        entryAt: Number(history?.entryAt) > 0
          ? Math.min(Number(history.entryAt), wallet.entryAt || Number(history.entryAt))
          : wallet.entryAt,
        percentageAtEntry: history?.percentageAtEntry ?? wallet.percentage,
        blockNumber: Number(history?.blockNumber) || wallet.blockNumber,
        txHash: history?.txHash || wallet.txHash,
        logIndex: Number(history?.logIndex) || wallet.logIndex
      });
      coordinationHistoryDirty = true;
      historyChanged = true;
    }
    if (historyChanged) invalidateCoordinationHistoryIndex();
    tokenArchive.set(token, {
      token,
      symbol: safeLabel(state?.symbol || previous?.symbol, 32),
      name: safeLabel(state?.name || previous?.name, 80),
      tokenMarketCapUsd: state?.tokenMarketCapUsd != null
        && state.tokenMarketCapUsd !== ""
        && Number.isFinite(Number(state.tokenMarketCapUsd))
        ? Math.max(0, Number(state.tokenMarketCapUsd))
        : previous?.tokenMarketCapUsd ?? null,
      tokenCreatedAt: earliestTokenCreatedAt(
        state?.tokenCreatedAt,
        previous?.tokenCreatedAt
      ),
      baselineTokenMarketCapUsd: normalizedMarketCap(
        state?.baselineTokenMarketCapUsd ?? previous?.baselineTokenMarketCapUsd
      ),
      baselineMarketCapAt: Math.max(
        0,
        Number(state?.baselineMarketCapAt) || Number(previous?.baselineMarketCapAt) || 0
      ),
      lastMarketCapAt: Math.max(
        0,
        Number(state?.lastMarketCapAt) || Number(previous?.lastMarketCapAt) || 0
      ),
      peakTokenMarketCapUsd: highestMarketCap(
        state?.peakTokenMarketCapUsd,
        state?.tokenMarketCapUsd,
        previous?.peakTokenMarketCapUsd,
        previous?.tokenMarketCapUsd
      ),
      totalSupply: parseHexOrDecimalBigInt(state?.totalSupply || previous?.totalSupply).toString(),
      decimals: normalizedTokenDecimals(state?.decimals ?? previous?.decimals),
      firstSeenAt: Math.min(
        Number(previous?.firstSeenAt) || Number(state?.firstSeenAt) || now,
        Number(state?.firstSeenAt) || now
      ),
      lastSeenAt: Math.max(Number(previous?.lastSeenAt) || 0, Number(state?.lastSeenAt) || 0),
      archivedAt: now,
      wallets: [...walletMap.values()]
    });
    archiveDirty = true;
    trimTokenArchive(now);
    trimCoordinationHistory(now);
  }

  function restoreArchivedToken(value) {
    const token = normalizeAddress(value);
    if (!token || tokens.has(token)) return tokens.get(token) || null;
    const archived = tokenArchive.get(token);
    if (!archived || Number(archived.lastSeenAt) < Date.now() - TOKEN_TTL_MS) return null;
    // 归档也承担代币名称/市值的本地缓存。只有带钱包账本的归档才恢复成
    // 活跃监听项，纯元数据缓存不能凭空生成一张 FOMO 卡片。
    if (!Array.isArray(archived.wallets) || archived.wallets.length === 0) return null;
    const state = {
      token,
      symbol: safeLabel(archived.symbol, 32),
      name: safeLabel(archived.name, 80),
      tokenMarketCapUsd: archived.tokenMarketCapUsd != null
        && archived.tokenMarketCapUsd !== ""
        && Number.isFinite(Number(archived.tokenMarketCapUsd))
        ? Math.max(0, Number(archived.tokenMarketCapUsd))
        : null,
      tokenCreatedAt: normalizedTokenCreatedAt(archived.tokenCreatedAt),
      baselineTokenMarketCapUsd: normalizedMarketCap(archived.baselineTokenMarketCapUsd),
      baselineMarketCapAt: Math.max(0, Number(archived.baselineMarketCapAt) || 0),
      lastMarketCapAt: Math.max(0, Number(archived.lastMarketCapAt) || 0),
      peakTokenMarketCapUsd: highestMarketCap(
        archived.peakTokenMarketCapUsd,
        archived.tokenMarketCapUsd
      ),
      totalSupply: parseHexOrDecimalBigInt(archived.totalSupply).toString(),
      decimals: normalizedTokenDecimals(archived.decimals),
      balanceSnapshotComplete: false,
      balanceSnapshotAt: 0,
      balanceSnapshotWalletCount: 0,
      wallets: new Map(),
      firstSeenAt: Number(archived.firstSeenAt) || Date.now(),
      lastSeenAt: Date.now(),
      lastAlertAt: 0,
      lastAlertLevel: "watch"
    };
    for (const raw of Array.isArray(archived.wallets) ? archived.wallets : []) {
      const wallet = compactArchivedWallet({ ...raw, confirmed: true, rejected: false });
      if (!wallet) continue;
      state.wallets.set(wallet.address, {
        ...wallet,
        amount: wallet.amount || "0",
        confirmed: true,
        pending: false,
        rejected: false,
        reason: "restored-from-local-archive",
        retryCount: 0,
        retryAt: 0
      });
    }
    // 恢复时保留最后一次完整余额快照，后台随后静默补新数据。旧快照只
    // 用来维持界面连续展示，并通过 stale 标志禁止触发新提醒。
    const restoredWallets = [...state.wallets.values()];
    const restoredComplete = restoredWallets.length > 0 && restoredWallets.every((wallet) => (
      Number(wallet?.lastBalanceUpdatedAt) > 0
      && wallet?.balance != null
      && wallet.balance !== ""
    ));
    state.balanceSnapshotComplete = restoredComplete;
    state.balanceSnapshotAt = restoredComplete
      ? Math.min(...restoredWallets.map((wallet) => Number(wallet.lastBalanceUpdatedAt)))
      : 0;
    state.balanceSnapshotWalletCount = restoredComplete ? restoredWallets.length : 0;
    tokens.set(token, state);
    return state;
  }

  async function validateCandidate(event) {
    const previousBlock = Math.max(0, event.blockNumber - 1);
    const results = await rpcBatch(CALL_ENDPOINTS, [
      { method: "eth_getCode", params: [event.wallet, "latest"] },
      balanceAtCall(event.token, event.wallet, previousBlock),
      balanceCall(event.token, event.wallet),
      tokenCall(event.token, TOTAL_SUPPLY_SELECTOR),
      tokenCall(event.token, SYMBOL_SELECTOR),
      tokenCall(event.token, NAME_SELECTOR),
      tokenCall(event.token, DECIMALS_SELECTOR)
    ], {
      timeoutMs: 5000,
      allowErrors: true,
      // 代码类型、转入前余额、当前余额、总供应量缺一不可；symbol/name
      // 只是展示字段，允许单个节点暂时缺失。
      requiredIndices: [0, 1, 2, 3]
    });
    const [code, beforeRaw, currentRaw, supplyRaw, symbolRaw, nameRaw, decimalsRaw] = results;
    const beforeBalance = parseHexBigInt(beforeRaw);
    const currentBalance = parseHexBigInt(currentRaw);
    const totalSupply = parseHexBigInt(supplyRaw);
    const symbol = safeLabel(decodeAbiString(symbolRaw), 32);
    const name = safeLabel(decodeAbiString(nameRaw), 80);
    const decimalsBigInt = parseHexBigInt(decimalsRaw);
    const decimals = decimalsBigInt != null && decimalsBigInt <= 255n
      ? Number(decimalsBigInt)
      : null;
    const walletType = recipientWalletType(code);
    if (!walletType) throw new Error("recipient code unavailable");
    if (walletType === "contract") {
      markCandidate(event, { pending: false, rejected: true, reason: "contract-recipient" });
      return;
    }
    if (SYSTEM_SYMBOLS.has(symbol.toUpperCase())) {
      SYSTEM_TOKENS.add(event.token);
      tokens.delete(event.token);
      return;
    }
    if (beforeBalance == null || currentBalance == null || totalSupply == null || totalSupply <= 0n) {
      throw new Error("token data unavailable");
    }
    // 只认“官方地址直接转入并首次建立该代币持仓”。已有持仓、池子和合约
    // 都不会计入，避免把普通加仓或流动性操作冒充 FOMO 集群进场。
    if (beforeBalance !== 0n) {
      markCandidate(event, { pending: false, rejected: true, reason: "existing-position" });
      return;
    }
    if (currentBalance <= 0n) {
      markCandidate(event, { pending: false, rejected: true, reason: "no-current-holding" });
      return;
    }
    const state = tokenState(event.token);
    state.symbol ||= symbol;
    state.name ||= name;
    state.totalSupply = totalSupply.toString();
    state.decimals ??= decimals;
    recordCoordinationHistory(event, bigintRatio(currentBalance, totalSupply));
    markCandidate(event, {
      pending: false,
      rejected: false,
      confirmed: true,
      reason: "official-transfer-zero-prior-balance",
      verificationSource: "bsc-official-transfer",
      walletType,
      balance: currentBalance.toString(),
      percentage: bigintRatio(currentBalance, totalSupply),
      entryBalance: currentBalance.toString(),
      entryPercentage: bigintRatio(currentBalance, totalSupply),
      peakBalance: currentBalance.toString(),
      peakPercentage: bigintRatio(currentBalance, totalSupply),
      firstExitAt: currentBalance < event.amount ? Date.now() : 0,
      fullyExitedAt: 0,
      lastBalanceUpdatedAt: Date.now(),
      retryAt: 0
    });
  }

  function tokenMetadataSnapshot(value) {
    const token = normalizeAddress(value);
    const active = token ? tokens.get(token) : null;
    const archived = token ? tokenArchive.get(token) : null;
    return {
      symbol: safeLabel(active?.symbol || archived?.symbol, 32),
      name: safeLabel(active?.name || archived?.name, 80),
      decimals: normalizedTokenDecimals(active?.decimals ?? archived?.decimals)
    };
  }

  function tokenMetadataComplete(value) {
    const metadata = tokenMetadataSnapshot(value);
    return Boolean(metadata.symbol || metadata.name) && metadata.decimals != null;
  }

  function applyTokenMetadata(value, raw) {
    const token = normalizeAddress(value);
    if (!token) return false;
    const symbol = safeLabel(raw?.symbol, 32);
    const name = safeLabel(raw?.name, 80);
    const decimals = normalizedTokenDecimals(raw?.decimals);
    if (!symbol && !name && decimals == null) return false;

    const active = tokens.get(token);
    if (active) {
      active.symbol ||= symbol;
      active.name ||= name;
      active.decimals ??= decimals;
    }

    const now = Date.now();
    let archived = tokenArchive.get(token);
    // 活动代币的名称会随主账本持久化，不要再为它额外创建一份空钱包归档。
    // 否则每次可见名称补全都会把24个活动代币塞进 archive，既污染“超过
    // 500个才归档”的边界，也增加 storage 写入。只有纯历史 CA 才新建缓存。
    if (!archived && !active) {
      archived = {
        token,
        symbol: "",
        name: "",
        tokenMarketCapUsd: null,
        tokenCreatedAt: null,
        baselineTokenMarketCapUsd: null,
        baselineMarketCapAt: 0,
        lastMarketCapAt: 0,
        peakTokenMarketCapUsd: null,
        totalSupply: "0",
        decimals: null,
        firstSeenAt: now,
        lastSeenAt: now,
        archivedAt: now,
        wallets: []
      };
      tokenArchive.set(token, archived);
    }
    if (archived) {
      archived.symbol ||= symbol;
      archived.name ||= name;
      archived.decimals ??= decimals;
      archived.archivedAt = now;
      archiveDirty = true;
    }
    trimTokenArchive(now);
    // 名称属于展示缓存，不能修改活动代币 lastSeenAt，也不能让旧代币重新
    // 进入实时异动窗口。延迟持久化可合并连续补全结果，减少 storage 写入。
    schedulePersist(1500);
    return true;
  }

  async function fetchTokenMetadataBatch(values) {
    const tokenList = [...new Set((Array.isArray(values) ? values : [values])
      .map(normalizeAddress)
      .filter(Boolean))].slice(0, TOKEN_METADATA_BATCH_SIZE);
    if (!tokenList.length) return new Map();
    const calls = tokenList.flatMap((token) => [
      tokenCall(token, SYMBOL_SELECTOR),
      tokenCall(token, NAME_SELECTOR),
      tokenCall(token, DECIMALS_SELECTOR)
    ]);
    const results = await rpcBatch(CALL_ENDPOINTS, calls, {
      timeoutMs: 2500,
      allowErrors: true,
      endpointOffset: balanceEndpointCursor,
      // 拒绝整批空响应，让其他竞速节点仍有机会返回真实元数据。
      minResultCount: 1
    });
    return new Map(tokenList.map((token, index) => {
      const offset = index * 3;
      const decimalsBigInt = parseHexBigInt(results[offset + 2]);
      return [token, {
        symbol: safeLabel(decodeAbiString(results[offset]), 32),
        name: safeLabel(decodeAbiString(results[offset + 1]), 80),
        decimals: decimalsBigInt != null && decimalsBigInt <= 255n
          ? Number(decimalsBigInt)
          : null
      }];
    }));
  }

  async function fetchTokenMetadata(value) {
    const token = normalizeAddress(value);
    if (!token) return null;
    const batch = await fetchTokenMetadataBatch([token]);
    return batch.get(token) || null;
  }

  function scheduleTokenMetadataWorker(delay = 0) {
    if (tokenMetadataWorkerTimer
      || tokenMetadataWorkersActive >= TOKEN_METADATA_CONCURRENCY
      || !tokenMetadataQueue.length) return;
    tokenMetadataWorkerTimer = setTimeout(() => {
      tokenMetadataWorkerTimer = 0;
      while (tokenMetadataQueue.length
        && tokenMetadataWorkersActive < TOKEN_METADATA_CONCURRENCY) {
        runTokenMetadataWorker().catch(() => {});
      }
    }, Math.max(0, Number(delay) || 0));
  }

  function enqueueTokenMetadata(value, options = {}) {
    const token = normalizeAddress(value?.token || value);
    if (!token || SYSTEM_TOKENS.has(token) || tokenMetadataComplete(token)) return false;
    const now = Date.now();
    if (now - (Number(tokenMetadataAttempts.get(token)) || 0) < TOKEN_METADATA_RETRY_MS) return false;
    if (queuedTokenMetadata.has(token)) return false;
    if (tokenMetadataQueue.length >= TOKEN_METADATA_QUEUE_LIMIT) {
      const dropped = tokenMetadataQueue.pop();
      if (dropped) queuedTokenMetadata.delete(dropped);
    }
    if (options?.priority === true) tokenMetadataQueue.unshift(token);
    else tokenMetadataQueue.push(token);
    queuedTokenMetadata.add(token);
    scheduleTokenMetadataWorker();
    return true;
  }

  async function runTokenMetadataWorker() {
    if (tokenMetadataWorkersActive >= TOKEN_METADATA_CONCURRENCY) return;
    const tokenList = tokenMetadataQueue.splice(0, TOKEN_METADATA_BATCH_SIZE);
    if (!tokenList.length) return;
    for (const token of tokenList) queuedTokenMetadata.delete(token);
    tokenMetadataWorkersActive += 1;
    const attemptedAt = Date.now();
    for (const token of tokenList) tokenMetadataAttempts.set(token, attemptedAt);
    try {
      const metadataByToken = await fetchTokenMetadataBatch(tokenList);
      for (const token of tokenList) applyTokenMetadata(token, metadataByToken.get(token));
    } catch {
      // 单批代币或公共 RPC 失败只进入短退避，绝不能拖住主监听和页面快照。
    } finally {
      tokenMetadataWorkersActive = Math.max(0, tokenMetadataWorkersActive - 1);
      if (tokenMetadataQueue.length) scheduleTokenMetadataWorker(TOKEN_METADATA_WORKER_DELAY_MS);
    }
  }

  async function refreshTokenMetadata(state) {
    return enqueueTokenMetadata(state?.token, { priority: true });
  }

  async function refreshMissingTokenMetadata(limit = 4) {
    const missing = [...tokens.values()]
      .filter((state) => !tokenMetadataComplete(state?.token))
      .sort((left, right) => Number(right?.lastSeenAt) - Number(left?.lastSeenAt))
      .slice(0, Math.max(1, Number(limit) || 1));
    for (const state of missing) enqueueTokenMetadata(state?.token);
  }

  function walletsWithin(state, windowMs, now = Date.now()) {
    return [...state.wallets.values()].filter((wallet) => (
      wallet.confirmed === true
      && Number(wallet.entryAt) > 0
      && now - Number(wallet.entryAt) <= windowMs
      && now >= Number(wallet.entryAt) - 300000
      && parseHexOrDecimalBigInt(wallet.balance) > 0n
    ));
  }

  function aggregateWallets(wallets) {
    let share = 0;
    let shareKnown = true;
    for (const wallet of wallets) {
      if (wallet.percentage == null || wallet.percentage === "" || !Number.isFinite(Number(wallet.percentage))) {
        shareKnown = false;
      } else {
        share += Number(wallet.percentage);
      }
    }
    return { wallets, count: wallets.length, share: shareKnown ? share : null };
  }

  function parseHexOrDecimalBigInt(value) {
    try {
      return BigInt(value || 0);
    } catch {
      return 0n;
    }
  }

  function updateWalletBalanceSnapshot(wallet, value, totalSupplyValue, options = {}) {
    const hasObservedAt = Object.prototype.hasOwnProperty.call(options, "observedAt");
    const parsedObservedAt = Number(options.observedAt);
    const observedAt = hasObservedAt && Number.isFinite(parsedObservedAt) && parsedObservedAt >= 0
      ? parsedObservedAt
      : Date.now();
    const recordExitTime = options.recordExitTime !== false;
    const balance = parseHexOrDecimalBigInt(value);
    const previousBalanceObserved = Number(wallet?.lastBalanceUpdatedAt) > 0
      && wallet?.balance != null
      && wallet?.balance !== "";
    const previousBalance = previousBalanceObserved
      ? parseHexOrDecimalBigInt(wallet.balance)
      : balance;
    const totalSupply = parseHexOrDecimalBigInt(totalSupplyValue);
    const officialBalance = parseHexOrDecimalBigInt(wallet?.officialAmount || wallet?.amount);
    const entryBalance = parseHexOrDecimalBigInt(wallet?.entryBalance || wallet?.amount);
    const previousPeak = parseHexOrDecimalBigInt(wallet?.peakBalance || wallet?.entryBalance || wallet?.amount);
    const peakBalance = [balance, entryBalance, officialBalance, previousPeak]
      .reduce((highest, current) => current > highest ? current : highest, 0n);

    wallet.balance = balance.toString();
    wallet.percentage = bigintRatio(balance, totalSupply);
    if (recordExitTime && previousBalanceObserved && balance < previousBalance) {
      const decrease = previousBalance - balance;
      wallet.balanceDecreaseCount = Math.max(0, Number(wallet?.balanceDecreaseCount) || 0) + 1;
      wallet.totalBalanceDecrease = (
        parseHexOrDecimalBigInt(wallet?.totalBalanceDecrease) + decrease
      ).toString();
      wallet.lastDecreaseAt = observedAt;
    }
    if (recordExitTime && officialBalance > 0n && balance < officialBalance && !(Number(wallet?.firstExitAt) > 0)) {
      wallet.firstExitAt = observedAt;
    }
    if (recordExitTime && officialBalance > 0n && balance === 0n && !(Number(wallet?.fullyExitedAt) > 0)) {
      wallet.fullyExitedAt = observedAt;
    }
    wallet.lastBalanceUpdatedAt = observedAt;
    if (!wallet.entryBalance && entryBalance > 0n) wallet.entryBalance = entryBalance.toString();
    if ((wallet.entryPercentage == null || !Number.isFinite(Number(wallet.entryPercentage))) && entryBalance > 0n) {
      wallet.entryPercentage = bigintRatio(entryBalance, totalSupply);
    }
    if (peakBalance > 0n) {
      wallet.peakBalance = peakBalance.toString();
      wallet.peakPercentage = bigintRatio(peakBalance, totalSupply);
    }
  }

  function walletExitSnapshot(wallet, totalSupplyValue) {
    const currentBalance = parseHexOrDecimalBigInt(wallet?.balance);
    const officialBalance = parseHexOrDecimalBigInt(wallet?.officialAmount || wallet?.amount);
    const entryBalance = parseHexOrDecimalBigInt(wallet?.entryBalance || wallet?.amount);
    const storedPeak = parseHexOrDecimalBigInt(wallet?.peakBalance);
    const peakBalance = [currentBalance, entryBalance, storedPeak]
      .reduce((highest, current) => current > highest ? current : highest, 0n);
    const totalSupply = parseHexOrDecimalBigInt(totalSupplyValue);
    // “净撤出”严格以本插件捕获到的官方地址累计直转数量为基线，而不是
    // GMGN 标签或行情推断。余额减少可能来自卖出，也可能来自转往其他钱包，
    // 因此只称净撤出，不冒充精确卖出数量。
    const balanceObserved = Number(wallet?.lastBalanceUpdatedAt) > 0
      && wallet?.balance != null
      && wallet?.balance !== "";
    const known = officialBalance > 0n && totalSupply > 0n && balanceObserved;
    const exitedBalance = known && officialBalance > currentBalance ? officialBalance - currentBalance : 0n;
    return {
      officialBalance: officialBalance > 0n ? officialBalance.toString() : "",
      officialPercentage: known ? bigintRatio(officialBalance, totalSupply) : null,
      entryBalance: entryBalance > 0n ? entryBalance.toString() : "",
      entryPercentage: entryBalance > 0n && totalSupply > 0n
        ? bigintRatio(entryBalance, totalSupply)
        : (Number.isFinite(Number(wallet?.entryPercentage)) ? Math.max(0, Number(wallet.entryPercentage)) : null),
      peakBalance: peakBalance > 0n ? peakBalance.toString() : "",
      peakPercentage: known
        ? bigintRatio(peakBalance, totalSupply)
        : (Number.isFinite(Number(wallet?.peakPercentage)) ? Math.max(0, Number(wallet.peakPercentage)) : null),
      exitedBalance: known ? exitedBalance.toString() : "",
      exitedPercentage: known ? bigintRatio(exitedBalance, totalSupply) : null,
      exitRate: known ? Number(exitedBalance * 1000000n / officialBalance) / 1000000 : null,
      exitKnown: known,
      firstExitAt: Math.max(0, Number(wallet?.firstExitAt) || 0),
      fullyExitedAt: Math.max(0, Number(wallet?.fullyExitedAt) || 0),
      lastBalanceUpdatedAt: Math.max(0, Number(wallet?.lastBalanceUpdatedAt) || 0)
    };
  }

  function balanceSnapshotStatus(state, now = Date.now()) {
    const wallets = [...state?.wallets?.values?.() || []].filter((wallet) => (
      wallet?.confirmed === true && wallet?.rejected !== true
    ));
    const expectedCount = wallets.length;
    const freshWallets = wallets.filter((wallet) => (
      Number(wallet?.lastBalanceUpdatedAt) > 0
      && now - Number(wallet.lastBalanceUpdatedAt) <= BALANCE_REFRESH_MS * 3
      && wallet?.balance != null
      && wallet?.balance !== ""
    ));
    const observedWallets = wallets.filter((wallet) => (
      Number(wallet?.lastBalanceUpdatedAt) > 0
      && wallet?.balance != null
      && wallet.balance !== ""
    ));
    const inferredComplete = expectedCount > 0
      && observedWallets.length === expectedCount;
    const explicitComplete = state?.balanceSnapshotComplete === true
      && Number(state?.balanceSnapshotWalletCount) === expectedCount
      && Number(state?.balanceSnapshotAt) > 0;
    const complete = explicitComplete || inferredComplete;
    const snapshotAt = explicitComplete
      ? Number(state.balanceSnapshotAt)
      : (inferredComplete ? Math.min(...observedWallets.map((wallet) => Number(wallet.lastBalanceUpdatedAt))) : 0);
    return {
      complete,
      stale: complete && (freshWallets.length !== expectedCount
        || now - snapshotAt > BALANCE_REFRESH_MS * 3),
      expectedCount,
      observedCount: observedWallets.length,
      freshCount: freshWallets.length,
      snapshotAt
    };
  }

  function stateMetrics(state, now = Date.now()) {
    const rapid = aggregateWallets(walletsWithin(state, RAPID_WINDOW_MS, now));
    const early = aggregateWallets(walletsWithin(state, EARLY_WINDOW_MS, now));
    const primary = aggregateWallets(walletsWithin(state, PRIMARY_WINDOW_MS, now));
    const confirmation = aggregateWallets(walletsWithin(state, CONFIRMATION_WINDOW_MS, now));
    const { wallets, count, share } = primary;
    let level = rapid.count >= 2 ? "rapid" : "watch";
    // 2 分钟只要出现两个钱包即在面板显示“快速异动”，但不触发系统通知。
    // 所有正式提醒都必须有已知且至少 0.2% 的当前合计持仓，避免仅凭
    // 钱包数量把大量极小额官方转入误报成组局。5/10 分钟负责主判断和确认。
    if (share != null && share >= MIN_FORMAL_ALERT_SHARE
      && ((rapid.share != null && rapid.count >= 3 && rapid.share >= MIN_FORMAL_ALERT_SHARE)
        || (early.share != null && early.count >= 3 && early.share >= MIN_FORMAL_ALERT_SHARE)
        || (early.share != null && early.count >= 2 && early.share >= 0.005)
        || count >= 3)) level = "accumulating";
    if (share != null && share >= MIN_FORMAL_ALERT_SHARE
      && (count >= 5 || (count >= 3 && share >= 0.008))) level = "warning";
    if (share != null && share >= MIN_FORMAL_ALERT_SHARE
      && (count >= 8 || (count >= 5 && share >= 0.008))) level = "strong";
    // 短时间向几十、上百个地址喷洒更像平台批量分发，不能仅凭地址数
    // 冒充组局钱包异动。仍保留在观察区，后续可与严格 Top100 结果对照。
    const massDistribution = count >= MASS_DISTRIBUTION_MIN_WALLETS
      || confirmation.count >= MASS_DISTRIBUTION_MIN_WALLETS;
    const concentratedDistribution = (
      count >= MASS_DISTRIBUTION_MIN_WALLETS
      && share != null
      && share >= MASS_ACCUMULATION_MIN_PRIMARY_SHARE
    ) || (
      confirmation.count >= MASS_DISTRIBUTION_MIN_WALLETS
      && confirmation.share != null
      && confirmation.share >= MASS_ACCUMULATION_MIN_CONFIRMATION_SHARE
    );
    if (massDistribution) level = concentratedDistribution ? "strong" : "distribution";
    return {
      wallets,
      count,
      share,
      level,
      rapidCount: rapid.count,
      rapidShare: rapid.share,
      earlyCount: early.count,
      earlyShare: early.share,
      confirmationWallets: confirmation.wallets,
      confirmationCount: confirmation.count,
      confirmationShare: confirmation.share,
      massDistribution,
      concentratedDistribution
    };
  }

  // 历史复现必须以“当前仍持仓的全部 FOMO 钱包”为样本，不能只取最近
  // 10 分钟进入的钱包。近期窗口只回答“现在有多少人在进”，历史复现回答
  // “当前这批持仓钱包过去还共同出现在哪些代币”，两种口径必须分开。
  function buildStateCoordinationIndex(states = tokens) {
    const tokensByWallet = new Map();
    const walletsByToken = new Map();
    for (const candidate of states?.values?.() || []) {
      const token = normalizeAddress(candidate?.token);
      if (!token) continue;
      const cohortWallets = walletsByToken.get(token) || new Set();
      for (const wallet of candidate?.wallets?.values?.() || []) {
        if (wallet?.confirmed !== true || wallet?.rejected === true) continue;
        const address = normalizeAddress(wallet?.address);
        if (!address) continue;
        cohortWallets.add(address);
        const walletTokens = tokensByWallet.get(address) || new Set();
        walletTokens.add(token);
        tokensByWallet.set(address, walletTokens);
      }
      if (cohortWallets.size) walletsByToken.set(token, cohortWallets);
    }
    return { tokensByWallet, walletsByToken };
  }

  function coordinationMetrics(
    state,
    metrics = stateMetrics(state),
    now = Date.now(),
    states = tokens,
    preparedStateIndex = null
  ) {
    const currentWallets = [...(state?.wallets?.values?.() || [])]
      .filter((wallet) => (
        wallet?.confirmed === true
        && wallet?.rejected !== true
        && parseHexOrDecimalBigInt(wallet?.balance) > 0n
      ));
    const currentAddresses = new Set(currentWallets.map((wallet) => normalizeAddress(wallet?.address)).filter(Boolean));
    const overlapByToken = new Map();

    const addOverlap = (tokenValue, addresses) => {
      const token = normalizeAddress(tokenValue);
      if (!token || token === normalizeAddress(state?.token)) return;
      const overlap = overlapByToken.get(token) || new Set();
      for (const addressValue of addresses || []) {
        const address = normalizeAddress(addressValue);
        if (currentAddresses.has(address)) overlap.add(address);
      }
      if (overlap.size) overlapByToken.set(token, overlap);
    };

    // 历史复现曾在每张卡片里重新遍历完整历史表；500 个活动代币会把同一批
    // 记录重复扫描数百次，直接拖死 3 秒刷新。现在历史只建一次双向索引，
    // 每张卡只沿当前持仓钱包查询它们曾出现的代币。
    const historyIndex = indexedCoordinationHistory(now);
    // 活跃状态可能还没来得及写进30天持久历史（测试传入的 states 也可能
    // 是独立 Map）。快照调用方会预建一次索引并复用；直接调用时才就地建，
    // 既保留实时跨币复现，又避免每张卡重复扫描最多500个代币。
    const stateIndex = preparedStateIndex || buildStateCoordinationIndex(states);
    for (const address of currentAddresses) {
      for (const index of [historyIndex, stateIndex]) {
        for (const token of index.tokensByWallet.get(address) || []) {
          if (token === normalizeAddress(state?.token)) continue;
          const cohortWallets = index.walletsByToken.get(token);
          if (!cohortWallets || cohortWallets.size >= MASS_DISTRIBUTION_MIN_WALLETS) continue;
          addOverlap(token, [address]);
        }
      }
    }

    const repeatedWallets = new Set();
    let cohortTokenCount = 0;
    let maxCohortOverlap = 0;
    for (const overlap of overlapByToken.values()) {
      maxCohortOverlap = Math.max(maxCohortOverlap, overlap.size);
      if (overlap.size >= 2) cohortTokenCount += 1;
      for (const address of overlap) repeatedWallets.add(address);
    }
    const repeatedTokenCount = overlapByToken.size;
    const repeatedTokens = [...overlapByToken.entries()].map(([token, overlap]) => {
      const supplied = states?.get?.(token);
      const active = tokens.get(token);
      const archived = tokenArchive.get(token);
      const sources = [supplied, active, archived].filter(Boolean);
      const symbol = sources.map((source) => safeLabel(source?.symbol, 32)).find(Boolean) || "";
      const name = sources.map((source) => safeLabel(source?.name, 80)).find(Boolean) || "";
      const currentMarketCapUsd = sources.map((source) => normalizedMarketCap(source?.tokenMarketCapUsd))
        .find((value) => value != null) ?? null;
      const peakMarketCapUsd = highestMarketCap(
        ...sources.flatMap((source) => [source?.peakTokenMarketCapUsd, source?.tokenMarketCapUsd])
      );
      return {
        token,
        symbol,
        name,
        overlapCount: overlap.size,
        currentMarketCapUsd,
        peakMarketCapUsd
      };
    }).sort((left, right) => (
      right.overlapCount - left.overlapCount
      || (right.peakMarketCapUsd ?? -1) - (left.peakMarketCapUsd ?? -1)
      || left.token.localeCompare(right.token)
    ));

    const recentCount = Math.max(0, Number(metrics?.count) || 0);
    const recentShare = Number.isFinite(Number(metrics?.share)) ? Number(metrics.share) : null;
    let score = 0;
    const reasons = [];
    if (Number(metrics?.rapidCount) >= 2) {
      score += 10;
      reasons.push("2分钟同步进场");
    }
    if (Number(metrics?.earlyCount) >= 3) {
      score += 10;
      reasons.push("3分钟集中进场");
    }
    if (recentCount >= 2) score += 5;
    if (recentCount >= 3) score += 10;
    if (recentCount >= 5) score += 10;
    if (recentShare != null && recentShare >= 0.002) score += 10;
    if (recentShare != null && recentShare >= 0.005) {
      score += 10;
      reasons.push("有效持仓达到0.5%");
    }
    if (recentShare != null && recentShare >= 0.015) score += 10;
    if (repeatedWallets.size >= 2) {
      score += 15;
      reasons.push(`${repeatedWallets.size}个钱包跨币复现`);
    }
    if (repeatedWallets.size >= 3) score += 10;
    if (maxCohortOverlap >= 2) {
      score += 15;
      reasons.push(`同批复现${maxCohortOverlap}个`);
    }
    if (maxCohortOverlap >= 3) score += 10;

    let level = "direct";
    if (metrics?.concentratedDistribution === true) {
      score = Math.max(90, score);
      level = "mass-accumulation";
      reasons.unshift("高持仓批量进场");
    } else if (metrics?.massDistribution === true) {
      score = 0;
      level = "distribution";
      reasons.length = 0;
      reasons.push("接收钱包过多，按批量分发降级");
    } else if (score >= 75
      && maxCohortOverlap >= 2
      && recentCount >= 3
      && recentShare != null
      && recentShare >= 0.005) {
      level = "high";
    } else if (score >= 55
      && repeatedWallets.size >= 2
      && recentCount >= 3
      && recentShare != null
      && recentShare >= 0.003) {
      level = "candidate";
    } else if (score >= 35
      && recentCount >= 2
      && recentShare != null
      && recentShare >= 0.002) {
      level = "accumulating";
    }

    return {
      level,
      score: Math.min(100, score),
      reasons,
      repeatedWalletCount: repeatedWallets.size,
      repeatedTokenCount,
      cohortTokenCount,
      maxCohortOverlap,
      repeatedWallets: [...repeatedWallets],
      repeatedTokens
    };
  }

  function levelRank(level) {
    return level === "strong" ? 3 : level === "warning" ? 2 : level === "accumulating" ? 1 : 0;
  }

  async function mapWithConcurrency(items, limit, task) {
    const list = Array.isArray(items) ? items : [];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(Math.max(1, limit), list.length) }, async () => {
      while (cursor < list.length) {
        const index = cursor;
        cursor += 1;
        await task(list[index], index);
      }
    });
    await Promise.all(workers);
  }

  async function refreshBalances(options = {}) {
    if (refreshTask) return refreshTask;
    const force = options?.force === true;
    refreshTask = (async () => {
      const now = Date.now();
      const activeStates = [];
      for (const state of tokens.values()) {
        if (now - state.lastSeenAt > TOKEN_TTL_MS) continue;
        // 所有已确认钱包都继续观察 30 分钟；大列表通过自适应刷新频率控制
        // 请求量，不能在 10 分钟后直接停止，否则总持仓会永久冻结。
        const confirmedWalletCount = [...state.wallets.values()].filter((wallet) => (
          wallet.confirmed === true && wallet.rejected !== true
        )).length;
        const followupWindow = BALANCE_TRACKING_WINDOW_MS;
        const hasActiveTransfer = [...state.wallets.values()].some((wallet) => (
          wallet.confirmed === true
          && wallet.rejected !== true
          && Number(wallet.entryAt) > 0
          && now - Number(wallet.entryAt) <= followupWindow
          && now >= Number(wallet.entryAt) - 300000
        ));
        if (!hasActiveTransfer) continue;
        const refreshInterval = confirmedWalletCount > 500
          ? 15000
          : confirmedWalletCount > 200
            ? 10000
            : confirmedWalletCount > 80
              ? 6000
              : BALANCE_REFRESH_MS;
        if (!force && now - Math.max(0, Number(state.lastBalanceAttemptAt) || 0) < refreshInterval) continue;
        activeStates.push(state);
      }
      // 优先刷新最久未尝试的代币并限制单轮数量，防止 705 个钱包的旧代币
      // 独占 RPC，拖慢刚出现的新异动。
      activeStates.sort((left, right) => (
        Number(left.lastBalanceAttemptAt || 0) - Number(right.lastBalanceAttemptAt || 0)
        || Number(right.lastSeenAt || 0) - Number(left.lastSeenAt || 0)
      ));
      const cycleStates = activeStates.slice(0, MAX_BALANCE_TOKENS_PER_CYCLE);
      await mapWithConcurrency(cycleStates, 2, async (state) => {
        await refreshTokenBalances(state).catch(() => false);
      });
      lastBalanceRefreshAt = Date.now();
    })().finally(() => {
      refreshTask = null;
    });
    return refreshTask;
  }

  async function refreshTokenBalances(state) {
    if (!state?.token) return;
    if (tokenRefreshTasks.has(state.token)) return tokenRefreshTasks.get(state.token);
    const task = refreshTokenBalancesNow(state).finally(() => {
      tokenRefreshTasks.delete(state.token);
    });
    tokenRefreshTasks.set(state.token, task);
    return task;
  }

  async function refreshTokenBalancesNow(state) {
    const wallets = [...state.wallets.values()].filter((wallet) => (
      wallet.confirmed === true
      && wallet.rejected !== true
    ));
    if (!wallets.length) return false;
    state.lastBalanceAttemptAt = Date.now();
    const chunks = [];
    for (let offset = 0; offset < wallets.length; offset += BALANCE_BATCH_SIZE) {
      chunks.push(wallets.slice(offset, offset + BALANCE_BATCH_SIZE));
    }
    const updatesByAddress = new Map();
    const failedAddresses = new Set();
    const fetchChunk = async (chunk, depth = 0) => {
      try {
        const values = await rpcBatch(
          CALL_ENDPOINTS,
          chunk.map((wallet) => balanceCall(state.token, wallet.address)),
          {
            timeoutMs: 7000,
            allowErrors: true,
            requiredIndices: chunk.map((_, index) => index),
            sequential: true,
            endpointOffset: balanceEndpointCursor += 1
          }
        );
        for (let index = 0; index < chunk.length; index += 1) {
          const balance = parseHexBigInt(values[index]);
          if (balance == null) {
            throw new Error("invalid balance result");
          }
          updatesByAddress.set(chunk[index].address, balance.toString());
        }
        return;
      } catch {
        // 某个公共节点拒绝批次时逐步缩小范围。这样 57 个新钱包中即使
        // 只有一个调用失败，其余 56 个仍能立即形成可核对的部分快照。
        if (chunk.length > 1 && depth < 5) {
          const middle = Math.ceil(chunk.length / 2);
          await fetchChunk(chunk.slice(0, middle), depth + 1);
          await fetchChunk(chunk.slice(middle), depth + 1);
          return;
        }
        for (const wallet of chunk) failedAddresses.add(wallet.address);
      }
    };
    await mapWithConcurrency(chunks, 2, async (chunk) => {
      await fetchChunk(chunk);
    });
    if (!updatesByAddress.size) {
      state.lastBalanceErrorAt = Date.now();
      lastBalanceErrorAt = state.lastBalanceErrorAt;
      return false;
    }
    const observedAt = Date.now();
    for (const update of wallets) {
      if (!updatesByAddress.has(update.address)) continue;
      updateWalletBalanceSnapshot(
        update,
        updatesByAddress.get(update.address),
        state.totalSupply,
        { observedAt }
      );
    }
    const complete = failedAddresses.size === 0 && updatesByAddress.size === wallets.length;
    if (complete) {
      state.balanceSnapshotComplete = true;
      state.balanceSnapshotAt = observedAt;
      state.balanceSnapshotWalletCount = wallets.length;
    }
    state.lastBalanceSuccessAt = observedAt;
    state.lastBalanceErrorAt = complete ? 0 : observedAt;
    if (!complete) lastBalanceErrorAt = observedAt;
    state.lastSeenAt = Math.max(Number(state.lastSeenAt) || 0, Date.now());
    schedulePersist();
    return complete;
  }

  async function catchUp() {
    if (catchupTask) return catchupTask;
    lastCatchupStartedAt = Date.now();
    catchupTask = (async () => {
      const [latestRaw] = await rpcBatch(BLOCK_ENDPOINTS, [{ method: "eth_blockNumber", params: [] }], { timeoutMs: 6000 });
      const latest = parseHexNumber(latestRaw);
      if (latest == null) throw new Error("latest block unavailable");
      // 新账本第一次启动只建立当前区块基线，不导入插件运行前的历史。
      if (lastBlock <= 0) {
        establishInitialBaseline(latest);
        await flushPersist();
        return;
      }
      // 重启或休眠后从上次“完整处理完”的下一个区块继续。这里不限制只补
      // 最近若干区块，否则浏览器关闭时间稍长就会永久漏账。
      let from = lastBlock + 1;
      while (from <= latest) {
        const to = Math.min(latest, from + LOG_CHUNK_BLOCKS - 1);
        const [logs] = await rpcBatch(LOG_ENDPOINTS, [{
          method: "eth_getLogs",
          params: [{
            fromBlock: blockTag(from),
            toBlock: blockTag(to),
            topics: [TRANSFER_TOPIC, OFFICIAL_TOPIC]
          }]
        }], { timeoutMs: 10000 });
        await consumeHistoricalLogs(logs);
        // 只有整块范围的日志和区块时间都成功处理后才推进游标。
        lastBlock = to;
        schedulePersist(0);
        await flushPersist();
        from = to + 1;
      }
      lastCatchupAt = Date.now();
      lastCatchupErrorAt = 0;
      lastCatchupError = "";
      if (status !== "live") status = "polling";
      schedulePersist();
    })().catch((error) => {
      lastCatchupErrorAt = Date.now();
      lastCatchupError = String(error?.message || error || "RPC catch-up failed").slice(0, 160);
      if (!socketIsHealthy()) status = "recovering";
    }).finally(() => {
      catchupTask = null;
    });
    return catchupTask;
  }

  function socketIsHealthy(now = Date.now()) {
    if (typeof WebSocket !== "function" || socket?.readyState !== WebSocket.OPEN) return false;
    const referenceAt = Math.max(Number(lastSocketMessageAt) || 0, Number(socketOpenedAt) || 0);
    return referenceAt > 0 && now - referenceAt <= SOCKET_STALE_MS;
  }

  function effectiveStatus(now = Date.now()) {
    if (socketIsHealthy(now)) return "live";
    if (typeof WebSocket === "function" && socket?.readyState === WebSocket.CONNECTING) return "connecting";
    if (catchupTask || (lastCatchupAt > 0 && now - lastCatchupAt <= 60000)) return "polling";
    return lastBlock > 0 ? "recovering" : "starting";
  }

  function requestSocketHead() {
    if (typeof WebSocket !== "function" || socket?.readyState !== WebSocket.OPEN) return false;
    const id = socketRequestId += 1;
    socketHeadRequestIds.add(id);
    try {
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, method: "eth_blockNumber", params: [] }));
      return true;
    } catch {
      socketHeadRequestIds.delete(id);
      return false;
    }
  }

  function openSocket() {
    if (typeof WebSocket !== "function") return;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(socketReconnectTimer);
    status = "connecting";
    try {
      socket = new WebSocket(WS_ENDPOINT);
    } catch {
      scheduleReconnect();
      return;
    }
    socket.addEventListener("open", safeEventHandler("websocket.open", () => {
      socketReconnectAttempt = 0;
      socketOpenedAt = Date.now();
      lastSocketMessageAt = socketOpenedAt;
      socketHeadRequestIds.clear();
      // WebSocket 必须能独立建立首个区块基线。旧实现先等待 HTTP 成功才连接
      // WebSocket，导致部分电脑在 HTTP RPC 被代理或限流时永久卡在“建立中”。
      requestSocketHead();
      const id = socketRequestId += 1;
      try {
        socket.send(JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "eth_subscribe",
          params: ["logs", { topics: [TRANSFER_TOPIC, OFFICIAL_TOPIC] }]
        }));
      } catch (error) {
        reportEventError("websocket.subscribe", error);
        try {
          socket?.close();
        } catch {
          scheduleReconnect();
        }
        return;
      }
      clearInterval(socketHeartbeatTimer);
      socketHeartbeatTimer = setInterval(safeEventHandler("websocket.heartbeat", () => {
        if (socket?.readyState !== WebSocket.OPEN) return;
        if (Date.now() - Math.max(lastSocketMessageAt, socketOpenedAt) > SOCKET_STALE_MS) {
          try {
            socket.close(4000, "stale websocket");
          } catch {
            scheduleReconnect();
          }
          return;
        }
        requestSocketHead();
      }), SOCKET_HEARTBEAT_MS);
    }));
    socket.addEventListener("message", safeEventHandler("websocket.message", (event) => {
      lastSocketMessageAt = Date.now();
      let payload;
      try {
        payload = JSON.parse(String(event.data || ""));
      } catch {
        return;
      }
      const responseId = Number(payload?.id);
      if (Number.isFinite(responseId) && socketHeadRequestIds.delete(responseId)) {
        const latest = parseHexNumber(payload?.result);
        if (latest != null) establishInitialBaseline(latest);
        if (latest != null || lastBlock > 0) status = "live";
        return;
      }
      if (payload?.method === "eth_subscription" && payload?.params?.result) {
        status = "live";
        const log = payload.params.result;
        // 极端情况下新区块日志比 eth_blockNumber 响应先到。以该事件前一块
        // 建立游标，当前事件立即消费，随后 HTTP 补账会从当前块开始并由
        // seenLogs 去重，既不漏安装瞬间的事件，也不会重复计数。
        if (lastBlock <= 0) {
          const eventBlock = parseHexNumber(log?.blockNumber);
          if (eventBlock != null && eventBlock > 0) establishInitialBaseline(eventBlock - 1);
        }
        // WebSocket 推送是新区块实时事件，可直接使用到达时刻；历史补拉则
        // 必须走 consumeHistoricalLogs 读取精确区块时间。
        consumeLog({ ...log, blockTimestamp: log?.blockTimestamp ?? timestampTag(Date.now()) });
      } else if (payload?.result && typeof payload.result === "string" && /^0x[0-9a-f]+$/i.test(payload.result)) {
        status = "live";
      }
    }));
    socket.addEventListener("close", safeEventHandler("websocket.close", () => {
      socket = null;
      socketHeadRequestIds.clear();
      clearInterval(socketHeartbeatTimer);
      socketHeartbeatTimer = 0;
      status = lastCatchupAt > 0 && Date.now() - lastCatchupAt <= 60000 ? "polling" : "recovering";
      scheduleReconnect();
    }));
    socket.addEventListener("error", safeEventHandler("websocket.error", () => {
      lastSocketErrorAt = Date.now();
      status = "recovering";
      try {
        socket?.close();
      } catch {
        scheduleReconnect();
      }
    }));
  }

  function scheduleReconnect() {
    if (socketReconnectTimer) return;
    const delay = Math.min(30000, 1500 * (2 ** Math.min(socketReconnectAttempt, 4)));
    socketReconnectAttempt += 1;
    socketReconnectTimer = setTimeout(safeEventHandler("websocket.reconnect", () => {
      socketReconnectTimer = 0;
      openSocket();
    }), delay);
  }

  function serializableState() {
    return {
      schemaVersion: STATE_SCHEMA_VERSION,
      revision: stateRevision,
      savedAt: Date.now(),
      ledgerStartedAt,
      lastBlock,
      lastEventAt,
      lastCatchupAt,
      // WebSocket 事件可能先于连续补扫游标落盘。把近期事件键与账本状态
      // 一起保存，浏览器/Service Worker 重启后补扫同一区块时不会重复计数。
      seenLogs: [...seenLogs.entries()],
      tokens: [...tokens.values()].map((state) => ({
        ...state,
        wallets: [...state.wallets.values()]
      }))
    };
  }

  function serializableCursor() {
    return {
      schemaVersion: CURSOR_SCHEMA_VERSION,
      revision: stateRevision,
      savedAt: Date.now(),
      ledgerStartedAt,
      lastBlock,
      lastEventAt,
      lastCatchupAt
    };
  }

  function restoreCursor(value) {
    if (Number(value?.schemaVersion) !== CURSOR_SCHEMA_VERSION) return false;
    const restoredBlock = Math.max(0, Number(value?.lastBlock) || 0);
    if (!(restoredBlock > 0)) return false;
    lastBlock = Math.max(lastBlock, restoredBlock);
    stateRevision = Math.max(stateRevision, Number(value?.revision) || 0);
    const restoredStartedAt = Math.max(0, Number(value?.ledgerStartedAt) || 0);
    if (restoredStartedAt > 0) {
      ledgerStartedAt = ledgerStartedAt > 0
        ? Math.min(ledgerStartedAt, restoredStartedAt)
        : restoredStartedAt;
    }
    lastEventAt = Math.max(lastEventAt, Number(value?.lastEventAt) || 0);
    lastCatchupAt = Math.max(lastCatchupAt, Number(value?.lastCatchupAt) || 0);
    return true;
  }

  function serializableCoordinationHistory() {
    trimCoordinationHistory(Date.now(), false);
    return [...coordinationHistory.values()];
  }

  function serializableTokenArchive() {
    trimTokenArchive();
    return [...tokenArchive.values()];
  }

  function queuePersistFlush(delay = 250) {
    if (persistTimer || persistTask) return;
    persistTimer = setTimeout(() => {
      persistTimer = 0;
      flushPersist().catch(() => {});
    }, Math.max(0, Number(delay) || 0));
  }

  function schedulePersist(delay = 250) {
    if (!globalThis.chrome?.storage?.session && !globalThis.chrome?.storage?.local) return;
    stateRevision += 1;
    persistDirty = true;
    queuePersistFlush(delay);
  }

  async function flushPersist() {
    if (!globalThis.chrome?.storage?.session && !globalThis.chrome?.storage?.local) return;
    if (persistTask) {
      await persistTask;
      if (persistDirty) return flushPersist();
      return;
    }
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
    }
    if (!persistDirty) return;
    persistDirty = false;
    const stateSnapshot = serializableState();
    const cursorSnapshot = serializableCursor();
    const includeArchive = archiveDirty;
    const includeCoordinationHistory = coordinationHistoryDirty;
    const includeLegacyMigration = legacyMigrationDirty;
    const localPayload = { [CURSOR_STORAGE_KEY]: cursorSnapshot };
    if (durableStateLoaded) {
      localPayload[STATE_STORAGE_KEY] = stateSnapshot;
      if (includeCoordinationHistory) {
        localPayload[COORDINATION_HISTORY_STORAGE_KEY] = serializableCoordinationHistory();
      }
      if (includeArchive) localPayload[TOKEN_ARCHIVE_STORAGE_KEY] = serializableTokenArchive();
      if (includeLegacyMigration) {
        localPayload[LEGACY_MIGRATION_STORAGE_KEY] = {
          schemaVersion: LEGACY_MIGRATION_SCHEMA_VERSION,
          completed: true,
          migratedAt: Date.now()
        };
      }
    }
    // 先消费本轮 dirty 标记。写入进行中若又收到新区块，事件处理会重新置
    // dirty；成功回调不能再把这个新标记清掉，否则会静默漏存实时事件。
    if (durableStateLoaded && includeArchive) archiveDirty = false;
    if (durableStateLoaded && includeCoordinationHistory) coordinationHistoryDirty = false;
    if (durableStateLoaded && includeLegacyMigration) legacyMigrationDirty = false;
    persistTask = (async () => {
      const sessionWrite = chrome.storage?.session?.set({
        [STATE_STORAGE_KEY]: stateSnapshot,
        [CURSOR_STORAGE_KEY]: cursorSnapshot
      });
      if (sessionWrite?.catch) sessionWrite.catch(() => {});
      try {
        // 只有成功读取过当前 V4 键后才允许覆盖 durable 主账本。若本次启动
        // storage.local 超时，实时事件仍写 session，但不能以空基线覆盖旧 V4。
        // 轻量游标始终允许写入；只有成功读过当前 V4 主账本时，才一并覆盖
        // 完整 durable 状态，避免 storage.local 超时后以空 tokens 覆盖历史。
        const localWrite = chrome.storage?.local?.set(localPayload);
        if (localWrite?.then) await localWrite;
      } catch {
        persistDirty = true;
        if (durableStateLoaded && includeArchive) archiveDirty = true;
        if (durableStateLoaded && includeCoordinationHistory) coordinationHistoryDirty = true;
        if (durableStateLoaded && includeLegacyMigration) legacyMigrationDirty = true;
      }
    })();
    await persistTask;
    persistTask = null;
    if (persistDirty) queuePersistFlush(1000);
  }

  function earliestPositiveNumber(...values) {
    const positive = values.map(Number).filter((value) => Number.isFinite(value) && value > 0);
    return positive.length ? Math.min(...positive) : 0;
  }

  function highestBigIntText(...values) {
    return values.reduce((highest, value) => {
      const parsed = parseHexOrDecimalBigInt(value);
      return parsed > highest ? parsed : highest;
    }, 0n).toString();
  }

  function mergeArchivedWallet(leftValue, rightValue) {
    const left = compactArchivedWallet({ ...leftValue, confirmed: true, rejected: false });
    const right = compactArchivedWallet({ ...rightValue, confirmed: true, rejected: false });
    if (!left) return right;
    if (!right) return left;
    const leftFreshness = Math.max(
      Number(left.lastBalanceUpdatedAt) || 0,
      Number(left.lastOfficialTransferAt) || 0,
      Number(left.entryAt) || 0
    );
    const rightFreshness = Math.max(
      Number(right.lastBalanceUpdatedAt) || 0,
      Number(right.lastOfficialTransferAt) || 0,
      Number(right.entryAt) || 0
    );
    const latest = rightFreshness >= leftFreshness ? right : left;
    const older = latest === right ? left : right;
    const entrySource = Number(left.entryAt) > 0
      && (!(Number(right.entryAt) > 0) || Number(left.entryAt) <= Number(right.entryAt))
      ? left
      : right;
    return {
      ...older,
      ...latest,
      address: latest.address,
      entryAt: earliestPositiveNumber(left.entryAt, right.entryAt),
      blockNumber: Number(entrySource.blockNumber) || Number(latest.blockNumber) || 0,
      txHash: entrySource.txHash || latest.txHash || "",
      logIndex: Number(entrySource.logIndex) || 0,
      amount: entrySource.amount || latest.amount || "0",
      officialAmount: highestBigIntText(left.officialAmount, right.officialAmount, left.amount, right.amount),
      officialTransferCount: Math.max(
        1,
        Number(left.officialTransferCount) || 1,
        Number(right.officialTransferCount) || 1
      ),
      lastOfficialTransferAt: Math.max(
        Number(left.lastOfficialTransferAt) || Number(left.entryAt) || 0,
        Number(right.lastOfficialTransferAt) || Number(right.entryAt) || 0
      ),
      entryBalance: entrySource.entryBalance || entrySource.amount || latest.entryBalance || "",
      entryPercentage: entrySource.entryPercentage ?? latest.entryPercentage ?? null,
      peakBalance: highestBigIntText(left.peakBalance, right.peakBalance, left.entryBalance, right.entryBalance),
      peakPercentage: Math.max(
        Number(left.peakPercentage) || 0,
        Number(right.peakPercentage) || 0,
        Number(left.entryPercentage) || 0,
        Number(right.entryPercentage) || 0
      ),
      firstExitAt: earliestPositiveNumber(left.firstExitAt, right.firstExitAt),
      fullyExitedAt: earliestPositiveNumber(left.fullyExitedAt, right.fullyExitedAt),
      lastBalanceUpdatedAt: Math.max(
        Number(left.lastBalanceUpdatedAt) || 0,
        Number(right.lastBalanceUpdatedAt) || 0
      ),
      lastDecreaseAt: Math.max(Number(left.lastDecreaseAt) || 0, Number(right.lastDecreaseAt) || 0),
      balanceDecreaseCount: Math.max(
        Number(left.balanceDecreaseCount) || 0,
        Number(right.balanceDecreaseCount) || 0
      ),
      totalBalanceDecrease: highestBigIntText(left.totalBalanceDecrease, right.totalBalanceDecrease),
      verificationSource: "bsc-official-transfer"
    };
  }

  function mergeArchivedState(records, options = {}) {
    let changed = false;
    for (const raw of Array.isArray(records) ? records : []) {
      const token = normalizeAddress(raw?.token);
      if (!token || Number(raw?.lastSeenAt) < Date.now() - TOKEN_TTL_MS) continue;
      const incoming = {
        ...raw,
        token,
        tokenMarketCapUsd: normalizedMarketCap(raw?.tokenMarketCapUsd),
        tokenCreatedAt: normalizedTokenCreatedAt(raw?.tokenCreatedAt),
        baselineTokenMarketCapUsd: normalizedMarketCap(raw?.baselineTokenMarketCapUsd),
        baselineMarketCapAt: Math.max(0, Number(raw?.baselineMarketCapAt) || 0),
        lastMarketCapAt: Math.max(0, Number(raw?.lastMarketCapAt) || 0),
        peakTokenMarketCapUsd: highestMarketCap(raw?.peakTokenMarketCapUsd, raw?.tokenMarketCapUsd),
        decimals: normalizedTokenDecimals(raw?.decimals),
        wallets: Array.isArray(raw?.wallets) ? raw.wallets : []
      };
      const existing = tokenArchive.get(token);
      const walletMap = new Map();
      for (const wallet of Array.isArray(existing?.wallets) ? existing.wallets : []) {
        const compact = compactArchivedWallet({ ...wallet, confirmed: true, rejected: false });
        if (compact) walletMap.set(compact.address, compact);
      }
      for (const wallet of incoming.wallets) {
        const compact = compactArchivedWallet({
          ...wallet,
          confirmed: options.requireConfirmed === true
            ? wallet?.confirmed === true
            : wallet?.confirmed !== false,
          rejected: wallet?.rejected === true
        });
        if (!compact) continue;
        walletMap.set(compact.address, mergeArchivedWallet(walletMap.get(compact.address), compact));
      }
      const incomingIsNewer = !existing
        || Number(incoming.lastSeenAt) >= Number(existing.lastSeenAt);
      const latest = incomingIsNewer ? incoming : existing;
      const older = incomingIsNewer ? existing : incoming;
      tokenArchive.set(token, {
        ...(older || {}),
        ...latest,
        token,
        symbol: safeLabel(latest?.symbol || older?.symbol, 32),
        name: safeLabel(latest?.name || older?.name, 80),
        tokenMarketCapUsd: normalizedMarketCap(
          latest?.tokenMarketCapUsd ?? older?.tokenMarketCapUsd
        ),
        tokenCreatedAt: earliestTokenCreatedAt(latest?.tokenCreatedAt, older?.tokenCreatedAt),
        baselineTokenMarketCapUsd: normalizedMarketCap(
          latest?.baselineTokenMarketCapUsd ?? older?.baselineTokenMarketCapUsd
        ),
        baselineMarketCapAt: Math.max(
          Number(latest?.baselineMarketCapAt) || 0,
          Number(older?.baselineMarketCapAt) || 0
        ),
        lastMarketCapAt: Math.max(
          Number(latest?.lastMarketCapAt) || 0,
          Number(older?.lastMarketCapAt) || 0
        ),
        peakTokenMarketCapUsd: highestMarketCap(
          latest?.peakTokenMarketCapUsd,
          latest?.tokenMarketCapUsd,
          older?.peakTokenMarketCapUsd,
          older?.tokenMarketCapUsd
        ),
        totalSupply: highestBigIntText(latest?.totalSupply, older?.totalSupply),
        decimals: normalizedTokenDecimals(latest?.decimals ?? older?.decimals),
        firstSeenAt: earliestPositiveNumber(latest?.firstSeenAt, older?.firstSeenAt),
        lastSeenAt: Math.max(Number(latest?.lastSeenAt) || 0, Number(older?.lastSeenAt) || 0),
        archivedAt: Math.max(Number(latest?.archivedAt) || 0, Number(older?.archivedAt) || 0),
        wallets: [...walletMap.values()]
      });
      changed = true;
    }
    trimTokenArchive(Date.now());
    return changed;
  }

  function mergeLegacyLedger(value) {
    const schemaVersion = Number(value?.schemaVersion);
    if (![1, 2, 3].includes(schemaVersion) || !Array.isArray(value?.tokens)) return false;
    let changed = false;
    const restoredStartedAt = Math.max(0, Number(value?.ledgerStartedAt) || 0);
    if (restoredStartedAt > 0 && (!(ledgerStartedAt > 0) || restoredStartedAt < ledgerStartedAt)) {
      ledgerStartedAt = restoredStartedAt;
      changed = true;
    }
    const restoredLastEventAt = Math.max(lastEventAt, Number(value?.lastEventAt) || 0);
    if (restoredLastEventAt !== lastEventAt) changed = true;
    lastEventAt = restoredLastEventAt;
    const historyRecords = [];
    for (const raw of value.tokens) {
      const token = normalizeAddress(raw?.token);
      if (!token || Number(raw?.lastSeenAt) < Date.now() - TOKEN_TTL_MS) continue;
      if (mergeArchivedState([raw], { requireConfirmed: true })) changed = true;
      const active = tokens.get(token);
      if (active) {
        let activeChanged = false;
        for (const rawWallet of Array.isArray(raw?.wallets) ? raw.wallets : []) {
          const compact = compactArchivedWallet(rawWallet);
          if (!compact) continue;
          const current = active.wallets.get(compact.address);
          const merged = mergeArchivedWallet(current, compact);
          if (!merged) continue;
          active.wallets.set(compact.address, {
            ...(current || {}),
            ...merged,
            confirmed: true,
            pending: false,
            rejected: false,
            reason: current?.reason || "restored-from-legacy-ledger",
            retryCount: 0,
            retryAt: 0
          });
          activeChanged = true;
        }
        if (activeChanged) {
          active.symbol ||= safeLabel(raw?.symbol, 32);
          active.name ||= safeLabel(raw?.name, 80);
          active.totalSupply ||= parseHexOrDecimalBigInt(raw?.totalSupply).toString();
          active.decimals ??= normalizedTokenDecimals(raw?.decimals);
          active.firstSeenAt = earliestPositiveNumber(active.firstSeenAt, raw?.firstSeenAt) || Date.now();
          active.lastSeenAt = Math.max(Number(active.lastSeenAt) || 0, Number(raw?.lastSeenAt) || 0);
          const confirmed = [...active.wallets.values()].filter((wallet) => (
            wallet.confirmed === true && wallet.rejected !== true
          ));
          const observed = confirmed.filter((wallet) => (
            Number(wallet.lastBalanceUpdatedAt) > 0 && wallet.balance != null && wallet.balance !== ""
          ));
          active.balanceSnapshotComplete = confirmed.length > 0 && observed.length === confirmed.length;
          active.balanceSnapshotAt = active.balanceSnapshotComplete
            ? Math.min(...observed.map((wallet) => Number(wallet.lastBalanceUpdatedAt)))
            : 0;
          active.balanceSnapshotWalletCount = active.balanceSnapshotComplete ? confirmed.length : 0;
          archiveState(active);
          changed = true;
        }
      }
      for (const rawWallet of Array.isArray(raw?.wallets) ? raw.wallets : []) {
        const wallet = compactArchivedWallet(rawWallet);
        if (!wallet) continue;
        historyRecords.push({
          token,
          wallet: wallet.address,
          entryAt: wallet.entryAt,
          percentageAtEntry: wallet.entryPercentage ?? wallet.percentage,
          blockNumber: wallet.blockNumber,
          txHash: wallet.txHash,
          logIndex: wallet.logIndex
        });
      }
    }
    if (addCoordinationHistoryRecords(historyRecords, false)) {
      coordinationHistoryDirty = true;
      changed = true;
    }
    if (changed) archiveDirty = true;
    return changed;
  }

  async function loadAuxiliaryState() {
    if (auxiliaryLoaded) return;
    if (auxiliaryLoadTask) return auxiliaryLoadTask;
    const task = (async () => {
      const read = chrome.storage?.local?.get([
        TOKEN_ARCHIVE_STORAGE_KEY,
        COORDINATION_HISTORY_STORAGE_KEY
      ]);
      if (!read?.then) return;
      const stored = await read;
      // 实时监听可能已在辅助数据读取期间写入新记录，所以这里只合并，不能
      // 用旧快照 clear/覆盖刚收到的链上事件。
      const liveHistoryDirty = coordinationHistoryDirty;
      const liveArchiveDirty = archiveDirty;
      addCoordinationHistoryRecords(stored?.[COORDINATION_HISTORY_STORAGE_KEY], false);
      mergeArchivedState(stored?.[TOKEN_ARCHIVE_STORAGE_KEY]);
      // await storage.get() 期间可能已有新区块写入，必须保留这些未落盘标记；
      // 辅助历史本身只是恢复缓存，不需要因为读出旧记录再整表回写一次。
      coordinationHistoryDirty = liveHistoryDirty;
      archiveDirty = liveArchiveDirty;
      auxiliaryLoaded = true;
    })();
    auxiliaryLoadTask = task;
    try {
      return await task;
    } finally {
      if (auxiliaryLoadTask === task) auxiliaryLoadTask = null;
    }
  }

  async function loadLegacyState() {
    if (legacyLoaded) return;
    if (legacyLoadTask) return legacyLoadTask;
    const task = (async () => {
      const markerRead = chrome.storage?.local?.get(LEGACY_MIGRATION_STORAGE_KEY);
      if (!markerRead?.then) return;
      const markerStored = await markerRead;
      const marker = markerStored?.[LEGACY_MIGRATION_STORAGE_KEY];
      if (Number(marker?.schemaVersion) === LEGACY_MIGRATION_SCHEMA_VERSION
        && marker?.completed === true) {
        legacyLoaded = true;
        return;
      }
      // 旧 V3 可能很大，因此它与当前 V4 归档分开读取，并且永远不被首屏
      // loadState() 等待。读取完成后只合并确认过的钱包，不覆盖更新的 V4 余额。
      const read = chrome.storage?.local?.get(LEGACY_STATE_STORAGE_KEYS);
      if (!read?.then) return;
      const stored = await read;
      let changed = false;
      for (const key of LEGACY_STATE_STORAGE_KEYS) {
        if (mergeLegacyLedger(stored?.[key])) changed = true;
      }
      legacyLoaded = true;
      // 归档和迁移标记必须同一轮写入。旧键原样保留，既方便人工回退，也
      // 避免写盘失败后已经没有源数据可重试。
      if (durableStateLoaded) {
        legacyMigrationDirty = true;
        if (changed) archiveDirty = true;
        schedulePersist();
      }
    })();
    legacyLoadTask = task;
    try {
      return await task;
    } finally {
      if (legacyLoadTask === task) legacyLoadTask = null;
    }
  }

  async function waitForDetailHistory() {
    const tasks = [];
    if (!auxiliaryLoaded) tasks.push(loadAuxiliaryState());
    if (!legacyLoaded) tasks.push(loadLegacyState());
    if (!tasks.length) return;
    await Promise.race([
      Promise.allSettled(tasks),
      new Promise((resolve) => setTimeout(resolve, AUXILIARY_DETAIL_WAIT_MS))
    ]);
  }

  async function loadState() {
    if (loadTask) return loadTask;
    const task = (async () => {
      if (!globalThis.chrome?.storage?.session && !globalThis.chrome?.storage?.local) return false;
      // 旧键清理只是维护动作，绝不能成为实时监听前置条件。部分 Chrome
      // 配置在扩展刚重载时会让 storage.session.remove 长时间不返回，旧版
      // 因为这里先 await，甚至还没进入下面的 800ms 超时就永久卡住。
      const legacyRemoval = chrome.storage?.session?.remove(LEGACY_STATE_STORAGE_KEYS);
      if (legacyRemoval?.catch) legacyRemoval.catch(() => {});
      // 极小游标必须优先发起读取，避免同一 storage 命名空间中的大账本请求
      // 排在它前面。主账本与游标并行恢复，页面仍只等待固定的 275ms。
      const sessionCursorRead = chrome.storage?.session?.get(CURSOR_STORAGE_KEY);
      const localCursorRead = chrome.storage?.local?.get(CURSOR_STORAGE_KEY);
      const sessionRead = chrome.storage?.session?.get(STATE_STORAGE_KEY);
      // 启动链路只读主账本。最多 5000 个归档代币和 5 万条跨币历史在后台
      // 懒加载，不能阻塞第一条 poll 响应和 WebSocket 建连。
      const localRead = chrome.storage?.local?.get(STATE_STORAGE_KEY);
      const boundedRead = (read, timeoutMs = STATE_LOAD_TIMEOUT_MS) => Promise.race([
        read?.then
          ? Promise.resolve(read)
            .then((value) => ({ ok: true, value: value || {} }))
            .catch((error) => ({ ok: false, value: {}, error }))
          : Promise.resolve({ ok: false, value: {} }),
        new Promise((resolve) => setTimeout(() => resolve({
          ok: false,
          value: {},
          timeout: true
        }), timeoutMs))
      ]);
      // session/local 分别限时：只要快速的 session 快照能读到，就先恢复它；
      // 不能因为 storage.local 的旧大对象拖慢整个存储后端而丢弃 session。
      const [sessionOutcome, localOutcome, sessionCursorOutcome, localCursorOutcome] = await Promise.all([
        boundedRead(sessionRead),
        boundedRead(localRead),
        boundedRead(sessionCursorRead, CURSOR_LOAD_TIMEOUT_MS),
        boundedRead(localCursorRead, CURSOR_LOAD_TIMEOUT_MS)
      ]);
      // 旧版大账本不进入这个首屏限时读取；当前 V4/游标先恢复并立即监听，
      // 旧 V1/V2/V3 的代币明细随后由独立后台任务按钱包合并进归档。
      const cursorValue = [
        sessionCursorOutcome.value?.[CURSOR_STORAGE_KEY],
        localCursorOutcome.value?.[CURSOR_STORAGE_KEY]
      ]
        .filter((item) => Number(item?.schemaVersion) === CURSOR_SCHEMA_VERSION)
        .sort((left, right) => (
          Number(right?.revision || 0) - Number(left?.revision || 0)
          || Number(right?.lastBlock || 0) - Number(left?.lastBlock || 0)
          || Number(right?.savedAt || 0) - Number(left?.savedAt || 0)
        ))[0];
      if (!sessionOutcome.ok && !localOutcome.ok && !cursorValue) return false;
      durableStateLoaded = localOutcome.ok === true;
      const stored = sessionOutcome.value || {};
      const storedLocal = localOutcome.value || {};
      const sessionValue = stored?.[STATE_STORAGE_KEY];
      const localValue = storedLocal?.[STATE_STORAGE_KEY];
      // session/local 可能因 service worker 休眠落盘时序不同而短暂不一致。
      // 按单调 revision 选择最新快照，不能只看哪份 tokens 更多。
      const value = [sessionValue, localValue]
        .filter((item) => Number(item?.schemaVersion) === STATE_SCHEMA_VERSION)
        .sort((left, right) => (
          Number(right?.revision || 0) - Number(left?.revision || 0)
          || Number(right?.savedAt || 0) - Number(left?.savedAt || 0)
        ))[0];
      stateRevision = Math.max(0, Number(value?.revision) || 0);
      ledgerStartedAt = Math.max(0, Number(value?.ledgerStartedAt) || 0);
      lastBlock = Math.max(0, Number(value?.lastBlock) || 0);
      lastEventAt = Math.max(0, Number(value?.lastEventAt) || 0);
      lastCatchupAt = Math.max(0, Number(value?.lastCatchupAt) || 0);
      // 游标可能比完整账本更新（例如 worker 在落盘中途被 Chrome 回收）。
      // 只提升单调区块/时间字段，不用它覆盖已经恢复的 token 钱包数据。
      restoreCursor(cursorValue);
      seenLogs.clear();
      for (const raw of Array.isArray(value?.seenLogs) ? value.seenLogs : []) {
        const key = String(Array.isArray(raw) ? raw[0] : "");
        const observedAt = Math.max(0, Number(Array.isArray(raw) ? raw[1] : 0) || 0);
        if (!key || observedAt <= 0) continue;
        seenLogs.set(key, observedAt);
      }
      while (seenLogs.size > MAX_SEEN_LOGS) seenLogs.delete(seenLogs.keys().next().value);
      const cutoff = Date.now() - TOKEN_TTL_MS;
      for (const raw of Array.isArray(value?.tokens) ? value.tokens : []) {
        const token = normalizeAddress(raw?.token);
        if (!token || Number(raw?.lastSeenAt) < cutoff) continue;
        const state = {
          ...raw,
          token,
          tokenMarketCapUsd: normalizedMarketCap(raw?.tokenMarketCapUsd),
          tokenCreatedAt: normalizedTokenCreatedAt(raw?.tokenCreatedAt),
          baselineTokenMarketCapUsd: normalizedMarketCap(raw?.baselineTokenMarketCapUsd),
          baselineMarketCapAt: Math.max(0, Number(raw?.baselineMarketCapAt) || 0),
          lastMarketCapAt: Math.max(0, Number(raw?.lastMarketCapAt) || 0),
          peakTokenMarketCapUsd: highestMarketCap(
            raw?.peakTokenMarketCapUsd,
            raw?.tokenMarketCapUsd
          ),
          decimals: normalizedTokenDecimals(raw?.decimals),
          balanceSnapshotComplete: raw?.balanceSnapshotComplete === true,
          balanceSnapshotAt: Math.max(0, Number(raw?.balanceSnapshotAt) || 0),
          balanceSnapshotWalletCount: Math.max(0, Number(raw?.balanceSnapshotWalletCount) || 0),
          lastBalanceAttemptAt: Math.max(0, Number(raw?.lastBalanceAttemptAt) || 0),
          lastBalanceSuccessAt: Math.max(0, Number(raw?.lastBalanceSuccessAt) || 0),
          lastBalanceErrorAt: Math.max(0, Number(raw?.lastBalanceErrorAt) || 0),
          wallets: new Map()
        };
        for (const wallet of Array.isArray(raw?.wallets) ? raw.wallets : []) {
          const address = normalizeAddress(wallet?.address);
          if (!address) continue;
          const restoredWallet = {
            ...wallet,
            address,
            lastDecreaseAt: Math.max(0, Number(wallet?.lastDecreaseAt) || 0),
            balanceDecreaseCount: Math.max(0, Number(wallet?.balanceDecreaseCount) || 0),
            totalBalanceDecrease: parseHexOrDecimalBigInt(wallet?.totalBalanceDecrease).toString(),
            pending: wallet?.confirmed !== true && wallet?.rejected !== true
          };
          if (restoredWallet.confirmed === true && restoredWallet.rejected !== true) {
            // 旧缓存没有首次撤出时间，加载时只能恢复余额，不能把“浏览器启动
            // 时间”伪造为首次撤出时间，否则会把历史清仓误判成快速撤退。
            updateWalletBalanceSnapshot(restoredWallet, restoredWallet.balance, state.totalSupply, {
              recordExitTime: false,
              observedAt: Math.max(0, Number(restoredWallet.lastBalanceUpdatedAt) || 0)
            });
          }
          state.wallets.set(address, restoredWallet);
        }
        tokens.set(token, state);
      }
      // 首次升级时旧版本可能只有 session 快照；仅这种情况补写 local。
      // 辅助归档/历史另行后台读取，不参与首屏启动。
      if (value === sessionValue && (!localValue
        || Number(sessionValue?.revision || 0) > Number(localValue?.revision || 0))) {
        schedulePersist();
      }
      loadAuxiliaryState().catch(() => {});
      loadLegacyState().catch(() => {});
      return true;
    })();
    loadTask = task;
    try {
      return await task;
    } catch (error) {
      // 瞬时存储故障恢复后必须允许下一次 poll 重新读取，不能把失败 Promise
      // 永久缓存到整个 service worker 生命周期。
      if (loadTask === task) loadTask = null;
      throw error;
    }
  }

  function scheduleMonitorWork() {
    if (!stateHydrated) return;
    if (!auxiliaryLoaded) loadAuxiliaryState().catch(() => {});
    if (!legacyLoaded) loadLegacyState().catch(() => {});
    enqueueDueValidationRetries();
    const now = Date.now();
    if (lastBlock <= 0) {
      if (!catchupTask && (!(lastCatchupErrorAt > 0) || now - lastCatchupErrorAt >= BASELINE_RETRY_MS)) {
        catchUp().catch(() => {});
      }
    } else if (now - lastCatchupAt >= CATCHUP_INTERVAL_MS) {
      catchUp().catch(() => {});
    }
  }

  function beginStateHydration() {
    if (stateHydrated || hydrationTask) return;
    const task = (async () => {
      await loadState().catch(() => false);
      finishStateHydration();
      scheduleMonitorWork();
    })();
    hydrationTask = task;
    task.finally(() => {
      if (hydrationTask === task) hydrationTask = null;
    }).catch(() => {});
  }

  async function waitForInitialHydration() {
    if (stateHydrated) return;
    beginStateHydration();
    const task = hydrationTask;
    if (!task?.then) return;
    // 页面首轮 poll 可以短暂等待本地 V4 小快照，从而直接显示上次数据；
    // 但等待上限必须固定。即使 Chrome storage 永久不返回，链上连接也已由
    // start() 提前发起，页面最多约 250ms 后继续，不能再次卡成数分钟。
    await Promise.race([
      task.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, STATE_LOAD_TIMEOUT_MS + 25))
    ]);
  }

  function trimStates() {
    const now = Date.now();
    const cutoff = now - TOKEN_TTL_MS;
    const activeCutoff = now - ACTIVE_TOKEN_TTL_MS;
    let changed = false;
    for (const [token, state] of tokens) {
      if (Number(state.lastSeenAt) < cutoff) {
        tokens.delete(token);
        tokenArchive.delete(token);
        archiveDirty = true;
        changed = true;
      } else if (Number(state.lastSeenAt) < activeCutoff) {
        archiveState(state);
        tokens.delete(token);
        changed = true;
      }
    }
    if (tokens.size <= MAX_TOKENS) {
      if (changed) schedulePersist();
      return;
    }
    const sorted = [...tokens.values()].sort((a, b) => Number(b.lastSeenAt) - Number(a.lastSeenAt));
    tokens.clear();
    for (const state of sorted.slice(0, MAX_TOKENS)) tokens.set(state.token, state);
    for (const state of sorted.slice(MAX_TOKENS)) archiveState(state);
    schedulePersist();
  }

  function publicState(state, preparedMetrics = null, preparedStateIndex = null) {
    const metrics = preparedMetrics || stateMetrics(state);
    const coordination = coordinationMetrics(state, metrics, Date.now(), tokens, preparedStateIndex);
    const balanceStatus = balanceSnapshotStatus(state);
    const pendingCount = [...state.wallets.values()].filter((wallet) => wallet.pending === true).length;
    const observedWallets = [...state.wallets.values()].filter((wallet) => (
      wallet.confirmed === true
      && wallet.rejected !== true
      && Number(wallet.lastBalanceUpdatedAt) > 0
      && wallet.balance != null
      && wallet.balance !== ""
    ));
    const observedHoldingWallets = observedWallets.filter((wallet) => (
      parseHexOrDecimalBigInt(wallet.balance) > 0n
    ));
    const observedHolding = aggregateWallets(observedHoldingWallets);
    const trackedWallets = [...state.wallets.values()].filter((wallet) => (
      wallet.confirmed === true
      && wallet.rejected !== true
      && parseHexOrDecimalBigInt(wallet.balance) > 0n
    ));
    const tracked = balanceStatus.complete
      ? aggregateWallets(trackedWallets)
      : { wallets: trackedWallets, count: null, share: null };
    const officialWallets = [...state.wallets.values()].filter((wallet) => (
      wallet.confirmed === true && wallet.rejected !== true
    ));
    let exitedCount = balanceStatus.complete ? 0 : null;
    let exitedShare = 0;
    let exitedShareKnown = balanceStatus.complete;
    let officialTransferredShare = 0;
    let officialTransferredBalance = 0n;
    let exitedBalanceTotal = 0n;
    const publicOfficialWallets = officialWallets.map((wallet) => {
      const exit = walletExitSnapshot(wallet, state.totalSupply);
      if (exit.exitKnown !== true) {
        exitedShareKnown = false;
      } else {
        officialTransferredShare += Number(exit.officialPercentage) || 0;
        exitedShare += Number(exit.exitedPercentage) || 0;
        officialTransferredBalance += parseHexOrDecimalBigInt(exit.officialBalance);
        exitedBalanceTotal += parseHexOrDecimalBigInt(exit.exitedBalance);
        if (balanceStatus.complete && parseHexOrDecimalBigInt(exit.exitedBalance) > 0n) exitedCount += 1;
      }
      return {
        address: wallet.address,
        entryAt: wallet.entryAt,
        lastOfficialTransferAt: Number(wallet.lastOfficialTransferAt) || Number(wallet.entryAt) || 0,
        officialTransferCount: Math.max(1, Number(wallet.officialTransferCount) || 1),
        txHash: wallet.txHash,
        balance: wallet.balance,
        percentage: wallet.percentage,
        currentHolding: parseHexOrDecimalBigInt(wallet.balance) > 0n,
        verificationSource: wallet.verificationSource,
        walletType: wallet.walletType,
        balanceDecreaseCount: Math.max(0, Number(wallet.balanceDecreaseCount) || 0),
        lastDecreaseAt: Math.max(0, Number(wallet.lastDecreaseAt) || 0),
        withinPrimaryWindow: metrics.wallets.includes(wallet),
        withinConfirmationWindow: metrics.confirmationWallets.includes(wallet),
        ...exit
      };
    });
    const observedExitedWallets = publicOfficialWallets.filter((wallet) => (
      wallet.exitKnown === true && parseHexOrDecimalBigInt(wallet.exitedBalance) > 0n
    ));
    const observedExitedShare = publicOfficialWallets
      .filter((wallet) => wallet.exitKnown === true)
      .reduce((sum, wallet) => sum + (Number(wallet.exitedPercentage) || 0), 0);
    const aggregateExitRate = balanceStatus.complete
      && exitedShareKnown
      && officialTransferredBalance > 0n
      ? Number(exitedBalanceTotal * 1000000n / officialTransferredBalance) / 1000000
      : null;
    return {
      token: state.token,
      symbol: state.symbol,
      name: state.name,
      tokenMarketCapUsd: state.tokenMarketCapUsd != null
        && state.tokenMarketCapUsd !== ""
        && Number.isFinite(Number(state.tokenMarketCapUsd))
        ? Math.max(0, Number(state.tokenMarketCapUsd))
        : null,
      tokenCreatedAt: normalizedTokenCreatedAt(state.tokenCreatedAt),
      peakTokenMarketCapUsd: highestMarketCap(
        state.peakTokenMarketCapUsd,
        state.tokenMarketCapUsd
      ),
      baselineTokenMarketCapUsd: normalizedMarketCap(state.baselineTokenMarketCapUsd),
      baselineMarketCapAt: Math.max(0, Number(state.baselineMarketCapAt) || 0),
      decimals: normalizedTokenDecimals(state.decimals),
      observedAt: state.lastSeenAt,
      recentCount: metrics.count,
      recentShare: metrics.share,
      rapidCount: metrics.rapidCount,
      rapidShare: metrics.rapidShare,
      rapidWindowMs: RAPID_WINDOW_MS,
      earlyCount: metrics.earlyCount,
      earlyShare: metrics.earlyShare,
      earlyWindowMs: EARLY_WINDOW_MS,
      primaryWindowMs: PRIMARY_WINDOW_MS,
      confirmationCount: metrics.confirmationCount,
      confirmationShare: metrics.confirmationShare,
      confirmationWindowMs: CONFIRMATION_WINDOW_MS,
      level: metrics.level,
      massDistribution: metrics.massDistribution,
      concentratedDistribution: metrics.concentratedDistribution,
      groupLevel: coordination.level,
      groupScore: coordination.score,
      groupReasons: coordination.reasons,
      repeatedWalletCount: coordination.repeatedWalletCount,
      repeatedTokenCount: coordination.repeatedTokenCount,
      cohortTokenCount: coordination.cohortTokenCount,
      maxCohortOverlap: coordination.maxCohortOverlap,
      repeatedWallets: coordination.repeatedWallets,
      repeatedTokens: coordination.repeatedTokens,
      balanceDataComplete: balanceStatus.complete,
      balanceSnapshotStale: balanceStatus.stale === true,
      balanceExpectedCount: balanceStatus.expectedCount,
      balanceObservedCount: balanceStatus.observedCount,
      balanceFreshCount: balanceStatus.freshCount,
      balanceSnapshotAt: balanceStatus.snapshotAt,
      lastBalanceAttemptAt: Math.max(0, Number(state.lastBalanceAttemptAt) || 0),
      lastBalanceSuccessAt: Math.max(0, Number(state.lastBalanceSuccessAt) || 0),
      lastBalanceErrorAt: Math.max(0, Number(state.lastBalanceErrorAt) || 0),
      pendingCount,
      officialCount: publicOfficialWallets.length,
      observedHoldingCount: observedHolding.count,
      observedHoldingShare: observedHolding.share,
      observedExitedCount: observedExitedWallets.length,
      observedExitedShare,
      holdingCount: tracked.count,
      holdingShare: tracked.share,
      exitedCount,
      exitedShare: exitedShareKnown ? exitedShare : null,
      officialTransferredShare: exitedShareKnown ? officialTransferredShare : null,
      exitRate: aggregateExitRate,
      trackedCount: tracked.count,
      trackedShare: tracked.share,
      lastAlertAt: Number(state.lastAlertAt) || 0,
      officialWallets: publicOfficialWallets,
      wallets: tracked.wallets.map((wallet) => ({
        address: wallet.address,
        entryAt: wallet.entryAt,
        txHash: wallet.txHash,
        balance: wallet.balance,
        percentage: wallet.percentage,
        verificationSource: wallet.verificationSource,
        walletType: wallet.walletType,
        balanceDecreaseCount: Math.max(0, Number(wallet.balanceDecreaseCount) || 0),
        lastDecreaseAt: Math.max(0, Number(wallet.lastDecreaseAt) || 0),
        withinPrimaryWindow: metrics.wallets.includes(wallet),
        withinConfirmationWindow: metrics.confirmationWallets.includes(wallet),
        ...walletExitSnapshot(wallet, state.totalSupply)
      }))
    };
  }

  function updateTokenMetadata(raw) {
    const token = normalizeAddress(raw?.token);
    const state = token ? tokens.get(token) : null;
    if (!token) return false;
    let archived = tokenArchive.get(token) || null;
    const symbol = safeLabel(raw?.symbol, 32);
    const name = safeLabel(raw?.name, 80);
    const hasMarketCap = raw?.tokenMarketCapUsd != null && raw.tokenMarketCapUsd !== "";
    const marketCap = hasMarketCap ? Number(raw.tokenMarketCapUsd) : Number.NaN;
    const incomingPeakMarketCap = highestMarketCap(raw?.peakTokenMarketCapUsd, marketCap);
    const tokenCreatedAt = normalizedTokenCreatedAt(raw?.tokenCreatedAt);
    const observedAt = Date.now();
    if (!archived) {
      archived = {
        token,
        symbol: "",
        name: "",
        tokenMarketCapUsd: null,
        tokenCreatedAt: null,
        baselineTokenMarketCapUsd: null,
        baselineMarketCapAt: 0,
        lastMarketCapAt: 0,
        peakTokenMarketCapUsd: null,
        totalSupply: "0",
        decimals: null,
        firstSeenAt: observedAt,
        lastSeenAt: observedAt,
        archivedAt: observedAt,
        wallets: []
      };
      tokenArchive.set(token, archived);
    }
    if (state) {
      if (symbol) state.symbol = symbol;
      if (name) state.name = name;
      if (tokenCreatedAt != null) {
        state.tokenCreatedAt = earliestTokenCreatedAt(state.tokenCreatedAt, tokenCreatedAt);
      }
      if (Number.isFinite(marketCap) && marketCap >= 0) {
        if (marketCap > 0 && !(Number(state.baselineTokenMarketCapUsd) > 0)) {
          state.baselineTokenMarketCapUsd = marketCap;
          state.baselineMarketCapAt = observedAt;
        }
        state.tokenMarketCapUsd = marketCap;
        state.lastMarketCapAt = observedAt;
        state.peakTokenMarketCapUsd = highestMarketCap(state.peakTokenMarketCapUsd, marketCap);
      }
      if (incomingPeakMarketCap != null) {
        state.peakTokenMarketCapUsd = highestMarketCap(state.peakTokenMarketCapUsd, incomingPeakMarketCap);
      }
    }
    if (archived) {
      if (symbol) archived.symbol = symbol;
      if (name) archived.name = name;
      if (tokenCreatedAt != null) {
        archived.tokenCreatedAt = earliestTokenCreatedAt(archived.tokenCreatedAt, tokenCreatedAt);
      }
      if (Number.isFinite(marketCap) && marketCap >= 0) {
        if (marketCap > 0 && !(Number(archived.baselineTokenMarketCapUsd) > 0)) {
          archived.baselineTokenMarketCapUsd = marketCap;
          archived.baselineMarketCapAt = observedAt;
        }
        archived.tokenMarketCapUsd = marketCap;
        archived.lastMarketCapAt = observedAt;
        archived.peakTokenMarketCapUsd = highestMarketCap(archived.peakTokenMarketCapUsd, marketCap);
      }
      if (incomingPeakMarketCap != null) {
        archived.peakTokenMarketCapUsd = highestMarketCap(archived.peakTokenMarketCapUsd, incomingPeakMarketCap);
      }
      archived.lastSeenAt = Math.max(Number(archived.lastSeenAt) || 0, observedAt);
      archived.archivedAt = observedAt;
      archiveDirty = true;
    }
    trimTokenArchive(observedAt);
    schedulePersist();
    return true;
  }

  function snapshot() {
    trimStates();
    // coordinationMetrics 会关联本地跨币历史。旧版先为最多 500 个代币
    // 全量计算，再只展示 24 个，历史变大后会直接拖慢每次页面 poll。
    // 先用轻量时间窗指标筛选候选，只对最终 24 个计算跨币复现。
    const candidates = [...tokens.values()]
      .map((state) => {
        const metrics = stateMetrics(state);
        const pendingCount = [...state.wallets.values()]
          .filter((wallet) => wallet.pending === true).length;
        return { state, metrics, pendingCount };
      })
      .filter(({ metrics, pendingCount }) => (
        metrics.count > 0 || metrics.confirmationCount > 0 || pendingCount > 0
      ))
      .sort((a, b) => levelRank(b.metrics.level) - levelRank(a.metrics.level)
        || b.metrics.count - a.metrics.count
        || Number(b.state.lastSeenAt) - Number(a.state.lastSeenAt))
      .slice(0, 24);
    const stateCoordinationIndex = buildStateCoordinationIndex(tokens);
    const list = candidates.map(({ state, metrics }) => (
      publicState(state, metrics, stateCoordinationIndex)
    ));

    // 名称解析是完全独立的低并发后台队列，不能阻塞本次快照。当前候选和界面
    // 实际显示的 12 个“同批复现代币”优先；成功结果持久化，下次本地命中。
    const visibleMetadataTokens = [];
    for (const item of list) {
      visibleMetadataTokens.push(item.token);
      for (const repeated of (Array.isArray(item.repeatedTokens) ? item.repeatedTokens : []).slice(0, 12)) {
        visibleMetadataTokens.push(repeated?.token);
      }
    }
    // 逆序 unshift 保持屏幕从上到下的优先级，不让旧队列压住当前所见名称。
    const prioritized = [...new Set(visibleMetadataTokens.map(normalizeAddress).filter(Boolean))];
    for (let index = prioritized.length - 1; index >= 0; index -= 1) {
      enqueueTokenMetadata(prioritized[index], { priority: true });
    }
    return {
      ok: true,
      source: "bsc-official-transfer-stream",
      officialSourceAddress: OFFICIAL_SOURCE,
      status: effectiveStatus(),
      ledgerSchemaVersion: STATE_SCHEMA_VERSION,
      ledgerStartedAt,
      ledgerRevision: stateRevision,
      lastBlock,
      lastEventAt,
      lastCatchupAt,
      lastCatchupStartedAt,
      lastCatchupErrorAt,
      lastCatchupError,
      lastBalanceRefreshAt,
      lastBalanceErrorAt,
      socketOpenedAt,
      lastSocketMessageAt,
      lastSocketErrorAt,
      catchupRunning: Boolean(catchupTask),
      balanceRefreshRunning: Boolean(refreshTask),
      observedAt: Date.now(),
      items: list
    };
  }

  async function start() {
    // 真正恢复“加载插件即监听”：WebSocket 立即发起，页面第一轮 poll 立即
    // 返回；存储恢复完全在后台进行。恢复期间到达的日志会排队，完成后重放。
    openSocket();
    if (!stateHydrated) beginStateHydration();
    else scheduleMonitorWork();
    return snapshot();
  }

  async function poll() {
    await start();
    await waitForInitialHydration();
    enqueueDueValidationRetries();
    if (lastBlock > 0 && Date.now() - lastCatchupAt >= CATCHUP_INTERVAL_MS) catchUp().catch(() => {});
    if (Date.now() - lastBalanceRefreshAt >= BALANCE_REFRESH_MS) refreshBalances().catch(() => {});
    refreshMissingTokenMetadata().catch(() => {});
    return snapshot();
  }

  async function pollToken(value) {
    const token = normalizeAddress(value);
    if (!token) return { ok: false, source: "bsc-official-transfer-stream", item: null };
    await start();
    await waitForInitialHydration();
    // 打开旧 CA 时给当前归档/旧账本一次很短的后台合并机会。上限固定为
    // 250ms；大对象仍未返回时先响应页面，后续 3 秒轮询会自动取得结果。
    await waitForDetailHistory();
    enqueueDueValidationRetries();
    const state = tokens.get(token) || restoreArchivedToken(token);
    // 详情页必须立即拿到本地已经确认并持久化的快照。区块补扫和链上余额
    // 刷新都在后台继续执行，下一次 3 秒轮询自然取得新结果；公共 RPC 慢或
    // 限流时不能把页面永久锁在“监控读取中”。
    if (lastBlock > 0 && Date.now() - lastCatchupAt >= CATCHUP_INTERVAL_MS) catchUp().catch(() => {});
    if (state) refreshTokenBalances(state).catch(() => {});
    if (state) refreshTokenMetadata(state).catch(() => {});
    trimStates();
    return {
      ok: true,
      source: "bsc-official-transfer-stream",
      officialSourceAddress: OFFICIAL_SOURCE,
      status: effectiveStatus(),
      ledgerSchemaVersion: STATE_SCHEMA_VERSION,
      ledgerStartedAt,
      ledgerRevision: stateRevision,
      observedAt: Date.now(),
      item: state ? publicState(state) : null
    };
  }

  function notificationToken(notificationId) {
    const match = /^gmgn-fomo:(0x[0-9a-f]{40})$/i.exec(String(notificationId || ""));
    return match ? normalizeAddress(match[1]) : "";
  }

  return {
    OFFICIAL_SOURCE,
    parseOfficialLog,
    recipientWalletType,
    decodeAbiString,
    stateMetrics,
    coordinationMetrics,
    setCoordinationHistoryRecords,
    addCoordinationHistoryRecords,
    consumeLog,
    consumeHistoricalLogs,
    snapshot,
    start,
    poll,
    pollToken,
    refreshBalances,
    updateTokenMetadata,
    notificationToken
  };
})();
