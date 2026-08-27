(() => {
  "use strict";

  if (window.__GMGN_TOKEN_NAME_SEARCH_INSTALLED__) return;
  window.__GMGN_TOKEN_NAME_SEARCH_INSTALLED__ = true;

  let openingSearch = false;
  let skipCurrentClick = false;
  let lastSearchOpenState = null;
  const approvedGlobalSearchFields = new WeakSet();
  const EDITABLE_SELECTOR = "input, textarea, [role='searchbox'], [contenteditable]";

  window.addEventListener("pointerdown", rememberSearchOverlayInteraction, true);
  window.addEventListener("pointerup", handleMonitorSelectionPointerUp, true);
  window.addEventListener("click", handleClick, true);

  function rememberSearchOverlayInteraction() {
    // pointerdown 发生在浏览器把焦点从搜索框移到结果行之前，
    // 因此它是判断“这次点击来自搜索结果”的稳定时机。
    skipCurrentClick = hasActiveSearchQuery();
  }

  async function handleMonitorSelectionPointerUp(event) {
    if (
      !event.isTrusted ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      openingSearch ||
      hasActiveSearchQuery()
    ) {
      return;
    }

    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const panel = findTwitterMonitorPanel();
    if (!panel || !panel.contains(target) || isTwitterMonitorUiControl(target, panel)) return;
    const tweetCard = findTweetCard(target, panel);
    if (!tweetCard || isBlockedTweetTextTarget(target, tweetCard)) return;

    // 拖动选中文字后，Chrome 在不同系统/版本中不一定继续派发 click。
    // pointerup 是文字选择完成的稳定时机，只要选区两端都在同一推文正文中
    // 就直接搜索，不要求先点一次英文来“激活”。
    const selected = getSelectedMonitorText(
      tweetCard,
      event.clientX,
      event.clientY,
      false
    );
    if (!isMonitorSearchText(selected)) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    await searchText(selected, 0);
  }

  async function handleClick(event) {
    if (
      !event.isTrusted ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      openingSearch ||
      skipCurrentClick
    ) {
      skipCurrentClick = false;
      return;
    }

    skipCurrentClick = false;

    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(
      "input, textarea, select, [contenteditable='true'], " +
      "[contenteditable='plaintext-only'], [contenteditable='']"
    )) {
      return;
    }

    // 插件打开的搜索框会保持焦点并带有搜索词。此时所有点击都属于搜索弹窗，
    // 必须交还 GMGN（包括点击结果进入详情），不能再次触发搜索。
    if (hasActiveSearchQuery()) {
      return;
    }

    const monitorText = getTwitterMonitorSearchText(event, target);
    if (monitorText) {
      // 推文正文有时整张卡片都挂着点击事件；这里接管正文文字，
      // 防止 GMGN 同时展开卡片或跳转 X。
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      await searchText(monitorText, 0);
      return;
    }

    const trenches = findTrenchesContainer();
    if (!trenches || !trenches.contains(target)) {
      return;
    }

    const tokenCard = findTrenchesTokenCard(target, trenches);
    if (!tokenCard) return;

    const tokenName = getExactClickedName(
      target,
      tokenCard,
      event.clientX,
      event.clientY
    );
    if (!tokenName) {
      return;
    }

    // 保留 GMGN 原来的复制动作，复制提示出现后再打开搜索。
    await searchText(tokenName, 40);
  }

  async function searchText(text, delay) {
    openingSearch = true;
    try {
      if (delay > 0) await wait(delay);

      const field = await openTopMainSearch();
      if (!field) {
        showToast("未找到 GMGN 搜索框", true);
        return;
      }

      // 最后一层保险：绝不允许把值写入战壕三个关键词筛选框。
      if (!isAllowedGlobalSearchField(field)) {
        throw new Error("拒绝写入非顶部搜索框");
      }

      setFieldValue(field, text);

      // React 在弹窗刚打开时可能重建 input。如果原节点被替换，
      // 就在新的全局弹窗输入框上再写一次。
      await wait(40);
      const liveField = findOpenedGlobalSearchField() || findExactTopSearchField();
      if (liveField && getFieldValue(liveField) !== text) {
        approvedGlobalSearchFields.add(liveField);
        setFieldValue(liveField, text);
      }
      showToast(`顶部搜索：${text}`);
    } catch (error) {
      console.warn("[GMGN 快捷搜索]", error);
      showToast("自动搜索失败，请刷新页面", true);
    } finally {
      window.setTimeout(() => {
        openingSearch = false;
      }, 300);
    }
  }

  function hasActiveSearchQuery() {
    const active = document.activeElement;
    if (!isAllowedGlobalSearchField(active)) {
      return false;
    }

    const value = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
      ? active.value
      : active.textContent;
    return normalize(value).length > 0;
  }

  function findTrenchesContainer() {
    // GMGN 是 SPA，进入代币详情后旧战壕 DOM 可能仍被保留。
    // 详情路由下无条件关闭战壕名称接管，不能让“持有人”等控件触发搜索。
    if (isTokenDetailRoute()) return null;

    const newHeading = findVisibleText(/^(?:新创建|New Creation)$/i);
    const openedHeading = findVisibleText(/^(?:已开盘|Migrated|Graduated)$/i);
    if (!newHeading || !openedHeading) {
      return null;
    }

    return findClosestCommonAncestor(newHeading, openedHeading);
  }

  function findTrenchesTokenCard(target, trenches) {
    let element = target;

    for (let level = 0; element && element !== trenches && level < 14; level += 1) {
      if (hasTokenCardIdentity(element)) return element;
      element = element.parentElement;
    }

    return null;
  }

  function hasTokenCardIdentity(element) {
    const hasTokenMarker = Boolean(element.querySelector(
      "a[href*='/token/'], a[href*='/token?'], [data-token-address], [data-address]"
    ));
    const hasMarketCap = hasDescendantText(element, /^MC(?:\s|\$|$)/i);
    const hasAddress = hasDescendantText(
      element,
      /^(?:0x[a-f\d]{2,}|[A-Za-z\d]{3,})(?:\.{2,}|…)[A-Za-z\d]{3,}$/i
    );
    // 名称局部区域也可能带有详情链接或地址，不能把它提前当成整张卡片。
    // 战壕代币行稳定同时包含 MC 和代币标记；从点击节点向上取最近的
    // 这个共同容器，金额列与身份列即可保持为两个独立区域。
    return hasMarketCap && (hasTokenMarker || hasAddress);
  }

  function getTwitterMonitorSearchText(event, target) {
    const panel = findTwitterMonitorPanel();
    if (!panel || !panel.contains(target)) return "";

    // 面板标题、Tab、筛选项、设置和其他工具区不属于推文。
    // 必须先确认点击位于同时具有账号标识和正文标识的推文卡片内。
    if (isTwitterMonitorUiControl(target, panel)) return "";
    const tweetCard = findTweetCard(target, panel);
    if (!tweetCard) return "";
    if (isBlockedTweetTextTarget(target, tweetCard)) return "";

    // caretPositionFromPoint 在空白区域会返回“最近的文字”，例如工具栏
    // 右侧空白可能映射到“推荐”。只有点击点确实压在推文字形上才取词。
    if (!isPointOnTweetText(target, tweetCard, event.clientX, event.clientY)) {
      return "";
    }

    const selected = getSelectedMonitorText(
      tweetCard,
      event.clientX,
      event.clientY
    );
    if (isMonitorSearchText(selected)) return selected;

    const word = getWordAtPoint(event.clientX, event.clientY);
    return isMonitorSearchText(word) ? word : "";
  }

  function isBlockedTweetTextTarget(target, tweetCard) {
    if (isTweetIdentityArea(target, tweetCard)) return true;

    // 引用/转推卡片在部分 GMGN 版本中会把整段正文包在 /status/ 链接里。
    // 这种状态链接里的正文仍允许搜索；作者链接、外部链接和表单控件保留原行为。
    const interactive = target.closest(
      "a, button, input, textarea, select, [contenteditable='true'], " +
      "[contenteditable='plaintext-only'], [contenteditable='']"
    );
    if (
      (interactive && !isTweetStatusLink(interactive)) ||
      target.matches("img, svg, path, use, video, canvas") ||
      target.closest("svg")
    ) {
      return true;
    }

    // GMGN 会把整块中文翻译正文标成 role=button。大块正文仍允许
    // 取词；根据按钮文本排除工具按钮，不使用宽高或屏幕坐标判断容器。
    const roleButton = target.closest("[role='button']");
    if (roleButton) {
      const roleText = normalize(roleButton.textContent);
      if (/^(?:原文|Original|回复|Reply|转发|Repost|关注|Follow|展开|Expand|收起|Collapse|查看更多|Show more|See more)$/i.test(roleText)) {
        return true;
      }
    }

    return false;
  }

  function findTwitterMonitorPanel() {
    const heading = findVisibleText(/^(?:推特监控|Twitter Monitor)$/i);
    if (!heading) return null;

    let element = heading;

    for (let level = 0; element && element !== document.body && level < 14; level += 1) {
      const hasMonitorNavigation = hasMonitorNavigationText(element);

      // 取第一个同时包含监控导航和推文账号的共同容器。
      // 不再依赖侧栏宽度、左侧坐标、窗口分辨率或页面缩放。
      if (
        hasMonitorNavigation &&
        hasTweetIdentity(element) &&
        hasTweetContentMarker(element)
      ) {
        // 如果直到包含战壕/详情主体的页面根容器才满足条件，说明没找到
        // 独立监控面板。宁可不接管，也不能误伤主体区域。
        if (containsMainWorkspace(element)) return null;
        return element;
      }

      element = element.parentElement;
    }

    return null;
  }

  function isTwitterMonitorUiControl(target, panel) {
    if (target.closest(
      "[role='tab'], [role='tablist'], [role='checkbox'], [role='switch'], " +
      "[role='menuitem'], [role='menu'], label, button, input, textarea, select"
    )) {
      return true;
    }

    const text = normalize(target.textContent);
    if (/^(?:推特监控|Twitter Monitor|TG监控|Telegram Monitor|我的|Mine|精选|Featured|推荐|Recommended?|只看CA|CA Only|取消|Cancel|搜索|Search)$/i.test(text)) {
      return true;
    }

    // GMGN 的监控 Tab 和本地放大镜搜索不一定有 button/role 语义。
    // 从点击节点向上识别其 DOM 工具组，不使用宽度、坐标或分辨率。
    let element = target;
    for (let level = 0; element && element !== panel && level < 8; level += 1) {
      // 已进入最近的真实推文卡片就停止向上扫描，不能因为卡片外层
      // 同时包含 Tab 工具栏而把正常正文也当成工具区。
      if (
        element !== target &&
        hasTweetIdentity(element) &&
        hasTweetContentMarker(element) &&
        !hasMonitorNavigationText(element)
      ) {
        return false;
      }

      if (hasMonitorTabGroup(element) || hasMonitorLocalSearchField(element)) {
        return true;
      }
      element = element.parentElement;
    }

    return false;
  }

  function hasMonitorTabGroup(element) {
    const patterns = [
      /^(?:我的|Mine)$/i,
      /^(?:精选|Featured)$/i,
      /^(?:推荐|Recommended?)$/i
    ];
    return patterns.filter((pattern) => hasDescendantText(element, pattern)).length >= 2;
  }

  function hasMonitorLocalSearchField(element) {
    const fields = Array.from(element.querySelectorAll(
      "input, textarea, [role='searchbox'], [contenteditable]"
    ));
    return fields.some((field) => {
      const label = getSearchLabel(field);
      return (
        /(?:ca|合约).*(?:symbol|代币|x|twitter|url)/i.test(label) ||
        /(?:symbol|代币).*(?:ca|合约|x|twitter|url)/i.test(label)
      );
    });
  }

  function findTweetCard(target, panel) {
    let element = target;

    for (let level = 0; element && element !== panel && level < 14; level += 1) {
      // 回复推文可能包含引用推文、长文和大图。必须同时具备账号标识
      // 和“原文”/推文状态链接，并排除监控导航容器；不使用宽高坐标。
      if (
        hasTweetIdentity(element) &&
        hasTweetContentMarker(element) &&
        !hasMonitorNavigationText(element)
      ) {
        return element;
      }
      element = element.parentElement;
    }

    return null;
  }

  function hasTweetIdentity(element) {
    if (element.querySelector("a[href*='x.com/'], a[href*='twitter.com/']")) {
      return true;
    }
    return hasDescendantText(element, /(?:^|\s)@[A-Za-z0-9_]{1,30}\b/);
  }

  function hasTweetContentMarker(element) {
    if (element.querySelector(
      "a[href*='x.com/'][href*='/status/'], a[href*='twitter.com/'][href*='/status/']"
    )) {
      return true;
    }

    return hasDescendantText(element, /^(?:原文|Original)$/i);
  }

  function hasMonitorNavigationText(element) {
    return (
      hasDescendantText(element, /^(?:推特监控|Twitter Monitor)$/i) &&
      hasDescendantText(element, /^(?:TG监控|Telegram Monitor)$/i) &&
      hasDescendantText(element, /^(?:我的|Mine|精选|Featured|推荐|Recommended?)$/i)
    );
  }

  function containsMainWorkspace(element) {
    const hasTrenchesColumns = (
      hasDescendantText(element, /^(?:新创建|New Creation)$/i) &&
      hasDescendantText(element, /^(?:已开盘|Migrated|Graduated)$/i)
    );
    const hasTokenDetailTabs = (
      hasDescendantText(element, /^(?:持有人|Holders?)$/i) &&
      hasDescendantText(element, /^(?:活动|Activity|交易者|Traders?|开发者代币|Developer Tokens?)$/i)
    );
    return hasTrenchesColumns || hasTokenDetailTabs;
  }

  function isTokenDetailRoute() {
    return /\/(?:token|pair)(?:\/|$)/i.test(window.location.pathname);
  }

  function isTweetIdentityArea(target, tweetCard) {
    // 作者昵称和 @handle 通常位于账号链接内；链接点击始终保留 GMGN
    // 原行为；但引用/转推的 /status/ 链接可能包住整段正文，不能整体排除。
    // 不能再把“正文中出现 @mention”当成整个作者区。
    const socialLink = target.closest("a[href*='x.com/'], a[href*='twitter.com/']");
    if (socialLink && !isTweetStatusLink(socialLink)) {
      return true;
    }

    let element = target;

    for (let level = 0; element && level < 4; level += 1) {
      const text = normalize(element.textContent);

      // 兼容没有链接包装的纯 @handle，但只接受元素自身完全等于
      // handle 的情况；正文里的 @mention 不会再挡住其他普通词。
      if (/^@[A-Za-z0-9_]{1,30}$/.test(text)) {
        return true;
      }

      if (element === tweetCard) break;
      element = element.parentElement;
    }

    return false;
  }

  function isTweetStatusLink(element) {
    if (!(element instanceof Element) || !element.matches("a[href]")) return false;
    const href = element.getAttribute("href") || "";
    return /\/status\//i.test(href);
  }

  function getSelectedMonitorText(tweetCard, x, y, requirePointInside = true) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return "";

    const text = normalize(selection.toString());
    if (!text || text.length > 80) return "";

    const anchor = selection.anchorNode;
    const focus = selection.focusNode;
    const range = selection.getRangeAt(0);
    return (
      anchor && focus &&
      tweetCard.contains(anchor) &&
      tweetCard.contains(focus) &&
      (!requirePointInside || isPointInsideRange(range, x, y, 3))
    ) ? text : "";
  }

  function isPointOnTweetText(target, tweetCard, x, y) {
    const position = getTextPositionAtPoint(x, y);
    const node = position.node;
    if (
      !(node instanceof Text) ||
      !tweetCard.contains(node) ||
      !target.contains(node)
    ) {
      return false;
    }

    const length = node.nodeValue?.length || 0;
    if (!length) return false;

    const offsets = new Set([
      Math.min(position.offset, length - 1),
      Math.max(0, Math.min(position.offset - 1, length - 1))
    ]);

    for (const offset of offsets) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      if (isPointInsideRange(range, x, y, 2)) return true;
    }

    return false;
  }

  function isPointInsideRange(range, x, y, tolerance = 0) {
    return Array.from(range.getClientRects()).some((rect) => (
      x >= rect.left - tolerance &&
      x <= rect.right + tolerance &&
      y >= rect.top - tolerance &&
      y <= rect.bottom + tolerance
    ));
  }

  function getTextPositionAtPoint(x, y) {
    if (typeof document.caretPositionFromPoint === "function") {
      const position = document.caretPositionFromPoint(x, y);
      return {
        node: position?.offsetNode || null,
        offset: position?.offset || 0
      };
    }

    if (typeof document.caretRangeFromPoint === "function") {
      const range = document.caretRangeFromPoint(x, y);
      return {
        node: range?.startContainer || null,
        offset: range?.startOffset || 0
      };
    }

    return { node: null, offset: 0 };
  }

  function getWordAtPoint(x, y) {
    const position = getTextPositionAtPoint(x, y);
    const node = position.node;
    const offset = position.offset;

    if (!(node instanceof Text)) return "";

    const value = node.nodeValue || "";
    if (!value) return "";

    let index = Math.min(offset, value.length - 1);
    if (isHanCharacter(value[index])) {
      return normalize(getChineseWordAtOffset(value, index));
    }

    if (!isWordCharacter(value[index]) && index > 0 && isWordCharacter(value[index - 1])) {
      index -= 1;
    }
    if (!isWordCharacter(value[index])) return "";

    let start = index;
    let end = index + 1;
    while (start > 0 && isWordCharacter(value[start - 1])) start -= 1;
    while (end < value.length && isWordCharacter(value[end])) end += 1;

    let word = value.slice(start, end).replace(/^[-_'’]+|[-_'’]+$/g, "");
    if (start > 0 && /[$#]/.test(value[start - 1])) {
      word = value[start - 1] + word;
    }
    return normalize(word);
  }

  function getChineseWordAtOffset(value, index) {
    if (typeof Intl?.Segmenter === "function") {
      const segments = Array.from(
        new Intl.Segmenter("zh-CN", { granularity: "word" }).segment(value)
      );
      const position = segments.findIndex((part) => (
        part.isWordLike &&
        index >= part.index &&
        index < part.index + part.segment.length
      ));

      if (position >= 0) {
        const current = segments[position].segment;

        // 中文分词有时会把“创始人”切成“创始”+“人”。单字命中时，
        // 优先与相邻短中文词合并，让搜索词更有辨识度。
        if (current.length === 1) {
          const previous = segments[position - 1];
          const next = segments[position + 1];
          if (isMergeableChineseSegment(previous)) {
            return previous.segment + current;
          }
          if (isMergeableChineseSegment(next)) {
            return current + next.segment;
          }
        }

        return current;
      }
    }

    // 极旧浏览器兜底：以点击字符为中心取最多 4 个连续汉字。
    let start = index;
    let end = index + 1;
    while (start > 0 && index - start < 2 && isHanCharacter(value[start - 1])) start -= 1;
    while (end < value.length && end - start < 4 && isHanCharacter(value[end])) end += 1;
    return value.slice(start, end);
  }

  function isMergeableChineseSegment(part) {
    return Boolean(
      part?.isWordLike &&
      part.segment.length >= 1 &&
      part.segment.length <= 3 &&
      /^[\p{Script=Han}]+$/u.test(part.segment) &&
      !/^(?:的|了|是|在|和|与|或|而|也|都|就|又|很|更|最)$/u.test(part.segment)
    );
  }

  function isHanCharacter(character) {
    return Boolean(character) && /\p{Script=Han}/u.test(character);
  }

  function isWordCharacter(character) {
    return Boolean(character) && /[\p{L}\p{N}_'’\-]/u.test(character);
  }

  function isMonitorSearchText(text) {
    if (!text || text.length > 80 || !/[\p{L}\p{N}]/u.test(text)) return false;
    if (/^(?:原文|翻译|回复|转发|点赞|关注|Following|Followers?)$/i.test(text)) return false;
    if (/^\d+(?:\.\d+)?[KMB]?$/i.test(text) || /^\d+[smhd]$/i.test(text)) return false;
    return true;
  }

  function getExactClickedName(target, tokenCard, x, y) {
    if (
      target.matches("img, svg, path, use, video, canvas") ||
      target.closest("svg")
    ) {
      return "";
    }

    // 新版 GMGN 会让名称、金额、比例和买入按钮共用一个点击包装。
    // event.target 因此可能是同时包含多列文字的父层，绝不能再用
    // target.textContent 兜底，否则“0.01 BNB 0.05% 买入”会被当名称。
    // 这里只接受点击坐标实际压中的文本节点：点名称字形才搜索，
    // 点交易区文字、图标、按钮空白和卡片空白都失败关闭。
    const hit = getTextHitAtPoint(x, y, tokenCard);
    if (!hit) return "";

    return (
      isTokenName(hit.text) &&
      isInsideTokenIdentityRegion(hit.element, tokenCard)
    ) ? hit.text : "";
  }

  function getTextHitAtPoint(x, y, container) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    const position = getTextPositionAtPoint(x, y);
    const node = position.node;
    if (!(node instanceof Text) || !container.contains(node)) return null;

    const length = node.nodeValue?.length || 0;
    if (!length) return null;

    const offsets = new Set([
      Math.min(position.offset, length - 1),
      Math.max(0, Math.min(position.offset - 1, length - 1))
    ]);
    const isActualGlyph = Array.from(offsets).some((offset) => {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      return isPointInsideRange(range, x, y, 2);
    });

    if (!isActualGlyph || !node.parentElement) return null;

    return {
      element: node.parentElement,
      // 只读取命中的 Text 节点，不能读取 parentElement.textContent。
      // 同一个父层里即使还有简介、Tax 或交易按钮，也不会被拼进搜索词。
      text: normalize(node.nodeValue)
    };
  }

  function isInsideTokenIdentityRegion(element, tokenCard) {
    // 名称自身有代币详情链接时可以直接确认。其余 GMGN 版本会把名称、
    // 年龄、社交信息和短合约地址放在同一个身份区域；金额/买卖区域不会
    // 包含这些标记。只检查 tokenCard 以内的局部祖先，绝不退化到整卡。
    const tokenLink = element.closest("a[href*='/token/'], a[href*='/token?']");
    if (tokenLink && tokenCard.contains(tokenLink)) return true;

    let region = element;
    for (let level = 0; region && region !== tokenCard && level < 8; level += 1) {
      if (
        region.querySelector("a[href*='/token/'], a[href*='/token?']") ||
        hasDescendantText(region, /^(?:0x[a-f\d]{2,}|[A-Za-z\d]{3,})(?:\.{2,}|…)[A-Za-z\d]{3,}$/i)
      ) {
        return true;
      }
      region = region.parentElement;
    }

    // 2026-08 新版战壕取消了卡片内的 /token/ 链接，并把短合约
    // 地址、代币名和简介拆成兄弟节点。这里只放行短地址之后
    // 遇到的第一个合法名称文本，因此后面的简介、Tax、MC 和买卖
    // 金额仍然不会触发。不依赖 class、屏幕尺寸或固定 DOM 层级。
    return isFirstNameAfterShortAddress(element, tokenCard);
  }

  function isFirstNameAfterShortAddress(element, tokenCard) {
    const walker = document.createTreeWalker(tokenCard, NodeFilter.SHOW_TEXT);
    let foundAddress = false;

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = normalize(node.nodeValue);
      if (!text) continue;

      if (!foundAddress) {
        foundAddress = /^(?:0x[a-f\d]{2,}|[A-Za-z\d]{3,})(?:\.{2,}|…)[A-Za-z\d]{3,}$/i.test(text);
        continue;
      }

      // 已经进入数据列才遇到文字，说明新版身份区也没有
      // 给出可确认的名称，失败关闭比把金额当名称更安全。
      if (/^(?:Tax|MC|V|F|TX|ATH|Fees?)(?:\s|$)/i.test(text)) return false;
      if (!isTokenName(text)) continue;

      const nameElement = node.parentElement;
      if (!nameElement || !tokenCard.contains(nameElement)) return false;
      if (nameElement.closest("a[href*='lens.google'], a[href*='x.com/'], a[href*='twitter.com/']")) {
        continue;
      }

      return (
        element === nameElement ||
        nameElement.contains(element) ||
        (element.contains(nameElement) && normalize(element.textContent) === text)
      );
    }

    return false;
  }

  function isTokenName(text) {
    if (!text || text.length > 32 || text.startsWith("@")) return false;
    if (!/[\p{L}\p{N}]/u.test(text)) return false;
    if (isTradeActionText(text)) return false;
    if (/^(?:MC|V|F|TX|Tax|P1|P2|P3|DS|OG|买入|卖出|Buy|Sell|持有人|Holders?|活动|Activity|仓位|Positions?|订单|Orders?|交易者|Traders?|开发者代币|Developer Tokens?|概览|Overview)$/i.test(text)) return false;
    if (/^Tax\s*\d+(?:\.\d+)?%$/i.test(text)) return false;
    if (/^DS\s+.*\d+(?:\.\d+)?(?:%|[smhd])$/i.test(text)) return false;
    if (/^(?:MC|V|F|TX|ATH|Fees?|市值|价格|金额)\b/i.test(text)) return false;
    if (/^[$+\-]?\d[\d,.]*\s*(?:%|[KMBT]|s|m|h|d)?$/i.test(text)) return false;
    if (/^[^\p{L}\p{N}]{0,3}[+\-]?\d[\d,.]*(?:\.\d+)?\s*(?:BNB|WBNB|SOL|ETH|WETH|BTC|USDT|USDC|USD)$/iu.test(text)) return false;
    if (/^\d[\d,.]*\s*\/\s*\d[\d,.]*$/i.test(text)) return false;
    if (/^0x[a-f\d]+$/i.test(text) || /^[A-Za-z\d]{28,}$/.test(text)) return false;
    return true;
  }

  function isTradeActionText(text) {
    const value = normalize(text);
    if (!value) return false;
    const actionValue = value.replace(/^[^\p{L}\p{N}]{1,3}\s*/u, "");

    if (/^(?:买入|卖出|Buy|Sell)$/i.test(actionValue)) return true;
    if (/[+\-]?\d[\d,.]*(?:\.\d+)?\s*(?:BNB|WBNB|SOL|ETH|WETH|BTC|USDT|USDC|USD)(?:\s|$)/iu.test(actionValue)) {
      return true;
    }
    if (/^[+\-]?\d+(?:\.\d+)?%$/u.test(actionValue)) return true;

    // 防止未来 GMGN 再把金额、比例和买卖文字合并到同一 Text 节点。
    return (
      /(?:买入|卖出|\bBuy\b|\bSell\b)/i.test(value) &&
      /(?:\d+(?:\.\d+)?\s*(?:%|BNB|WBNB|SOL|ETH|WETH|BTC|USDT|USDC|USD))/iu.test(value)
    );
  }

  async function openTopMainSearch() {
    // 只能从导航栏的主搜索输入框启动。不再通过普通文字、
    // 外层 wrapper 或键盘快捷键打开，避免焦点落到“新创建”筛选框。
    const mainField = findExactTopSearchField();
    if (!mainField) return null;

    const beforeState = captureEditableState();
    lastSearchOpenState = { beforeState, mainField };
    mainField.click();

    for (let attempt = 0; attempt < 50; attempt += 1) {
      await wait(60);

      // 不依赖分辨率、缩放比例或固定 DOM 层级：优先取点击后新出现、
      // 由隐藏变为可见、被 React 移动或刚获得焦点的全局输入框。
      const overlayField = findPostClickGlobalSearchField(beforeState, mainField);
      if (overlayField) {
        approvedGlobalSearchFields.add(overlayField);
        overlayField.focus();
        return overlayField;
      }

    }

    // 某些 GMGN 版本直接把顶部框作为可编辑搜索框。只有完整等待
    // 3 秒仍未出现弹窗后才使用它，避免慢电脑出现“提示成功、弹窗为空”。
    const currentMainField = findExactTopSearchField();
    if (!currentMainField) return null;
    approvedGlobalSearchFields.add(currentMainField);
    currentMainField.focus();
    return currentMainField;
  }

  function findExactTopSearchField() {
    const fields = getEditableFields().filter(isExactTopSearchField);
    return fields[0] || null;
  }

  function findOpenedGlobalSearchField() {
    if (lastSearchOpenState) {
      const field = findPostClickGlobalSearchField(
        lastSearchOpenState.beforeState,
        lastSearchOpenState.mainField
      );
      if (field) return field;
    }

    const fields = getEditableFields().filter(isOpenedGlobalSearchField);
    fields.sort((left, right) => scoreField(right) - scoreField(left));
    return fields[0] || null;
  }

  function findPostClickGlobalSearchField(beforeState, mainField) {
    const active = document.activeElement;
    const candidates = getEditableFields().filter((element) => {
      if (!isEditable(element) || !isVisible(element) || isTrenchesFilterField(element)) {
        return false;
      }

      if (element === mainField && !hasFieldChanged(element, beforeState.get(element))) {
        return false;
      }

      const previous = beforeState.get(element);
      return (
        element === active ||
        !previous ||
        hasFieldChanged(element, previous) ||
        Boolean(element.closest("[role='dialog'], [aria-modal='true']")) ||
        isOpenedGlobalSearchLabel(getSearchLabel(element))
      );
    });

    candidates.sort((left, right) => (
      scorePostClickField(right, beforeState, mainField) -
      scorePostClickField(left, beforeState, mainField)
    ));
    return candidates[0] || null;
  }

  function scorePostClickField(element, beforeState, mainField) {
    const previous = beforeState.get(element);
    let score = 0;

    if (element === document.activeElement) score += 1000;
    if (!previous) score += 850;
    else if (!previous.visible && isVisible(element)) score += 750;
    else if (hasFieldChanged(element, previous)) score += 600;
    if (element.closest("[role='dialog'], [aria-modal='true']")) score += 500;
    if (isOpenedGlobalSearchLabel(getSearchLabel(element))) score += 400;
    if (findFixedAncestor(element)) score += 150;
    if (element === mainField) score -= 900;

    return score;
  }

  function captureEditableState() {
    const state = new Map();
    for (const element of getEditableFields()) {
      state.set(element, {
        visible: isVisible(element),
        parent: element.parentElement,
        label: getSearchLabel(element)
      });
    }
    return state;
  }

  function hasFieldChanged(element, previous) {
    if (!previous) return true;
    return (
      previous.visible !== isVisible(element) ||
      previous.parent !== element.parentElement ||
      previous.label !== getSearchLabel(element)
    );
  }

  function getEditableFields() {
    return Array.from(document.querySelectorAll(EDITABLE_SELECTOR));
  }

  function isAllowedGlobalSearchField(element) {
    if (!isEditable(element) || !isVisible(element)) return false;
    if (isTrenchesFilterField(element)) return false;
    if (approvedGlobalSearchFields.has(element)) return true;
    if (isExactTopSearchField(element)) return true;

    return isOpenedGlobalSearchField(element);
  }

  function isOpenedGlobalSearchField(element) {
    if (!isEditable(element) || !isVisible(element)) return false;
    if (isTrenchesFilterField(element)) return false;
    if (approvedGlobalSearchFields.has(element)) return true;

    const modal = element.closest("[role='dialog'], [aria-modal='true']");
    const fixedAncestor = findFixedAncestor(element);
    const label = getSearchLabel(element);

    return Boolean(modal || fixedAncestor || isOpenedGlobalSearchLabel(label));
  }

  function isExactTopSearchField(element) {
    if (!(element instanceof Element) || !isVisible(element)) return false;
    const label = getSearchLabel(element);

    return isExactGlobalSearchLabel(label) && !isTrenchesFilterField(element);
  }

  function findFixedAncestor(element) {
    let current = element;
    for (let level = 0; current && current !== document.body && level < 8; level += 1) {
      const style = getComputedStyle(current);
      if (style.position === "fixed") return current;
      current = current.parentElement;
    }
    return null;
  }

  function getSearchLabel(element) {
    return normalize(
      element?.getAttribute?.("placeholder") ||
      element?.getAttribute?.("data-placeholder") ||
      element?.getAttribute?.("aria-label") ||
      ""
    ).toLowerCase();
  }

  function isExactGlobalSearchLabel(label) {
    return (
      /搜索代币/.test(label) ||
      /search (?:token|name)/i.test(label) ||
      (/(?:token|name)/i.test(label) && /(?:ca|contract|wallet)/i.test(label))
    );
  }

  function isOpenedGlobalSearchLabel(label) {
    return (
      /(?:搜|搜索)(?:名称|代币名).*(?:代码|合约).*(?:kol|推特|钱包)/i.test(label) ||
      /search.*(?:name|token).*(?:contract|address|kol|twitter|wallet)/i.test(label)
    );
  }

  function scoreField(element) {
    let score = 0;
    if (element === document.activeElement) score += 100;
    if (element.closest("[role='dialog'], [aria-modal='true']")) score += 50;
    if (isEditable(element)) score += 30;
    if (isOpenedGlobalSearchLabel(getSearchLabel(element))) score += 20;
    return score;
  }

  function isTrenchesFilterField(element) {
    const label = getSearchLabel(element);

    if (/(?:关键词|keyword)/i.test(label)) return true;

    // 三个栏目筛选框都在“新创建 / MC / 已开盘”的共同 DOM
    // 容器内。使用节点归属排除，不根据输入框大小或位置。
    const trenches = findTrenchesContainer();
    return Boolean(trenches && trenches.contains(element));
  }

  function findVisibleText(pattern) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (!pattern.test(normalize(walker.currentNode.nodeValue))) continue;
      const element = walker.currentNode.parentElement;
      if (element && isVisible(element)) return element;
    }
    return null;
  }

  function hasDescendantText(root, pattern) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = normalize(walker.currentNode.nodeValue);
      pattern.lastIndex = 0;
      if (pattern.test(text)) return true;
    }
    return false;
  }

  function findClosestCommonAncestor(first, second) {
    let element = first;
    while (element && element !== document.body) {
      if (element.contains(second)) return element;
      element = element.parentElement;
    }
    return null;
  }

  function setFieldValue(field, value) {
    field.focus();

    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      const prototype = field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(field, value);
      else field.value = value;
    } else {
      document.execCommand?.("selectAll", false, null);
      const inserted = document.execCommand?.("insertText", false, value);
      if (!inserted || normalize(field.textContent) !== value) {
        field.textContent = value;
      }
    }

    field.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      composed: true,
      inputType: "insertText",
      data: value
    }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function getFieldValue(field) {
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      return normalize(field.value);
    }
    return normalize(field?.textContent);
  }

  function isEditable(element) {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return !element.disabled && !element.readOnly;
    }
    return element instanceof Element && (
      element.isContentEditable ||
      element.hasAttribute("contenteditable") ||
      element.getAttribute("role") === "searchbox"
    );
  }

  function isVisible(element) {
    if (!(element instanceof Element)) return false;
    if (typeof element.checkVisibility === "function") {
      return element.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true
      });
    }

    const style = getComputedStyle(element);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity || 1) !== 0 &&
      element.getClientRects().length > 0
    );
  }

  function normalize(value) {
    return String(value || "").replace(/\s+/g, " ").replace(/^[$＄]\s*/, "").trim();
  }

  function showToast(message, error = false) {
    document.getElementById("gmgn-token-search-toast")?.remove();
    const toast = document.createElement("div");
    toast.id = "gmgn-token-search-toast";
    if (error) toast.className = "gmgn-token-search-toast--error";
    toast.textContent = message;
    document.documentElement.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("gmgn-token-search-toast--visible"));
    window.setTimeout(() => {
      toast.classList.remove("gmgn-token-search-toast--visible");
      window.setTimeout(() => toast.remove(), 180);
    }, 1800);
  }

  function wait(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }
})();
