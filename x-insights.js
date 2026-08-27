(() => {
  "use strict";

  if (window.__X_REPLY_INSIGHTS_INSTALLED__) return;
  window.__X_REPLY_INSIGHTS_INSTALLED__ = true;

  const EVM_CA = /\b0x[a-fA-F0-9]{40}\b/g;
  const SOL_CA = /(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{32,44})(?=$|[^1-9A-HJ-NP-Za-km-z])/g;
  let scanScheduled = false;
  let lastUrl = location.href;
  let caRepliesInOrder = [];
  let currentCaIndex = -1;

  observeWhenReady();
  window.setInterval(checkUrlChange, 700);

  function observeWhenReady() {
    if (!document.body) {
      window.setTimeout(observeWhenReady, 30);
      return;
    }

    new MutationObserver(scheduleScan).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
    scheduleScan();
  }

  function checkUrlChange() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    caRepliesInOrder = [];
    currentCaIndex = -1;
    scheduleScan();
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    window.setTimeout(() => {
      scanScheduled = false;
      scanTweetReplies();
    }, 180);
  }

  function scanTweetReplies() {
    if (!/\/[A-Za-z0-9_]+\/status\/\d+/i.test(location.pathname)) {
      removePanel();
      clearHighlights();
      return;
    }

    const tweets = Array.from(document.querySelectorAll("article[data-testid='tweet']"))
      .filter(isVisible);
    if (!tweets.length) {
      removePanel();
      clearHighlights();
      return;
    }

    const mainTweet = tweets[0];
    const replies = tweets.slice(1);
    const caAuthors = new Set();
    const detectedCaReplies = [];
    let caReplyCount = 0;

    for (const reply of replies) {
      const hasCa = containsContractAddress(reply.innerText || "");
      reply.classList.toggle("x-fast-ca-reply", hasCa);
      if (!hasCa) continue;

      caReplyCount += 1;
      detectedCaReplies.push(reply);
      caAuthors.add(getAuthorKey(reply) || `reply-${caReplyCount}`);
    }

    caRepliesInOrder = detectedCaReplies;
    if (currentCaIndex >= caRepliesInOrder.length) {
      currentCaIndex = -1;
    }

    updatePanel({
      totalReplies: getReplyCount(mainTweet),
      loadedReplies: replies.length,
      caReplyCount,
      caAuthorCount: caAuthors.size,
      currentCaIndex
    });
  }

  function containsContractAddress(text) {
    const cleaned = String(text || "").replace(/https?:\/\/\S+/g, " ");
    EVM_CA.lastIndex = 0;
    SOL_CA.lastIndex = 0;
    return EVM_CA.test(cleaned) || SOL_CA.test(cleaned);
  }

  function getAuthorKey(tweet) {
    const links = Array.from(tweet.querySelectorAll("[data-testid='User-Name'] a[href^='/']"));
    const profile = links.find((link) => /^\/[A-Za-z0-9_]+\/?$/.test(link.getAttribute("href") || ""));
    return profile?.getAttribute("href") || "";
  }

  function getReplyCount(mainTweet) {
    const button = mainTweet.querySelector("[data-testid='reply']");
    if (!button) return "--";

    const text = `${button.getAttribute("aria-label") || ""} ${button.textContent || ""}`;
    const match = text.match(/\d+(?:[.,]\d+)?\s*[KMB万千]?/i);
    return match ? match[0].trim() : "0";
  }

  function updatePanel(stats) {
    let panel = document.getElementById("x-fast-insights-panel");
    if (!panel) {
      panel = document.createElement("aside");
      panel.id = "x-fast-insights-panel";
      panel.innerHTML = `
        <div class="x-fast-insights-title">⚡ X 快速观察</div>
        <div class="x-fast-insights-grid">
          <span>回复总数</span><strong data-x-stat="total">--</strong>
          <span>已加载回复</span><strong data-x-stat="loaded">0</strong>
          <span>含 CA 回复</span><strong data-x-stat="ca-replies">0</strong>
          <span>发 CA 人数</span><strong data-x-stat="ca-authors">0</strong>
        </div>
        <button type="button" class="x-fast-ca-next" data-x-action="next-ca" disabled>
          未检测到 CA
        </button>
        <div class="x-fast-insights-note">点击卡片或按钮，按顺序跳转 CA 回复</div>
      `;
      panel.addEventListener("click", handlePanelClick);
      panel.setAttribute("role", "button");
      panel.setAttribute("tabindex", "0");
      panel.addEventListener("keydown", handlePanelKeydown);
      document.documentElement.appendChild(panel);
    }

    setTextIfChanged(panel.querySelector("[data-x-stat='total']"), stats.totalReplies);
    setTextIfChanged(panel.querySelector("[data-x-stat='loaded']"), String(stats.loadedReplies));
    setTextIfChanged(panel.querySelector("[data-x-stat='ca-replies']"), String(stats.caReplyCount));
    setTextIfChanged(panel.querySelector("[data-x-stat='ca-authors']"), String(stats.caAuthorCount));

    const nextButton = panel.querySelector("[data-x-action='next-ca']");
    const hasCa = stats.caReplyCount > 0;
    nextButton.disabled = !hasCa;
    setTextIfChanged(nextButton, hasCa
      ? `跳到 CA ${stats.currentCaIndex + 1 < stats.caReplyCount ? stats.currentCaIndex + 2 : 1} / ${stats.caReplyCount}`
      : "未检测到 CA");
    panel.classList.toggle("x-fast-insights-clickable", hasCa);
  }

  function setTextIfChanged(element, value) {
    const nextValue = String(value);
    if (element && element.textContent !== nextValue) {
      element.textContent = nextValue;
    }
  }

  function handlePanelClick(event) {
    if (event.target.closest("a")) return;
    jumpToNextCaReply();
  }

  function handlePanelKeydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    jumpToNextCaReply();
  }

  function jumpToNextCaReply() {
    caRepliesInOrder = caRepliesInOrder.filter((reply) => reply.isConnected);
    if (!caRepliesInOrder.length) return;

    document.querySelectorAll(".x-fast-ca-current").forEach((element) => {
      element.classList.remove("x-fast-ca-current");
    });

    currentCaIndex = (currentCaIndex + 1) % caRepliesInOrder.length;
    const reply = caRepliesInOrder[currentCaIndex];
    reply.classList.add("x-fast-ca-current");
    reply.scrollIntoView({ behavior: "smooth", block: "center" });

    const panel = document.getElementById("x-fast-insights-panel");
    const nextButton = panel?.querySelector("[data-x-action='next-ca']");
    if (nextButton) {
      const nextIndex = (currentCaIndex + 1) % caRepliesInOrder.length;
      setTextIfChanged(
        nextButton,
        `当前 ${currentCaIndex + 1} / ${caRepliesInOrder.length} · 下一条 ${nextIndex + 1}`
      );
    }

    window.setTimeout(() => reply.classList.remove("x-fast-ca-current"), 2200);
  }

  function clearHighlights() {
    document.querySelectorAll(".x-fast-ca-reply").forEach((element) => {
      element.classList.remove("x-fast-ca-reply");
      element.classList.remove("x-fast-ca-current");
    });
    caRepliesInOrder = [];
    currentCaIndex = -1;
  }

  function removePanel() {
    document.getElementById("x-fast-insights-panel")?.remove();
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  }
})();
