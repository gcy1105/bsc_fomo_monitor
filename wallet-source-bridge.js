(() => {
  "use strict";

  if (window.__GMGN_HOLDER_DATA_BRIDGE_INSTALLED__) return;
  window.__GMGN_HOLDER_DATA_BRIDGE_INSTALLED__ = true;

  const HOLDER_MESSAGE_TYPE = "GMGN_HELPER_HOLDER_STATS_V1";
  const FOMO_RADAR_MESSAGE_TYPE = "GMGN_HELPER_FOMO_RADAR_V1";
  const FOMO_CHAIN_CANDIDATE_MESSAGE_TYPE = "GMGN_HELPER_FOMO_CHAIN_CANDIDATES_V1";
  const FOMO_MARKET_METADATA_MESSAGE_TYPE = "GMGN_HELPER_FOMO_MARKET_METADATA_V1";
  const TRACKING_MESSAGE_TYPE = "GMGN_HELPER_TRACKING_ACTIONS_V1";
  const TRACKING_REQUEST_TYPE = "GMGN_HELPER_TRACKING_ACTIONS_REQUEST_V1";
  const TOKEN_NAVIGATION_REQUEST_TYPE = "GMGN_HELPER_TOKEN_NAVIGATE_V1";
  const TOKEN_NAVIGATION_RESULT_TYPE = "GMGN_HELPER_TOKEN_NAVIGATE_RESULT_V1";
  // GMGN 在不同链和版本会使用 top_holders、token_holders 等不同路径。
  // 先宽松捕获，再结合当前 CA、排除路径和响应字段确认是否为持有人列表。
  const HOLDER_CANDIDATE_URL_PATTERN = /holder/i;
  const HOLDER_NON_LIST_URL_PATTERN = /(?:holder[_/-]?(?:trader|stat|activity|history|profit|distribution|trend)|(?:trader|stat|activity|history|profit|distribution|trend)[_/-]?holder)/i;
  const HOLDER_REFRESH_INTERVAL_MS = 3000;
  const FOMO_OFFICIAL_SOURCE = "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f";
  const FOMO_ACTIVITY_PATH = "/vas/api/v1/wallet_activity/bsc";
  const FOMO_ACTIVITY_TYPES = ["transferIn"];
  const FOMO_ACTIVITY_LIMIT = 50;
  const FOMO_ACTIVITY_MAX_PAGES = 10;
  const FOMO_ACTIVITY_CONCURRENCY = 6;
  const FOMO_ACTIVITY_TRUE_TTL_MS = 10 * 60 * 1000;
  const FOMO_ACTIVITY_FALSE_TTL_MS = 15 * 1000;
  const FOMO_ACTIVITY_ERROR_TTL_MS = 5 * 1000;
  const CHAIN_TOP100_VERIFICATION_SOURCE = "chain-official-transfer+gmgn-top100";
  const FOMO_RADAR_WINDOW_MS = 10 * 60 * 1000;
  const FOMO_RADAR_MAX_TOKENS = 24;
  const FOMO_RADAR_MAX_PENDING_STATES = 3;
  const FOMO_RADAR_SCAN_INTERVAL_MS = 15000;
  const FOMO_RADAR_RETRY_INTERVAL_MS = 5000;
  const FOMO_RADAR_TOKEN_TTL_MS = 12 * 60 * 1000;
  const FOMO_RADAR_HOLDER_PATHS = [
    "/defi/quotation/v1/tokens/top_holders/bsc/{token}",
    "/defi/quotation/v1/token_holders/bsc/{token}"
  ];
  const DEFAULT_GMGN_API_URL = "https://api.gmgn.ai";
  const GMGN_COMMON_QUERY_KEYS = [
    "device_id", "fp_did", "client_id", "from_app", "app_ver",
    "tz_name", "tz_offset", "app_lang", "os", "worker"
  ];
  const states = new Map();
  const activityCache = new Map();
  const activityTasks = new Map();
  const activityQueue = [];
  const statePostTimers = new Map();
  const radarCandidates = new Map();
  const radarHolderPathPreferences = new Map();
  let activeActivityRequests = 0;
  let activeRadarScans = 0;
  // 官方转账可能早于页面首个行情请求到达。此时也必须直接走 GMGN 的
  // API 子域，不能把 gmgn.ai 网页 HTML 当成持有人接口响应。
  let lastGmgnApiUrl = DEFAULT_GMGN_API_URL;
  const trackingHints = new Map();
  let holderRefreshUrl = "";
  let holderRefreshRoute = "";
  let holderRefreshInFlight = false;
  const TRACKING_CACHE_LIMIT = 1000;
  const TX_HASH_FIELDS = new Set([
    "tx_hash",
    "txn_hash",
    "transaction_hash",
    "transactionhash",
    "txhash"
  ]);
  const ACTION_FIELD_PATTERN = /(?:^|_)(?:action|action_type|operation|operation_type|event|event_type|activity|activity_type|trade_type|tx_type|transaction_type|type|direction|side)(?:$|_)/i;
  const TRACKING_ACTIONS = [
    ["transfer-in", /(?:^|[_ -])(?:transfer[_ -]?in|receive|received|deposit)(?:$|[_ -])|转入/u],
    ["transfer-out", /(?:^|[_ -])(?:transfer[_ -]?out|send|sent|withdraw)(?:$|[_ -])|转出/u],
    ["burn", /(?:^|[_ -])(?:burn|burned|token[_ -]?burn)(?:$|[_ -])|销毁/u],
    ["build", /(?:^|[_ -])(?:build|open[_ -]?position|first[_ -]?buy)(?:$|[_ -])|建仓/u],
    ["add", /(?:^|[_ -])(?:add|increase[_ -]?position)(?:$|[_ -])|加仓/u],
    ["reduce", /(?:^|[_ -])(?:reduce|decrease[_ -]?position)(?:$|[_ -])|减仓/u],
    ["clear", /(?:^|[_ -])(?:clear|close[_ -]?position|sell[_ -]?all)(?:$|[_ -])|清仓/u]
  ];
  const TRACKING_TRADE_HINTS = [
    ["trade-buy", /^(?:trade[_ -]?buy|buy|bought|purchase|buy_token|token_buy|swap_buy|买入)$/i],
    ["trade-sell", /^(?:trade[_ -]?sell|sell|sold|sell_token|token_sell|swap_sell|卖出)$/i],
    ["trade", /^(?:swap|trade)$/i]
  ];
  const POSITION_ACTIONS = new Set(["build", "add", "reduce", "clear"]);

  function normalizeText(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function requestUrl(input) {
    try {
      if (typeof input === "string") return new URL(input, location.href).href;
      if (input instanceof URL) return input.href;
      if (input && typeof input.url === "string") return new URL(input.url, location.href).href;
    } catch {
      // Ignore malformed request URLs. The original request must continue unchanged.
    }
    return "";
  }

  function routeKey() {
    return location.pathname.toLowerCase();
  }

  function isFollowRoute() {
    const path = routeKey();
    return path === "/follow" || path.startsWith("/follow/");
  }

  function isBscTrenchesRoute() {
    const path = routeKey();
    if (/\/(?:token|pair|address|wallet|follow)(?:\/|$)/i.test(path)) return false;
    const chain = normalizeText(new URLSearchParams(location.search).get("chain")).toLowerCase();
    if (chain && chain !== "bsc") return false;
    return path === "/" || /(?:trenches|meme|launch)/i.test(path);
  }

  function isBscRadarPage() {
    const chain = normalizeText(new URLSearchParams(location.search).get("chain")).toLowerCase();
    if (chain && chain !== "bsc") return false;
    const pathChain = routeKey().match(/^\/(sol|eth|base|tron|blast|sui)(?:\/|$)/i)?.[1]?.toLowerCase();
    return !pathChain || pathChain === "bsc";
  }

  function radarStateKey(token) {
    return `radar:bsc:${token}`;
  }

  function radarRescanDelay(token) {
    // 给不同 CA 一个稳定的 0-3 秒错峰，避免所有候选每 15 秒同时打到
    // GMGN 持有人接口。稳定抖动不会造成同一 CA 每次刷新时间乱跳。
    const normalized = normalizeEvmAddress(token);
    if (!normalized) return FOMO_RADAR_SCAN_INTERVAL_MS;
    let hash = 0;
    for (const character of normalized.slice(-8)) {
      hash = ((hash * 33) + character.charCodeAt(0)) >>> 0;
    }
    return FOMO_RADAR_SCAN_INTERVAL_MS + (hash % 3001);
  }

  function isRadarStateKey(key) {
    return String(key || "").startsWith("radar:bsc:");
  }

  function isGmgnRequest(url) {
    try {
      const hostname = new URL(url, location.href).hostname.toLowerCase();
      return hostname === location.hostname.toLowerCase() || hostname === "gmgn.ai" || hostname.endsWith(".gmgn.ai");
    } catch {
      return false;
    }
  }

  function gmgnApiOrigin(baseUrl) {
    try {
      const parsed = new URL(baseUrl || location.href, location.href);
      return isGmgnRequest(parsed.href) ? parsed.origin : location.origin;
    } catch {
      return location.origin;
    }
  }

  function currentTokenAddress() {
    const match = routeKey().match(/\/(?:sol|eth|bsc|base|tron|blast|arb|avax|sui)\/token\/(0x[0-9a-f]{40}|[1-9a-hj-np-z]{24,64})(?:\/|$)/i);
    return match?.[1]?.toLowerCase() || "";
  }

  function isGmgnPlatformLabel(value) {
    const label = normalizeText(value).toLowerCase();
    return /the fastest multi[\s-]*chain meme trading terminal/.test(label)
      || /gmgn\.ai\s*[|｜·-]/.test(label)
      || /(?:^|\s)bsc\s*战壕(?:\s|$)/.test(label);
  }

  function safeTokenLabel(value, maxLength = 80) {
    const label = normalizeText(value).replace(/[\u0000-\u001f\u007f]/g, "");
    // 名称过长时必须拒绝，不能截断后伪装成一个合法 symbol。
    if (!label || label.length > maxLength || isGmgnPlatformLabel(label)) return "";
    return label;
  }

  function normalizeTokenCreatedAt(value) {
    if (value == null || value === "") return null;
    let timestamp = Number(value);
    if (!Number.isFinite(timestamp)) timestamp = Date.parse(String(value));
    if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
    if (timestamp < 1e12) timestamp *= 1000;
    // 排除接口序号、持续秒数和异常未来时间，未知时宁可留空。
    if (timestamp < Date.UTC(2015, 0, 1) || timestamp > Date.now() + 24 * 60 * 60 * 1000) return null;
    return Math.floor(timestamp);
  }

  function tokenCreatedAt(value) {
    const fields = [
      "open_timestamp", "openTimestamp", "creation_timestamp", "creationTimestamp",
      "created_timestamp", "createdTimestamp", "launch_timestamp", "launchTimestamp",
      "pair_created_at", "pairCreatedAt", "pool_created_at", "poolCreatedAt",
      "created_at", "createdAt", "open_time", "openTime", "launch_time", "launchTime"
    ];
    for (const field of fields) {
      const timestamp = normalizeTokenCreatedAt(value?.[field]);
      if (timestamp != null) return timestamp;
    }
    return null;
  }

  function radarTokenInfo(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const address = normalizeEvmAddress(
      value.token_address
        ?? value.tokenAddress
        ?? value.contract_address
        ?? value.contractAddress
        ?? value.base_address
        ?? value.baseAddress
        ?? value.address
        ?? value.ca
    );
    if (!address || address === FOMO_OFFICIAL_SOURCE || address === "0x0000000000000000000000000000000000000000") return null;

    const symbol = safeTokenLabel(
      value.token_symbol
        ?? value.tokenSymbol
        ?? value.base_symbol
        ?? value.baseSymbol
        ?? value.symbol,
      32
    );
    const name = safeTokenLabel(
      value.token_name
        ?? value.tokenName
        ?? value.base_name
        ?? value.baseName
        ?? value.name,
      80
    );
    const tokenSpecificField = [
      "price", "price_usd", "market_cap", "marketcap", "liquidity",
      "pool_address", "pair_address", "open_timestamp", "created_timestamp",
      "launchpad", "holder_count", "swaps", "buys", "sells"
    ].some((key) => Object.hasOwn(value, key));
    // 钱包、池子和 KOL 对象也可能有 address/name；必须存在 token symbol，
    // 或 name 与至少一个代币行情字段同时存在，才允许进入候选扫描。
    if (!symbol && !(name && tokenSpecificField)) return null;
    const tokenMarketCapUsd = firstNumericField(value, [
      "market_cap", "marketCap", "marketcap", "market_cap_usd", "marketCapUsd", "fdv", "fully_diluted_valuation"
    ]);
    return {
      token: address,
      symbol,
      name,
      tokenMarketCapUsd: tokenMarketCapUsd != null && tokenMarketCapUsd >= 0 ? tokenMarketCapUsd : null,
      tokenCreatedAt: tokenCreatedAt(value)
    };
  }

  function findRadarTokens(payload) {
    const found = new Map();
    const seen = new Set();
    let visited = 0;
    function visit(value, depth) {
      if (!value || typeof value !== "object" || depth > 8 || seen.has(value) || visited >= 8000) return;
      seen.add(value);
      visited += 1;
      if (!Array.isArray(value)) {
        const info = radarTokenInfo(value);
        if (info) {
          const existing = found.get(info.token);
          if (!existing) found.set(info.token, info);
          else {
            // 同一 CA 可能同时出现在行情对象、SEO/页面对象和嵌套 token
            // 对象中。只补齐缺失字段，禁止网页标题覆盖真实代币字段。
            existing.symbol ||= info.symbol;
            existing.name ||= info.name;
            if (info.tokenMarketCapUsd != null) existing.tokenMarketCapUsd = info.tokenMarketCapUsd;
            if (info.tokenCreatedAt != null) {
              existing.tokenCreatedAt = existing.tokenCreatedAt != null
                ? Math.min(existing.tokenCreatedAt, info.tokenCreatedAt)
                : info.tokenCreatedAt;
            }
          }
        }
      }
      for (const child of Object.values(value)) visit(child, depth + 1);
    }
    visit(payload, 0);
    return [...found.values()];
  }

  function isMarketMetadataRequest(url) {
    if (!isBscRadarPage() || !isGmgnRequest(url)) return false;
    try {
      const parsed = new URL(url, location.href);
      // 只被动读取 GMGN 页面本身已经发出的代币/行情响应。钱包活动和用户
      // 数据不参与，且这里绝不发起额外请求或触发 Top100 二级核验。
      if (/(?:wallet[_/-]?activity|wallet|address|follow)/i.test(parsed.pathname)) return false;
      return /(?:quotation|token|meme|search|rank|launch|trend|pool|pair)/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  function publishMarketMetadata(url, payload) {
    if (!isMarketMetadataRequest(url)) return;
    const tokens = findRadarTokens(payload)
      .filter((item) => item.symbol || item.name || item.tokenMarketCapUsd != null || item.tokenCreatedAt != null)
      .slice(0, 120);
    if (!tokens.length) return;
    window.postMessage({
      type: FOMO_MARKET_METADATA_MESSAGE_TYPE,
      tokens
    }, location.origin);
  }

  function trimRadarCandidates() {
    const now = Date.now();
    for (const [token, candidate] of radarCandidates) {
      if (now - candidate.lastSeenAt <= FOMO_RADAR_TOKEN_TTL_MS) continue;
      radarCandidates.delete(token);
      states.delete(radarStateKey(token));
    }
    if (radarCandidates.size <= FOMO_RADAR_MAX_TOKENS) return;
    const oldest = [...radarCandidates.values()]
      .sort((left, right) => left.lastSeenAt - right.lastSeenAt)
      .slice(0, radarCandidates.size - FOMO_RADAR_MAX_TOKENS);
    for (const candidate of oldest) {
      radarCandidates.delete(candidate.token);
      states.delete(radarStateKey(candidate.token));
    }
  }

  function rememberRadarCandidates(url, payload) {
    if (!isBscTrenchesRoute()) return;
    const discovered = findRadarTokens(payload);
    if (!discovered.length) return;
    const now = Date.now();
    lastGmgnApiUrl = url || lastGmgnApiUrl;
    for (const info of discovered) {
      const existing = radarCandidates.get(info.token);
      if (existing) {
        existing.lastSeenAt = now;
        existing.symbol ||= info.symbol;
        existing.name ||= info.name;
        existing.baseUrl = url || existing.baseUrl;
        if (info.tokenMarketCapUsd != null) existing.tokenMarketCapUsd = info.tokenMarketCapUsd;
        if (info.tokenCreatedAt != null) {
          existing.tokenCreatedAt = existing.tokenCreatedAt != null
            ? Math.min(existing.tokenCreatedAt, info.tokenCreatedAt)
            : info.tokenCreatedAt;
        }
        continue;
      }
      radarCandidates.set(info.token, {
        ...info,
        baseUrl: url || lastGmgnApiUrl,
        firstSeenAt: now,
        lastSeenAt: now,
        nextScanAt: now,
        inFlight: false,
        pending: false,
        lastError: "",
        errorCount: 0
      });
    }
    trimRadarCandidates();
    window.setTimeout(pumpRadarQueue, 0);
  }

  function rememberOfficialTransferCandidates(payload) {
    if (!isBscRadarPage()) return;
    const candidates = Array.isArray(payload?.candidates) ? payload.candidates.slice(0, FOMO_RADAR_MAX_TOKENS) : [];
    if (!candidates.length) return;
    const now = Date.now();
    for (const raw of candidates) {
      const token = normalizeEvmAddress(raw?.token);
      if (!token) continue;
      const symbol = safeTokenLabel(raw?.symbol, 32);
      const name = safeTokenLabel(raw?.name, 80);
      const officialWallets = new Map();
      for (const wallet of Array.isArray(raw?.wallets) ? raw.wallets : []) {
        const address = normalizeEvmAddress(wallet?.address ?? wallet);
        if (!address) continue;
        officialWallets.set(address, {
          address,
          entryAt: Number(wallet?.entryAt) > 0 ? Number(wallet.entryAt) : null,
          txHash: /^0x[0-9a-f]{64}$/i.test(String(wallet?.txHash || ""))
            ? String(wallet.txHash).toLowerCase()
            : "",
          percentage: Number.isFinite(Number(wallet?.percentage)) ? Number(wallet.percentage) : null,
          walletType: normalizeText(wallet?.walletType),
          verificationSource: normalizeText(wallet?.verificationSource)
        });
      }
      const existing = radarCandidates.get(token);
      if (existing) {
        existing.lastSeenAt = now;
        existing.symbol ||= symbol;
        existing.name ||= name;
        existing.baseUrl ||= lastGmgnApiUrl;
        existing.priority = "official-chain-transfer";
        if (raw?.tokenMarketCapUsd != null && Number.isFinite(Number(raw.tokenMarketCapUsd))) {
          existing.tokenMarketCapUsd = Math.max(0, Number(raw.tokenMarketCapUsd));
        }
        const rawCreatedAt = normalizeTokenCreatedAt(raw?.tokenCreatedAt);
        if (rawCreatedAt != null) {
          existing.tokenCreatedAt = existing.tokenCreatedAt != null
            ? Math.min(existing.tokenCreatedAt, rawCreatedAt)
            : rawCreatedAt;
        }
        // 隔离层每次发送的都是后台当前严格链上快照，必须替换而不是累积，
        // 否则已过期的接收方会永久留在候选集合中。
        existing.officialWallets = officialWallets;
        continue;
      }
      radarCandidates.set(token, {
        token,
        symbol,
        name,
        baseUrl: lastGmgnApiUrl,
        firstSeenAt: now,
        lastSeenAt: now,
        nextScanAt: now,
        inFlight: false,
        pending: false,
        lastError: "",
        errorCount: 0,
        priority: "official-chain-transfer",
        tokenMarketCapUsd: raw?.tokenMarketCapUsd != null && Number.isFinite(Number(raw.tokenMarketCapUsd))
          ? Math.max(0, Number(raw.tokenMarketCapUsd))
          : null,
        tokenCreatedAt: normalizeTokenCreatedAt(raw?.tokenCreatedAt),
        officialWallets
      });
    }
    trimRadarCandidates();
    window.setTimeout(pumpRadarQueue, 0);
  }

  function isHolderListRequest(url) {
    if (!HOLDER_CANDIDATE_URL_PATTERN.test(url) || HOLDER_NON_LIST_URL_PATTERN.test(url)) return false;
    try {
      const parsed = new URL(url, location.href);
      const token = currentTokenAddress();
      return !token || parsed.href.toLowerCase().includes(token);
    } catch {
      return false;
    }
  }

  function looksLikeHolder(item) {
    return Boolean(item && typeof item === "object" && !Array.isArray(item)
      && typeof item.address === "string"
      && Object.hasOwn(item, "amount_percentage"));
  }

  function findLargestHolderList(payload) {
    let best = [];
    const seen = new Set();

    function visit(value, depth) {
      if (!value || depth > 7 || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);

      if (Array.isArray(value)) {
        const holders = value.filter(looksLikeHolder);
        if (holders.length > best.length) best = holders;
        for (const item of value.slice(0, 6)) visit(item, depth + 1);
        return;
      }

      for (const child of Object.values(value)) visit(child, depth + 1);
    }

    visit(payload, 0);
    return best;
  }

  function normalizeEvmAddress(value) {
    const normalized = normalizeText(value).toLowerCase();
    return /^0x[0-9a-f]{40}$/.test(normalized) ? normalized : "";
  }

  function normalizeTxHash(value) {
    const normalized = normalizeText(value).toLowerCase();
    return /^0x[0-9a-f]{64}$/.test(normalized) ? normalized : "";
  }

  function transferInRecords(item) {
    const values = [
      item?.token_transfer_in,
      item?.tokenTransferIn,
      item?.last_token_transfer_in,
      item?.lastTokenTransferIn
    ];
    const latest = item?.token_transfer ?? item?.tokenTransfer;
    if (latest && typeof latest === "object") {
      const type = normalizeText(latest.type).toLowerCase().replace(/[-\s]+/g, "_");
      if (/^(?:transfer_in|token_transfer_in|receive|received|in)$/.test(type)) values.push(latest);
    }
    return values.flatMap((value) => Array.isArray(value) ? value : [value])
      .filter((value) => value && typeof value === "object");
  }

  function hasTransferInHint(item, records) {
    if (records.length) return true;
    return item?.transfer_in === true || item?.transferIn === true;
  }

  function isLiquidityPoolHolder(item) {
    // GMGN 当前 Top100 对 AMM 池使用 addr_type=2，并同时给出 exchange。
    // 先使用这些结构化字段，避免 Pancake V2/V3 池被当成普通钱包。
    if (numericValue(item?.addr_type ?? item?.addrType) === 2) return true;
    if (normalizeText(item?.exchange) && numericValue(item?.addr_type ?? item?.addrType) !== 0) return true;
    const values = [
      item?.name,
      item?.label,
      item?.address_label,
      item?.addressLabel,
      item?.entity,
      item?.entity_name,
      item?.entityName,
      item?.wallet_name,
      item?.walletName,
      item?.contract_name,
      item?.contractName,
      item?.holder_type,
      item?.holderType,
      item?.type
    ].flatMap((value) => Array.isArray(value) ? value : [value]);
    const labels = values.map(normalizeText).filter(Boolean);
    return labels.some((label) => {
      const normalized = label.replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();
      return /^(?:pancake(?:swap)?|uniswap|sushiswap|apeswap|biswap|thena|aerodrome)\s*(?:v\d+)?(?:\s+(?:lp|pool|pair))?$/i.test(normalized)
        || /(?:^|\s)(?:liquidity|amm|dex)\s+(?:pool|pair)(?:\s|$)/i.test(normalized)
        || /(?:^|\s)(?:pool|pair)\s+(?:contract|address)(?:\s|$)/i.test(normalized)
        || /(?:^|\s)lp(?:\s|$)/i.test(normalized);
    });
  }

  function fomoEvidence(item, token, stateKey) {
    if (!normalizeEvmAddress(token) || (!isRadarStateKey(stateKey) && !/^\/bsc\/(?:token|pair)\//i.test(location.pathname))) {
      return { status: false, sourceAddress: "", txHash: "", marker: false, pending: false };
    }

    const records = transferInRecords(item);
    let txHash = "";
    for (const record of records) {
      txHash ||= normalizeTxHash(
        record.tx_hash
          ?? record.txHash
          ?? record.transaction_hash
          ?? record.transactionHash
          ?? record.txn_hash
      );
    }

    // Top100 行只用于发现当前持仓候选。它可能只带最近一条转入、缺少接收方
    // 或缺少当前代币地址，所以即使来源看起来是官方地址也绝不直接确认。
    // 最终结果必须由 wallet_activity 中 event/token/to/from 四项精确匹配。
    return {
      status: null,
      sourceAddress: "",
      txHash,
      marker: false,
      pending: true
    };
  }

  function activityCacheKey(token, wallet) {
    return `${token}:${wallet}`;
  }

  function cachedActivityEvidence(token, wallet) {
    const key = activityCacheKey(token, wallet);
    const cached = activityCache.get(key);
    if (!cached || cached.expiresAt <= Date.now()) {
      if (cached) activityCache.delete(key);
      return null;
    }
    return cached;
  }

  function activityObjects(payload) {
    const objects = [];
    const seen = new Set();
    function visit(value, depth) {
      if (!value || depth > 7 || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        for (const item of value) visit(item, depth + 1);
        return;
      }
      objects.push(value);
      for (const child of Object.values(value)) visit(child, depth + 1);
    }
    visit(payload, 0);
    return objects;
  }

  function activityList(payload) {
    const seen = new Set();
    function visit(value, depth) {
      if (!value || depth > 6 || typeof value !== "object" || seen.has(value)) return null;
      seen.add(value);
      if (!Array.isArray(value)) {
        for (const [key, child] of Object.entries(value)) {
          if (/^(?:activities|activity_list|activityList|list)$/.test(key) && Array.isArray(child)) return child;
        }
        for (const child of Object.values(value)) {
          const found = visit(child, depth + 1);
          if (found) return found;
        }
      }
      return null;
    }
    return visit(payload, 0);
  }

  function activityType(item) {
    return normalizeText(
      item?.event_type
        ?? item?.eventType
        ?? item?.activity_type
        ?? item?.activityType
        ?? item?.type
    ).toLowerCase().replace(/[-\s]+/g, "_");
  }

  function activityTokenAddress(item) {
    return normalizeEvmAddress(
      item?.token?.address
        ?? item?.token_address
        ?? item?.tokenAddress
        ?? item?.contract_address
        ?? item?.contractAddress
    );
  }

  function positiveNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
  }

  function activityTimestampMs(item) {
    let value = Number(
      item?.timestamp
        ?? item?.time
        ?? item?.block_timestamp
        ?? item?.blockTimestamp
        ?? item?.created_at
        ?? item?.createdAt
    );
    if (!Number.isFinite(value) || value <= 0) return null;
    if (value < 1e12) value *= 1000;
    return value;
  }

  function officialTransferEntry(item) {
    const entryPriceUsd = positiveNumber(item?.price_usd ?? item?.priceUsd);
    const totalSupply = positiveNumber(
      item?.token?.total_supply
        ?? item?.token?.totalSupply
        ?? item?.total_supply
        ?? item?.totalSupply
    );
    return {
      entryAt: activityTimestampMs(item),
      entryPriceUsd,
      totalSupply,
      entryMarketCapUsd: entryPriceUsd != null && totalSupply != null
        ? entryPriceUsd * totalSupply
        : null,
      tokenAmount: positiveNumber(item?.token_amount ?? item?.tokenAmount),
      txHash: normalizeTxHash(
        item?.tx_hash
          ?? item?.txHash
          ?? item?.transaction_hash
          ?? item?.transactionHash
      )
    };
  }

  function activityNextCursor(payload) {
    const roots = [payload, payload?.data, payload?.result]
      .filter((value) => value && typeof value === "object");
    for (const root of roots) {
      const value = root.next ?? root.cursor ?? root.next_cursor ?? root.nextCursor;
      if (typeof value !== "string" && typeof value !== "number") continue;
      const normalized = normalizeText(value);
      if (normalized && normalized !== "0" && normalized.toLowerCase() !== "null") return normalized;
    }
    return "";
  }

  function activityPageEvidence(payload, token, wallet) {
    let sawTransferIn = false;
    const matches = [];
    const list = activityList(payload);
    if (!list) return null;
    for (const item of activityObjects(list)) {
      const type = activityType(item);
      if (!/^(?:transfer_in|transferin|token_transfer_in|receive|received)$/.test(type)) continue;
      const itemToken = activityTokenAddress(item);
      if (itemToken !== token) continue;
      const toAddress = normalizeEvmAddress(item?.to_address ?? item?.toAddress ?? item?.to);
      if (toAddress !== wallet) continue;
      sawTransferIn = true;
      const sourceAddress = normalizeEvmAddress(
        item?.from_address
          ?? item?.fromAddress
          ?? item?.source_address
          ?? item?.sourceAddress
          ?? item?.from
      );
      if (sourceAddress !== FOMO_OFFICIAL_SOURCE) continue;
      matches.push(officialTransferEntry(item));
    }
    return { sawTransferIn, matches };
  }

  function activityRequestUrl(baseUrl, wallet, token, cursor = "") {
    const url = new URL(FOMO_ACTIVITY_PATH, gmgnApiOrigin(baseUrl));
    for (const type of FOMO_ACTIVITY_TYPES) url.searchParams.append("type", type);
    url.searchParams.set("wallet", wallet);
    url.searchParams.set("token", token);
    url.searchParams.set("limit", String(FOMO_ACTIVITY_LIMIT));
    if (cursor) url.searchParams.set("cursor", cursor);
    try {
      const source = new URL(baseUrl, location.href);
      for (const key of GMGN_COMMON_QUERY_KEYS) {
        const value = source.searchParams.get(key);
        if (value) url.searchParams.set(key, value);
      }
    } catch {
      // GMGN 的通用参数不是必填项；同源 Cookie 仍随请求发送。
    }
    return url.href;
  }

  function officialActivityResult(officialTransfers, historyComplete) {
    const earliest = [...officialTransfers].sort((left, right) => {
      const leftAt = Number(left.entryAt) || Number.POSITIVE_INFINITY;
      const rightAt = Number(right.entryAt) || Number.POSITIVE_INFINITY;
      return leftAt - rightAt;
    })[0];
    return {
      status: true,
      sourceAddress: FOMO_OFFICIAL_SOURCE,
      txHash: earliest.txHash,
      source: "gmgn-wallet-activity",
      entryAt: earliest.entryAt,
      entryPriceUsd: earliest.entryPriceUsd,
      entryMarketCapUsd: earliest.entryMarketCapUsd,
      totalSupply: earliest.totalSupply,
      tokenAmount: earliest.tokenAmount,
      officialTransferCount: officialTransfers.length,
      historyComplete,
      // 精确来源一经命中即可确认 FOMO 身份；只有自然翻到历史末页，才把
      // 首次进场价格/市值标为完整，可用于后续收益统计。
      entryComplete: historyComplete
        && earliest.entryAt != null
        && earliest.entryPriceUsd != null
        && earliest.entryMarketCapUsd != null
    };
  }

  async function queryGmgnActivity(baseUrl, wallet, token, onVerified) {
    if (typeof originalFetch !== "function") throw new Error("GMGN fetch unavailable");
    let cursor = "";
    let sawTransferIn = false;
    let historyComplete = false;
    let provisionalSent = false;
    const officialTransfers = [];
    for (let page = 0; page < FOMO_ACTIVITY_MAX_PAGES; page += 1) {
      const response = await originalFetch.call(window, activityRequestUrl(baseUrl, wallet, token, cursor), {
        method: "GET",
        credentials: "include",
        cache: "no-store"
      });
      if (!response.ok) throw new Error(`GMGN wallet activity HTTP ${response.status}`);
      const payload = await response.json();
      const evidence = activityPageEvidence(payload, token, wallet);
      const apiCode = payload?.code;
      if ((apiCode != null && Number(apiCode) !== 0) || !evidence) {
        throw new Error("GMGN wallet activity invalid response");
      }
      sawTransferIn ||= evidence.sawTransferIn;
      officialTransfers.push(...evidence.matches);
      const next = activityNextCursor(payload);
      // 当前页只要出现精确四元组（当前 CA、当前钱包、transferIn、官方
      // 来源），身份核验已经完成。立即回传给页面，不再让正式统计等待
      // 活跃钱包的全部历史分页；后续分页仍继续补全首次进场行情。
      if (officialTransfers.length && !provisionalSent) {
        provisionalSent = true;
        try {
          onVerified?.(officialActivityResult(officialTransfers, !next));
        } catch {
          // 预核验回调只负责提速，不能影响后续历史补全。
        }
      }
      if (!next) {
        historyComplete = true;
        break;
      }
      if (next === cursor) break;
      cursor = next;
    }

    if (officialTransfers.length) return officialActivityResult(officialTransfers, historyComplete);

    // 分页没有自然结束时不能证明“没有官方转入”；保持核验中，防止漏页
    // 被误判为普通钱包。只有完整查完且零命中才返回 false。
    if (!historyComplete) {
      return {
        status: null,
        sourceAddress: "",
        txHash: "",
        source: "gmgn-wallet-activity-incomplete",
        historyComplete: false,
        entryComplete: false
      };
    }
    return {
      status: false,
      sourceAddress: "",
      txHash: "",
      source: sawTransferIn ? "gmgn-wallet-activity" : "gmgn-wallet-activity-empty",
      historyComplete: true,
      entryComplete: false
    };
  }

  function applyActivityEvidence(route, token, wallet, result) {
    const state = states.get(route);
    if (!state || state.token !== token) return;
    const current = state.wallets.get(wallet);
    if (!current || current.noBuy !== true || current.excludedLiquidityPool === true) return;
    // 精确官方来源已经命中后，后续历史补全的超时/分页异常只能影响首次
    // 进场行情完整度，不能把已确认身份重新打回“待核验”。
    if (current.status === true
      && normalizeEvmAddress(current.sourceAddress) === FOMO_OFFICIAL_SOURCE
      && current.verificationSource === CHAIN_TOP100_VERIFICATION_SOURCE
      && result?.status !== true) {
      current.pending = false;
      scheduleHolderStatePost(route);
      return;
    }
    current.status = result.status;
    current.sourceAddress = result.sourceAddress || current.sourceAddress || "";
    current.txHash = result.txHash || current.txHash || "";
    current.pending = false;
    current.verificationSource = result.source;
    current.entryAt = result.entryAt ?? current.entryAt ?? null;
    current.entryPriceUsd = result.entryPriceUsd ?? current.entryPriceUsd ?? null;
    current.entryMarketCapUsd = result.entryMarketCapUsd ?? current.entryMarketCapUsd ?? null;
    current.totalSupply = result.totalSupply ?? current.totalSupply ?? null;
    current.tokenAmount = result.tokenAmount ?? current.tokenAmount ?? null;
    current.officialTransferCount = result.officialTransferCount ?? current.officialTransferCount ?? 0;
    current.historyComplete = result.historyComplete === true;
    current.entryComplete = result.entryComplete === true;
    scheduleHolderStatePost(route);
  }

  function runActivityQueue() {
    while (activeActivityRequests < FOMO_ACTIVITY_CONCURRENCY && activityQueue.length) {
      const task = activityQueue.shift();
      if (!task || activityTasks.get(task.cacheKey) !== task) continue;
      activeActivityRequests += 1;
      queryGmgnActivity(task.baseUrl, task.wallet, task.token, (result) => {
        for (const route of task.routes) applyActivityEvidence(route, task.token, task.wallet, result);
      })
        .then((result) => {
          const ttl = result.status === true ? FOMO_ACTIVITY_TRUE_TTL_MS : FOMO_ACTIVITY_FALSE_TTL_MS;
          activityCache.set(task.cacheKey, { ...result, expiresAt: Date.now() + ttl });
          for (const route of task.routes) applyActivityEvidence(route, task.token, task.wallet, result);
        })
        .catch(() => {
          const result = {
            status: null,
            sourceAddress: "",
            txHash: "",
            source: "gmgn-wallet-activity-error",
            expiresAt: Date.now() + FOMO_ACTIVITY_ERROR_TTL_MS
          };
          activityCache.set(task.cacheKey, result);
          for (const route of task.routes) applyActivityEvidence(route, task.token, task.wallet, result);
        })
        .finally(() => {
          activityTasks.delete(task.cacheKey);
          activeActivityRequests -= 1;
          runActivityQueue();
        });
    }
  }

  function scheduleActivityVerification(route, baseUrl, token, wallet) {
    const cached = cachedActivityEvidence(token, wallet);
    if (cached) {
      applyActivityEvidence(route, token, wallet, cached);
      return;
    }
    const cacheKey = activityCacheKey(token, wallet);
    const existing = activityTasks.get(cacheKey);
    if (existing) {
      existing.routes.add(route);
      return;
    }
    const task = { cacheKey, baseUrl, token, wallet, routes: new Set([route]) };
    activityTasks.set(cacheKey, task);
    activityQueue.push(task);
    runActivityQueue();
  }

  function percentageValue(item) {
    const value = Number(item?.amount_percentage);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  function numericValue(value) {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value !== "string") return null;
    const normalized = value.replace(/,/g, "").trim();
    if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(normalized)) return null;
    const number = Number(normalized);
    return Number.isFinite(number) ? number : null;
  }

  function hasPositiveHolding(item) {
    // balance/amount 是最直接的当前余额；若接口没有这些字段，再使用持仓比例。
    for (const field of ["balance", "amount", "amount_cur"]) {
      const value = numericValue(item?.[field]);
      if (value != null) return value > 0;
    }
    const percentage = numericValue(item?.amount_percentage);
    return percentage == null || percentage > 0;
  }

  function noBuyActivity(item) {
    // 只采用 GMGN 的买入交易/金额字段；FOMO 标签、名称、图标都不参与。
    // 字段缺失代表未知，不能把未知地址先算作“没有买入”。
    const fields = [
      "buy_tx_count",
      "buy_tx_count_cur",
      "history_buy_tx_count",
      "buy_volume",
      "buy_volume_cur",
      "history_bought_cost",
      "current_buy_amount",
      "buy_amount",
      "buy_amount_cur"
    ];
    let known = false;
    for (const field of fields) {
      const value = numericValue(item?.[field]);
      if (value == null) continue;
      known = true;
      if (value > 0) return false;
    }
    return known ? true : null;
  }

  function firstNumericField(item, fields) {
    for (const field of fields) {
      const value = numericValue(item?.[field]);
      if (value != null) return value;
    }
    return null;
  }

  function median(values) {
    const sorted = values.filter((value) => Number.isFinite(value) && value > 0).sort((left, right) => left - right);
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function holderMarketSnapshot(holders) {
    const marketCaps = [];
    const prices = [];

    for (const holder of holders) {
      const percentage = percentageValue(holder);
      const usdValue = firstNumericField(holder, ["usd_value", "usdValue", "amount_usd", "amountUsd", "value_usd", "valueUsd"]);
      if (percentage > 0 && usdValue > 0) marketCaps.push(usdValue / percentage);

      // amount_cur/amount 通常是 GMGN 已按代币精度换算后的余额；不使用可能为
      // 原始 uint256 的 balance，避免把价格算小 10^18 倍。
      const tokenAmount = firstNumericField(holder, ["amount_cur", "amountCur", "amount"]);
      if (tokenAmount > 0 && usdValue > 0) prices.push(usdValue / tokenAmount);
    }

    return {
      tokenMarketCapUsd: median(marketCaps),
      tokenPriceUsd: median(prices)
    };
  }

  function responseLimit(url) {
    try {
      const value = Number(new URL(url, location.href).searchParams.get("limit"));
      return Number.isInteger(value) && value > 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  function isUnfilteredRequest(url) {
    try {
      const parsed = new URL(url, location.href);
      const tag = normalizeText(parsed.searchParams.get("tag")).toLowerCase();
      return !tag || tag === "all";
    } catch {
      return true;
    }
  }

  function isFirstHolderPageRequest(url) {
    try {
      const parsed = new URL(url, location.href);
      const offset = normalizeText(parsed.searchParams.get("offset"));
      const page = normalizeText(parsed.searchParams.get("page"));
      const cursor = normalizeText(parsed.searchParams.get("cursor"));
      if (cursor) return false;
      if (offset && offset !== "0") return false;
      if (page && page !== "0" && page !== "1") return false;
      return true;
    } catch {
      return false;
    }
  }

  function fullHolderUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      parsed.searchParams.set("limit", "100");
      if (parsed.searchParams.has("offset")) parsed.searchParams.set("offset", "0");
      if (parsed.searchParams.has("page")) parsed.searchParams.set("page", "1");
      parsed.searchParams.delete("cursor");
      return parsed.href;
    } catch {
      return "";
    }
  }

  function rememberHolderRequest(url) {
    const refreshUrl = fullHolderUrl(url);
    if (!refreshUrl || !isHolderListRequest(refreshUrl)) return;
    const template = holderPathTemplate(refreshUrl);
    if (template && /\/bsc\//i.test(template)) radarHolderPathPreferences.set("bsc", template);
    holderRefreshUrl = refreshUrl;
    holderRefreshRoute = routeKey();
  }

  function holderStateSnapshot(state) {
    let fomoCount = 0;
    let fomoShare = 0;
    let shareKnown = true;
    let unresolved = 0;
    let activityChecking = false;
    const holders = [];
    for (const wallet of state.wallets.values()) {
      if (wallet.status == null && wallet.noBuy === true && wallet.excludedLiquidityPool !== true) unresolved += 1;
      if (wallet.status == null && wallet.pending === true) activityChecking = true;
      if (wallet.status !== true || wallet.noBuy !== true || wallet.excludedLiquidityPool === true) continue;
      fomoCount += 1;
      if (wallet.percentage == null) shareKnown = false;
      else fomoShare += wallet.percentage;
    }
    const scanned = state.wallets.size;
    const complete = state.dataComplete && unresolved === 0;
    for (const [address, wallet] of state.wallets) {
      holders.push({
        address,
        percentage: wallet.percentage,
        sourceAddress: wallet.sourceAddress,
        txHash: wallet.txHash,
        marker: wallet.marker === true,
        pending: wallet.pending === true,
        noBuy: wallet.noBuy === true,
        excludedLiquidityPool: wallet.excludedLiquidityPool === true,
        verificationSource: wallet.verificationSource || "",
        entryAt: wallet.entryAt,
        entryPriceUsd: wallet.entryPriceUsd,
        entryMarketCapUsd: wallet.entryMarketCapUsd,
        totalSupply: wallet.totalSupply,
        tokenAmount: wallet.tokenAmount,
        officialTransferCount: wallet.officialTransferCount || 0,
        historyComplete: wallet.historyComplete === true,
        entryComplete: wallet.entryComplete === true,
        status: wallet.status
      });
    }
    return {
      identification: unresolved === 0 ? "official-token-transfer-in" : "official-token-transfer-candidates",
      verificationSource: unresolved === 0 ? "gmgn-wallet-activity" : "gmgn-wallet-activity-pending",
      gmgnActivityChecking: unresolved > 0 && activityChecking,
      officialSourceAddress: FOMO_OFFICIAL_SOURCE,
      fomoCount,
      fomoShare: shareKnown ? fomoShare : null,
      scanned,
      complete,
      dataComplete: state.dataComplete,
      unresolved,
      requestedLimit: state.requestedLimit,
      tokenMarketCapUsd: state.tokenMarketCapUsd,
      tokenPriceUsd: state.tokenPriceUsd,
      holders
    };
  }

  function postHolderState(key) {
    const state = states.get(key);
    if (!state) return;
    window.postMessage({
      type: HOLDER_MESSAGE_TYPE,
      routeKey: key,
      ...holderStateSnapshot(state)
    }, location.origin);
  }

  function postRadarState(key) {
    if (!isBscRadarPage()) return;
    const state = states.get(key);
    const candidate = radarCandidates.get(state?.token || "");
    if (!state || !candidate) return;
    const snapshot = holderStateSnapshot(state);
    const now = Date.now();
    let recentCount = 0;
    let recentShare = 0;
    let recentShareKnown = true;
    let incompleteEntryCount = 0;
    for (const holder of snapshot.holders) {
      if (holder.status !== true || holder.noBuy !== true || holder.excludedLiquidityPool === true) continue;
      if (holder.historyComplete !== true) incompleteEntryCount += 1;
      const entryAt = Number(holder.entryAt);
      if (!Number.isFinite(entryAt) || entryAt <= 0 || entryAt > now + 300000 || now - entryAt > FOMO_RADAR_WINDOW_MS) continue;
      recentCount += 1;
      const percentage = Number(holder.percentage);
      if (!Number.isFinite(percentage) || percentage < 0) recentShareKnown = false;
      else recentShare += percentage;
    }

    candidate.pending = snapshot.unresolved > 0 && snapshot.gmgnActivityChecking === true;
    if (snapshot.complete) {
      candidate.pending = false;
      candidate.nextScanAt = now + radarRescanDelay(state.token);
      candidate.lastError = "";
    } else if (snapshot.unresolved > 0 && snapshot.gmgnActivityChecking !== true) {
      candidate.pending = false;
      candidate.nextScanAt = now + FOMO_RADAR_RETRY_INTERVAL_MS;
    }

    window.postMessage({
      type: FOMO_RADAR_MESSAGE_TYPE,
      chain: "bsc",
      token: state.token,
      symbol: candidate.symbol,
      name: candidate.name,
      observedAt: now,
      recentWindowMs: FOMO_RADAR_WINDOW_MS,
      recentCount,
      recentShare: recentShareKnown ? recentShare : null,
      incompleteEntryCount,
      ...snapshot,
      tokenMarketCapUsd: snapshot.tokenMarketCapUsd ?? candidate.tokenMarketCapUsd ?? null,
      tokenCreatedAt: candidate.tokenCreatedAt ?? null
    }, location.origin);
    window.setTimeout(pumpRadarQueue, 0);
  }

  function postState(key) {
    if (isRadarStateKey(key)) postRadarState(key);
    else postHolderState(key);
  }

  function scheduleHolderStatePost(key, delay = 35) {
    if (statePostTimers.has(key)) return;
    const timer = window.setTimeout(() => {
      statePostTimers.delete(key);
      postState(key);
    }, delay);
    statePostTimers.set(key, timer);
  }

  function publishHolderPayload(key, token, url, payload, allowedWallets = null) {
    const holders = findLargestHolderList(payload);
    if (!holders.length) return false;

    const allowed = allowedWallets instanceof Map
      ? allowedWallets
      : (allowedWallets instanceof Set
          ? new Map([...allowedWallets].map((address) => [normalizeEvmAddress(address), {}]).filter(([address]) => address))
          : (Array.isArray(allowedWallets)
              ? new Map(allowedWallets.map((wallet) => {
                  const address = normalizeEvmAddress(wallet?.address ?? wallet);
                  return [address, typeof wallet === "object" && wallet ? wallet : {}];
                }).filter(([address]) => address))
              : null));

    const marketSnapshot = holderMarketSnapshot(holders);
    const previous = states.get(key);
    const limit = responseLimit(url);
    // limit=100 的第一页是当前 Top100 的完整快照，必须替换旧状态。
    // GMGN 某些版本固定携带 page=1；旧逻辑把它误当成分页增量，导致
    // 已消失的 FOMO 标签永久累积，统计只能增不能减。
    const startsFresh = !previous || (isFirstHolderPageRequest(url)
      && (limit >= 100 || holders.length >= previous.wallets.size));
    const wallets = startsFresh ? new Map() : new Map(previous.wallets);

    for (const holder of holders) {
      const address = normalizeEvmAddress(holder.address);
      if (!address || !hasPositiveHolding(holder)) continue;
      // 后台链上监听已经精确确认“官方地址 -> 接收方”。雷达只核验这些
      // 接收方与当前 GMGN Top100 的交集，不能把整个 Top100 都排队查询。
      if (allowed && !allowed.has(address)) continue;
      const chainCandidate = allowed?.get(address) || null;
      const nextPercentage = percentageValue(holder);
      const current = wallets.get(address) || previous?.wallets.get(address);
      const currentNoBuy = noBuyActivity(holder);
      // “没有买入”必须由本次 Top100 响应的结构化字段明确证明。字段缺失时
      // 立即降级为未知，即使旧快照曾为 0 也不能沿用，防止钱包新买入后因
      // 简化响应缺字段而继续被统计。
      const noBuy = currentNoBuy;
      const excludedLiquidityPool = isLiquidityPoolHolder(holder) || current?.excludedLiquidityPool === true;
      const evidence = excludedLiquidityPool || noBuy === false
        ? { status: false, sourceAddress: "", txHash: "", marker: false, pending: false }
        : (noBuy === true
            ? fomoEvidence(holder, token, key)
            : { status: null, sourceAddress: "", txHash: "", marker: false, pending: false });
      const keepCurrentEvidence = evidence.status == null && current?.status != null;
      const cached = noBuy === true && !excludedLiquidityPool ? cachedActivityEvidence(token, address) : null;
      const strictChainTop100 = Boolean(chainCandidate && noBuy === true && !excludedLiquidityPool);
      const resolvedStatus = evidence.status === true || strictChainTop100
        ? true
        : (cached?.status ?? (keepCurrentEvidence ? current.status : evidence.status));
      wallets.set(address, {
        // GMGN 会在同一详情页先后返回富数据和简化数据。简化响应缺少
        // token_transfer_in 时只能表示“未知”，不能把已确认的官方来源覆盖成 false。
        status: resolvedStatus,
        sourceAddress: strictChainTop100
          ? FOMO_OFFICIAL_SOURCE
          : (evidence.status === true
              ? evidence.sourceAddress
              : (cached?.sourceAddress || (keepCurrentEvidence ? current.sourceAddress : evidence.sourceAddress))),
        txHash: cached?.txHash || evidence.txHash || chainCandidate?.txHash || current?.txHash || "",
        marker: evidence.marker || (keepCurrentEvidence && current?.marker === true),
        pending: noBuy === true && !excludedLiquidityPool && resolvedStatus == null,
        verificationSource: strictChainTop100
          ? CHAIN_TOP100_VERIFICATION_SOURCE
          : (evidence.status === true
              ? "gmgn-top-holder"
              : (cached?.source || current?.verificationSource || "")),
        entryAt: cached?.entryAt ?? chainCandidate?.entryAt ?? current?.entryAt ?? null,
        entryPriceUsd: cached?.entryPriceUsd ?? current?.entryPriceUsd ?? null,
        entryMarketCapUsd: cached?.entryMarketCapUsd ?? current?.entryMarketCapUsd ?? null,
        totalSupply: cached?.totalSupply ?? current?.totalSupply ?? null,
        tokenAmount: cached?.tokenAmount ?? current?.tokenAmount ?? null,
        officialTransferCount: cached?.officialTransferCount
          ?? (strictChainTop100 ? 1 : null)
          ?? current?.officialTransferCount
          ?? 0,
        historyComplete: cached?.historyComplete === true || current?.historyComplete === true,
        entryComplete: cached?.entryComplete === true || current?.entryComplete === true,
        noBuy,
        excludedLiquidityPool,
        percentage: nextPercentage ?? current?.percentage ?? null
      });
    }

    const scanned = wallets.size;
    const dataComplete = scanned >= 100 || limit >= 100;
    states.set(key, {
      wallets,
      token,
      dataComplete,
      requestedLimit: limit,
      tokenMarketCapUsd: marketSnapshot.tokenMarketCapUsd,
      tokenPriceUsd: marketSnapshot.tokenPriceUsd
    });
    postState(key);
    for (const [address, wallet] of wallets) {
      if (wallet.noBuy !== true || wallet.excludedLiquidityPool === true) continue;
      if (wallet.status === true && wallet.verificationSource !== CHAIN_TOP100_VERIFICATION_SOURCE) continue;
      if (wallet.status === true && wallet.historyComplete === true) continue;
      scheduleActivityVerification(key, url, token, address);
    }
    return true;
  }

  function publish(url, payload) {
    if (!isHolderListRequest(url) || !isUnfilteredRequest(url)) return false;
    const token = currentTokenAddress();
    if (!token) return false;
    return publishHolderPayload(routeKey(), token, url, payload);
  }

  function holderPathTemplate(url) {
    try {
      const parsed = new URL(url, location.href);
      const match = parsed.pathname.match(/^(.*\/bsc\/)(0x[0-9a-f]{40})(\/?.*)$/i);
      if (!match || !/holder/i.test(parsed.pathname)) return "";
      return `${parsed.origin}${match[1]}{token}${match[3]}${parsed.search}`;
    } catch {
      return "";
    }
  }

  function radarHolderUrls(candidate) {
    const templates = [
      radarHolderPathPreferences.get("bsc"),
      ...FOMO_RADAR_HOLDER_PATHS
    ].filter(Boolean);
    const unique = [...new Set(templates)];
    const apiOrigin = gmgnApiOrigin(candidate.baseUrl || lastGmgnApiUrl);
    return unique.map((template) => {
      const url = new URL(template.replace("{token}", candidate.token), apiOrigin);
      url.searchParams.set("limit", "100");
      url.searchParams.set("tag", "All");
      try {
        const source = new URL(candidate.baseUrl || lastGmgnApiUrl, location.href);
        for (const key of GMGN_COMMON_QUERY_KEYS) {
          const value = source.searchParams.get(key);
          if (value) url.searchParams.set(key, value);
        }
      } catch {
        // 同源 Cookie 足以访问公开行情；通用参数只在已捕获时复制。
      }
      return url.href;
    });
  }

  async function fetchRadarHolderPayload(candidate) {
    if (typeof originalFetch !== "function") throw new Error("GMGN fetch unavailable");
    let lastError = null;
    const errors = [];
    for (const url of radarHolderUrls(candidate)) {
      try {
        const response = await originalFetch.call(window, url, {
          method: "GET",
          credentials: "include",
          cache: "no-store"
        });
        if (!response.ok) throw new Error(`Holder radar HTTP ${response.status}`);
        const payload = await response.json();
        if (payload?.code != null && Number(payload.code) !== 0) throw new Error("Holder radar API rejected");
        if (!findLargestHolderList(payload).length) throw new Error("Holder radar list missing");
        const template = holderPathTemplate(url);
        if (template) radarHolderPathPreferences.set("bsc", template);
        return { url, payload };
      } catch (error) {
        lastError = error;
        errors.push(error);
      }
    }
    // 一个候选会尝试两个 GMGN 持有人路径。如果首个路径已经明确返回
    // 429/403，不能被备用路径后续的普通 404 覆盖，否则界面会丢失真正原因。
    const prioritized = errors.find((error) => holderRadarErrorType(error) === "holder-rate-limited")
      || errors.find((error) => holderRadarErrorType(error) === "holder-access-denied")
      || errors.find((error) => holderRadarErrorType(error) === "holder-api-rejected");
    throw prioritized || lastError || new Error("Holder radar unavailable");
  }

  function holderRadarErrorType(error) {
    const message = normalizeText(error?.message || error).toLowerCase();
    if (/http\s*429|too many requests|rate.?limit/.test(message)) return "holder-rate-limited";
    if (/http\s*(?:401|403)|unauthorized|forbidden/.test(message)) return "holder-access-denied";
    if (/list missing/.test(message)) return "holder-list-pending";
    if (/api rejected/.test(message)) return "holder-api-rejected";
    if (/failed to fetch|network|load failed|timeout|timed out/.test(message)) return "holder-network-error";
    return "holder-api-unavailable";
  }

  async function scanRadarCandidate(candidate) {
    candidate.inFlight = true;
    activeRadarScans += 1;
    try {
      const { url, payload } = await fetchRadarHolderPayload(candidate);
      candidate.lastScannedAt = Date.now();
      candidate.pending = true;
      candidate.errorCount = 0;
      if (!publishHolderPayload(
        radarStateKey(candidate.token),
        candidate.token,
        url,
        payload,
        candidate.officialWallets
      )) {
        throw new Error("Holder radar payload ignored");
      }
    } catch (error) {
      candidate.pending = false;
      candidate.lastError = normalizeText(error?.message || error);
      const errorType = holderRadarErrorType(error);
      candidate.errorCount = Math.min(4, Math.max(1, Number(candidate.errorCount) + 1));
      const retryBase = errorType === "holder-rate-limited" ? 15000 : FOMO_RADAR_RETRY_INTERVAL_MS;
      const retryCap = errorType === "holder-rate-limited" ? 60000 : 30000;
      candidate.nextScanAt = Date.now() + Math.min(retryCap, retryBase * (2 ** (candidate.errorCount - 1)));
      window.postMessage({
        type: FOMO_RADAR_MESSAGE_TYPE,
        chain: "bsc",
        token: candidate.token,
        symbol: candidate.symbol,
        name: candidate.name,
        observedAt: Date.now(),
        complete: false,
        dataComplete: false,
        unresolved: 0,
        fomoCount: null,
        fomoShare: null,
        recentCount: null,
        recentShare: null,
        tokenMarketCapUsd: candidate.tokenMarketCapUsd ?? null,
        tokenCreatedAt: candidate.tokenCreatedAt ?? null,
        error: errorType,
        errorReason: candidate.lastError
      }, location.origin);
    } finally {
      candidate.inFlight = false;
      activeRadarScans -= 1;
      window.setTimeout(pumpRadarQueue, 0);
    }
  }

  function pumpRadarQueue() {
    if (!isBscRadarPage() || document.visibilityState === "hidden") return;
    trimRadarCandidates();
    const now = Date.now();
    const pendingStates = [...radarCandidates.values()].filter((candidate) => candidate.pending === true).length;
    let capacity = Math.max(0, FOMO_RADAR_MAX_PENDING_STATES - pendingStates - activeRadarScans);
    if (!capacity) return;
    const ready = [...radarCandidates.values()]
      .filter((candidate) => (
        !candidate.inFlight
        && !candidate.pending
        && candidate.nextScanAt <= now
        && (candidate.priority !== "official-chain-transfer" || candidate.officialWallets?.size > 0)
      ))
      .sort((left, right) => (
        Number(right.priority === "official-chain-transfer") - Number(left.priority === "official-chain-transfer")
        || left.nextScanAt - right.nextScanAt
        || right.lastSeenAt - left.lastSeenAt
      ));
    for (const candidate of ready) {
      if (!capacity || activeRadarScans >= 2) break;
      capacity -= 1;
      scanRadarCandidate(candidate).catch(() => {});
    }
  }

  function normalizeFieldName(value) {
    return String(value || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[-\s]+/g, "_")
      .toLowerCase();
  }

  function normalizeActionValue(value) {
    return normalizeText(value)
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[./]+/g, "_")
      .toLowerCase();
  }

  function actionFromValue(value) {
    if (value == null || typeof value === "object") return null;
    const normalized = normalizeActionValue(value);
    if (!normalized || normalized.length > 80) return null;
    const match = TRACKING_ACTIONS.find(([, pattern]) => pattern.test(normalized));
    return match?.[0] || null;
  }

  function tradeHintFromValue(value) {
    if (value == null || typeof value === "object") return null;
    const normalized = normalizeActionValue(value);
    const match = TRACKING_TRADE_HINTS.find(([, pattern]) => pattern.test(normalized));
    return match?.[0] || null;
  }

  function selectTrackingHint(values) {
    const actions = values.map(actionFromValue).filter(Boolean);
    const positionAction = actions.find((action) => POSITION_ACTIONS.has(action));
    if (positionAction) return positionAction;

    const tradeHints = values.map(tradeHintFromValue).filter(Boolean);
    const directionalTrade = tradeHints.find((hint) => hint === "trade-buy" || hint === "trade-sell");
    if (directionalTrade) return directionalTrade;
    if (tradeHints.length) return "trade";

    return actions[0] || null;
  }

  function findTxHash(value, depth = 0, seen = new Set()) {
    if (!value || typeof value !== "object" || Array.isArray(value) || depth > 2 || seen.has(value)) return null;
    seen.add(value);

    for (const [key, child] of Object.entries(value)) {
      const normalizedKey = normalizeFieldName(key);
      if (TX_HASH_FIELDS.has(normalizedKey)) {
        const hash = normalizeText(child).toLowerCase();
        if (/^0x[0-9a-f]{64}$/.test(hash)) return hash;
      }
    }

    for (const child of Object.values(value)) {
      if (!child || typeof child !== "object" || Array.isArray(child)) continue;
      const hash = findTxHash(child, depth + 1, seen);
      if (hash) return hash;
    }
    return null;
  }

  function findTrackingHint(value, depth = 0, seen = new Set()) {
    if (!value || typeof value !== "object" || Array.isArray(value) || depth > 2 || seen.has(value)) return null;
    seen.add(value);

    const directValues = [];
    for (const [key, child] of Object.entries(value)) {
      if (!ACTION_FIELD_PATTERN.test(normalizeFieldName(key))) continue;
      if (child != null && typeof child !== "object") directValues.push(child);
      if (child && typeof child === "object") {
        for (const nestedValue of Object.values(child)) {
          if (nestedValue != null && typeof nestedValue !== "object") {
            directValues.push(nestedValue);
          }
        }
      }
    }

    const hints = [];
    const directHint = selectTrackingHint(directValues);
    if (directHint) hints.push(directHint);
    for (const child of Object.values(value)) {
      if (!child || typeof child !== "object" || Array.isArray(child)) continue;
      const hint = findTrackingHint(child, depth + 1, seen);
      if (hint) hints.push(hint);
    }
    return selectTrackingHint(hints);
  }

  function findTrackingActions(payload) {
    const found = new Map();
    const seen = new Set();
    let visited = 0;

    function visit(value, depth) {
      if (!value || typeof value !== "object" || depth > 8 || seen.has(value) || visited >= 6000) return;
      seen.add(value);
      visited += 1;

      if (!Array.isArray(value)) {
        const txHash = findTxHash(value);
        const hint = txHash ? findTrackingHint(value) : null;
        if (txHash && hint) found.set(txHash, hint);
      }

      for (const child of Object.values(value)) visit(child, depth + 1);
    }

    visit(payload, 0);
    return found;
  }

  function publishTracking(payload) {
    if (!isFollowRoute()) return;
    const found = findTrackingActions(payload);
    if (!found.size) return;

    const changed = [];
    for (const [txHash, hint] of found) {
      if (trackingHints.get(txHash) === hint) continue;
      trackingHints.set(txHash, hint);
      changed.push({ txHash, hint });
    }
    while (trackingHints.size > TRACKING_CACHE_LIMIT) {
      trackingHints.delete(trackingHints.keys().next().value);
    }
    if (!changed.length) return;

    postTrackingActions(changed);
  }

  function postTrackingActions(actions) {
    if (!actions.length) return;
    window.postMessage({
      type: TRACKING_MESSAGE_TYPE,
      routeKey: routeKey(),
      actions
    }, location.origin);
  }

  function navigateTokenInGmgn(token) {
    const normalized = normalizeEvmAddress(token);
    if (!normalized) return false;
    const pathname = `/bsc/token/${encodeURIComponent(normalized)}`;
    const href = new URL(pathname, location.origin).href;
    if (location.href === href) return true;

    const routers = [window.__NEXT_ROUTER__, window.next?.router, window.router];
    for (const router of routers) {
      if (typeof router?.push !== "function") continue;
      try {
        router.push(pathname);
        return true;
      } catch {
        // 继续使用 GMGN/Next 接管过的 History API。
      }
    }

    try {
      history.pushState(history.state, "", pathname);
      dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      return true;
    } catch {
      return false;
    }
  }

  addEventListener("message", (event) => {
    // Chromium 在扩展隔离世界与页面主世界之间转发 postMessage 时，
    // 某些版本会把同页消息的 source 暴露为 null。origin 仍必须严格同源；
    // source 有值时也必须是当前 window，避免接收 iframe 的导航请求。
    if (event.origin !== location.origin || (event.source && event.source !== window)) return;
    if (event.data?.type === TOKEN_NAVIGATION_REQUEST_TYPE) {
      const token = normalizeEvmAddress(event.data.token);
      const ok = navigateTokenInGmgn(token);
      window.postMessage({
        type: TOKEN_NAVIGATION_RESULT_TYPE,
        token,
        ok,
        requestId: event.data.requestId || ""
      }, location.origin);
      return;
    }
    if (event.data?.type === FOMO_CHAIN_CANDIDATE_MESSAGE_TYPE) {
      rememberOfficialTransferCandidates(event.data);
      return;
    }
    if (event.data?.type === TRACKING_REQUEST_TYPE && isFollowRoute()) {
      postTrackingActions(Array.from(trackingHints, ([txHash, hint]) => ({ txHash, hint })));
    }
  }, false);

  function inspectResponse(url, response) {
    const inspectHolders = isHolderListRequest(url);
    const inspectTracking = isFollowRoute() && isGmgnRequest(url);
    const inspectMarket = isMarketMetadataRequest(url);
    if ((!inspectHolders && !inspectTracking && !inspectMarket) || !response) return;
    if (isGmgnRequest(url)) lastGmgnApiUrl = url || lastGmgnApiUrl;
    let clone;
    try {
      clone = response.clone();
    } catch {
      return;
    }
    clone.json()
      .then((payload) => {
        if (inspectHolders && publish(url, payload)) rememberHolderRequest(url);
        if (inspectTracking) publishTracking(payload);
        if (inspectMarket) publishMarketMetadata(url, payload);
      })
      .catch(() => {});
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function (...args) {
      const url = requestUrl(args[0]);
      const result = originalFetch.apply(this, args);
      if (isHolderListRequest(url) || (isFollowRoute() && isGmgnRequest(url)) || isMarketMetadataRequest(url)) {
        result.then((response) => inspectResponse(url, response)).catch(() => {});
      }
      return result;
    };
  }

  function refreshHolders() {
    if (
      holderRefreshInFlight ||
      !holderRefreshUrl ||
      document.visibilityState === "hidden"
    ) return;
    if (holderRefreshRoute !== routeKey() || !isHolderListRequest(holderRefreshUrl)) {
      holderRefreshUrl = "";
      holderRefreshRoute = "";
      return;
    }
    if (typeof originalFetch !== "function") return;

    const url = holderRefreshUrl;
    holderRefreshInFlight = true;
    originalFetch.call(window, url, {
      method: "GET",
      credentials: "include",
      cache: "no-store"
    })
      .then((response) => {
        if (!response.ok) throw new Error(`Holder refresh HTTP ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (publish(url, payload)) rememberHolderRequest(url);
      })
      .catch(() => {})
      .finally(() => {
        holderRefreshInFlight = false;
      });
  }

  window.setInterval(refreshHolders, HOLDER_REFRESH_INTERVAL_MS);

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__gmgnHelperRequestUrl = requestUrl(url);
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const url = this.__gmgnHelperRequestUrl || "";
    const inspectHolders = isHolderListRequest(url);
    const inspectTracking = isFollowRoute() && isGmgnRequest(url);
    const inspectMarket = isMarketMetadataRequest(url);
    if (inspectHolders || inspectTracking || inspectMarket) {
      this.addEventListener("load", () => {
        try {
          const payload = this.responseType === "json"
            ? this.response
            : JSON.parse(this.responseText || "null");
          if (inspectHolders && publish(url, payload)) rememberHolderRequest(url);
          if (inspectTracking) publishTracking(payload);
          if (inspectMarket) publishMarketMetadata(url, payload);
        } catch {
          // Non-JSON responses do not contain holder or tracking data.
        }
      }, { once: true });
    }
    return originalSend.apply(this, args);
  };
})();
