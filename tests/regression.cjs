"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const CONTENT_SCRIPT = path.join(ROOT, "content.js");
const WALLET_SOURCE_BRIDGE_SCRIPT = path.join(ROOT, "wallet-source-bridge.js");
const WALLET_SOURCE_SCRIPT = path.join(ROOT, "wallet-source.js");
const FOMO_RADAR_SCRIPT = path.join(ROOT, "fomo-radar.js");
const FOMO_MONITOR_BACKGROUND_SCRIPT = path.join(ROOT, "fomo-monitor-background.js");
const WALLET_SOURCE_STYLE = path.join(ROOT, "wallet-source.css");
const TRACKING_ACTION_SCRIPT = path.join(ROOT, "tracking-actions.js");
const TRACKING_ACTION_STYLE = path.join(ROOT, "tracking-actions.css");
const X_INSIGHTS_SCRIPT = path.join(ROOT, "x-insights.js");
const TWITTER_LINK_SCRIPT = path.join(ROOT, "twitter-link.js");
const TWITTER_LINK_MAIN_SCRIPT = path.join(ROOT, "twitter-link-main.js");
const FOMO_OFFICIAL_SOURCE = "0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f";

const DESKTOP_PROFILES = [
  { name: "1024x600 标准屏", viewport: { width: 1024, height: 600 }, deviceScaleFactor: 1, zoom: 1 },
  { name: "1280x720 125% DPR", viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.25, zoom: 1 },
  { name: "1366x768 80% 缩放", viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, zoom: 0.8 },
  { name: "1440x900 125% 缩放", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, zoom: 1.25 },
  { name: "1536x864 高分屏", viewport: { width: 1536, height: 864 }, deviceScaleFactor: 2, zoom: 1 },
  { name: "1920x1080 150% 缩放", viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, zoom: 1.5 },
  { name: "2560x1440 高分屏", viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 2, zoom: 1 },
  { name: "3840x2160 4K", viewport: { width: 3840, height: 2160 }, deviceScaleFactor: 1, zoom: 1 }
];

function gmgnHtml({
  overlayDelay = 0,
  renderOverlay = true,
  wrapper = "span",
  tweetWithMention = false,
  tweetWord = "Hello",
  quotedTweet = false
} = {}) {
  const nameMarkup = {
    span: '<span id="token-name">TOKEN</span>',
    anchor: '<a href="/bsc/token/0x1234567890abcdef" onclick="event.preventDefault()"><span id="token-name">TOKEN</span></a>',
    button: '<button type="button"><span id="token-name">TOKEN</span></button>',
    role: '<div role="button"><span id="token-name">TOKEN</span></div>'
  }[wrapper];

  return `<!doctype html>
  <html><head><style>
    body { margin: 0; font: 16px sans-serif; }
    header, section, article { padding: 12px; }
    #trenches { display: grid; grid-template-columns: repeat(3, 1fr); }
    .card { min-height: 120px; border: 1px solid #333; }
    #shared-trade-hitbox, #shared-trade-metrics-hitbox { width: 260px; padding: 8px; }
    #shared-trade-quick-hitbox, #shared-trade-combined-hitbox, #shared-trade-metrics-hitbox { padding: 10px; }
    .shared-trade-content { pointer-events: none; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .shared-trade-content span:not(#shared-trade-blank) { justify-self: start; }
    #shared-trade-blank { display: block; width: 48px; height: 20px; }
    [role="dialog"] { position: fixed; inset: 40px; background: white; z-index: 20; }
  </style></head><body>
    <header><input id="top-search" placeholder="搜索代币..." /></header>
    <aside id="monitor">
      <div><span>推特监控</span><span>TG监控</span></div>
      <div id="monitor-body">
        <nav style="display:flex; gap:12px; align-items:center">
          <span role="tab">我的</span><span role="tab">精选</span><span role="tab">推荐</span>
          <div id="empty-space" style="width:180px;height:32px"></div>
          <button id="monitor-magnifier" type="button" aria-label="搜索">⌕</button>
        </nav>
        <div id="monitor-local-search" style="display:none">
          <input placeholder="CA / Symbol / X URL" />
          <span id="monitor-cancel">取消</span>
        </div>
        <article id="tweet-card">
          <a href="https://x.com/author">@author</a>
          <div id="tweet-body">
            <span id="tweet-word">${tweetWord}</span>
            ${tweetWithMention ? '<span id="tweet-mention">@friend</span>' : ""}
            <span>announces launch</span>
          </div>
          ${quotedTweet ? `
            <div id="quoted-wrapper" role="button">
              <a id="quoted-status" href="https://x.com/quoted/status/123" draggable="false" style="user-select:text" onclick="event.preventDefault()">
                <span id="quoted-author">@quoted</span>
                <span id="quoted-chinese">代币</span>
                <svg aria-hidden="true"><path></path></svg>
              </a>
            </div>` : ""}
          <span>原文</span>
        </article>
      </div>
    </aside>
    <section id="trenches">
      <div><h2>新创建</h2><input placeholder="关键词1，关键词2" />
        <article class="card">
          <div id="shared-identity-and-trade">
            <div class="token-identity">
              ${nameMarkup}
              <span>0x12...7777</span>
              <a href="/bsc/token/0x1234567890abcdef">详情</a>
            </div>
            <div id="shared-trade-hitbox">
              <div id="shared-trade-quick-hitbox">
                <div class="shared-trade-content">
                  <span id="shared-trade-bnb">⚡ 0.01 BNB</span>
                  <span id="shared-trade-percent">0.05%</span>
                  <span id="shared-trade-buy">⚡ 买入</span>
                  <span id="shared-trade-blank"></span>
                </div>
              </div>
              <div id="shared-trade-combined-hitbox">
                <div class="shared-trade-content">
                  <span id="shared-trade-combined">⚡ 0.01 BNB 0.05%</span>
                </div>
              </div>
            </div>
          </div>
          <span id="tax">Tax 11%</span><span id="ds">DS 2d</span>
          <span id="market-cap">MC $3.3K</span><span id="fee">F 0.048</span>
          <span id="tx-ratio">4/411</span>
          <button id="buy-action" type="button">⚡ <span id="buy-bnb">0.6 BNB</span></button>
          <button id="sell-action" type="button">🔥 <span id="sell-bnb">1.3 BNB</span></button>
          <div id="shared-trade-metrics-hitbox">
            <div class="shared-trade-content">
              <span id="shared-trade-mc">MC $3.6K</span>
              <span id="shared-trade-v">V $933</span>
              <span id="shared-trade-fee">F 0.0062</span>
              <span id="shared-trade-tx">TX 8</span>
            </div>
          </div>
        </article>
        <article class="card" id="new-version-card">
          <div class="new-address-row"><span>0x56...7777</span></div>
          <div class="new-name-row" id="new-version-hitbox">
            <span id="new-version-name" style="pointer-events:none">NEWTOKEN</span>
            <span id="new-version-description">新版 GMGN 代币简介</span>
          </div>
          <span id="new-version-tax">Tax 2%</span>
          <span id="new-version-market-cap">MC $4.2K</span>
          <button id="new-version-buy" type="button">⚡ 0.6 BNB</button>
        </article>
      </div>
      <div><h2>即将打满</h2>
        <article class="card" style="margin-top: 900px">
          <div class="token-identity">
            <button type="button"><span id="almost-name">ALMOST</span></button>
            <span>0x34...7777</span>
            <a href="/bsc/token/0xabcdef1234567890">详情</a>
          </div>
          <span>MC $5K</span>
        </article>
      </div>
      <div><h2>已开盘</h2></div>
    </section>
    <main><button id="holders" type="button">持有人</button></main>
    <script>
      document.getElementById("top-search").addEventListener("click", () => {
        if (!${renderOverlay}) return;
        setTimeout(() => {
          if (document.querySelector("[role=dialog]")) return;
          const dialog = document.createElement("div");
          dialog.setAttribute("role", "dialog");
          dialog.innerHTML = '<input id="overlay-search" placeholder="搜名称, 代码, 合约地址, KOL昵称或推特号"><button id="search-result" type="button">搜索结果</button>';
          document.body.appendChild(dialog);
          dialog.querySelector("input").focus();
        }, ${overlayDelay});
      });
      document.getElementById("monitor-magnifier").addEventListener("click", () => {
        document.getElementById("monitor-local-search").style.display = "flex";
      });
      document.getElementById("monitor-cancel").addEventListener("click", () => {
        document.getElementById("monitor-local-search").style.display = "none";
      });
    </script>
  </body></html>`;
}

async function newMockPage(browser, html, profile = {}) {
  const viewport = profile.viewport || (
    Number.isFinite(profile.width) && Number.isFinite(profile.height)
      ? profile
      : { width: 1280, height: 800 }
  );
  const deviceScaleFactor = profile.deviceScaleFactor || 1;
  const page = await browser.newPage({ viewport, deviceScaleFactor });
  await page.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: html
  }));
  await page.goto("https://gmgn.ai/?chain=bsc&tab=home");
  if (profile.zoom && profile.zoom !== 1) {
    await page.evaluate((zoom) => {
      document.documentElement.style.zoom = String(zoom);
    }, profile.zoom);
  }
  if (profile.cpuRate && profile.cpuRate > 1) {
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setCPUThrottlingRate", { rate: profile.cpuRate });
  }
  await page.addScriptTag({ path: CONTENT_SCRIPT });
  return page;
}

async function expectOverlayValue(page, selector, expected, wait = 500) {
  await page.evaluate(() => {
    window.__testLastClick = null;
    document.addEventListener("click", (event) => {
      window.__testLastClick = {
        trusted: event.isTrusted,
        button: event.button,
        target: event.target?.id || event.target?.tagName
      };
    }, { capture: true, once: true });
  });
  await page.locator(selector).click();
  await page.waitForTimeout(wait);
  const overlayCount = await page.locator("#overlay-search").count();
  if (!overlayCount) {
    const toast = await page.locator("#gmgn-token-search-toast").textContent().catch(() => "");
    const topValue = await page.locator("#top-search").inputValue();
    const debug = await page.evaluate(() => ({
      click: window.__testLastClick,
      installed: window.__GMGN_TOKEN_NAME_SEARCH_INSTALLED__,
      headings: Array.from(document.querySelectorAll("h2")).map((node) => node.textContent),
      tokenCardHtml: document.querySelector("#token-name")?.parentElement?.outerHTML
    }));
    throw new Error(`未打开搜索弹窗: selector=${selector}, toast=${toast}, top=${topValue}, debug=${JSON.stringify(debug)}`);
  }
  assert.equal(await page.locator("#overlay-search").inputValue(), expected);
  assert.equal(await page.locator("#top-search").inputValue(), "");
}

async function expectSelectedOverlayValue(page, selector, expected) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box, `${selector} 必须可见才能测试拖动选词`);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, y, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const overlayCount = await page.locator("#overlay-search").count();
  const selectionDebug = await page.evaluate(() => {
    const selection = window.getSelection();
    return {
      text: selection?.toString() || "",
      collapsed: selection?.isCollapsed,
      anchor: selection?.anchorNode?.parentElement?.id || selection?.anchorNode?.nodeName,
      focus: selection?.focusNode?.parentElement?.id || selection?.focusNode?.nodeName
    };
  });
  assert.equal(
    overlayCount,
    1,
    `拖动选中中文后应直接打开顶部搜索: ${JSON.stringify(selectionDebug)}`
  );
  assert.equal(await page.locator("#overlay-search").inputValue(), expected);
}

async function testGmgn(browser) {
  for (const profile of DESKTOP_PROFILES) {
    const page = await newMockPage(browser, gmgnHtml(), profile);
    await expectOverlayValue(page, "#token-name", "TOKEN");
    await page.close();
  }

  const wrapperProfiles = [
    DESKTOP_PROFILES[0],
    DESKTOP_PROFILES[2],
    DESKTOP_PROFILES[4],
    DESKTOP_PROFILES[7]
  ];
  for (const [index, wrapper] of ["span", "anchor", "button", "role"].entries()) {
    const page = await newMockPage(
      browser,
      gmgnHtml({ wrapper }),
      wrapperProfiles[index]
    );
    await expectOverlayValue(page, "#token-name", "TOKEN");
    await page.close();
  }

  for (const metric of [
    "#tax",
    "#ds",
    "#market-cap",
    "#fee",
    "#tx-ratio",
    "#buy-bnb",
    "#sell-bnb",
    "#buy-action",
    "#sell-action"
  ]) {
    const page = await newMockPage(browser, gmgnHtml());
    await page.locator(metric).click();
    await page.waitForTimeout(180);
    assert.equal(await page.locator("#overlay-search").count(), 0, `${metric} 不应打开搜索`);
    await page.close();
  }

  // 复现 2026-08 新版战壕：交易文字本身 pointer-events:none，
  // 实际 event.target 是同时包住金额、比例和“买入”的共同父层。
  // 必须按真实点击坐标测试，不能 force click 子节点绕过命中链。
  for (const profile of DESKTOP_PROFILES) {
    const page = await newMockPage(browser, gmgnHtml(), profile);
    for (const selector of [
      "#shared-trade-bnb",
      "#shared-trade-percent",
      "#shared-trade-buy",
      "#shared-trade-combined",
      "#shared-trade-mc",
      "#shared-trade-v",
      "#shared-trade-fee",
      "#shared-trade-tx",
      "#shared-trade-blank"
    ]) {
      const target = page.locator(selector);
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      assert.ok(box, `${profile.name} ${selector} 必须可见`);
      await page.evaluate(() => {
        window.__sharedTradeActualTarget = null;
        document.addEventListener("click", (event) => {
          window.__sharedTradeActualTarget = event.target?.id || event.target?.tagName;
        }, { capture: true, once: true });
      });
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(80);
      const expectedParent = selector === "#shared-trade-combined"
        ? "shared-trade-combined-hitbox"
        : ["#shared-trade-mc", "#shared-trade-v", "#shared-trade-fee", "#shared-trade-tx"].includes(selector)
          ? "shared-trade-metrics-hitbox"
          : "shared-trade-quick-hitbox";
      assert.equal(
        await page.evaluate(() => window.__sharedTradeActualTarget),
        expectedParent,
        `${profile.name} ${selector} 必须复现父层统一接收点击`
      );
      assert.equal(
        await page.locator("#overlay-search").count(),
        0,
        `${profile.name} 新版共同点击层 ${selector} 不应打开搜索`
      );
    }
    await page.close();
  }

  const newVersionPage = await newMockPage(browser, gmgnHtml());
  const newVersionNameBox = await newVersionPage.locator("#new-version-name").boundingBox();
  assert.ok(newVersionNameBox, "新版代币名称必须可见");
  await newVersionPage.mouse.click(
    newVersionNameBox.x + newVersionNameBox.width / 2,
    newVersionNameBox.y + newVersionNameBox.height / 2
  );
  await newVersionPage.waitForTimeout(500);
  assert.equal(await newVersionPage.locator("#overlay-search").count(), 1);
  assert.equal(await newVersionPage.locator("#overlay-search").inputValue(), "NEWTOKEN");
  assert.equal(await newVersionPage.locator("#top-search").inputValue(), "");
  await newVersionPage.close();

  for (const selector of [
    "#new-version-description",
    "#new-version-tax",
    "#new-version-market-cap",
    "#new-version-buy"
  ]) {
    const page = await newMockPage(browser, gmgnHtml());
    await page.locator(selector).click();
    await page.waitForTimeout(180);
    assert.equal(
      await page.locator("#overlay-search").count(),
      0,
      `新版卡片 ${selector} 不应打开搜索`
    );
    await page.close();
  }

  const mentionPage = await newMockPage(browser, gmgnHtml({ tweetWithMention: true }));
  await expectOverlayValue(mentionPage, "#tweet-word", "Hello");
  await mentionPage.close();

  const chinesePage = await newMockPage(browser, gmgnHtml({ tweetWord: "代币" }));
  await expectOverlayValue(chinesePage, "#tweet-word", "代币");
  await chinesePage.close();

  const quotedChinesePage = await newMockPage(browser, gmgnHtml({ quotedTweet: true }));
  await quotedChinesePage.locator("#quoted-author").click();
  await quotedChinesePage.waitForTimeout(180);
  assert.equal(
    await quotedChinesePage.locator("#overlay-search").count(),
    0,
    "转推/引用卡片的作者账号不能被当成正文搜索"
  );
  await expectOverlayValue(quotedChinesePage, "#quoted-chinese", "代币");
  await quotedChinesePage.close();

  const selectedChinesePage = await newMockPage(browser, gmgnHtml({ quotedTweet: true }));
  await expectSelectedOverlayValue(selectedChinesePage, "#quoted-chinese", "代币");
  await selectedChinesePage.close();

  const monitorTabPage = await newMockPage(browser, gmgnHtml());
  await monitorTabPage.getByRole("tab", { name: "推荐" }).click();
  await monitorTabPage.waitForTimeout(180);
  assert.equal(await monitorTabPage.locator("#overlay-search").count(), 0, "监控 Tab 不应打开搜索");
  await monitorTabPage.close();

  const monitorBlankPage = await newMockPage(browser, gmgnHtml());
  await monitorBlankPage.locator("#empty-space").click();
  await monitorBlankPage.waitForTimeout(180);
  assert.equal(
    await monitorBlankPage.locator("#overlay-search").count(),
    0,
    "推特监控工具栏空白区不应搜索相邻的推荐文字"
  );
  await monitorBlankPage.close();

  const monitorCancelPage = await newMockPage(browser, gmgnHtml());
  await monitorCancelPage.locator("#monitor-magnifier").click();
  await monitorCancelPage.locator("#monitor-cancel").click();
  await monitorCancelPage.waitForTimeout(180);
  assert.equal(
    await monitorCancelPage.locator("#overlay-search").count(),
    0,
    "推特监控本地搜索取消按钮不应进入顶部搜索"
  );
  await monitorCancelPage.close();

  const almostPage = await newMockPage(browser, gmgnHtml(), DESKTOP_PROFILES[0]);
  await almostPage.locator("#almost-name").scrollIntoViewIfNeeded();
  await expectOverlayValue(almostPage, "#almost-name", "ALMOST");
  await almostPage.close();

  const resultPage = await newMockPage(browser, gmgnHtml());
  await expectOverlayValue(resultPage, "#token-name", "TOKEN");
  await resultPage.locator("#search-result").click();
  await resultPage.waitForTimeout(180);
  assert.equal(await resultPage.locator("#overlay-search").inputValue(), "TOKEN", "搜索结果点击不能二次搜索");
  await resultPage.close();

  for (const delay of [700, 1500, 2500]) {
    const slowPage = await newMockPage(browser, gmgnHtml({ overlayDelay: delay }));
    await expectOverlayValue(slowPage, "#token-name", "TOKEN", delay + 450);
    await slowPage.close();
  }

  const cpuSlowPage = await newMockPage(
    browser,
    gmgnHtml({ overlayDelay: 700 }),
    { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1, zoom: 1, cpuRate: 6 }
  );
  await expectOverlayValue(cpuSlowPage, "#token-name", "TOKEN", 1800);
  await cpuSlowPage.close();

  const directTopPage = await newMockPage(
    browser,
    gmgnHtml({ renderOverlay: false }),
    DESKTOP_PROFILES[1]
  );
  await directTopPage.locator("#token-name").click();
  await directTopPage.waitForTimeout(3300);
  assert.equal(await directTopPage.locator("#top-search").inputValue(), "TOKEN");
  await directTopPage.close();

  const detailPage = await newMockPage(browser, gmgnHtml());
  await detailPage.goto("https://gmgn.ai/bsc/token/0x1234567890abcdef");
  await detailPage.setContent(gmgnHtml());
  await detailPage.addScriptTag({ path: CONTENT_SCRIPT });
  await detailPage.locator("#holders").click();
  await detailPage.waitForTimeout(180);
  assert.equal(await detailPage.locator("#overlay-search").count(), 0, "详情路由不应接管点击");
  await detailPage.close();
}

function walletSourceHtml() {
  return `<!doctype html><html><head><title>Alpha Token | GMGN</title><style>
    body { margin: 0; background: rgb(12, 12, 12); color: white; font: 16px sans-serif; }
    #detail-tabs, #source-table [role=row] { display: flex; gap: 18px; align-items: center; padding: 8px; }
    #source-table { margin: 20px; border: 1px solid #333; }
  </style></head><body>
    <h1 data-testid="token-symbol">ALPHA</h1>
    <aside><a href="/bsc/address/0xffffffffffffffffffffffffffffffffffffffff">侧栏钱包</a></aside>
    <div id="detail-tabs" role="tablist">
      <button id="traders-tab" role="tab" aria-selected="true">交易者</button>
      <button id="holders-tab" role="tab" aria-selected="false">持有者 16.42K 分析</button>
    </div>
    <div id="holder-filters">
      <button type="button">全部</button>
      <button type="button" id="fishing-wallet-tab">钓鱼钱包</button>
    </div>
    <section id="source-table">
      <div id="sticky-table-fragment">
        <div role="row"><span>钱包</span><span id="source-header">资金来源 / 转入金额</span><span>持仓</span></div>
        <div class="holder-row" data-row-key="one">
          <div data-testid="table-cell-holder">1 0x11...1111</div>
          <button type="button"><svg data-icon="IconFomo16pxBold" viewBox="0 0 10 10"><path d="M1 1h8v8H1z"/></svg></button>
          <span>$160.3 1.33%</span>
          <span>$0 / 0</span><span>+$14.7</span>
        </div>
        <div class="holder-row" data-row-key="two">
          <div data-testid="table-cell-holder">2 0x22...2222</div>
          <img alt="FOMO wallet source" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
          <span>$82 0.5%</span>
          <span>$0 / 0</span><span>+$8.2</span>
        </div>
      </div>
      <div class="holder-row" data-row-key="duplicate">
        <div data-testid="table-cell-holder">2 0x22...2222</div>
        <span>duplicate virtual row</span>
        <span>$82 0.5%</span><span>$0 / 0</span><span>+$8.2</span>
      </div>
      <div class="holder-row" data-row-key="three">
        <div data-testid="table-cell-holder">3 0x33...3333</div>
        <button type="button" aria-label="Other"><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg></button>
        <span>$30 0.2%</span>
        <span>$0 / 0</span><span>+$3</span>
      </div>
    </section>
  </body></html>`;
}

async function newWalletSourcePage(browser, profile = DESKTOP_PROFILES[0]) {
  const page = await browser.newPage({
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor
  });
  await page.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: walletSourceHtml()
  }));
  await page.goto("https://gmgn.ai/bsc/token/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  if (profile.zoom && profile.zoom !== 1) {
    await page.evaluate((zoom) => {
      document.documentElement.style.zoom = String(zoom);
    }, profile.zoom);
  }
  await page.addStyleTag({ path: WALLET_SOURCE_STYLE });
  await page.addScriptTag({ path: WALLET_SOURCE_SCRIPT });
  return page;
}

function remoteHolderList() {
  return Array.from({ length: 100 }, (_, index) => {
    const noBuy = [1, 36, 88].includes(index);
    const amountPercentage = index === 1 ? 0.011 : index === 36 ? 0.0075 : index === 88 ? 0.0025 : 0.0001;
    const amountCur = amountPercentage * 1e9;
    return {
      address: `0x${String(index + 1).padStart(40, "0")}`,
      amount_percentage: amountPercentage,
      amount_cur: amountCur,
      usd_value: amountCur * 0.00001,
      buy_tx_count_cur: noBuy ? 0 : 1,
      buy_volume_cur: noBuy ? 0 : 10,
      history_bought_cost: noBuy ? 0 : 10,
      current_buy_amount: noBuy ? 0 : 100,
      buy_amount_cur: noBuy ? 0 : 100,
      token_transfer_in: [1, 36, 88].includes(index)
        ? {
            address: index === 36 ? FOMO_OFFICIAL_SOURCE.toUpperCase().replace("0X", "0x") : FOMO_OFFICIAL_SOURCE,
            tx_hash: `0x${String(index + 1000).padStart(64, "0")}`,
            type: "transfer_in"
          }
        : {
            address: `0x${String(index + 1001).padStart(40, "a")}`.slice(0, 42),
            tx_hash: `0x${String(index + 2000).padStart(64, "0")}`,
            type: "transfer_in"
          },
      // 即使 GMGN 的标签和通用字段全部写着 fomo，也不能替代官方地址判定。
      tags: ["fomo"],
      maker_token_tags: ["transfer_in", "fomo"],
      source: "fomo",
      funding_source: { platform: "fomo" },
      platform: "fomo",
      origin: "fomo",
      is_fomo: true,
      is_fomo_wallet: true,
      fomo: true,
      // 原生币资金来源不是“该代币由 FOMO 官方合约转入”，不能误算。
      native_transfer: { address: FOMO_OFFICIAL_SOURCE }
    };
  });
}

async function newRemoteWalletSourcePage(browser, profile = DESKTOP_PROFILES[0], options = {}) {
  const listProvider = typeof options.list === "function"
    ? options.list
    : () => options.list || remoteHolderList();
  const requestedLimit = options.limit || 100;
  const endpoint = options.endpoint || "/defi/quotation/v1/tokens/top_holders/bsc/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const requestQuery = options.requestQuery || "";
  let holderRequestCount = 0;
  let latestHolderList = [];
  const activityUrls = [];
  const page = await browser.newPage({
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor
  });
  await page.addInitScript(({ verifyResults, historyRecords, hasChainItem, chainItem, officialSource, hangFirstChainResponse, accelerateChainPolling }) => {
      window.__gmgnFomoRecordMessages = [];
      window.__gmgnFomoVerifyMessages = [];
      window.__gmgnCopiedText = "";
      window.__gmgnChainRequestCount = 0;
      if (accelerateChainPolling) {
        const nativeSetTimeout = window.setTimeout.bind(window);
        const nativeSetInterval = window.setInterval.bind(window);
        window.setTimeout = (handler, delay, ...args) => nativeSetTimeout(
          handler,
          Number(delay) === 5000 ? 50 : delay,
          ...args
        );
        window.setInterval = (handler, delay, ...args) => nativeSetInterval(
          handler,
          Number(delay) === 3000 ? 80 : delay,
          ...args
        );
      }
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText(value) {
            window.__gmgnCopiedText = String(value);
            return Promise.resolve();
          }
        }
      });
      const runtime = {
        lastError: null,
        sendMessage(message, callback) {
          if (message?.type === "VERIFY_GMGN_FOMO_HOLDERS") {
            window.__gmgnFomoVerifyMessages.push(message);
            const results = message.holders.map((holder) => ({
                address: holder.address,
                txHash: holder.txHash,
                fomo: Object.prototype.hasOwnProperty.call(verifyResults, holder.address)
                  ? verifyResults[holder.address] === true
                  : holder.directFomo === true,
                source: "test-chain-log"
              }));
            return setTimeout(() => callback({ ok: true, results, complete: true }), 5);
          }
          if (message?.type === "RECORD_GMGN_FOMO_APPEARANCES") {
            window.__gmgnFomoRecordMessages.push(message);
            return callback?.({ ok: true });
          }
          if (message?.type === "GET_GMGN_FOMO_HISTORY") {
            return callback?.({ ok: true, records: historyRecords });
          }
          if (message?.type === "GET_GMGN_FOMO_TOKEN_WALLETS" && hasChainItem) {
            window.__gmgnChainRequestCount += 1;
            if (hangFirstChainResponse && window.__gmgnChainRequestCount === 1) return;
            return callback?.({
              ok: true,
              source: "bsc-official-transfer-stream",
              officialSourceAddress: officialSource,
              observedAt: Date.now(),
              item: chainItem
            });
          }
          if (message?.type === "GET_GMGN_FOMO_TOKEN_WALLETS") {
            // 旧的页面桥回归样例仍用于覆盖不同 GMGN 响应结构；生产代码已不
            // 再使用这些 Top100 数字。这里把桥已严格确认的样例转换成等价的
            // 链上监控快照，保证测试验证的是同一套 UI，而非恢复双数据源。
            const holders = Array.isArray(window.__gmgnHolderTestMessage?.holders)
              ? window.__gmgnHolderTestMessage.holders
              : [];
            const strict = holders.filter((holder) => (
              holder?.status === true
              && holder?.noBuy === true
              && holder?.excludedLiquidityPool !== true
            ));
            const wallets = strict.map((holder) => ({
              address: holder.address,
              entryAt: holder.entryAt || Date.now(),
              lastOfficialTransferAt: holder.entryAt || Date.now(),
              officialTransferCount: Math.max(1, Number(holder.officialTransferCount) || 1),
              txHash: holder.txHash || "",
              balance: "1",
              percentage: Number(holder.percentage) || 0,
              currentHolding: true,
              officialPercentage: Number(holder.percentage) || 0,
              peakPercentage: Number(holder.percentage) || 0,
              exitedPercentage: 0,
              exitRate: 0,
              exitKnown: true,
              verificationSource: "bsc-official-transfer",
              walletType: "eoa"
            }));
            return callback?.({
              ok: true,
              source: "bsc-official-transfer-stream",
              officialSourceAddress: officialSource,
              observedAt: Date.now(),
              item: {
                token: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                pendingCount: 0,
                officialCount: wallets.length,
                holdingCount: wallets.length,
                holdingShare: wallets.reduce((sum, wallet) => sum + wallet.percentage, 0),
                exitedCount: 0,
                exitedShare: 0,
                officialWallets: wallets
              }
            });
          }
          return callback?.({ ok: false });
        }
      };
      Object.defineProperty(window.chrome, "runtime", { configurable: true, value: runtime });
    }, {
      verifyResults: options.verifyResults || {},
      historyRecords: options.historyRecords || [],
      hasChainItem: Object.prototype.hasOwnProperty.call(options, "chainItem"),
      chainItem: options.chainItem || null,
      officialSource: FOMO_OFFICIAL_SOURCE,
      hangFirstChainResponse: options.hangFirstChainResponse === true,
      accelerateChainPolling: options.accelerateChainPolling === true
    });
  await page.route("https://gmgn.ai/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/vas/api/v1/wallet_activity/bsc") {
      activityUrls.push(url.href);
      const wallet = String(url.searchParams.get("wallet") || "").toLowerCase();
      const cursor = String(url.searchParams.get("cursor") || "");
      const payload = typeof options.activityProvider === "function"
        ? options.activityProvider(wallet, cursor, url)
        : (() => {
            const holder = latestHolderList.find((item) => String(item?.address || "").toLowerCase() === wallet);
            const source = String(holder?.token_transfer_in?.address || "").toLowerCase();
            return {
              activities: [{
                event_type: "transfer_in",
                token: {
                  address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                  total_supply: "1000000000"
                },
                to_address: wallet,
                from_address: /^0x[0-9a-f]{40}$/.test(source)
                  ? source
                  : "0x1111111111111111111111111111111111111111",
                timestamp: 1787168023,
                price_usd: "0.00001",
                token_amount: "1000000",
                tx_hash: `0x${"a".repeat(64)}`
              }],
              next: ""
            };
          })();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, data: payload })
      });
    }
    if (/holder/i.test(url.pathname)) {
      holderRequestCount += 1;
      latestHolderList = listProvider(holderRequestCount, url);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          code: 0,
          data: { list: latestHolderList }
        })
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: walletSourceHtml()
    });
  });
  await page.goto("https://gmgn.ai/bsc/token/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  if (profile.zoom && profile.zoom !== 1) {
    await page.evaluate((zoom) => {
      document.documentElement.style.zoom = String(zoom);
    }, profile.zoom);
  }
  await page.addStyleTag({ path: WALLET_SOURCE_STYLE });
  await page.addScriptTag({ path: WALLET_SOURCE_BRIDGE_SCRIPT });
  await page.addScriptTag({ path: WALLET_SOURCE_SCRIPT });
  await page.evaluate(() => {
    window.addEventListener("message", (event) => {
      if (event.data?.type === "GMGN_HELPER_HOLDER_STATS_V1") window.__gmgnHolderTestMessage = event.data;
    });
  });
  await page.evaluate(({ endpoint, limit, requestQuery }) => fetch(`${endpoint}?limit=${limit}&tag=All${requestQuery}`)
    .then((response) => response.json()), { endpoint, limit: requestedLimit, requestQuery });
  await page.waitForTimeout(100);
  const bridgeMessage = await page.evaluate(() => window.__gmgnHolderTestMessage || null);
  assert.ok(bridgeMessage, "页面数据桥应捕获 GMGN 持有人响应");
  assert.equal(
    bridgeMessage.identification,
    options.expectedBridgeIdentification || "official-token-transfer-in"
  );
  assert.equal(bridgeMessage.officialSourceAddress, FOMO_OFFICIAL_SOURCE);
  assert.equal(bridgeMessage.tokenMarketCapUsd, 10000, "应由持仓金额/占比稳定计算当前代币市值");
  assert.equal(bridgeMessage.tokenPriceUsd, 0.00001, "应由美元持仓/代币数量计算当前价格");
  page.__gmgnActivityUrls = activityUrls;
  return page;
}

async function testWalletSourceStats(browser) {
  for (const profile of DESKTOP_PROFILES) {
    const page = await newWalletSourcePage(browser, profile);
    const panel = page.locator("#gmgn-fomo-wallet-stats");
    await panel.waitFor({ state: "visible" });
    assert.equal(await panel.textContent(), "FOMO … · 监控读取中");
    assert.equal(await panel.getAttribute("data-has-fomo"), "false");
    assert.equal(await panel.getAttribute("data-complete"), "false");
    assert.equal(
      await panel.evaluate((element) => element.previousElementSibling?.id),
      "holders-tab",
      "统计标签应跟随持有者 Tab，不能插到交易者或其他栏位后"
    );
    const currentTrigger = page.locator("#gmgn-fomo-current-trigger");
    await currentTrigger.waitFor({ state: "visible" });
    assert.equal(
      await currentTrigger.evaluate((element) => element.previousElementSibling?.id),
      "fishing-wallet-tab",
      "FOMO钱包入口必须跟随钓鱼钱包筛选，不能依赖屏幕坐标"
    );
    assert.equal(
      await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor),
      "rgb(12, 12, 12)",
      "FOMO 样式不能修改详情页背景"
    );
    await page.close();
  }

  const chainEntryAt = Date.now() - 90_000;
  const chainWalletsPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[1], {
    chainItem: {
      token: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      decimals: 6,
      symbol: "TEST",
      pendingCount: 0,
      officialCount: 3,
      holdingCount: 2,
      // 故意提供错误的聚合值：页面顶部必须以同一响应中的钱包明细求和，
      // 不能读取可能滞后的 background aggregate。
      holdingShare: 0,
      exitedCount: 2,
      exitedShare: 0.09,
      officialWallets: [
        {
          address: "0x637dd5e141817e6c7363a4f9b3bcc16e0d34c0c2",
          entryAt: chainEntryAt,
          txHash: `0x${"c".repeat(64)}`,
          balance: "3500000",
          officialBalance: "5000000",
          exitedBalance: "1500000",
          percentage: 0.0035,
          currentHolding: true,
          officialPercentage: 0.005,
          peakPercentage: 0.005,
          exitedPercentage: 0.0015,
          exitRate: 0.3,
          exitKnown: true,
          verificationSource: "bsc-official-transfer"
        },
        {
          address: "0x7fe000000000000000000000000000000000ea75",
          entryAt: chainEntryAt - 30_000,
          txHash: `0x${"d".repeat(64)}`,
          balance: "2000000",
          officialBalance: "2000000",
          exitedBalance: "0",
          percentage: 0.002,
          currentHolding: true,
          officialPercentage: 0.002,
          peakPercentage: 0.002,
          exitedPercentage: 0,
          exitRate: 0,
          exitKnown: true,
          verificationSource: "bsc-official-transfer"
        },
        {
          address: "0x8fe000000000000000000000000000000000ea75",
          entryAt: chainEntryAt - 60_000,
          txHash: `0x${"e".repeat(64)}`,
          balance: "0",
          officialBalance: "2000000",
          exitedBalance: "2000000",
          percentage: 0,
          currentHolding: false,
          officialPercentage: 0.002,
          peakPercentage: 0.002,
          exitedPercentage: 0.002,
          exitRate: 1,
          exitKnown: true,
          verificationSource: "bsc-official-transfer"
        }
      ]
    }
  });
  await chainWalletsPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 2 · 持仓 0.55%"
      && document.querySelector("#gmgn-fomo-current-trigger")?.textContent === "FOMO钱包 2"
  ));
  await chainWalletsPage.locator("#gmgn-fomo-current-trigger").click();
  const chainWalletPanel = chainWalletsPage.locator("#gmgn-fomo-current-panel");
  await chainWalletPanel.waitFor({ state: "visible" });
  assert.equal(await chainWalletPanel.locator(".gmgn-fomo-current-row").count(), 3);
  assert.match(await chainWalletPanel.textContent(), /3 个官方直转 · 仍持仓 2 个 \/ 0\.55% · 已撤出 0\.35%/);
  assert.match(await chainWalletPanel.textContent(), /\$35\.00/);
  assert.match(await chainWalletPanel.textContent(), /0\.35% \/ 0\.50%/);
  assert.match(await chainWalletPanel.textContent(), /0\.15% · 撤出 30%/);
  assert.match(await chainWalletPanel.textContent(), /代币数量 3\.5 TEST/);
  assert.match(await chainWalletPanel.textContent(), /转出数量 1\.5 TEST/);
  assert.match(await chainWalletPanel.textContent(), /当前已清仓/);
  const exitLevels = await chainWalletPanel.locator(".gmgn-fomo-current-value.is-exit").evaluateAll((elements) => (
    elements.map((element) => ({
      level: element.dataset.exitLevel,
      color: getComputedStyle(element.querySelector("strong")).color,
      background: getComputedStyle(element).backgroundColor
    }))
  ));
  assert.deepEqual(
    exitLevels.map((item) => item.level),
    ["medium", "none", "critical"],
    "撤出率应按30%、0%、100%分别显示中等、未撤出、严重状态"
  );
  assert.equal(exitLevels[0].color, "rgb(255, 178, 77)", "30%撤出率应显示橙色");
  assert.equal(exitLevels[1].color, "rgb(80, 217, 154)", "0%撤出率应显示绿色");
  assert.equal(exitLevels[2].color, "rgb(255, 102, 114)", "100%撤出率必须显示醒目红色");
  assert.notEqual(exitLevels[2].background, exitLevels[0].background, "严重撤出必须有区别于中等撤出的背景提示");
  const firstChainWallet = chainWalletPanel.locator(".gmgn-fomo-current-row").first();
  assert.equal(
    await firstChainWallet.getAttribute("href"),
    "https://gmgn.ai/bsc/address/0x637dd5e141817e6c7363a4f9b3bcc16e0d34c0c2",
    "点击 FOMO 钱包必须打开 GMGN 钱包详情"
  );
  assert.equal(await firstChainWallet.getAttribute("target"), "_blank");
  const currentBounds = await chainWalletPanel.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: innerWidth, height: innerHeight };
  });
  assert.ok(currentBounds.left >= 0 && currentBounds.right <= currentBounds.width + 1);
  assert.ok(currentBounds.top >= 0 && currentBounds.bottom <= currentBounds.height + 1);
  await chainWalletsPage.close();

  const recoveredChainPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    chainItem: {
      token: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      pendingCount: 0,
      officialCount: 1,
      holdingCount: 1,
      holdingShare: 0.0042,
      officialWallets: [{
        address: "0x637dd5e141817e6c7363a4f9b3bcc16e0d34c0c2",
        entryAt: chainEntryAt,
        balance: "4200000",
        percentage: 0.0042,
        currentHolding: true,
        verificationSource: "bsc-official-transfer"
      }]
    },
    hangFirstChainResponse: true,
    accelerateChainPolling: true
  });
  await recoveredChainPage.waitForFunction(() => (
    window.__gmgnChainRequestCount >= 2
      && document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 1 · 持仓 0.42%"
  ));
  assert.ok(
    await recoveredChainPage.evaluate(() => window.__gmgnChainRequestCount) >= 2,
    "后台消息无回调时必须超时解锁并自动重试，不能永久停在监控读取中"
  );
  await recoveredChainPage.close();

  const partialPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: remoteHolderList().slice(0, 20),
    limit: 20
  });
  const partialPanel = partialPage.locator("#gmgn-fomo-wallet-stats");
  await partialPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 1 · 持仓 1.10%"
  ));
  assert.equal(await partialPanel.textContent(), "FOMO 1 · 持仓 1.10%", "不足 Top100 时只能显示当前响应已确认的官方转入");
  assert.equal(await partialPanel.getAttribute("data-complete"), "true");
  assert.match(await partialPanel.getAttribute("title"), /插件链上监控/);
  await partialPage.close();

  const zeroBalanceList = remoteHolderList();
  zeroBalanceList[99] = {
    ...zeroBalanceList[99],
    token_transfer_in: { address: FOMO_OFFICIAL_SOURCE, type: "transfer_in" },
    balance: "0",
    amount_percentage: 0
  };
  const zeroBalancePage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: zeroBalanceList
  });
  await zeroBalancePage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 3 · 持仓 2.10%"
  ));
  assert.equal(
    await zeroBalancePage.locator("#gmgn-fomo-wallet-stats").textContent(),
    "FOMO 3 · 持仓 2.10%",
    "明确零余额的历史钱包不能计入 FOMO 当前持有人"
  );
  await zeroBalancePage.close();

  const boughtFromOfficialList = remoteHolderList();
  boughtFromOfficialList[5] = {
    ...boughtFromOfficialList[5],
    token_transfer_in: {
      address: FOMO_OFFICIAL_SOURCE,
      tx_hash: boughtFromOfficialList[5].token_transfer_in.tx_hash,
      type: "transfer_in"
    }
  };
  const boughtFromOfficialPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: boughtFromOfficialList
  });
  await boughtFromOfficialPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 3 · 持仓 2.10%"
  ));
  assert.equal(
    await boughtFromOfficialPage.evaluate(() => window.__gmgnHolderTestMessage?.holders.some(
      (holder) => holder.address === "0x0000000000000000000000000000000000000006"
        && holder.noBuy === true
    )),
    false,
    "即使转入来源是官方地址，只要存在买入记录就不能计入 FOMO 钱包"
  );
  await boughtFromOfficialPage.close();

  const unknownBuyList = remoteHolderList();
  for (const field of [
    "buy_tx_count_cur",
    "buy_volume_cur",
    "history_bought_cost",
    "current_buy_amount",
    "buy_amount_cur"
  ]) delete unknownBuyList[1][field];
  const unknownBuyPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: unknownBuyList
  });
  await unknownBuyPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 2 · 持仓 1.00%"
  ));
  assert.equal(
    await unknownBuyPage.evaluate(() => window.__gmgnHolderTestMessage?.holders.some(
      (holder) => holder.address === "0x0000000000000000000000000000000000000002"
        && holder.noBuy === true
    )),
    false,
    "买入字段全部缺失时属于未知，不能凭官方来源或 FOMO 标签提前计数"
  );
  await unknownBuyPage.close();

  const liquidityPoolList = remoteHolderList();
  liquidityPoolList[1] = {
    ...liquidityPoolList[1],
    name: "Pancake V2",
    holder_type: "liquidity_pool",
    addr_type: 2,
    exchange: "pancake_v2"
  };
  const liquidityPoolPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: liquidityPoolList
  });
  await liquidityPoolPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 2 · 持仓 1.00%"
  ));
  assert.equal(
    await liquidityPoolPage.evaluate(() => window.__gmgnHolderTestMessage?.holders.some(
      (holder) => holder.address === "0x0000000000000000000000000000000000000002"
        && holder.status === true
    )),
    false,
    "Pancake/Uniswap 等流动性池不能作为 FOMO 钱包提交计数"
  );
  await liquidityPoolPage.close();

  const receiptOnlyList = remoteHolderList();
  for (const index of [1, 36, 88]) {
    receiptOnlyList[index] = {
      ...receiptOnlyList[index],
      token_transfer_in: {
        name: index === 36 ? "FOMO" : "",
        tx_hash: receiptOnlyList[index].token_transfer_in.tx_hash,
        type: "transfer_in"
      }
    };
  }
  receiptOnlyList[5] = {
    ...receiptOnlyList[5],
    token_transfer_in: {
      tx_hash: receiptOnlyList[5].token_transfer_in.tx_hash,
      type: "transfer_in"
    }
  };
  const receiptVerifiedPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: receiptOnlyList
  });
  await receiptVerifiedPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 0 · 持仓 0.00%"
    && document.querySelector("#gmgn-fomo-wallet-stats")?.dataset.complete === "true"
  ));
  assert.equal(
    await receiptVerifiedPage.evaluate(() => window.__gmgnFomoVerifyMessages.length),
    0,
    "Top100 只有交易哈希但活动接口未确认官方来源时，不能再用链上回执补成 FOMO"
  );
  await receiptVerifiedPage.close();

  const addressOnlyList = remoteHolderList().map((holder) => {
    const next = { ...holder };
    delete next.token_transfer_in;
    return next;
  });
  const addressOnlyPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: addressOnlyList
  });
  await addressOnlyPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 0 · 持仓 0.00%"
    && document.querySelector("#gmgn-fomo-wallet-stats")?.dataset.complete === "true"
  ));
  assert.equal(
    await addressOnlyPage.evaluate(() => window.__gmgnFomoVerifyMessages.length),
    0,
    "GMGN 活动接口没有官方直转证据时，纯插件必须失败关闭且不得走 RPC 推测"
  );
  await addressOnlyPage.close();

  const gmgnActivityList = remoteHolderList().map((holder) => {
    const next = { ...holder };
    delete next.token_transfer_in;
    return next;
  });
  const gmgnActivityOfficialWallets = new Set([
    gmgnActivityList[1].address,
    gmgnActivityList[36].address
  ]);
  const pagedWallet = gmgnActivityList[1].address;
  const gmgnActivityPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: gmgnActivityList,
    requestQuery: "&client_id=regression-client&app_lang=zh-CN",
    activityProvider(wallet, cursor, url) {
      assert.equal(url.searchParams.getAll("type").includes("transferIn"), true);
      assert.equal(url.searchParams.get("token"), "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
      assert.equal(url.searchParams.get("client_id"), "regression-client");
      if (wallet === pagedWallet && !cursor) {
        return {
          activities: [
            {
              event_type: "transfer_in",
              token: { address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", total_supply: "1000000000" },
              to_address: wallet,
              from_address: "0x1111111111111111111111111111111111111111",
              timestamp: 1787215089,
              price_usd: "0.00009"
            },
            {
              event_type: "transfer_in",
              token: { address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", total_supply: "1000000000" },
              to_address: wallet,
              from_address: FOMO_OFFICIAL_SOURCE,
              timestamp: 1787200000,
              price_usd: "0.00008",
              token_amount: "5000000",
              tx_hash: `0x${"b".repeat(64)}`
            }
          ],
          next: "page-two"
        };
      }
      if (wallet === gmgnActivityList[88].address) {
        return {
          activities: [
            {
              event_type: "transfer_in",
              token: { address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", total_supply: "1000000000" },
              to_address: wallet,
              from_address: FOMO_OFFICIAL_SOURCE
            },
            {
              event_type: "transfer_in",
              token: { address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", total_supply: "1000000000" },
              to_address: "0x9999999999999999999999999999999999999999",
              from_address: FOMO_OFFICIAL_SOURCE
            }
          ],
          next: ""
        };
      }
      const source = gmgnActivityOfficialWallets.has(wallet)
        ? FOMO_OFFICIAL_SOURCE
        : "0x1111111111111111111111111111111111111111";
      return {
        activities: [{
          event_type: "transfer_in",
          token: { address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", total_supply: "1000000000" },
          to_address: wallet,
          from_address: source,
          timestamp: cursor === "page-two" ? 1787168023 : 1787205000,
          price_usd: cursor === "page-two" ? "0.000051745606" : "0.00007",
          token_amount: "6000000",
          tx_hash: `0x${"a".repeat(64)}`
        }],
        next: ""
      };
    }
  });
  await gmgnActivityPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 2 · 持仓 1.85%"
    && document.querySelector("#gmgn-fomo-wallet-stats")?.dataset.complete === "true"
    && window.__gmgnHolderTestMessage?.holders?.some((holder) => (
      holder.address === "0x0000000000000000000000000000000000000002"
      && holder.historyComplete === true
    ))
  ));
  assert.equal(
    await gmgnActivityPage.evaluate(() => window.__gmgnFomoVerifyMessages.length),
    0,
    "GMGN wallet_activity 已完成来源核验时不得再触发链上 RPC"
  );
  assert.equal(
    gmgnActivityPage.__gmgnActivityUrls.some((value) => new URL(value).searchParams.get("cursor") === "page-two"),
    true,
    "最近一条不是官方来源时必须继续翻页查找更早的官方 transferIn"
  );
  const pagedEvidence = await gmgnActivityPage.evaluate((wallet) => (
    window.__gmgnHolderTestMessage?.holders.find((holder) => holder.address === wallet)
  ), pagedWallet);
  assert.equal(pagedEvidence.entryAt, 1787168023000, "必须以完整分页中最早的官方转入作为进场时间");
  assert.equal(pagedEvidence.entryMarketCapUsd, 51745.606, "官方转入价格乘总供应量应得到真实进场市值");
  assert.equal(pagedEvidence.officialTransferCount, 2, "同一钱包的多次官方转入必须完整计数");
  assert.equal(pagedEvidence.entryComplete, true, "只有分页自然结束且行情字段完整时才允许用于收益统计");
  assert.equal(
    await gmgnActivityPage.evaluate((wallet) => (
      window.__gmgnHolderTestMessage?.holders.find((holder) => holder.address === wallet)?.status
    ), gmgnActivityList[88].address),
    false,
    "来源地址相同但代币或接收钱包不匹配时绝不能误算为 FOMO"
  );
  await gmgnActivityPage.close();

  const incompleteActivityList = remoteHolderList().slice(0, 20).map((holder) => {
    const next = { ...holder };
    delete next.token_transfer_in;
    return next;
  });
  const incompleteActivityPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: incompleteActivityList,
    limit: 20,
    expectedBridgeIdentification: "official-token-transfer-in",
    activityProvider(wallet, cursor) {
      return {
        activities: [{
          event_type: "transfer_in",
          token: { address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
          to_address: wallet,
          from_address: FOMO_OFFICIAL_SOURCE
        }],
        next: `${cursor || "page"}-next`
      };
    }
  });
  await incompleteActivityPage.waitForFunction(() => window.__gmgnHolderTestMessage?.holders.find(
    (holder) => holder.address === "0x0000000000000000000000000000000000000002"
  )?.verificationSource === "gmgn-wallet-activity");
  assert.equal(
    await incompleteActivityPage.evaluate(() => window.__gmgnHolderTestMessage?.holders.find(
      (holder) => holder.address === "0x0000000000000000000000000000000000000002"
    )?.status),
    true,
    "分页首屏精确命中官方直转后必须立即确认身份，不能等待完整历史"
  );
  assert.equal(
    await incompleteActivityPage.evaluate(() => window.__gmgnHolderTestMessage?.holders.find(
      (holder) => holder.address === "0x0000000000000000000000000000000000000002"
    )?.historyComplete),
    false,
    "活动分页未自然结束时只能把身份确认，首次进场历史仍须标记未补全"
  );
  assert.equal(
    await incompleteActivityPage.evaluate(() => window.__gmgnFomoVerifyMessages.length),
    0,
    "活动接口分页不完整时不得改走 RPC 并产生另一套识别口径"
  );
  await incompleteActivityPage.close();

  const markerOnlyList = remoteHolderList().map((holder) => ({
    ...holder,
    token_transfer_in: { name: "FOMO", type: "transfer_in" }
  }));
  const markerOnlyPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: markerOnlyList
  });
  await markerOnlyPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 0 · 持仓 0.00%"
  ));
  assert.equal(
    await markerOnlyPage.locator("#gmgn-fomo-wallet-stats").getAttribute("data-has-fomo"),
    "false",
    "GMGN 给全部持有人加 FOMO 名称/图标时，未匹配指定官方地址不得计入"
  );
  assert.equal(
    await markerOnlyPage.evaluate(() => window.__gmgnFomoRecordMessages.at(-1)?.appearances.length),
    0,
    "未确认官方地址转入的钱包不得写入历史记录"
  );
  await markerOnlyPage.close();

  const refreshedHolderList = remoteHolderList();
  refreshedHolderList[88] = {
    ...refreshedHolderList[88],
    token_transfer_in: {
      address: "0x9999999999999999999999999999999999999999",
      type: "transfer_in"
    }
  };
  const autoRefreshPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    requestQuery: "&page=1&offset=0",
    list: (requestNumber) => requestNumber === 1 ? remoteHolderList() : refreshedHolderList
  });
  await autoRefreshPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 3 · 持仓 2.10%"
  ));
  await autoRefreshPage.waitForTimeout(3200);
  assert.equal(
    await autoRefreshPage.locator("#gmgn-fomo-wallet-stats").textContent(),
    "FOMO 3 · 持仓 2.10%",
    "后续只显示最近一次非官方转入时，不能抹掉更早已确认的官方转入历史"
  );
  assert.equal(
    await autoRefreshPage.locator("#gmgn-fomo-wallet-stats").getAttribute("data-complete"),
    "true",
    "当前 CA 的完整 Top100 应每 3 秒自动刷新，无需重载详情页"
  );
  await autoRefreshPage.close();

  const simplifiedRefreshList = remoteHolderList().map((holder) => {
    const next = { ...holder };
    delete next.token_transfer_in;
    return next;
  });
  simplifiedRefreshList[1].amount_percentage = 0.012;
  const simplifiedRefreshPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    list: (requestNumber) => requestNumber === 1 ? remoteHolderList() : simplifiedRefreshList
  });
  await simplifiedRefreshPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 3 · 持仓 2.20%"
  ), null, { timeout: 5000 });
  assert.equal(
    await simplifiedRefreshPage.locator("#gmgn-fomo-wallet-stats").getAttribute("data-complete"),
    "true",
    "后续简化响应缺少来源字段时，不能把先前确认的 FOMO 覆盖成 0"
  );
  await simplifiedRefreshPage.close();

  const alternateEndpointPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    endpoint: "/defi/quotation/v1/token_holders/bsc/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  });
  await alternateEndpointPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 3 · 持仓 2.10%"
  ));
  assert.equal(
    await alternateEndpointPage.locator("#gmgn-fomo-wallet-stats").getAttribute("data-complete"),
    "true",
    "不同 GMGN 版本的 token_holders 路径仍应自动读取完整 Top100"
  );
  await alternateEndpointPage.close();

  const historyPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    historyRecords: [{
      token: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      tokenSymbol: "ALPHA",
      tokenName: "Alpha Token",
      wallet: "0x0000000000000000000000000000000000000002",
      firstObservedAt: Date.now() - 60000,
      entryAt: Date.now() - 60000,
      entryComplete: true,
      lastSeenAt: Date.now(),
      latestHolderPercentage: 0.011,
      entryMarketCapUsd: 10000,
      latestMarketCapUsd: 12000,
      entryPriceUsd: 0.00001,
      latestPriceUsd: 0.000012
    }]
  });
  await historyPage.waitForFunction(() => window.__gmgnFomoRecordMessages?.length > 0);
  const recordedSnapshot = await historyPage.evaluate(() => window.__gmgnFomoRecordMessages.at(-1));
  assert.equal(recordedSnapshot.appearances.length, 3, "完整 Top100 应记录每个已确认 FOMO 钱包");
  assert.equal(recordedSnapshot.tokenMarketCapUsd, 10000);
  assert.equal(recordedSnapshot.strictComplete, true, "详情页完整核验结果必须同步给全局候选面板区分统计口径");
  assert.equal(recordedSnapshot.tokenSymbol, "ALPHA", "详情页记录应带上代币符号");
  assert.equal(recordedSnapshot.tokenName, "Alpha Token", "详情页记录应带上代币名称");
  await historyPage.locator("#gmgn-fomo-wallet-stats").click();
  await historyPage.locator("#gmgn-fomo-current-panel").waitFor({ state: "visible" });
  await historyPage.getByRole("button", { name: "出现记录" }).click();
  await historyPage.locator("#gmgn-fomo-history-panel").waitFor({ state: "visible" });
  assert.match(await historyPage.locator("#gmgn-fomo-history-panel").textContent(), /\+20\.00%/);
  assert.match(await historyPage.locator("#gmgn-fomo-history-panel").textContent(), /持仓 1\.10%/);
  const tokenLink = historyPage.locator(".gmgn-fomo-history-link").first();
  const walletLink = historyPage.locator(".gmgn-fomo-history-link.is-wallet").first();
  assert.match(await tokenLink.textContent(), /ALPHA/);
  assert.equal(await tokenLink.getAttribute("href"), "https://gmgn.ai/bsc/token/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(await walletLink.getAttribute("href"), "https://gmgn.ai/bsc/address/0x0000000000000000000000000000000000000002");
  assert.equal(await tokenLink.getAttribute("target"), "_blank");
  assert.equal(await walletLink.getAttribute("target"), "_blank");
  await historyPage.getByRole("button", { name: "复制 CA" }).click();
  assert.equal(
    await historyPage.evaluate(() => window.__gmgnCopiedText),
    "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "复制 CA 必须写入完整地址"
  );
  await historyPage.getByRole("button", { name: "复制钱包" }).click();
  assert.equal(
    await historyPage.evaluate(() => window.__gmgnCopiedText),
    "0x0000000000000000000000000000000000000002",
    "复制钱包必须写入完整地址"
  );
  const historyBounds = await historyPage.locator("#gmgn-fomo-history-panel").evaluate((element) => {
    const panel = element.getBoundingClientRect();
    const rows = Array.from(element.querySelectorAll(".gmgn-fomo-history-row")).map((row) => row.getBoundingClientRect());
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      panel: { left: panel.left, right: panel.right, top: panel.top, bottom: panel.bottom },
      rows: rows.map((row) => ({ left: row.left, right: row.right }))
    };
  });
  assert.ok(historyBounds.panel.left >= 0 && historyBounds.panel.right <= historyBounds.viewportWidth + 1);
  assert.ok(historyBounds.panel.top >= 0 && historyBounds.panel.bottom <= historyBounds.viewportHeight + 1);
  assert.ok(historyBounds.rows.every((row) => row.left >= historyBounds.panel.left && row.right <= historyBounds.panel.right + 1));
  assert.equal(
    await historyPage.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor),
    "rgb(12, 12, 12)",
    "历史记录弹层不能改写 GMGN 页面背景"
  );
  await historyPage.close();

  const platformTitle = "The Fastest Multi-Chain Meme Trading Terminal";
  const dirtyHistoryPage = await newRemoteWalletSourcePage(browser, DESKTOP_PROFILES[0], {
    historyRecords: [{
      token: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      tokenSymbol: platformTitle,
      tokenName: platformTitle,
      wallet: "0x0000000000000000000000000000000000000003",
      firstObservedAt: Date.now() - 60000,
      entryAt: Date.now() - 60000,
      entryComplete: true,
      lastSeenAt: Date.now(),
      latestHolderPercentage: 0.005,
      entryMarketCapUsd: 10000,
      latestMarketCapUsd: 12000
    }]
  });
  await dirtyHistoryPage.locator("#gmgn-fomo-wallet-stats").click();
  await dirtyHistoryPage.locator("#gmgn-fomo-current-panel").waitFor({ state: "visible" });
  await dirtyHistoryPage.getByRole("button", { name: "出现记录" }).click();
  await dirtyHistoryPage.locator("#gmgn-fomo-history-panel").waitFor({ state: "visible" });
  const dirtyHistoryText = await dirtyHistoryPage.locator("#gmgn-fomo-history-panel").textContent();
  assert.doesNotMatch(dirtyHistoryText, /The Fastest Multi-Chain Meme Trading Terminal/i, "历史旧数据不能继续显示 GMGN 网页标题");
  assert.match(dirtyHistoryText, /未知代币/, "没有可信 symbol/name 时应显示未知代币和 CA，不得伪造名称");
  await dirtyHistoryPage.close();

  const unrelatedHolderPage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await unrelatedHolderPage.route("https://gmgn.ai/**", (route) => {
    const url = new URL(route.request().url());
    if (/holder_traders/i.test(url.pathname)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, data: { list: remoteHolderList() } })
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: walletSourceHtml()
    });
  });
  await unrelatedHolderPage.goto("https://gmgn.ai/bsc/token/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  await unrelatedHolderPage.addScriptTag({ path: WALLET_SOURCE_BRIDGE_SCRIPT });
  await unrelatedHolderPage.evaluate(() => {
    window.__gmgnHolderMessages = [];
    window.addEventListener("message", (event) => {
      if (event.data?.type === "GMGN_HELPER_HOLDER_STATS_V1") {
        window.__gmgnHolderMessages.push(event.data);
      }
    });
    return fetch("/defi/quotation/v1/tokens/holder_traders/bsc/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?limit=100&tag=All")
      .then((response) => response.json());
  });
  await unrelatedHolderPage.waitForTimeout(100);
  assert.equal(
    await unrelatedHolderPage.evaluate(() => window.__gmgnHolderMessages.length),
    0,
    "名称包含 holder 的交易者/统计接口不能冒充 Top100 持有人"
  );
  await unrelatedHolderPage.close();

  for (const profile of DESKTOP_PROFILES) {
    const page = await newRemoteWalletSourcePage(browser, profile);
    const panel = page.locator("#gmgn-fomo-wallet-stats");
    await page.waitForFunction(() => (
      document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO 3 · 持仓 2.10%"
    ));
    assert.equal(await panel.getAttribute("data-complete"), "true");
    assert.match(await panel.getAttribute("title"), /插件链上监控/);
    assert.equal(
      await panel.evaluate((element) => element.previousElementSibling?.id),
      "holders-tab",
      "Top100 统计标签仍必须跟随持有者 Tab"
    );
    await page.close();
  }

  const dynamicPage = await newWalletSourcePage(browser, DESKTOP_PROFILES[1]);
  await dynamicPage.locator("#gmgn-fomo-wallet-stats").waitFor({ state: "visible" });
  await dynamicPage.evaluate(() => {
    const tooltip = document.createElement("div");
    tooltip.id = "fomo-source-tip";
    tooltip.setAttribute("role", "tooltip");
    tooltip.textContent = "FOMO";
    document.body.appendChild(tooltip);

    const row = document.createElement("div");
    row.setAttribute("role", "row");
    row.dataset.rowKey = "four";
    row.innerHTML = `
      <a data-testid="table-cell-holder" href="/bsc/address/0x4444444444444444444444444444444444444444">4 0x44...4444</a>
      <button type="button" aria-describedby="fomo-source-tip"><svg viewBox="0 0 4 4"><path d="M0 0h4v4H0z"/></svg></button>
      <span>$10 0.1%</span>`;
    document.querySelector("#source-table").appendChild(row);
  });
  await dynamicPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO … · 监控读取中"
  ));

  await dynamicPage.evaluate(() => {
    document.querySelector("#traders-tab").setAttribute("aria-selected", "false");
    document.querySelector("#holders-tab").setAttribute("aria-selected", "true");
    document.querySelector("#source-table").innerHTML = `
      <div role="row"><span>钱包</span><span>资金来源</span><span>余额</span></div>
      <div role="row" data-row-key="holder-one">
        <a data-testid="table-cell-holder" href="/bsc/address/0x5555555555555555555555555555555555555555">1 0x55...5555</a>
        <button aria-label="Other">Other</button>
      </div>`;
  });
  await dynamicPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO … · 监控读取中"
  ), null, { timeout: 2500 });

  await dynamicPage.evaluate(() => {
    for (const suffix of ["6666", "7777"]) {
      const row = document.createElement("div");
      row.setAttribute("role", "row");
      row.dataset.rowKey = `tooltip-${suffix}`;
      row.innerHTML = `
        <a data-testid="table-cell-holder" href="/bsc/address/0x${suffix.repeat(10)}">0x${suffix.slice(0, 2)}...${suffix}</a>
        <button class="tooltip-source" type="button"><svg viewBox="0 0 12 12"><path d="M2 2h3v8H2zM7 2h3v8H7z"/></svg></button>`;
      document.querySelector("#source-table").appendChild(row);
    }
    document.querySelector(".tooltip-source").addEventListener("pointerover", () => {
      const tooltip = document.createElement("div");
      tooltip.setAttribute("role", "tooltip");
      tooltip.textContent = "FOMO";
      document.body.appendChild(tooltip);
    }, { once: true });
  });
  await dynamicPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO … · 监控读取中"
  ));
  await dynamicPage.locator(".tooltip-source").first().hover();
  await dynamicPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-wallet-stats")?.textContent === "FOMO … · 监控读取中"
  ));
  await dynamicPage.close();

  const nonDetailPage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await nonDetailPage.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: walletSourceHtml()
  }));
  await nonDetailPage.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await nonDetailPage.addScriptTag({ path: WALLET_SOURCE_SCRIPT });
  await nonDetailPage.waitForTimeout(250);
  assert.equal(await nonDetailPage.locator("#gmgn-fomo-wallet-stats").count(), 0, "非详情路由不应扫描钱包来源");
  await nonDetailPage.close();
}

async function testExtensionContextInvalidation(browser) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error?.message || error)));
  await page.addInitScript(() => {
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        sendMessage() {
          throw new Error("Extension context invalidated.");
        }
      }
    });
  });
  await page.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body style="margin:0;background:#0c0c0c"><main>GMGN</main></body></html>'
  }));
  await page.goto("https://gmgn.ai/bsc/token/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  await page.addScriptTag({ path: WALLET_SOURCE_SCRIPT });
  await page.evaluate((sourceAddress) => {
    window.postMessage({
      type: "GMGN_HELPER_HOLDER_STATS_V1",
      routeKey: location.pathname,
      fomoCount: 0,
      scanned: 100,
      dataComplete: true,
      unresolved: 0,
      officialSourceAddress: sourceAddress,
      holders: []
    }, location.origin);
  }, FOMO_OFFICIAL_SOURCE);
  await page.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await page.waitForTimeout(100);
  assert.deepEqual(pageErrors, [], "扩展更新后旧页面调用失效 runtime 时不能产生未捕获错误");
  await page.close();
}

function radarHolderList() {
  const confirmed = new Set([0, 1, 2]);
  return Array.from({ length: 100 }, (_, index) => {
    const noBuy = index < 5;
    const percentage = confirmed.has(index) ? 0.006 : 0.0001;
    return {
      address: `0x${String(index + 301).padStart(40, "0")}`,
      amount_percentage: percentage,
      amount_cur: percentage * 1e9,
      usd_value: percentage * 12000,
      buy_tx_count_cur: noBuy ? 0 : 1,
      buy_volume_cur: noBuy ? 0 : 10,
      history_bought_cost: noBuy ? 0 : 10,
      current_buy_amount: noBuy ? 0 : 100,
      buy_amount_cur: noBuy ? 0 : 100,
      ...(index === 4 ? { addr_type: 2, exchange: "Pancake V2", name: "Pancake V2" } : {})
    };
  });
}

async function newFomoRadarUiPage(browser, profile, response = {}) {
  const page = await browser.newPage({
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor
  });
  await page.addInitScript((radarResponse) => {
    window.__fomoRadarRuntimeMessages = [];
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        lastError: null,
        sendMessage(message, callback) {
          window.__fomoRadarRuntimeMessages.push(message);
          setTimeout(() => callback?.({ ok: true, ...radarResponse }), 5);
        }
      }
    });
  }, {
    level: response.level || "warning",
    shouldAlert: response.shouldAlert !== false,
    recentCount: response.recentCount ?? 3,
    recentShare: response.recentShare ?? 0.018,
    repeatCount: response.repeatCount ?? 0,
    strongWalletCount: response.strongWalletCount ?? 0
  });
  await page.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body style="margin:0;background:rgb(12,12,12)"><main id="gmgn-page">战壕</main></body></html>'
  }));
  await page.goto("https://gmgn.ai/?chain=bsc&tab=home");
  if (profile.zoom && profile.zoom !== 1) {
    await page.evaluate((zoom) => {
      document.documentElement.style.zoom = String(zoom);
    }, profile.zoom);
  }
  await page.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  return page;
}

async function testFomoRadarDrag(browser) {
  const storageKey = "gmgnFomoRadarPositionV1";
  const page = await newFomoRadarUiPage(browser, DESKTOP_PROFILES[2], { shouldAlert: false });
  await page.evaluate((key) => localStorage.removeItem(key), storageKey);
  await page.reload();
  await page.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await page.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")
  ));

  const before = await page.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    const toggle = root?.querySelector(".toggle");
    const bounds = toggle?.getBoundingClientRect();
    return bounds ? {
      left: bounds.left,
      top: bounds.top,
      width: bounds.width,
      height: bounds.height
    } : null;
  });
  assert.ok(before, "FOMO 折叠启动器必须存在才能拖动");

  const pointerStart = {
    x: before.left + Math.min(28, before.width / 3),
    y: before.top + before.height / 2
  };
  const pointerEnd = { x: 180, y: 245 };
  await page.mouse.move(pointerStart.x, pointerStart.y);
  await page.mouse.down();
  await page.mouse.move(pointerEnd.x, pointerEnd.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(80);

  const dragged = await page.evaluate((key) => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    const wrapper = root?.querySelector(".root");
    const toggle = root?.querySelector(".toggle");
    const bounds = wrapper?.getBoundingClientRect();
    return {
      bounds: bounds ? {
        left: bounds.left,
        top: bounds.top,
        right: bounds.right,
        bottom: bounds.bottom
      } : null,
      expanded: toggle?.getAttribute("aria-expanded"),
      stored: JSON.parse(localStorage.getItem(key) || "null"),
      width: innerWidth,
      height: innerHeight
    };
  }, storageKey);
  assert.ok(dragged.bounds, "拖动后 FOMO 启动器不能消失");
  assert.equal(dragged.expanded, "false", "拖动启动器不能误触发单击打开面板");
  assert.ok(Math.abs(dragged.bounds.left - (before.left + pointerEnd.x - pointerStart.x)) <= 2);
  assert.ok(Math.abs(dragged.bounds.top - (before.top + pointerEnd.y - pointerStart.y)) <= 2);
  assert.ok(dragged.bounds.left >= 8 && dragged.bounds.right <= dragged.width - 8 + 1);
  assert.ok(dragged.bounds.top >= 8 && dragged.bounds.bottom <= dragged.height - 8 + 1);
  assert.deepEqual(dragged.stored, {
    x: Math.round(dragged.bounds.left),
    y: Math.round(dragged.bounds.top)
  }, "拖动结束后必须保存最终位置");

  await page.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click()
  ));
  const expandedPosition = await page.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    const panel = root?.querySelector(".panel")?.getBoundingClientRect();
    return panel ? {
      left: panel.left,
      top: panel.top,
      right: panel.right,
      bottom: panel.bottom,
      width: innerWidth,
      height: innerHeight
    } : null;
  });
  assert.ok(expandedPosition, "拖动后的启动器仍必须能正常单击打开面板");
  assert.ok(
    expandedPosition.left >= 0 && expandedPosition.right <= expandedPosition.width + 1,
    `展开面板不能横向越界：${JSON.stringify(expandedPosition)}`
  );
  assert.ok(
    expandedPosition.top >= 0 && expandedPosition.bottom <= expandedPosition.height + 1,
    `展开面板不能纵向越界：${JSON.stringify(expandedPosition)}`
  );
  await page.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".close")?.click()
  ));

  await page.reload();
  await page.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await page.waitForFunction(({ x, y }) => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".root");
    const bounds = root?.getBoundingClientRect();
    return bounds && Math.abs(bounds.left - x) <= 2 && Math.abs(bounds.top - y) <= 2;
  }, dragged.stored);
  const restored = await page.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".root");
    const bounds = root?.getBoundingClientRect();
    return bounds ? { left: bounds.left, top: bounds.top } : null;
  });
  assert.ok(restored, "页面刷新后必须恢复 FOMO 启动器位置");
  assert.ok(Math.abs(restored.left - dragged.stored.x) <= 2);
  assert.ok(Math.abs(restored.top - dragged.stored.y) <= 2);
  await page.evaluate((key) => localStorage.removeItem(key), storageKey);
  await page.close();
}

async function testFomoRadar(browser) {
  const token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const radarCreatedAtSeconds = Math.floor((Date.now() - (20 * 60 * 1000)) / 1000);
  const holders = radarHolderList();
  const confirmedWallets = holders.slice(0, 3).map((holder) => holder.address);
  const wrongSourceWallet = holders[3].address;
  const poolWallet = holders[4].address;
  const idlePage = await newFomoRadarUiPage(browser, DESKTOP_PROFILES[0], { shouldAlert: false });
  const idleBannerCount = await idlePage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelectorAll(".toast").length || 0
  ));
  assert.equal(idleBannerCount, 0, "FOMO 顶部横幅 DOM 必须彻底移除，不能只做视觉隐藏");
  await idlePage.close();
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await page.addInitScript(() => {
    window.__fomoRadarMessages = [];
    window.__fomoRadarRuntimeMessages = [];
    window.__fomoRadarCopiedText = "";
    window.__gmgnSpaNavigations = [];
    window.__gmgnDocumentMarker = `${Date.now()}-${Math.random()}`;
    window.__NEXT_ROUTER__ = {
      push(pathname) {
        const nextPath = String(pathname || "");
        window.__gmgnSpaNavigations.push(nextPath);
        history.pushState(history.state, "", nextPath);
        document.documentElement.dataset.gmgnTokenRoute = nextPath;
        return Promise.resolve(true);
      }
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText(value) {
          window.__fomoRadarCopiedText = String(value);
          return Promise.resolve();
        }
      }
    });
    window.addEventListener("message", (event) => {
      if (event.data?.type === "GMGN_HELPER_FOMO_RADAR_V1") {
        window.__fomoRadarMessages.push(event.data);
      }
    });
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        lastError: null,
        sendMessage(message, callback) {
          window.__fomoRadarRuntimeMessages.push(message);
          setTimeout(() => callback?.({
            ok: true,
            level: "warning",
            shouldAlert: true,
            recentCount: 3,
            recentShare: 0.018,
            repeatCount: 0,
            strongWalletCount: 0
          }), 5);
        }
      }
    });
  });
  const activityUrls = [];
  const holderUrls = [];
  await page.route(/https:\/\/(?:api\.)?gmgn\.ai\/.*/, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/trenches/feed") {
      return route.fulfill({
        status: 200,
        headers: {
          "access-control-allow-origin": "https://gmgn.ai",
          "access-control-allow-credentials": "true"
        },
        contentType: "application/json",
        body: JSON.stringify({
          code: 0,
          data: {
            list: [{
              address: token,
              symbol: "RADAR",
              name: "Radar Token",
              market_cap: 12000,
              open_timestamp: radarCreatedAtSeconds,
              price: 0.000012
            }, {
              // GMGN 页面/SEO 对象也可能重复携带同一 CA。它的网页标题
              // 不能覆盖前面真实行情对象中的 symbol/name。
              address: token,
              symbol: "The Fastest Multi-Chain Meme Trading Terminal",
              name: "The Fastest Multi-Chain Meme Trading Terminal",
              market_cap: 12000,
              price: 0.000012
            }]
          }
        })
      });
    }
    if (/\/(?:top_holders|token_holders)\/bsc\//.test(url.pathname)) {
      holderUrls.push(url.href);
      return route.fulfill({
        status: 200,
        headers: {
          "access-control-allow-origin": "https://gmgn.ai",
          "access-control-allow-credentials": "true"
        },
        contentType: "application/json",
        body: JSON.stringify({ code: 0, data: { list: holders } })
      });
    }
    if (url.pathname === "/vas/api/v1/wallet_activity/bsc") {
      activityUrls.push(url.href);
      const wallet = String(url.searchParams.get("wallet") || "").toLowerCase();
      const exactSource = confirmedWallets.includes(wallet);
      const source = exactSource
        ? FOMO_OFFICIAL_SOURCE
        : "0x1111111111111111111111111111111111111111";
      return route.fulfill({
        status: 200,
        headers: {
          "access-control-allow-origin": "https://gmgn.ai",
          "access-control-allow-credentials": "true"
        },
        contentType: "application/json",
        body: JSON.stringify({
          code: 0,
          data: {
            activities: [{
              event_type: "transferIn",
              token: { address: token, total_supply: "1000000000" },
              to_address: wallet,
              from_address: source,
              timestamp: Math.floor(Date.now() / 1000) - 30,
              price_usd: "0.000012",
              token_amount: "6000000",
              tx_hash: `0x${wallet.slice(2).padStart(64, "0")}`
            }],
            next: ""
          }
        })
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: '<!doctype html><html><body style="margin:0;background:rgb(12,12,12)"><main>战壕</main></body></html>'
    });
  });
  await page.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await page.addScriptTag({ path: WALLET_SOURCE_BRIDGE_SCRIPT });
  await page.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await page.evaluate(() => fetch("https://api.gmgn.ai/api/trenches/feed?chain=bsc").then((response) => response.json()));
  await page.waitForFunction(() => window.__fomoRadarMessages.some((message) => (
    message.complete === true && message.unresolved === 0
  )), null, { timeout: 10000 });
  const snapshot = await page.evaluate(() => window.__fomoRadarMessages.filter((message) => (
    message.complete === true && message.unresolved === 0
  )).at(-1));
  assert.equal(snapshot.token, token);
  assert.equal(snapshot.symbol, "RADAR", "GMGN 网页标题不能覆盖真实代币 symbol");
  assert.equal(snapshot.name, "Radar Token", "GMGN 网页标题不能覆盖真实代币 name");
  assert.equal(snapshot.tokenMarketCapUsd, 10000, "雷达卡片必须透传当前代币市值，不能把缺失值显示成 0");
  assert.equal(snapshot.tokenCreatedAt, radarCreatedAtSeconds * 1000, "GMGN 秒级创建/开盘时间必须规范为毫秒并透传到雷达");
  assert.equal(snapshot.dataComplete, true, "雷达必须拿到完整 Top100 后才允许完成核验");
  assert.equal(snapshot.fomoCount, 3, "只有官方地址精确转入的三名当前持有人可以计入");
  assert.equal(snapshot.recentCount, 3, "10 分钟进场数必须来自 GMGN 活动接口精确命中的官方转入记录");
  assert.ok(Math.abs(snapshot.fomoShare - 0.018) < 1e-9);
  assert.ok(Math.abs(snapshot.recentShare - 0.018) < 1e-9);
  const verified = snapshot.holders.filter((holder) => holder.status === true);
  assert.equal(verified.length, 3);
  assert.ok(verified.every((holder) => (
    holder.noBuy === true
    && holder.excludedLiquidityPool === false
    && holder.sourceAddress === FOMO_OFFICIAL_SOURCE
    && holder.verificationSource === "gmgn-wallet-activity"
    && holder.historyComplete === true
  )));
  assert.equal(
    snapshot.holders.find((holder) => holder.address === wrongSourceWallet)?.status,
    false,
    "来源不是指定官方地址的转入必须排除"
  );
  assert.equal(
    snapshot.holders.find((holder) => holder.address === poolWallet)?.excludedLiquidityPool,
    true,
    "AMM 池地址即使没有买入记录也必须排除"
  );
  assert.equal(activityUrls.length, 4, "只查询四个无买入且非池子的候选钱包");
  assert.ok(holderUrls.length >= 1, "雷达必须请求当前候选的 Top100");
  assert.ok(holderUrls.every((href) => new URL(href).origin === "https://api.gmgn.ai"), "Top100 必须沿用战壕真实 API 子域");
  assert.ok(activityUrls.every((href) => new URL(href).origin === "https://api.gmgn.ai"), "钱包活动必须沿用战壕真实 API 子域");
  assert.ok(activityUrls.every((href) => new URL(href).searchParams.get("token") === token));
  assert.ok(activityUrls.every((href) => new URL(href).searchParams.get("wallet") !== poolWallet));
  await page.waitForFunction(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    return root?.querySelector(".toggle")?.textContent.includes("1 预警");
  });
  await page.evaluate(() => {
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click();
  });
  assert.equal(
    await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor),
    "rgb(12, 12, 12)",
    "雷达 Shadow DOM 不能污染 GMGN 页面背景"
  );
  const initialNavigationState = await page.evaluate(() => {
    window.__radarNewTabOpens = [];
    window.open = (url, target, features) => {
      window.__radarNewTabOpens.push({
        url: String(url),
        target: String(target || ""),
        features: String(features || "")
      });
      return null;
    };
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    return {
      url: location.href,
      marker: window.__gmgnDocumentMarker,
      legacyActions: root?.querySelectorAll(".actions, .action-open").length || 0,
      name: root?.querySelector(".token-open")?.textContent?.trim() || "",
      copyBesideName: Boolean(root?.querySelector(".token-tools > .token-open + .title-copy"))
    };
  });
  assert.equal(initialNavigationState.legacyActions, 0, "雷达卡片底部查看/买入与旧复制按钮必须彻底移除");
  assert.equal(initialNavigationState.name, "RADAR", "代币名称必须成为卡片唯一查看入口");
  assert.equal(initialNavigationState.copyBesideName, true, "复制 CA 必须紧邻代币名称显示");
  await page.evaluate(() => {
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".title-copy")?.click();
  });
  await page.waitForFunction((tokenAddress) => window.__fomoRadarCopiedText === tokenAddress, token);
  assert.equal(page.url(), initialNavigationState.url, "复制 CA 不能误触发代币导航");
  assert.deepEqual(await page.evaluate(() => window.__radarNewTabOpens), [], "复制 CA 不能打开新标签");
  await page.evaluate(() => {
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".token-open")?.click();
  });
  await page.waitForURL(`https://gmgn.ai/bsc/token/${token}`);
  const navigationState = await page.evaluate(() => ({
    marker: window.__gmgnDocumentMarker,
    navigations: window.__gmgnSpaNavigations,
    route: document.documentElement.dataset.gmgnTokenRoute,
    hostAlive: Boolean(document.querySelector("#gmgn-fomo-radar-host")),
    newTabOpens: window.__radarNewTabOpens
  }));
  assert.equal(navigationState.marker, initialNavigationState.marker, "点击名称必须复用当前 document，不能整页刷新");
  assert.deepEqual(navigationState.navigations, [`/bsc/token/${token}`], "点击名称必须调用 GMGN 当前页 SPA 路由");
  assert.equal(navigationState.route, `/bsc/token/${token}`);
  assert.equal(navigationState.hostAlive, true, "SPA 导航后雷达监听宿主必须继续存活");
  assert.deepEqual(navigationState.newTabOpens, [], "点击名称不能再打开新标签");
  await page.close();

  const errorPage = await newFomoRadarUiPage(browser, DESKTOP_PROFILES[0], { shouldAlert: false });
  await errorPage.evaluate(({ tokenAddress }) => {
    window.postMessage({
      type: "GMGN_HELPER_FOMO_RADAR_V1",
      chain: "bsc",
      token: tokenAddress,
      symbol: "RETRY",
      observedAt: Date.now(),
      complete: false,
      dataComplete: false,
      unresolved: 0,
      fomoCount: null,
      fomoShare: null,
      recentCount: null,
      recentShare: null,
      error: "holder-rate-limited"
    }, location.origin);
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click();
  }, { tokenAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
  await errorPage.waitForFunction(() => {
    const text = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".rows")?.textContent || "";
    return text.includes("请求过快，已自动降速重试");
  });
  const errorText = await errorPage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".rows")?.textContent || ""
  ));
  assert.doesNotMatch(errorText, /10分钟\s*0\s*个/, "接口失败不能伪装成 10 分钟 0 个");
  assert.doesNotMatch(errorText, /持仓\s*0\.00%/, "接口失败不能伪装成持仓 0.00%");
  assert.match(errorText, /请求过快，已自动降速重试/, "HTTP 429 必须显示明确的限流原因");
  await errorPage.close();

  for (const profile of DESKTOP_PROFILES) {
    const uiPage = await newFomoRadarUiPage(browser, profile);
    await uiPage.evaluate(({ tokenAddress, sourceAddress }) => {
      window.postMessage({
        type: "GMGN_HELPER_FOMO_RADAR_V1",
        chain: "bsc",
        token: tokenAddress,
        symbol: "RADAR",
        name: "Radar Token",
        observedAt: Date.now(),
        officialSourceAddress: sourceAddress,
        complete: true,
        dataComplete: true,
        unresolved: 0,
        fomoCount: 3,
        fomoShare: 0.018,
        recentCount: 3,
        recentShare: 0.018,
        holders: []
      }, location.origin);
    }, { tokenAddress: token, sourceAddress: FOMO_OFFICIAL_SOURCE });
    await uiPage.waitForFunction(() => {
      const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
      return root?.querySelector(".toggle")?.textContent.includes("1 预警");
    });
    await uiPage.evaluate(() => {
      document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click();
    });
    const bounds = await uiPage.evaluate(() => {
      const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
      const panel = root?.querySelector(".panel")?.getBoundingClientRect();
      const toggle = root?.querySelector(".toggle")?.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        panel: panel && { left: panel.left, right: panel.right, top: panel.top, bottom: panel.bottom },
        toggle: toggle && { left: toggle.left, right: toggle.right, top: toggle.top, bottom: toggle.bottom }
      };
    });
    assert.ok(bounds.panel.left >= 0 && bounds.panel.right <= bounds.viewportWidth + 1, `${profile.name} 雷达面板横向越界`);
    assert.ok(bounds.panel.top >= 0 && bounds.panel.bottom <= bounds.viewportHeight + 1, `${profile.name} 雷达面板纵向越界`);
    assert.ok(bounds.toggle.left >= 0 && bounds.toggle.right <= bounds.viewportWidth + 1, `${profile.name} 雷达按钮横向越界`);
    assert.equal(
      await uiPage.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor),
      "rgb(12, 12, 12)"
    );
    await uiPage.close();
  }

  const accumulatingPage = await newFomoRadarUiPage(browser, DESKTOP_PROFILES[0], {
    level: "accumulating",
    recentCount: 2,
    recentShare: 0.005
  });
  await accumulatingPage.evaluate(({ tokenAddress, sourceAddress }) => {
    window.postMessage({
      type: "GMGN_HELPER_FOMO_RADAR_V1",
      chain: "bsc",
      token: tokenAddress,
      symbol: "EARLY",
      observedAt: Date.now(),
      officialSourceAddress: sourceAddress,
      complete: true,
      dataComplete: true,
      unresolved: 0,
      fomoCount: 2,
      fomoShare: 0.005,
      recentCount: 2,
      recentShare: 0.005,
      holders: []
    }, location.origin);
  }, { tokenAddress: token, sourceAddress: FOMO_OFFICIAL_SOURCE });
  await accumulatingPage.waitForFunction(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    return root?.querySelector(".toggle")?.textContent.includes("1 个链上异动");
  });
  await accumulatingPage.evaluate(() => {
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click();
  });
  assert.match(
    await accumulatingPage.evaluate(() => (
      document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".rows")?.textContent || ""
    )),
    /EARLY吸筹\s*10分钟 2 个 · 持仓 0\.50%/,
    "两个已确认官方直转钱包达到 0.5% 时必须显示早期吸筹信号"
  );
  await accumulatingPage.close();
}

function abiString(value) {
  const bytes = Buffer.from(value, "utf8").toString("hex");
  return `0x${"20".padStart(64, "0")}${(bytes.length / 2).toString(16).padStart(64, "0")}${bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0")}`;
}

async function testOfficialFomoMonitor(browser) {
  const source = fs.readFileSync(FOMO_MONITOR_BACKGROUND_SCRIPT, "utf8");
  const radarSource = fs.readFileSync(FOMO_RADAR_SCRIPT, "utf8");
  assert.match(source, /addEventListener\("open", safeEventHandler\("websocket\.open"/, "WebSocket open 回调必须有统一异常边界");
  assert.match(source, /addEventListener\("message", safeEventHandler\("websocket\.message"/, "WebSocket message 回调必须有统一异常边界");
  assert.match(source, /addEventListener\("close", safeEventHandler\("websocket\.close"/, "WebSocket close 回调必须有统一异常边界");
  assert.match(source, /addEventListener\("error", safeEventHandler\("websocket\.error"/, "WebSocket error 回调必须有统一异常边界");
  assert.match(source, /SOCKET_HEARTBEAT_MS\s*=\s*15_?000/, "链上监听必须有独立 WebSocket 心跳");
  assert.match(source, /SOCKET_STALE_MS\s*=\s*45_?000/, "WebSocket 长时间无消息必须主动重连");
  assert.match(source, /BALANCE_BATCH_SIZE\s*=\s*20/, "大钱包余额刷新必须使用小批次，不能让单个失败拖垮整批钱包");
  assert.match(source, /lastEventAt,\s*lastCatchupAt,/, "最近成功补扫时间必须写入持久账本");
  assert.match(source, /LOG_CHUNK_BLOCKS\s*=\s*1000/, "休眠续扫必须按大区块批次追平，不能用40块小批次反复落盘");
  assert.match(source, /BLOCK_ENDPOINTS\s*=\s*\[[\s\S]*bsc-dataseed\.bnbchain\.org[\s\S]*bsc-dataseed-public\.bnbchain\.org/, "首次区块基线必须包含官方 BSC 节点，不能被日志节点故障永久阻塞");
  assert.match(source, /bsc-dataseed\.nariox\.org/, "RPC 池必须包含官方文档列出的 Nariox 公共节点");
  assert.match(source, /bsc-dataseed\.defibit\.io/, "RPC 池必须包含官方文档列出的 Defibit 公共节点");
  assert.match(source, /bsc-dataseed\.ninicoin\.io/, "RPC 池必须包含官方文档列出的 Ninicoin 公共节点");
  assert.match(source, /bsc\.nodereal\.io/, "RPC 池必须包含官方文档列出的 NodeReal 公共节点");
  assert.match(source, /RPC_RATE_LIMIT_COOLDOWN_MS\s*=\s*2\s*\*\s*60_?000/, "429 节点必须至少熔断两分钟");
  assert.match(source, /RPC_FORBIDDEN_COOLDOWN_MS\s*=\s*10\s*\*\s*60_?000/, "403 节点必须长时间熔断");
  assert.match(source, /status\s*===\s*429/, "RPC 调度必须识别限流状态");
  assert.match(source, /orderedHealthyEndpoints\(endpointList, options\.endpointOffset\)/, "RPC 必须按健康度串行轮换");
  assert.doesNotMatch(source, /Promise\.any\(endpointList\.map\(requestEndpoint\)\)/, "RPC 不得再同时请求全部免费节点放大限流");
  assert.match(source, /rpcBatch\(BLOCK_ENDPOINTS,\s*\[\{ method: "eth_blockNumber"/, "最新区块必须使用独立基线节点池");
  assert.match(source, /rpcBatch\(LOG_ENDPOINTS,\s*\[\{[\s\S]*method: "eth_getLogs"/, "连续日志补扫仍必须使用支持 eth_getLogs 的节点池");
  assert.match(source, /local\?\.get\(STATE_STORAGE_KEY\)/, "启动首屏只能读取主账本，不能同步加载大历史");
  assert.match(source, /loadAuxiliaryState\(\)\.catch\(\(\) => \{\}\)/, "归档和跨币历史必须在后台懒加载");
  assert.match(source, /if \(!auxiliaryLoaded\) loadAuxiliaryState\(\)\.catch\(\(\) => \{\}\)/, "辅助历史读取失败后必须随轮询后台重试");
  assert.match(source, /loadLegacyState\(\)\.catch\(\(\) => \{\}\)/, "旧版完整账本必须在后台懒迁移，不能只恢复启用时间");
  assert.match(source, /AUXILIARY_DETAIL_WAIT_MS\s*=\s*250/, "打开旧 CA 只可短等本地归档，不能重新出现数秒阻塞");
  assert.doesNotMatch(source, /storage\?\.local\?\.remove\(LEGACY_STATE_STORAGE_KEYS\)/, "迁移完成后必须保留旧本地账本，不能先删源数据");
  assert.match(radarSource, /POLL_TIMEOUT_MS\s*=\s*6500/, "页面轮询必须有超时看门狗且容纳 service worker 唤醒时间");
  assert.doesNotMatch(radarSource, /实时流重连中（本地数据可用）/, "一次页面响应慢不能伪装成实时流重连");
  const token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const wallet = "0x1111111111111111111111111111111111111111";
  const contractWallet = "0x2222222222222222222222222222222222222222";
  const delegatedWallet = "0x3333333333333333333333333333333333333333";
  const delegateImplementation = "4444444444444444444444444444444444444444";
  const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const sourceTopic = `0x${FOMO_OFFICIAL_SOURCE.slice(2).padStart(64, "0")}`;
  const validationEndpoints = [];
  const latestBalanceByWallet = new Map();
  const latestBalanceBatchSizes = [];
  let maxLatestBalanceBatchSize = 0;
  const makeLog = (recipient, index = 0) => ({
    address: token,
    topics: [transferTopic, sourceTopic, `0x${recipient.slice(2).padStart(64, "0")}`],
    data: "0x64",
    blockNumber: "0x1234",
    blockTimestamp: `0x${Math.floor(Date.now() / 1000).toString(16)}`,
    transactionHash: `0x${String(index + 1).padStart(64, "0")}`,
    logIndex: `0x${index.toString(16)}`
  });
  const context = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async (endpoint, options) => {
      validationEndpoints.push(String(endpoint));
      const requests = JSON.parse(options.body);
      const isLatestBalanceBatch = requests.length > 0 && requests.every((request) => (
        request.method === "eth_call"
        && String(request.params?.[0]?.data || "").startsWith("0x70a08231")
        && request.params?.[1] === "latest"
      ));
      if (isLatestBalanceBatch) latestBalanceBatchSizes.push(requests.length);
      return {
        ok: true,
        async json() {
          if (isLatestBalanceBatch
            && maxLatestBalanceBatchSize > 0
            && requests.length > maxLatestBalanceBatchSize) {
            return requests.map((request) => ({
              jsonrpc: "2.0",
              id: request.id,
              error: { message: "batch too large" }
            }));
          }
          return requests.map((request) => {
            let result = "0x";
            if (request.method === "eth_getCode") {
              const recipient = request.params[0].toLowerCase();
              if (recipient === contractWallet) result = "0x6000";
              else if (recipient === delegatedWallet) result = `0xef0100${delegateImplementation}`;
            } else if (request.method === "eth_call") {
              const data = request.params[0].data;
              if (data.startsWith("0x70a08231")) {
                // 首选节点模拟历史状态缺失；代码必须并发接受备用节点的
                // 完整结果，不能每次重试都卡回同一个部分响应。
                if (String(endpoint).includes("publicnode.com") && request.params[1] !== "latest") {
                  return { jsonrpc: "2.0", id: request.id, error: { message: "missing trie node" } };
                }
                const requestedWallet = `0x${data.slice(-40)}`.toLowerCase();
                result = request.params[1] === "latest"
                  ? (latestBalanceByWallet.get(requestedWallet) || "0x64")
                  : "0x0";
              }
              else if (data === "0x18160ddd") result = "0x2710";
              else if (data === "0x313ce567") result = "0x0";
              else if (data === "0x95d89b41") result = abiString("LIVE");
              else if (data === "0x06fdde03") result = abiString("Live Token");
            } else if (request.method === "eth_getBlockByNumber") {
              result = {
                timestamp: request.params[0] === "0x1200"
                  ? `0x${Math.floor((Date.now() - (20 * 60 * 1000)) / 1000).toString(16)}`
                  : `0x${Math.floor((Date.now() - 30_000) / 1000).toString(16)}`
              };
            }
            return { jsonrpc: "2.0", id: request.id, result };
          });
        }
      };
    }
  });
  vm.runInContext(source, context, { filename: "fomo-monitor-background.js" });
  // 生产启动现在要求先发起链上连接、再在后台恢复小账本。单元环境没有
  // Chrome storage，也必须先完成一次异步 hydration，随后收到的官方日志
  // 才会进入正式账本，而不是停留在启动瞬间的暂存队列。
  await vm.runInContext("GmgnFomoMonitor.start()", context);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.doesNotMatch(
    source,
    /notifications\.create|maybeNotify/,
    "链上官方直转监听只能产出待核验候选，不能直接创建任何 FOMO 通知"
  );
  context.delegatedCode = `0xef0100${delegateImplementation}`;
  assert.equal(vm.runInContext("GmgnFomoMonitor.recipientWalletType('0x')", context), "eoa");
  assert.equal(vm.runInContext("GmgnFomoMonitor.recipientWalletType(delegatedCode)", context), "eip7702");
  assert.equal(vm.runInContext("GmgnFomoMonitor.recipientWalletType('0x6000')", context), "contract");
  context.log = makeLog(wallet, 0);
  assert.equal(vm.runInContext("GmgnFomoMonitor.parseOfficialLog(log).wallet", context), wallet);
  context.logWithoutTimestamp = { ...makeLog(wallet, 99) };
  delete context.logWithoutTimestamp.blockTimestamp;
  assert.equal(
    vm.runInContext("GmgnFomoMonitor.parseOfficialLog(logWithoutTimestamp)", context),
    null,
    "eth_getLogs 缺少区块时间时不能用当前时间伪造 2/3/5 分钟异动"
  );
  context.wrongSourceLog = {
    ...makeLog(wallet, 1),
    topics: [transferTopic, `0x${"9".repeat(64)}`, `0x${wallet.slice(2).padStart(64, "0")}`]
  };
  assert.equal(vm.runInContext("GmgnFomoMonitor.parseOfficialLog(wrongSourceLog)", context), null);
  vm.runInContext("GmgnFomoMonitor.consumeLog(log)", context);
  await new Promise((resolve) => setTimeout(resolve, 30));
  let snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].recentCount, 1, "官方直转、转入前余额为零且当前仍持仓的 EOA 才计入");
  assert.equal(snapshot.items[0].symbol, "LIVE");
  assert.equal(snapshot.items[0].decimals, 0);
  assert.ok(Math.abs(snapshot.items[0].recentShare - 0.01) < 1e-9);
  assert.ok(
    validationEndpoints.some((endpoint) => endpoint.includes("bsc-dataseed")),
    "首选节点关键字段为空时必须立即使用备用节点，不能长期保持待核验"
  );
  context.contractLog = makeLog(contractWallet, 2);
  vm.runInContext("GmgnFomoMonitor.consumeLog(contractLog)", context);
  await new Promise((resolve) => setTimeout(resolve, 30));
  snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  assert.equal(snapshot.items[0].recentCount, 1, "合约和池子接收方不能计入 FOMO 钱包");
  context.delegatedLog = makeLog(delegatedWallet, 3);
  vm.runInContext("GmgnFomoMonitor.consumeLog(delegatedLog)", context);
  await new Promise((resolve) => setTimeout(resolve, 30));
  snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  assert.equal(snapshot.items[0].recentCount, 2, "EIP-7702 委托钱包不能被普通合约过滤误删");
  assert.equal(snapshot.items[0].confirmationCount, 2);
  assert.equal(snapshot.items[0].wallets.find((item) => item.address === delegatedWallet)?.walletType, "eip7702");

  context.oldHistoricalLog = {
    ...makeLog("0x5555555555555555555555555555555555555555", 10),
    blockNumber: "0x1200"
  };
  context.recentHistoricalLog = {
    ...makeLog("0x6666666666666666666666666666666666666666", 11),
    blockNumber: "0x1201"
  };
  delete context.oldHistoricalLog.blockTimestamp;
  delete context.recentHistoricalLog.blockTimestamp;
  await vm.runInContext("GmgnFomoMonitor.consumeHistoricalLogs([oldHistoricalLog, recentHistoricalLog])", context);
  await new Promise((resolve) => setTimeout(resolve, 40));
  snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  assert.equal(snapshot.items[0].recentCount, 3, "20分钟前的历史转入不能污染5分钟异动计数");
  assert.equal(snapshot.items[0].confirmationCount, 3, "20分钟前的历史转入不能污染10分钟确认计数");
  assert.equal(snapshot.items[0].trackedCount, 4, "历史官方转入且仍持仓的钱包仍应保留在详情页FOMO列表");
  assert.equal(snapshot.items[0].officialCount, 4, "官方直转总钱包数必须独立于当前持仓数长期保留");
  assert.ok(Math.abs(snapshot.items[0].officialTransferredShare - 0.04) < 1e-9, "累计官方转入占比必须按生命周期总转入数量聚合");
  assert.ok(Math.abs(snapshot.items[0].exitRate) < 1e-9, "没有余额撤离时累计转出率必须为0");
  const oldHistoricalWallet = "0x5555555555555555555555555555555555555555";
  latestBalanceByWallet.set(oldHistoricalWallet, "0x32");
  await vm.runInContext("GmgnFomoMonitor.refreshBalances({ force: true })", context);
  snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  const partiallyExited = snapshot.items[0].officialWallets.find((item) => item.address === oldHistoricalWallet);
  assert.ok(Math.abs(partiallyExited.officialPercentage - 0.01) < 1e-9, "官方累计转入占比必须来自链上直转数量");
  assert.ok(Math.abs(partiallyExited.percentage - 0.005) < 1e-9, "当前持仓占比必须动态刷新");
  assert.ok(Math.abs(partiallyExited.exitedPercentage - 0.005) < 1e-9, "官方转入后余额减少必须显示净撤出占比");
  assert.ok(Math.abs(partiallyExited.exitRate - 0.5) < 1e-9, "净撤出比例必须相对官方累计转入数量计算");
  assert.ok(Math.abs(snapshot.items[0].exitRate - 0.125) < 1e-9, "代币总转出率必须用所有FOMO钱包累计撤出量除以累计官方转入量");
  latestBalanceByWallet.set(oldHistoricalWallet, "0x0");
  await vm.runInContext("GmgnFomoMonitor.refreshBalances({ force: true })", context);
  snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  assert.equal(snapshot.items[0].trackedCount, 3, "雷达动态刷新必须让10分钟前进入但已清仓的钱包退出总数");
  assert.equal(snapshot.items[0].officialCount, 4, "清仓钱包不能从官方直转生命周期列表消失");
  assert.equal(snapshot.items[0].exitedCount, 1, "余额归零的钱包必须计入已撤出钱包数");
  assert.ok(Math.abs(snapshot.items[0].exitedShare - 0.01) < 1e-9, "已撤出总占比必须随余额动态更新");
  assert.ok(Math.abs(snapshot.items[0].exitRate - 0.25) < 1e-9, "单个钱包完全撤出后代币总转出率必须同步更新");
  assert.ok(Math.abs(snapshot.items[0].trackedShare - 0.03) < 1e-9, "清仓后总持仓占比必须同步减少");
  latestBalanceByWallet.set(oldHistoricalWallet, "0x64");
  await vm.runInContext("GmgnFomoMonitor.refreshBalances({ force: true })", context);
  snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  assert.equal(snapshot.items[0].trackedCount, 4, "已确认钱包余额重新增加后总数必须动态恢复");
  assert.equal(snapshot.items[0].exitedCount, 0, "余额恢复至官方转入数量后净撤出应归零");
  assert.ok(Math.abs(snapshot.items[0].exitedShare) < 1e-9, "余额恢复后净撤出占比应归零");
  assert.ok(Math.abs(snapshot.items[0].exitRate) < 1e-9, "余额恢复后代币总转出率必须归零");
  assert.ok(Math.abs(snapshot.items[0].trackedShare - 0.04) < 1e-9, "余额恢复后总持仓占比必须同步恢复");

  const bulkToken = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const bulkWallets = Array.from({ length: 25 }, (_, index) => (
    `0x${(index + 1000).toString(16).padStart(40, "0")}`
  ));
  context.bulkLogs = bulkWallets.map((recipient, index) => ({
    ...makeLog(recipient, index + 100),
    address: bulkToken
  }));
  await vm.runInContext("GmgnFomoMonitor.consumeHistoricalLogs(bulkLogs)", context);
  const bulkDeadline = Date.now() + 2000;
  do {
    snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
    if (snapshot.items.find((item) => item.token === bulkToken)?.officialCount === bulkWallets.length) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < bulkDeadline);
  assert.equal(
    snapshot.items.find((item) => item.token === bulkToken)?.officialCount,
    bulkWallets.length,
    "大批官方接收钱包必须全部完成首次链上确认"
  );
  for (const address of bulkWallets) latestBalanceByWallet.set(address, "0x32");
  latestBalanceBatchSizes.length = 0;
  maxLatestBalanceBatchSize = 5;
  await vm.runInContext("GmgnFomoMonitor.refreshBalances({ force: true })", context);
  maxLatestBalanceBatchSize = 0;
  snapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", context);
  const bulkItem = snapshot.items.find((item) => item.token === bulkToken);
  assert.equal(bulkItem?.balanceObservedCount, bulkWallets.length, "批次失败后成功拆分的钱包必须立即写入余额快照");
  assert.equal(bulkItem?.holdingCount, bulkWallets.length, "单个大批次被节点拒绝时不能把57类大钱包列表清零");
  assert.ok(Math.abs(bulkItem?.holdingShare - 0.125) < 1e-9, "总持仓必须严格等于25条钱包明细之和");
  assert.ok(latestBalanceBatchSizes.some((size) => size > 5), "回归场景必须实际触发节点拒绝的大批次");
  assert.ok(latestBalanceBatchSizes.some((size) => size <= 5), "失败批次必须递归拆分到节点可接受的大小");

  const now = Date.now();
  const metricState = (count, percentage) => ({
    wallets: new Map(Array.from({ length: count }, (_, index) => [`wallet-${index}`, {
      confirmed: true,
      entryAt: now,
      balance: "1",
      percentage
    }]))
  });
  context.metricState = metricState(2, 0.001);
  let rapidMetric = vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState)", context);
  assert.equal(rapidMetric.level, "rapid", "2分钟两个钱包只显示快速异动，不触发系统提醒");
  assert.equal(rapidMetric.rapidCount, 2);
  assert.equal(rapidMetric.earlyCount, 2);
  context.metricState = metricState(3, 0.001);
  rapidMetric = vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState)", context);
  assert.equal(rapidMetric.level, "accumulating", "2分钟三个钱包且合计0.30%应开始聚集");
  assert.equal(rapidMetric.rapidCount, 3);
  context.metricState = {
    wallets: new Map(Array.from({ length: 2 }, (_, index) => [`wallet-early-${index}`, {
      confirmed: true,
      entryAt: now - (150 * 1000),
      balance: "1",
      percentage: 0.0025
    }]))
  };
  const earlyMetric = vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState)", context);
  assert.equal(earlyMetric.rapidCount, 0, "超过2分钟的钱包不能继续计入快速窗口");
  assert.equal(earlyMetric.earlyCount, 2, "2分30秒的钱包仍应计入3分钟初判窗口");
  assert.equal(earlyMetric.level, "accumulating", "3分钟两个钱包且合计0.50%应开始聚集");
  context.metricState = {
    wallets: new Map(Array.from({ length: 3 }, (_, index) => [`wallet-early-tiny-${index}`, {
      confirmed: true,
      entryAt: now - (150 * 1000),
      balance: "1",
      percentage: 0.0002
    }]))
  };
  assert.equal(
    vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState).level", context),
    "watch",
    "3分钟钱包数量达标但当前合计持仓低于0.20%时不能正式提醒"
  );
  context.metricState = {
    wallets: new Map([
      ...Array.from({ length: 3 }, (_, index) => [`wallet-known-${index}`, {
        confirmed: true,
        entryAt: now,
        balance: "1",
        percentage: 0.001
      }]),
      ["wallet-unknown", {
        confirmed: true,
        entryAt: now - (4 * 60 * 1000),
        balance: "1",
        percentage: null
      }]
    ])
  };
  assert.equal(
    vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState).level", context),
    "rapid",
    "5分钟当前持仓占比不完整时不能发正式提醒"
  );
  context.metricState = metricState(5, 0.001);
  assert.equal(vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState).level", context), "warning");
  context.metricState = metricState(5, 0.002);
  assert.equal(vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState).level", context), "strong");
  context.metricState = metricState(8, 0.0001);
  assert.equal(
    vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState).level", context),
    "rapid",
    "钱包再多但当前合计持仓只有0.08%时也不能正式通报"
  );
  context.metricState = metricState(13, 0.0007 / 13);
  assert.equal(
    vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState).level", context),
    "rapid",
    "复现BNBCAT：13个钱包合计0.07%只能观察，不能误报强异动"
  );
  context.metricState = metricState(135, 0.0924 / 135);
  const distributionMetric = vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState)", context);
  assert.equal(distributionMetric.level, "distribution", "复现BITMINE：官方地址向135个接收方批量分发时不能冒充135个严格FOMO钱包");
  assert.equal(distributionMetric.massDistribution, true, "50个以上但5分钟持仓仅9.24%的新接收方必须继续按大规模分发降级");
  assert.equal(distributionMetric.concentratedDistribution, false, "低于集中进场持仓阈值时不能绕过批量分发降级");
  context.metricState = {
    wallets: new Map([
      ...Array.from({ length: 249 }, (_, index) => [`petal-primary-${index}`, {
        confirmed: true,
        entryAt: now,
        balance: "1",
        percentage: 0.1184 / 249
      }]),
      ...Array.from({ length: 560 }, (_, index) => [`petal-confirmation-${index}`, {
        confirmed: true,
        entryAt: now - (7 * 60 * 1000),
        balance: "1",
        percentage: 0.2222 / 560
      }])
    ])
  };
  const petalMetric = vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState)", context);
  assert.equal(petalMetric.count, 249);
  assert.equal(petalMetric.confirmationCount, 809);
  assert.ok(Math.abs(petalMetric.share - 0.1184) < 1e-9);
  assert.ok(Math.abs(petalMetric.confirmationShare - 0.3406) < 1e-9);
  assert.equal(petalMetric.massDistribution, true);
  assert.equal(petalMetric.concentratedDistribution, true, "复现Petal：高钱包数且高持仓的官方直转必须识别为集中批量进场");
  assert.equal(petalMetric.level, "strong", "Petal级别的集中进场必须升级为强异动而不是沉入观察区");
  const petalCoordination = vm.runInContext(
    "GmgnFomoMonitor.coordinationMetrics(metricState, GmgnFomoMonitor.stateMetrics(metricState), Date.now(), new Map())",
    context
  );
  assert.equal(petalCoordination.level, "mass-accumulation");
  assert.ok(petalCoordination.score >= 90, "高持仓批量进场必须获得足够高的置顶提醒分数");
  context.metricState = metricState(8, 0.00025);
  assert.equal(vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState).level", context), "strong", "5分钟八个钱包且合计达到0.20%才可判为强异动");
  context.metricState = {
    wallets: new Map([["wallet-stale", {
      confirmed: true,
      entryAt: now - (7 * 60 * 1000),
      balance: "1",
      percentage: 0.004
    }]])
  };
  const confirmationMetric = vm.runInContext("GmgnFomoMonitor.stateMetrics(metricState)", context);
  assert.equal(confirmationMetric.count, 0, "超过5分钟不能继续冒充主窗口新进场");
  assert.equal(confirmationMetric.confirmationCount, 1, "10分钟确认窗口必须保留已确认钱包");
  assert.equal(confirmationMetric.confirmationShare, 0.004);

  const groupWallets = [
    "0x1000000000000000000000000000000000000001",
    "0x1000000000000000000000000000000000000002",
    "0x1000000000000000000000000000000000000003"
  ];
  context.groupState = {
    token: "0x2000000000000000000000000000000000000001",
    wallets: new Map(groupWallets.map((address) => [address, {
      address,
      confirmed: true,
      rejected: false,
      entryAt: now,
      balance: "1",
      percentage: 0.002
    }]))
  };
  context.groupStates = new Map([[context.groupState.token, context.groupState]]);
  let coordination = vm.runInContext(
    "GmgnFomoMonitor.coordinationMetrics(groupState, GmgnFomoMonitor.stateMetrics(groupState), Date.now(), groupStates)",
    context
  );
  assert.equal(coordination.level, "accumulating", "首次出现的同步官方直转只能标记疑似吸筹，不能直接断言组局");
  assert.equal(coordination.repeatedWalletCount, 0);
  context.previousGroupState = {
    token: "0x2000000000000000000000000000000000000002",
    symbol: "OLD",
    name: "Old Cohort Token",
    tokenMarketCapUsd: 500000,
    peakTokenMarketCapUsd: 1540000,
    wallets: new Map(groupWallets.slice(0, 2).map((address) => [address, {
      address,
      confirmed: true,
      rejected: false,
      entryAt: now - (60 * 60 * 1000),
      balance: "0",
      percentage: 0
    }]))
  };
  context.groupStates.set(context.previousGroupState.token, context.previousGroupState);
  coordination = vm.runInContext(
    "GmgnFomoMonitor.coordinationMetrics(groupState, GmgnFomoMonitor.stateMetrics(groupState), Date.now(), groupStates)",
    context
  );
  assert.equal(coordination.level, "high", "同一批钱包跨代币复现且同步持仓达标时才升级为高风险组局");
  assert.equal(coordination.repeatedWalletCount, 2);
  assert.equal(coordination.maxCohortOverlap, 2);
  assert.equal(coordination.repeatedTokens.length, 1, "跨币复现结果必须返回对应代币，而不只是聚合数量");
  assert.equal(coordination.repeatedTokens[0].symbol, "OLD");
  assert.equal(coordination.repeatedTokens[0].overlapCount, 2);
  assert.equal(coordination.repeatedTokens[0].peakMarketCapUsd, 1540000, "必须保留本机观察期间最高市值");
  assert.ok(coordination.score >= 75);

  context.groupStates = new Map([[context.groupState.token, context.groupState]]);
  context.persistentGroupHistory = groupWallets.slice(0, 2).map((walletAddress) => ({
    token: "0x2000000000000000000000000000000000000003",
    wallet: walletAddress,
    entryAt: now - (7 * 24 * 60 * 60 * 1000)
  }));
  vm.runInContext("GmgnFomoMonitor.setCoordinationHistoryRecords(persistentGroupHistory)", context);
  coordination = vm.runInContext(
    "GmgnFomoMonitor.coordinationMetrics(groupState, GmgnFomoMonitor.stateMetrics(groupState), Date.now(), groupStates)",
    context
  );
  assert.equal(coordination.level, "high", "跨重启保存的30天官方首转历史必须继续参与同批钱包复现判断");
  assert.equal(coordination.repeatedWalletCount, 2);
  assert.equal(coordination.repeatedTokens[0].token, "0x2000000000000000000000000000000000000003");
  assert.equal(coordination.repeatedTokens[0].peakMarketCapUsd, null, "没有历史行情时必须标记未知，不能伪造峰值");

  context.massHistory = [
    ...groupWallets.slice(0, 2),
    ...Array.from({ length: 48 }, (_, index) => `0x${(index + 100).toString(16).padStart(40, "0")}`)
  ].map((walletAddress) => ({
    token: "0x2000000000000000000000000000000000000004",
    wallet: walletAddress,
    entryAt: now - (24 * 60 * 60 * 1000)
  }));
  vm.runInContext("GmgnFomoMonitor.setCoordinationHistoryRecords(massHistory)", context);
  coordination = vm.runInContext(
    "GmgnFomoMonitor.coordinationMetrics(groupState, GmgnFomoMonitor.stateMetrics(groupState), Date.now(), groupStates)",
    context
  );
  assert.equal(coordination.level, "accumulating", "向50个以上地址的历史批量分发不能作为跨币组局证据");
  assert.equal(coordination.repeatedWalletCount, 0);

  const isolationPage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const oldRadarRequests = [];
  await isolationPage.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body><main>战壕</main></body></html>'
  }));
  await isolationPage.route("https://api.gmgn.ai/**", (route) => {
    oldRadarRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "https://gmgn.ai" },
      contentType: "application/json",
      body: JSON.stringify({ code: 0, data: { list: [{ address: token, symbol: "LIVE" }] } })
    });
  });
  await isolationPage.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await isolationPage.addScriptTag({ path: WALLET_SOURCE_BRIDGE_SCRIPT });
  await isolationPage.evaluate(() => fetch("https://api.gmgn.ai/api/trenches/feed?chain=bsc").then((response) => response.json()));
  await isolationPage.waitForTimeout(1300);
  assert.equal(oldRadarRequests.length, 1, "旧雷达不能再根据战壕候选追加任何 GMGN 接口请求");
  assert.doesNotMatch(oldRadarRequests.join("\n"), /top_holders|token_holders|wallet_activity/i);
  await isolationPage.close();

  const strictPipelinePage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const strictPipelineHolders = radarHolderList();
  // 第 6 个钱包也明确没有买入且不是池子，但没有出现在后台链上确认的
  // 官方接收方集合中。旧实现会误查它；严格交集实现不得发起活动请求。
  Object.assign(strictPipelineHolders[5], {
    buy_tx_count_cur: 0,
    buy_volume_cur: 0,
    history_bought_cost: 0,
    current_buy_amount: 0,
    buy_amount_cur: 0
  });
  const strictPipelineConfirmed = strictPipelineHolders.slice(0, 3).map((holder) => holder.address);
  const strictPipelineOfficialWallets = strictPipelineHolders.slice(0, 4).map((holder) => holder.address);
  const strictPipelineUnrelatedNoBuyWallet = strictPipelineHolders[5].address;
  const strictPipelineActivityUrls = [];
  const strictPipelineHolderUrls = [];
  await strictPipelinePage.addInitScript(({ rawToken, officialWallets }) => {
    window.__strictPipelineSnapshots = [];
    window.__strictPipelineRuntimeMessages = [];
    window.addEventListener("message", (event) => {
      if (event.data?.type === "GMGN_HELPER_FOMO_RADAR_V1") {
        window.__strictPipelineSnapshots.push(event.data);
      }
    });
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        lastError: null,
        sendMessage(message, callback) {
          window.__strictPipelineRuntimeMessages.push(message);
          if (message.type === "POLL_GMGN_FOMO_OFFICIAL_MONITOR") {
            return setTimeout(() => callback?.({
              ok: true,
              source: "bsc-official-transfer-stream",
              status: "live",
              lastBlock: 123456,
              lastEventAt: Date.now(),
              items: [{
                token: rawToken,
                symbol: "PIPE",
                name: "Pipeline Token",
                observedAt: Date.now(),
                recentCount: 135,
                level: "strong",
                wallets: officialWallets.map((address) => ({ address }))
              }]
            }), 1);
          }
          if (message.type === "EVALUATE_GMGN_FOMO_RADAR") {
            const exact = (message.holders || []).filter((holder) => holder.status === true);
            const share = exact.reduce((sum, holder) => sum + Number(holder.percentage || 0), 0);
            return setTimeout(() => callback?.({
              ok: true,
              level: "warning",
              shouldAlert: false,
              rapidCount: exact.length,
              rapidShare: share,
              earlyCount: exact.length,
              earlyShare: share,
              recentCount: exact.length,
              recentShare: share,
              confirmationCount: exact.length,
              confirmationShare: share,
              verifiedCount: exact.length,
              verifiedShare: share,
              insights: { verifiedRecords: exact.length }
            }), 1);
          }
          setTimeout(() => callback?.({ ok: false }), 1);
        }
      }
    });
  }, { rawToken: token, officialWallets: strictPipelineOfficialWallets });
  await strictPipelinePage.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body style="margin:0;background:rgb(12,12,12)"><main>GMGN</main></body></html>'
  }));
  await strictPipelinePage.route("https://api.gmgn.ai/**", (route) => {
    const url = new URL(route.request().url());
    const headers = {
      "access-control-allow-origin": "https://gmgn.ai",
      "access-control-allow-credentials": "true"
    };
    if (/\/(?:top_holders|token_holders)\/bsc\//.test(url.pathname)) {
      strictPipelineHolderUrls.push(url.href);
      return route.fulfill({
        status: 200,
        headers,
        contentType: "application/json",
        body: JSON.stringify({ code: 0, data: { list: strictPipelineHolders } })
      });
    }
    if (url.pathname === "/vas/api/v1/wallet_activity/bsc") {
      strictPipelineActivityUrls.push(url.href);
      const candidateWallet = String(url.searchParams.get("wallet") || "").toLowerCase();
      // 第 4 个地址模拟 GMGN wallet_activity 暂时不可用。它已经由后台
      // 精确链上直转确认，且在当前 Top100 中无买入、非池子，因此接口
      // 故障只能影响历史补全，不能让严格雷达永久待核验。
      if (!strictPipelineConfirmed.includes(candidateWallet)) {
        return route.fulfill({
          status: 503,
          headers,
          contentType: "application/json",
          body: JSON.stringify({ code: 503, message: "temporary unavailable" })
        });
      }
      const fromAddress = strictPipelineConfirmed.includes(candidateWallet)
        ? FOMO_OFFICIAL_SOURCE
        : "0x9999999999999999999999999999999999999999";
      return route.fulfill({
        status: 200,
        headers,
        contentType: "application/json",
        body: JSON.stringify({
          code: 0,
          data: {
            activities: [{
              event_type: "transferIn",
              token: { address: token, total_supply: "1000000000" },
              to_address: candidateWallet,
              from_address: fromAddress,
              timestamp: Math.floor(Date.now() / 1000) - 20,
              price_usd: "0.000012",
              token_amount: "6000000",
              tx_hash: `0x${candidateWallet.slice(2).padStart(64, "0")}`
            }],
            next: ""
          }
        })
      });
    }
    return route.fulfill({ status: 404, headers, contentType: "application/json", body: "{}" });
  });
  await strictPipelinePage.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await strictPipelinePage.addScriptTag({ path: WALLET_SOURCE_BRIDGE_SCRIPT });
  await strictPipelinePage.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await strictPipelinePage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelectorAll('.row[data-stage="chain"]').length === 1
  ));
  await strictPipelinePage.waitForTimeout(120);
  const noSecondaryPipeline = await strictPipelinePage.evaluate(() => ({
    secondarySnapshots: window.__strictPipelineSnapshots.length,
    secondaryMessages: window.__strictPipelineRuntimeMessages.filter((message) => (
      message.type === "EVALUATE_GMGN_FOMO_RADAR"
    )).length,
    text: document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.textContent || ""
  }));
  assert.equal(noSecondaryPipeline.secondarySnapshots, 0, "链上监控不能再向 GMGN 二级核验桥发送候选");
  assert.equal(noSecondaryPipeline.secondaryMessages, 0, "链上监控不能再调用 EVALUATE_GMGN_FOMO_RADAR");
  assert.equal(strictPipelineHolderUrls.length, 0, "链上监控不能再请求 GMGN Top100");
  assert.equal(strictPipelineActivityUrls.length, 0, "链上监控不能再请求 GMGN wallet_activity");
  assert.doesNotMatch(noSecondaryPipeline.text, /待核验|二级核验|严格 FOMO/);
  await strictPipelinePage.close();

  const immediateChainPage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const immediateChainWallets = Array.from({ length: 3 }, (_, index) => (
    `0x${String(index + 8101).padStart(40, "0")}`
  ));
  await immediateChainPage.addInitScript(({ rawToken, wallets }) => {
    window.__dynamicTrackedTotals = false;
    window.__returnIncompleteSnapshot = false;
    window.__metadataMessages = [];
    window.__radarNewTabOpens = [];
    window.open = (url, target, features) => {
      window.__radarNewTabOpens.push({
        url: String(url),
        target: String(target || ""),
        features: String(features || "")
      });
      return null;
    };
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        lastError: null,
        sendMessage(message, callback) {
          window.__metadataMessages.push(message);
          if (message.type === "POLL_GMGN_FOMO_OFFICIAL_MONITOR") {
            return setTimeout(() => callback?.({
              ok: true,
              source: "bsc-official-transfer-stream",
              status: "live",
              lastBlock: 123456,
              lastEventAt: Date.now(),
              items: [{
                token: rawToken,
                symbol: "DIRECT",
                name: "Direct Official Transfer",
                observedAt: Date.now(),
                rapidCount: 3,
                rapidShare: 0.006,
                earlyCount: 3,
                earlyShare: 0.006,
                recentCount: 3,
                recentShare: 0.006,
                confirmationCount: 3,
                confirmationShare: 0.006,
                trackedCount: window.__returnIncompleteSnapshot ? null : (window.__dynamicTrackedTotals ? 12 : 17),
                trackedShare: window.__returnIncompleteSnapshot ? null : (window.__dynamicTrackedTotals ? 0.025 : 0.038),
                officialCount: 21,
                officialTransferredShare: window.__returnIncompleteSnapshot ? null : 0.05,
                exitedCount: window.__returnIncompleteSnapshot ? null : (window.__dynamicTrackedTotals ? 6 : 4),
                exitedShare: window.__returnIncompleteSnapshot ? null : (window.__dynamicTrackedTotals ? 0.018 : 0.012),
                exitRate: window.__returnIncompleteSnapshot ? null : (window.__dynamicTrackedTotals ? 0.36 : 0.24),
                level: "accumulating",
                groupLevel: "accumulating",
                groupScore: 55,
                groupReasons: ["2分钟同步进场", "有效持仓达到0.5%"],
                repeatedWalletCount: 3,
                repeatedTokenCount: 2,
                maxCohortOverlap: 2,
                balanceDataComplete: !window.__returnIncompleteSnapshot,
                balanceExpectedCount: 3,
                balanceFreshCount: 3,
                balanceSnapshotAt: Date.now(),
                marketReturnReady: true,
                repeatedTokens: [{
                  token: "0x4000000000000000000000000000000000007777",
                  symbol: "HIST",
                  name: "Historical Cohort Token",
                  overlapCount: 2,
                  currentMarketCapUsd: 900000,
                  peakMarketCapUsd: 1540000
                }, {
                  token: "0x5000000000000000000000000000000000007777",
                  symbol: "PAST",
                  name: "Past Cohort Token",
                  overlapCount: 1,
                  currentMarketCapUsd: 400000,
                  peakMarketCapUsd: 600000
                }],
                wallets: wallets.map((address, index) => ({
                  address,
                  percentage: 0.002,
                  entryAt: Date.now() - index * 1000,
                  verificationSource: "bsc-official-transfer",
                  walletType: "eoa"
                }))
              }]
            }), 1);
          }
          setTimeout(() => callback?.({ ok: false }), 1);
        }
      }
    });
  }, { rawToken: token, wallets: immediateChainWallets });
  await immediateChainPage.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body style="margin:0;background:#0c0c0c"><main>GMGN</main></body></html>'
  }));
  await immediateChainPage.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await immediateChainPage.evaluate(() => {
    window.__gmgnDelegatedPluginClicks = 0;
    window.__gmgnOriginalUrl = location.href;
    document.addEventListener("click", () => {
      window.__gmgnDelegatedPluginClicks += 1;
    });
  });
  await immediateChainPage.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await immediateChainPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.textContent.includes("1 个链上异动")
  ));
  await immediateChainPage.evaluate((rawToken) => {
    window.postMessage({
      type: "GMGN_HELPER_FOMO_MARKET_METADATA_V1",
      tokens: [{
        token: rawToken,
        symbol: "DIRECT",
        name: "Direct Official Transfer",
        tokenMarketCapUsd: 250000,
        tokenCreatedAt: Date.now() - (36 * 60 * 60 * 1000)
      }]
    }, location.origin);
  }, token);
  await immediateChainPage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click()
  ));
  await immediateChainPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".summary")?.textContent.includes("$250K")
  ));
  const immediateChainUi = await immediateChainPage.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    return {
      text: root?.querySelector(".panel")?.textContent || "",
      rows: root?.querySelectorAll('.row[data-stage="chain"]').length || 0,
      wallets: [...(root?.querySelectorAll(".wallet") || [])].map((button) => button.dataset.wallet),
      bannerCount: root?.querySelectorAll(".toast").length || 0,
      metadataMessages: window.__metadataMessages.filter((message) => (
        message.type === "UPDATE_GMGN_FOMO_TOKEN_METADATA"
      ))
    };
  });
  assert.equal(immediateChainUi.rows, 1, "链上已经确认的官方地址直转聚集必须立即展示，不能等待GMGN二级核验");
  assert.match(immediateChainUi.text, /链上一级确认：官方地址直接转入、首次建仓、EOA、当前仍有余额/);
  assert.match(immediateChainUi.text, /5分钟进入 3个/);
  assert.doesNotMatch(
    immediateChainUi.text,
    /持仓稳定|短时集中撤离|持仓转弱|当前保留|首次市值→当前|行为阶段/,
    "行为阶段分析已移除，不能继续影响卡片或提醒"
  );
  assert.match(immediateChainUi.text, /当前 17 个 FOMO 持仓钱包中：跨币出现 3 个 · 复现代币 2 个 · 单币最多重合 2 个/);
  assert.match(immediateChainUi.text, /同批复现代币（2）：/);
  assert.match(immediateChainUi.text, /HIST重合2 · 峰值\$1\.54M/);
  assert.match(immediateChainUi.text, /PAST重合1 · 峰值\$600K/);
  assert.match(immediateChainUi.text, /本机观察峰值最高：HIST \$1\.54M/);
  assert.doesNotMatch(immediateChainUi.text, /待核验|二级核验|严格 FOMO/);
  assert.match(immediateChainUi.text, /市值 \$250K · 创建 1d · 当前 FOMO 17个 \/ 3\.80%（约 \$9\.50K） · 已撤出 4个钱包 · 转出率 24\.00%（占供应 1\.20%） · 累计直转 21个 \/ 5\.00%/);
  assert.deepEqual(immediateChainUi.wallets, immediateChainWallets, "一级链上卡片必须展示精确不同接收钱包");
  assert.equal(immediateChainUi.bannerCount, 0, "链上异动不得再生成覆盖 GMGN 顶部信息的横幅");
  assert.doesNotMatch(immediateChainUi.text, /55分|疑似吸筹|高风险组局/, "隐藏组局评分不能再出现在候选卡片");
  assert.ok(
    immediateChainUi.metadataMessages.length >= 1 && immediateChainUi.metadataMessages.length <= 2,
    "代币身份可先写入本地缓存，页面行情补齐后最多再合并一次，且不能额外调用二级核验"
  );
  const latestImmediateMetadata = immediateChainUi.metadataMessages.at(-1);
  assert.equal(latestImmediateMetadata.tokenMarketCapUsd, 250000);
  assert.ok(
    Math.abs(latestImmediateMetadata.tokenCreatedAt - (Date.now() - (36 * 60 * 60 * 1000))) < 5000,
    "雷达必须把页面被动获得的创建时间一并持久化"
  );
  await immediateChainPage.evaluate(() => {
    window.postMessage({
      type: "GMGN_HELPER_FOMO_MARKET_METADATA_V1",
      tokens: [{
        token: "0x4000000000000000000000000000000000007777",
        symbol: "HIST",
        name: "Historical Cohort Token",
        tokenMarketCapUsd: 3870000,
        peakTokenMarketCapUsd: 3870000
      }]
    }, location.origin);
  });
  await immediateChainPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".panel")?.textContent.includes("HIST重合2 · 峰值$3.87M")
  ));
  await immediateChainPage.evaluate(() => {
    // 同名不同 CA 的行情绝不能污染已经按完整 CA 归档的 HIST。
    window.postMessage({
      type: "GMGN_HELPER_FOMO_MARKET_METADATA_V1",
      tokens: [{
        token: "0x9000000000000000000000000000000000007777",
        symbol: "HIST",
        name: "Historical Cohort Token Clone",
        tokenMarketCapUsd: 9000000,
        peakTokenMarketCapUsd: 9000000
      }]
    }, location.origin);
  });
  await immediateChainPage.waitForTimeout(50);
  const synchronizedPeakUi = await immediateChainPage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".panel")?.textContent || ""
  ));
  assert.match(synchronizedPeakUi, /HIST重合2 · 峰值\$3\.87M/,
    "同一 CA 在任意卡片采到的新峰值必须立即同步到全部历史复现标签");
  assert.match(synchronizedPeakUi, /本机观察峰值最高：HIST \$3\.87M/,
    "同一 CA 的本机最高峰值摘要必须使用中央缓存的最新值");
  assert.doesNotMatch(synchronizedPeakUi, /HIST重合2 · 峰值\$9\.00M/,
    "同名不同 CA 的行情不能串入历史复现项");
  await immediateChainPage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".wallet")?.click()
  ));
  assert.deepEqual(
    await immediateChainPage.evaluate(() => window.__radarNewTabOpens),
    [{
      url: `https://gmgn.ai/bsc/address/${immediateChainWallets[0]}`,
      target: "_blank",
      features: "noopener,noreferrer"
    }],
    "点击钱包必须继续在新标签打开 GMGN 钱包详情"
  );
  assert.deepEqual(
    await immediateChainPage.evaluate(() => ({
      delegatedClicks: window.__gmgnDelegatedPluginClicks,
      href: location.href,
      originalHref: window.__gmgnOriginalUrl
    })),
    {
      delegatedClicks: 0,
      href: "https://gmgn.ai/?chain=bsc&tab=home",
      originalHref: "https://gmgn.ai/?chain=bsc&tab=home"
    },
    "插件按钮事件不能冒泡到 GMGN document 委托，也不能导航当前标签"
  );
  await immediateChainPage.evaluate(() => {
    window.__dynamicTrackedTotals = true;
  });
  await immediateChainPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".summary")?.textContent
      .includes("当前 FOMO 12个 / 2.50%（约 $6.25K） · 已撤出 6个钱包 · 转出率 36.00%（占供应 1.80%） · 累计直转 21个 / 5.00%")
  ), null, { timeout: 5000 });
  await immediateChainPage.evaluate(() => {
    window.__returnIncompleteSnapshot = true;
  });
  await immediateChainPage.waitForFunction(() => {
    const text = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".panel")?.textContent || "";
    return text.includes("上次完整快照仍在展示，后台静默更新中");
  }, null, { timeout: 5000 });
  const staleWhileRevalidateText = await immediateChainPage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".panel")?.textContent || ""
  ));
  assert.match(
    staleWhileRevalidateText,
    /当前 FOMO 12个 \/ 2\.50%（约 \$6\.25K） · 已撤出 6个钱包 · 转出率 36\.00%（占供应 1\.80%） · 累计直转 21个 \/ 5\.00%/,
    "后台补全暂时失败时必须保留上一份完整持仓、占比和转出数据"
  );
  assert.doesNotMatch(
    staleWhileRevalidateText,
    /数据补全中|核对中|当前持仓 --|市值 --/,
    "后台重验期间不得把已经展示的完整卡片清空或降级成占位符"
  );
  await immediateChainPage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".cohort-token")?.click()
  ));
  assert.deepEqual(
    await immediateChainPage.evaluate(() => window.__radarNewTabOpens[1]),
    {
      url: "https://gmgn.ai/bsc/token/0x4000000000000000000000000000000000007777",
      target: "_blank",
      features: "noopener,noreferrer"
    },
    "点击同批/历史复现代币必须在新标签打开，不能重载当前插件页面"
  );
  assert.equal(immediateChainPage.url(), "https://gmgn.ai/?chain=bsc&tab=home");
  assert.equal(
    await immediateChainPage.evaluate(() => window.__gmgnDelegatedPluginClicks),
    0,
    "同批代币按钮也不能触发 GMGN document 级点击代理"
  );
  await immediateChainPage.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  assert.deepEqual(
    await immediateChainPage.evaluate(() => ({
      hosts: document.querySelectorAll("#gmgn-fomo-radar-host").length,
      href: location.href,
      delegatedClicks: window.__gmgnDelegatedPluginClicks,
      opens: window.__radarNewTabOpens.length
    })),
    {
      hosts: 1,
      href: "https://gmgn.ai/?chain=bsc&tab=home",
      delegatedClicks: 0,
      opens: 2
    },
    "内容脚本重复注入时必须复用单一宿主，不能产生双实例、重复绑定或当前页导航"
  );
  await immediateChainPage.close();

  const massAccumulationPage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const massAccumulationToken = "0x3000000000000000000000000000000000007777";
  const massAccumulationWallets = Array.from({ length: 5 }, (_, index) => (
    `0x${String(index + 9101).padStart(40, "0")}`
  ));
  await massAccumulationPage.addInitScript(({ rawToken, wallets }) => {
    window.__gmgnSpaNavigations = [];
    window.__gmgnTokenNavigationMessages = [];
    window.addEventListener("message", (event) => {
      if (String(event.data?.type || "").includes("GMGN_HELPER_TOKEN_NAVIGATE")) {
        window.__gmgnTokenNavigationMessages.push({ ...event.data });
      }
    });
    window.__gmgnDocumentMarker = `${Date.now()}-${Math.random()}`;
    window.__NEXT_ROUTER__ = {
      push(pathname) {
        const nextPath = String(pathname || "");
        window.__gmgnSpaNavigations.push(nextPath);
        history.pushState(history.state, "", nextPath);
        document.documentElement.dataset.gmgnTokenRoute = nextPath;
        return Promise.resolve(true);
      }
    };
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        lastError: null,
        sendMessage(message, callback) {
          if (message.type === "POLL_GMGN_FOMO_OFFICIAL_MONITOR") {
            return setTimeout(() => callback?.({
              ok: true,
              source: "bsc-official-transfer-stream",
              status: "live",
              lastBlock: 123456,
              lastEventAt: Date.now(),
              items: [{
                token: rawToken,
                symbol: "PETAL",
                name: "Petal",
                observedAt: Date.now(),
                rapidCount: 101,
                rapidShare: 0.05,
                earlyCount: 166,
                earlyShare: 0.08,
                recentCount: 249,
                recentShare: 0.1184,
                confirmationCount: 809,
                confirmationShare: 0.3406,
                trackedCount: 809,
                trackedShare: 0.3406,
                tokenMarketCapUsd: 4_999_999,
                officialCount: 809,
                officialTransferredShare: 0.3406,
                exitedCount: 0,
                exitedShare: 0,
                exitRate: 0,
                level: "strong",
                massDistribution: true,
                concentratedDistribution: true,
                groupLevel: "mass-accumulation",
                groupScore: 90,
                groupReasons: ["高持仓批量进场", "5分钟持仓达到11.84%"],
                repeatedWalletCount: 0,
                repeatedTokenCount: 0,
                maxCohortOverlap: 0,
                wallets: wallets.map((address) => ({
                  address,
                  percentage: 0.01,
                  entryAt: Date.now(),
                  verificationSource: "bsc-official-transfer",
                  walletType: "eoa"
                }))
              }]
            }), 1);
          }
          setTimeout(() => callback?.({ ok: false }), 1);
        }
      }
    });
  }, { rawToken: massAccumulationToken, wallets: massAccumulationWallets });
  await massAccumulationPage.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body style="margin:0;background:#0c0c0c"><main>GMGN</main></body></html>'
  }));
  await massAccumulationPage.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await massAccumulationPage.addScriptTag({ path: WALLET_SOURCE_BRIDGE_SCRIPT });
  await massAccumulationPage.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await massAccumulationPage.waitForFunction(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    return root?.querySelector(".toggle")?.textContent.includes("1 个链上异动")
      && Boolean(root?.querySelector(".notice-floating"));
  });
  const closedNoticeUi = await massAccumulationPage.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    const wrapper = root?.querySelector(".root");
    const notice = root?.querySelector(".notice-floating");
    const wrapperBounds = wrapper?.getBoundingClientRect();
    const noticeBounds = notice?.getBoundingClientRect();
    return {
      marker: window.__gmgnDocumentMarker,
      floatingNoticeCount: root?.querySelectorAll(".notice-floating").length || 0,
      panelNoticeCount: root?.querySelectorAll(".notice-panel").length || 0,
      text: notice?.textContent || "",
      noticeWithinRoot: Boolean(
        wrapperBounds
        && noticeBounds
        && noticeBounds.top >= wrapperBounds.top
        && noticeBounds.right <= wrapperBounds.right + 1
      )
    };
  });
  assert.equal(closedNoticeUi.floatingNoticeCount, 1, "关闭面板时必须在右上角入口附近显示单条紧凑提醒");
  assert.equal(closedNoticeUi.panelNoticeCount, 0, "关闭面板时不能同时保留面板内提醒副本");
  assert.match(closedNoticeUi.text, /新异动PETAL · 5m 249个 · 当前 809个\/34\.06%/);
  assert.equal(closedNoticeUi.noticeWithinRoot, true, "紧凑提醒不能越出右上角雷达容器或占用页面底部");
  await massAccumulationPage.evaluate(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click()
  ));
  const massAccumulationUi = await massAccumulationPage.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    const firstRow = root?.querySelector('.row[data-stage="chain"]');
    return {
      firstRowText: firstRow?.textContent || "",
      firstRowLevel: firstRow?.dataset.level || "",
      bannerCount: root?.querySelectorAll(".toast").length || 0,
      observationText: root?.querySelector(".observations")?.textContent || "",
      floatingNoticeCount: root?.querySelectorAll(".notice-floating").length || 0,
      panelNoticeCount: root?.querySelectorAll(".notice-panel").length || 0,
      panelNoticeText: root?.querySelector(".notice-panel")?.textContent || ""
    };
  });
  assert.match(massAccumulationUi.firstRowText, /PETAL/);
  assert.match(massAccumulationUi.firstRowText, /5分钟进入 249个/);
  assert.match(massAccumulationUi.firstRowText, /5分钟 249 个 \/ 11\.84%/);
  assert.match(massAccumulationUi.firstRowText, /10分钟 809 个 \/ 34\.06%/);
  assert.equal(massAccumulationUi.firstRowLevel, "strong", "大量近期进入卡片必须使用强异动视觉并置顶");
  assert.equal(massAccumulationUi.bannerCount, 0, "强异动也不能恢复已经移除的顶部横幅");
  assert.equal(massAccumulationUi.observationText.trim(), "观察 0", "大量近期进入不能继续藏在观察区");
  assert.equal(massAccumulationUi.floatingNoticeCount, 0, "打开面板后不能继续显示面板外提醒");
  assert.equal(massAccumulationUi.panelNoticeCount, 1, "打开面板后提醒必须无缝移到面板顶部");
  assert.match(massAccumulationUi.panelNoticeText, /PETAL · 5m 249个 · 当前 809个\/34\.06%/);
  const noticeClickInput = await massAccumulationPage.evaluate(() => {
    const button = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".notice-panel");
    const token = button?.dataset.token || "";
    button?.click();
    return { exists: Boolean(button), token };
  });
  assert.equal(noticeClickInput.exists, true, "面板内提醒在点击前不能因自动消失或重绘而丢失");
  assert.equal(noticeClickInput.token, massAccumulationToken, "提醒必须携带当前异动代币 CA");
  await massAccumulationPage.waitForTimeout(100);
  const noticeNavigationState = await massAccumulationPage.evaluate(() => ({
    href: window.location.href,
    marker: window.__gmgnDocumentMarker,
    navigations: window.__gmgnSpaNavigations,
    messages: window.__gmgnTokenNavigationMessages,
    route: document.documentElement.dataset.gmgnTokenRoute,
    hostAlive: Boolean(document.querySelector("#gmgn-fomo-radar-host"))
  }));
  assert.deepEqual(
    noticeNavigationState.messages.map((item) => item.type),
    ["GMGN_HELPER_TOKEN_NAVIGATE_V1", "GMGN_HELPER_TOKEN_NAVIGATE_RESULT_V1"],
    "提醒点击必须完整经过页面导航桥接的请求与回执"
  );
  assert.equal(noticeNavigationState.href, `https://gmgn.ai/bsc/token/${massAccumulationToken}`);
  assert.equal(noticeNavigationState.marker, closedNoticeUi.marker, "点击提醒必须复用当前 document，不能整页刷新");
  assert.deepEqual(noticeNavigationState.navigations, [`/bsc/token/${massAccumulationToken}`]);
  assert.equal(noticeNavigationState.route, `/bsc/token/${massAccumulationToken}`);
  assert.equal(noticeNavigationState.hostAlive, true, "提醒跳转后雷达监听宿主必须继续存活");
  await massAccumulationPage.close();

  const highMarketCapPage = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const highMarketCapToken = "0x3500000000000000000000000000000000007777";
  await highMarketCapPage.addInitScript(({ rawToken }) => {
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        lastError: null,
        sendMessage(message, callback) {
          if (message.type !== "POLL_GMGN_FOMO_OFFICIAL_MONITOR") {
            return setTimeout(() => callback?.({ ok: false }), 1);
          }
          setTimeout(() => callback?.({
            ok: true,
            source: "bsc-official-transfer-stream",
            status: "live",
            lastBlock: 123456,
            lastEventAt: Date.now(),
            items: [{
              token: rawToken,
              symbol: "HIGHMC",
              name: "High Market Cap Token",
              tokenMarketCapUsd: 5_000_000,
              observedAt: Date.now(),
              recentCount: 8,
              recentShare: 0.02,
              confirmationCount: 8,
              confirmationShare: 0.02,
              trackedCount: 8,
              trackedShare: 0.02,
              officialCount: 8,
              officialTransferredShare: 0.02,
              exitedCount: 0,
              exitedShare: 0,
              exitRate: 0,
              level: "strong",
              balanceDataComplete: true,
              balanceSnapshotAt: Date.now(),
              wallets: [{
                address: "0x3511111111111111111111111111111111111111",
                balance: "200",
                percentage: 0.02,
                entryAt: Date.now() - 30_000,
                verificationSource: "bsc-official-transfer",
                walletType: "eoa"
              }]
            }]
          }), 1);
        }
      }
    });
  }, { rawToken: highMarketCapToken });
  await highMarketCapPage.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body style="margin:0;background:#0c0c0c"><main>GMGN</main></body></html>'
  }));
  await highMarketCapPage.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await highMarketCapPage.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await highMarketCapPage.waitForFunction(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    return root?.querySelector(".toggle")?.textContent.includes("链上确认 1");
  });
  const highMarketCapUi = await highMarketCapPage.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    return {
      toggleText: root?.querySelector(".toggle")?.textContent || "",
      noticeCount: root?.querySelectorAll(".notice").length || 0
    };
  });
  assert.doesNotMatch(highMarketCapUi.toggleText, /链上异动/, "$5M 及以上代币不能进入启动器提醒计数");
  assert.equal(highMarketCapUi.noticeCount, 0, "$5M 及以上代币仍展示监控卡片，但不能生成页面紧凑提醒");
  await highMarketCapPage.close();

  for (const profile of DESKTOP_PROFILES) {
    const page = await browser.newPage({ viewport: profile.viewport, deviceScaleFactor: profile.deviceScaleFactor });
    await page.addInitScript(({ rawToken }) => {
      window.__runtimeMessages = [];
      Object.defineProperty(window.chrome, "runtime", {
        configurable: true,
        value: {
          lastError: null,
          sendMessage(message, callback) {
            window.__runtimeMessages.push(message);
            if (message.type === "POLL_GMGN_FOMO_OFFICIAL_MONITOR") {
              return setTimeout(() => callback?.({
                ok: true,
                source: "bsc-official-transfer-stream",
                status: "live",
                lastBlock: 123456,
                lastEventAt: Date.now(),
                items: [{
                  token: rawToken,
                  symbol: "CHAIN",
                  name: "Chain Token",
                  observedAt: Date.now(),
                  rapidCount: 2,
                  rapidShare: 0.012,
                  earlyCount: 3,
                  earlyShare: 0.018,
                  recentCount: 3,
                  recentShare: 0.018,
                  confirmationCount: 4,
                  confirmationShare: 0.024,
                  trackedCount: 4,
                  trackedShare: 0.024,
                  officialCount: 4,
                  officialTransferredShare: 0.024,
                  exitedCount: 0,
                  exitedShare: 0,
                  exitRate: 0,
                  balanceDataComplete: true,
                  balanceExpectedCount: 4,
                  balanceFreshCount: 4,
                  balanceSnapshotAt: Date.now(),
                  tokenMarketCapUsd: 500000,
                  level: "strong",
                  groupLevel: "candidate",
                  groupScore: 68,
                  groupReasons: ["3分钟同步进场", "当前持仓2.4%"],
                  repeatedWalletCount: 0,
                  repeatedTokenCount: 0,
                  maxCohortOverlap: 0,
                  wallets: [{
                    address: "0x0000000000000000000000000000000000007001",
                    percentage: 0.006,
                    verificationSource: "bsc-official-transfer",
                    walletType: "eoa"
                  }]
                }]
              }), 1);
            }
            setTimeout(() => callback?.({ ok: false }), 1);
          }
        }
      });
    }, { rawToken: token });
    await page.route("https://gmgn.ai/**", (route) => route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: '<!doctype html><html><body style="margin:0;background:rgb(12,12,12)"><main>GMGN</main></body></html>'
    }));
    await page.goto("https://gmgn.ai/?chain=bsc&tab=home");
    if (profile.zoom && profile.zoom !== 1) await page.evaluate((zoom) => { document.documentElement.style.zoom = String(zoom); }, profile.zoom);
    await page.addScriptTag({ path: FOMO_RADAR_SCRIPT });
    await page.waitForFunction(() => document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.textContent.includes("链上确认 1"));
    await page.evaluate(() => document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".toggle")?.click());
    const ui = await page.evaluate(() => {
      const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
      const panel = root?.querySelector(".panel")?.getBoundingClientRect();
      return { text: root?.querySelector(".panel")?.textContent || "", panel, width: innerWidth, height: innerHeight };
    });
    assert.match(ui.text, /CHAIN/);
    assert.match(ui.text, /链上一级确认/);
    assert.doesNotMatch(ui.text, /待核验|二级核验|严格 FOMO/);
    assert.match(ui.text, /市值 \$500K · 创建 -- · 当前 FOMO 4个 \/ 2\.40%（约 \$12K） · 已撤出 0个钱包 · 转出率 0\.00%（占供应 0\.00%） · 累计直转 4个 \/ 2\.40%/);
    assert.ok(ui.panel.left >= 0 && ui.panel.right <= ui.width + 1, `${profile.name} 链上监控面板横向越界`);
    assert.ok(ui.panel.top >= 0 && ui.panel.bottom <= ui.height + 1, `${profile.name} 链上监控面板纵向越界`);
    assert.equal(await page.evaluate(() => window.__runtimeMessages.some((message) => message.type === "EVALUATE_GMGN_FOMO_RADAR")), false);
    await page.close();
  }

  const scrollPage = await browser.newPage({ viewport: { width: 1024, height: 600 } });
  const scrollTokens = Array.from({ length: 18 }, (_, index) => (
    `0x${String(index + 9001).padStart(40, "0")}`
  ));
  await scrollPage.addInitScript(({ rawTokens, sourceAddress }) => {
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: {
        lastError: null,
        sendMessage(message, callback) {
          if (message.type === "POLL_GMGN_FOMO_OFFICIAL_MONITOR") {
            return setTimeout(() => callback?.({
              ok: true,
              source: "bsc-official-transfer-stream",
              status: "live",
              lastBlock: 123456,
              lastEventAt: Date.now(),
              items: rawTokens.map((tokenAddress, index) => ({
                token: tokenAddress,
                symbol: `CHAIN${index + 1}`,
                observedAt: Date.now() - index,
                rapidCount: 2,
                rapidShare: 0.002,
                earlyCount: 2,
                earlyShare: 0.002,
                recentCount: 2,
                recentShare: 0.002,
                confirmationCount: 2,
                confirmationShare: 0.002,
                trackedCount: 1,
                trackedShare: 0.001,
                level: "accumulating",
                groupLevel: "accumulating",
                groupScore: 55,
                wallets: [{
                  address: `0x${String(index + 7001).padStart(40, "0")}`,
                  percentage: 0.001,
                  verificationSource: "bsc-official-transfer",
                  walletType: "eoa"
                }]
              }))
            }), 1);
          }
          setTimeout(() => callback?.({ ok: false }), 1);
        }
      }
    });
    window.__strictScrollSource = sourceAddress;
  }, { rawTokens: scrollTokens, sourceAddress: FOMO_OFFICIAL_SOURCE });
  await scrollPage.route("https://gmgn.ai/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: '<!doctype html><html><body style="margin:0;background:#0c0c0c"><main>GMGN</main></body></html>'
  }));
  await scrollPage.goto("https://gmgn.ai/?chain=bsc&tab=home");
  await scrollPage.addScriptTag({ path: FOMO_RADAR_SCRIPT });
  await scrollPage.waitForFunction(() => (
    document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelectorAll(".row").length === 18
  ));
  await scrollPage.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    root?.querySelector(".toggle")?.click();
    const rows = root?.querySelector(".rows");
    if (rows) rows.scrollTop = 520;
  });
  const beforeScrollRefresh = await scrollPage.evaluate(() => {
    const rows = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".rows");
    const bounds = rows?.getBoundingClientRect();
    const anchor = [...(rows?.querySelectorAll(".row") || [])].find((row) => row.getBoundingClientRect().bottom > bounds.top + 1);
    return { scrollTop: rows?.scrollTop || 0, anchor: anchor?.dataset.token || "" };
  });
  assert.ok(beforeScrollRefresh.scrollTop > 100, "链上监控长列表必须可以向下滚动");
  await scrollPage.waitForTimeout(3300);
  const afterScrollRefresh = await scrollPage.evaluate(() => {
    const rows = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot?.querySelector(".rows");
    const bounds = rows?.getBoundingClientRect();
    const anchor = [...(rows?.querySelectorAll(".row") || [])].find((row) => row.getBoundingClientRect().bottom > bounds.top + 1);
    return { scrollTop: rows?.scrollTop || 0, anchor: anchor?.dataset.token || "" };
  });
  assert.equal(afterScrollRefresh.anchor, beforeScrollRefresh.anchor, "三秒轮询刷新不能把链上监控列表自动拉回顶部");
  assert.ok(Math.abs(afterScrollRefresh.scrollTop - beforeScrollRefresh.scrollTop) <= 2, "链上监控刷新必须保留原滚动位置");
  const bottomVisibility = await scrollPage.evaluate(() => {
    const root = document.querySelector("#gmgn-fomo-radar-host")?.shadowRoot;
    const panel = root?.querySelector(".panel");
    const rows = root?.querySelector(".rows");
    if (!panel || !rows) return null;
    rows.scrollTop = rows.scrollHeight;
    const lastRow = rows.lastElementChild;
    const panelBounds = panel.getBoundingClientRect();
    const rowsBounds = rows.getBoundingClientRect();
    const lastRowBounds = lastRow?.getBoundingClientRect();
    return {
      scrollTop: rows.scrollTop,
      maxScroll: rows.scrollHeight - rows.clientHeight,
      lastRowBottom: lastRowBounds?.bottom || 0,
      rowsBottom: rowsBounds.bottom,
      panelBottom: panelBounds.bottom,
      viewportHeight: window.innerHeight,
      overflowY: getComputedStyle(rows).overflowY
    };
  });
  assert.ok(bottomVisibility?.maxScroll > 0, "最小视口下链上监控卡片区必须拥有独立滚动范围");
  assert.ok(Math.abs(bottomVisibility.scrollTop - bottomVisibility.maxScroll) <= 1, "链上监控必须可以滚动到列表真实底部");
  assert.ok(bottomVisibility.lastRowBottom <= bottomVisibility.rowsBottom + 1, "最后一张链上监控卡片必须完整显示在列表可视区内");
  assert.ok(bottomVisibility.rowsBottom <= bottomVisibility.panelBottom + 1, "卡片列表不能被面板底部裁切");
  assert.ok(bottomVisibility.panelBottom <= bottomVisibility.viewportHeight + 1, "最小视口下链上监控面板不能超出窗口底部");
  assert.match(bottomVisibility.overflowY, /auto|scroll/, "链上监控卡片区必须使用自身滚动容器");
  await scrollPage.close();

  const persistedToken = "0x4000000000000000000000000000000000007777";
  const persistedWallet = "0x4999999999999999999999999999999999999999";
  // 持久化账本恢复测试使用仍在 9 秒新鲜窗口内的完整快照；超过新鲜窗口时
  // 生产代码会先显示“核对中”，待下一轮链上余额刷新成功后再恢复数值。
  const persistedAt = Date.now() - 1_000;
  const persistedState = {
    schemaVersion: 4,
    revision: 1,
    savedAt: Date.now(),
    ledgerStartedAt: persistedAt - 60_000,
    lastBlock: 0x1234,
    lastEventAt: persistedAt,
    seenLogs: [[`0x${"a".repeat(64)}:0`, persistedAt]],
    tokens: [{
      token: persistedToken,
      symbol: "PERSIST",
      name: "Persistent Token",
      tokenMarketCapUsd: 8640,
      tokenCreatedAt: persistedAt - (7 * 24 * 60 * 60 * 1000),
      totalSupply: "10000",
      balanceSnapshotComplete: true,
      balanceSnapshotAt: persistedAt,
      balanceSnapshotWalletCount: 1,
      firstSeenAt: persistedAt,
      lastSeenAt: persistedAt,
      lastAlertAt: 0,
      lastAlertLevel: "watch",
      wallets: [{
        address: persistedWallet,
        entryAt: persistedAt,
        blockNumber: 0x1234,
        txHash: `0x${"a".repeat(64)}`,
        logIndex: 0,
        amount: "100",
        balance: "100",
        percentage: 0.01,
        lastBalanceUpdatedAt: persistedAt,
        confirmed: true,
        pending: false,
        rejected: false,
        reason: "official-transfer-zero-prior-balance",
        verificationSource: "bsc-official-transfer",
        walletType: "eoa",
        retryCount: 0,
        retryAt: 0
      }]
    }]
  };
  const localWrites = [];
  const restartContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async () => ({
            gmgnFomoOfficialMonitorLedgerV4: persistedState,
            gmgnFomoCoordinationHistoryV3: []
          }),
          set: async (payload) => { localWrites.push(payload); }
        }
      }
    },
    fetch: async (_endpoint, options) => {
      const requests = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return requests.map((request) => ({
            jsonrpc: "2.0",
            id: request.id,
            result: request.method === "eth_blockNumber" ? "0x1234" : []
          }));
        }
      };
    }
  });
  vm.runInContext(source, restartContext, { filename: "fomo-monitor-background-restart.js" });
  let restoredSnapshot = await vm.runInContext("GmgnFomoMonitor.poll()", restartContext);
  assert.equal(restoredSnapshot.items.length, 1, "完整关闭浏览器后必须从 storage.local 恢复已确认官方直转代币");
  assert.equal(restoredSnapshot.items[0].trackedCount, 1, "重启后 FOMO 钱包总数不能清零");
  assert.ok(Math.abs(restoredSnapshot.items[0].trackedShare - 0.01) < 1e-9, "重启后总持仓占比不能丢失");
  assert.equal(restoredSnapshot.items[0].tokenMarketCapUsd, 8640, "重启后最近一次有效市值必须恢复");
  assert.equal(
    restoredSnapshot.items[0].tokenCreatedAt,
    persistedAt - (7 * 24 * 60 * 60 * 1000),
    "重启后 GMGN 返回的代币创建时间必须恢复"
  );

  const blockedAuxiliaryContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async (keys) => {
            if (Array.isArray(keys)) return new Promise(() => {});
            return {
              gmgnFomoOfficialMonitorLedgerV4: {
                ...persistedState,
                lastCatchupAt: Date.now()
              }
            };
          },
          set: async () => {}
        }
      }
    },
    fetch: async () => new Promise(() => {})
  });
  vm.runInContext(source, blockedAuxiliaryContext, {
    filename: "fomo-monitor-background-blocked-auxiliary.js"
  });
  const nonBlockingStart = await Promise.race([
    vm.runInContext("GmgnFomoMonitor.poll()", blockedAuxiliaryContext),
    new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 300))
  ]);
  assert.notEqual(
    nonBlockingStart?.timedOut,
    true,
    "归档/跨币历史读取永久卡住时，主账本和实时监听仍必须立即启动"
  );
  assert.equal(
    nonBlockingStart?.items?.[0]?.token,
    persistedToken,
    "辅助历史后台读取不能挡住已有 FOMO 主账本首屏"
  );

  const legacyRestoreNow = Date.now();
  const legacyRestoreToken = "0x4500000000000000000000000000000000007777";
  const legacyOnlyToken = "0x4600000000000000000000000000000000007777";
  const legacyRestoreWallet1 = "0x4511111111111111111111111111111111111111";
  const legacyRestoreWallet2 = "0x4522222222222222222222222222222222222222";
  const legacyOnlyWallet = "0x4611111111111111111111111111111111111111";
  const legacyPendingWallet = "0x4622222222222222222222222222222222222222";
  const legacyWallet = (address, balance, updatedAt, index) => ({
    address,
    entryAt: legacyRestoreNow - (20 * 60 * 60 * 1000) + (index * 1000),
    blockNumber: 0x2200 + index,
    txHash: `0x${String(index + 1).repeat(64)}`,
    logIndex: index,
    amount: balance,
    officialAmount: balance,
    balance,
    percentage: Number(balance) / 10000,
    entryBalance: balance,
    entryPercentage: Number(balance) / 10000,
    peakBalance: balance,
    peakPercentage: Number(balance) / 10000,
    lastBalanceUpdatedAt: updatedAt,
    confirmed: true,
    pending: false,
    rejected: false,
    verificationSource: "bsc-official-transfer",
    walletType: "eoa"
  });
  const currentPartialState = {
    schemaVersion: 4,
    revision: 88,
    savedAt: legacyRestoreNow,
    ledgerStartedAt: legacyRestoreNow - (60 * 60 * 1000),
    lastBlock: 0x3300,
    lastEventAt: legacyRestoreNow,
    lastCatchupAt: legacyRestoreNow,
    seenLogs: [],
    tokens: [{
      token: legacyRestoreToken,
      symbol: "MERGE",
      name: "Merge Token",
      totalSupply: "10000",
      balanceSnapshotComplete: true,
      balanceSnapshotAt: legacyRestoreNow,
      balanceSnapshotWalletCount: 1,
      firstSeenAt: legacyRestoreNow - (60 * 60 * 1000),
      lastSeenAt: legacyRestoreNow,
      wallets: [legacyWallet(legacyRestoreWallet1, "80", legacyRestoreNow, 0)]
    }]
  };
  const legacyCompleteState = {
    schemaVersion: 3,
    revision: 77,
    savedAt: legacyRestoreNow - 1000,
    ledgerStartedAt: legacyRestoreNow - (20 * 60 * 60 * 1000),
    lastBlock: 0x2202,
    lastEventAt: legacyRestoreNow - 1000,
    seenLogs: [],
    tokens: [
      {
        token: legacyRestoreToken,
        symbol: "MERGE",
        name: "Merge Token",
        totalSupply: "10000",
        firstSeenAt: legacyRestoreNow - (20 * 60 * 60 * 1000),
        lastSeenAt: legacyRestoreNow - 1000,
        wallets: [
          legacyWallet(legacyRestoreWallet1, "100", legacyRestoreNow - 5000, 0),
          legacyWallet(legacyRestoreWallet2, "200", legacyRestoreNow - 4000, 1)
        ]
      },
      {
        token: legacyOnlyToken,
        symbol: "OLDONLY",
        name: "Legacy Only Token",
        totalSupply: "10000",
        firstSeenAt: legacyRestoreNow - (18 * 60 * 60 * 1000),
        lastSeenAt: legacyRestoreNow - 2000,
        wallets: [
          legacyWallet(legacyOnlyWallet, "300", legacyRestoreNow - 3000, 2),
          {
            ...legacyWallet(legacyPendingWallet, "400", legacyRestoreNow - 2000, 3),
            confirmed: false,
            pending: true
          }
        ]
      }
    ]
  };
  const legacyRestoreWrites = [];
  const legacyRestoreContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async (keys) => {
            if (keys === "gmgnFomoOfficialMonitorLedgerV4") {
              return { gmgnFomoOfficialMonitorLedgerV4: currentPartialState };
            }
            if (keys === "gmgnFomoOfficialMonitorCursorV1") return {};
            if (keys === "gmgnFomoLegacyLedgerMigrationV1") return {};
            if (Array.isArray(keys) && keys.includes("gmgnFomoOfficialMonitorLedgerV3")) {
              return { gmgnFomoOfficialMonitorLedgerV3: legacyCompleteState };
            }
            if (Array.isArray(keys)) {
              return {
                gmgnFomoTokenArchiveV3: [],
                gmgnFomoCoordinationHistoryV3: []
              };
            }
            return {};
          },
          set: async (payload) => { legacyRestoreWrites.push(payload); }
        }
      }
    },
    fetch: async (_endpoint, options) => {
      const requests = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return requests.map((request) => ({
            jsonrpc: "2.0",
            id: request.id,
            result: request.method === "eth_blockNumber" ? "0x3300" : []
          }));
        }
      };
    }
  });
  vm.runInContext(source, legacyRestoreContext, {
    filename: "fomo-monitor-background-legacy-restore.js"
  });
  legacyRestoreContext.legacyRestoreToken = legacyRestoreToken;
  const legacyRestored = await vm.runInContext(
    "GmgnFomoMonitor.pollToken(legacyRestoreToken)",
    legacyRestoreContext
  );
  assert.equal(legacyRestored.item?.officialCount, 2, "V4 只有部分钱包时必须从旧 V3 合并回完整 FOMO 明细");
  assert.equal(legacyRestored.item?.trackedCount, 2, "旧账本补回的钱包必须继续进入当前持仓统计");
  assert.equal(
    legacyRestored.item?.officialWallets?.find((wallet) => wallet.address === legacyRestoreWallet1)?.balance,
    "80",
    "同一钱包必须保留 V4 较新的余额，不能被旧 V3 快照倒退覆盖"
  );
  assert.equal(
    legacyRestored.ledgerStartedAt,
    legacyCompleteState.ledgerStartedAt,
    "旧完整账本的更早启用时间必须和代币明细一起恢复"
  );
  assert.equal(
    vm.runInContext("GmgnFomoMonitor.snapshot().lastBlock", legacyRestoreContext),
    currentPartialState.lastBlock,
    "后台迁移旧明细不能把当前 V4 连续区块游标倒退"
  );
  legacyRestoreContext.legacyOnlyToken = legacyOnlyToken;
  const legacyOnlyRestored = await vm.runInContext(
    "GmgnFomoMonitor.pollToken(legacyOnlyToken)",
    legacyRestoreContext
  );
  assert.equal(
    legacyOnlyRestored.item?.officialCount,
    1,
    "当前 V4 完全没有该 CA 时必须恢复旧 V3 已确认记录，但不能把待确认候选带回来"
  );
  await new Promise((resolve) => setTimeout(resolve, 550));
  const legacyMigrationWrite = legacyRestoreWrites.find((payload) => (
    payload.gmgnFomoLegacyLedgerMigrationV1?.completed === true
  ));
  assert.equal(
    legacyMigrationWrite?.gmgnFomoTokenArchiveV3
      ?.find((item) => item.token === legacyRestoreToken)?.wallets?.length,
    2,
    "迁移标记必须与补全后的两条钱包归档同一轮落盘"
  );

  const cursorOnlyNow = Date.now();
  const cursorOnlyValue = {
    schemaVersion: 1,
    revision: 77,
    savedAt: cursorOnlyNow,
    ledgerStartedAt: cursorOnlyNow - (60 * 60 * 1000),
    lastBlock: 0x2345,
    lastEventAt: cursorOnlyNow - 1000,
    lastCatchupAt: cursorOnlyNow
  };
  const cursorOnlyContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async (keys) => {
            if (keys === "gmgnFomoOfficialMonitorCursorV1") {
              return { gmgnFomoOfficialMonitorCursorV1: cursorOnlyValue };
            }
            return new Promise(() => {});
          },
          set: async () => {}
        },
        local: {
          get: async (keys) => {
            if (keys === "gmgnFomoOfficialMonitorCursorV1") {
              return { gmgnFomoOfficialMonitorCursorV1: cursorOnlyValue };
            }
            return new Promise(() => {});
          },
          set: async () => {}
        }
      }
    },
    fetch: async () => new Promise(() => {})
  });
  vm.runInContext(source, cursorOnlyContext, {
    filename: "fomo-monitor-background-cursor-only.js"
  });
  const cursorOnlyStart = await Promise.race([
    vm.runInContext("GmgnFomoMonitor.poll()", cursorOnlyContext),
    new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 900))
  ]);
  assert.notEqual(
    cursorOnlyStart?.timedOut,
    true,
    "完整账本读取卡住时，轻量区块游标必须让后台在 1 秒内恢复，而不是永久建立基线"
  );
  assert.equal(
    cursorOnlyStart?.lastBlock,
    cursorOnlyValue.lastBlock,
    "Service Worker 重启后必须从独立轻量游标恢复最后完整区块"
  );
  assert.equal(
    cursorOnlyStart?.ledgerStartedAt,
    cursorOnlyValue.ledgerStartedAt,
    "Service Worker 重启后必须恢复账本起始时间，不能把已有长会话当成首次启动"
  );

  restartContext.replayedPersistedLog = {
    address: persistedToken,
    topics: [
      transferTopic,
      sourceTopic,
      `0x${persistedWallet.slice(2).padStart(64, "0")}`
    ],
    data: "0x64",
    blockNumber: "0x1234",
    blockTimestamp: `0x${Math.floor(persistedAt / 1000).toString(16)}`,
    transactionHash: `0x${"a".repeat(64)}`,
    logIndex: "0x0"
  };
  assert.equal(
    vm.runInContext("GmgnFomoMonitor.consumeLog(replayedPersistedLog)", restartContext),
    false,
    "重启后补扫同一条已落盘事件必须去重，不能重复增加官方直转次数"
  );
  restartContext.metadataWithoutMarketCap = {
    token: persistedToken,
    symbol: "PERSIST",
    name: "Persistent Token",
    tokenMarketCapUsd: null
  };
  vm.runInContext("GmgnFomoMonitor.updateTokenMetadata(metadataWithoutMarketCap)", restartContext);
  restoredSnapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", restartContext);
  assert.equal(restoredSnapshot.items[0].tokenMarketCapUsd, 8640, "行情缺失的 null 不能把有效市值覆盖为 0");
  restartContext.metadataPeak = {
    token: persistedToken,
    symbol: "PERSIST",
    name: "Persistent Token",
    tokenMarketCapUsd: 12000,
    tokenCreatedAt: persistedAt - (6 * 24 * 60 * 60 * 1000)
  };
  restartContext.metadataLower = {
    token: persistedToken,
    symbol: "PERSIST",
    name: "Persistent Token",
    tokenMarketCapUsd: 6000
  };
  vm.runInContext("GmgnFomoMonitor.updateTokenMetadata(metadataPeak)", restartContext);
  vm.runInContext("GmgnFomoMonitor.updateTokenMetadata(metadataLower)", restartContext);
  restoredSnapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", restartContext);
  assert.equal(restoredSnapshot.items[0].tokenMarketCapUsd, 6000, "最近观察市值必须随页面行情继续更新");
  assert.equal(restoredSnapshot.items[0].peakTokenMarketCapUsd, 12000, "观察峰值不能被后续较低市值覆盖");
  restartContext.metadataPeakOnly = {
    token: persistedToken,
    symbol: "PERSIST",
    name: "Persistent Token",
    tokenMarketCapUsd: null,
    peakTokenMarketCapUsd: 3870000
  };
  vm.runInContext("GmgnFomoMonitor.updateTokenMetadata(metadataPeakOnly)", restartContext);
  restoredSnapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", restartContext);
  assert.equal(
    restoredSnapshot.items[0].peakTokenMarketCapUsd,
    3870000,
    "只有历史峰值、没有当前市值的中央元数据也必须落盘并在所有卡片复用"
  );
  assert.equal(
    restoredSnapshot.items[0].tokenCreatedAt,
    persistedAt - (7 * 24 * 60 * 60 * 1000),
    "后到的较晚创建时间不能覆盖同一 CA 已保存的更早可靠时间"
  );
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.ok(
    localWrites.some((payload) => payload.gmgnFomoOfficialMonitorLedgerV4?.tokens?.length === 1),
    "从 local 恢复后必须继续写回持久快照"
  );

  const overflowNow = Date.now();
  const overflowTokens = Array.from({ length: 501 }, (_, index) => ({
    token: `0x${(index + 1).toString(16).padStart(40, "0")}`,
    symbol: `T${index + 1}`,
    name: `Overflow Token ${index + 1}`,
    tokenMarketCapUsd: 1000 + index,
    totalSupply: "10000",
    balanceSnapshotComplete: true,
    balanceSnapshotAt: overflowNow,
    balanceSnapshotWalletCount: 1,
    firstSeenAt: overflowNow - 60_000,
    lastSeenAt: overflowNow - ((501 - index) * 1000),
    lastAlertAt: 0,
    lastAlertLevel: "watch",
    wallets: [{
      address: `0x${(index + 6000).toString(16).padStart(40, "0")}`,
      entryAt: overflowNow - 60_000,
      blockNumber: 0x1234,
      txHash: `0x${(index + 1).toString(16).padStart(64, "0")}`,
      logIndex: 0,
      amount: "100",
      balance: "100",
      percentage: 0.01,
      lastBalanceUpdatedAt: overflowNow,
      confirmed: true,
      pending: false,
      rejected: false,
      reason: "official-transfer-zero-prior-balance",
      verificationSource: "bsc-official-transfer",
      walletType: "eoa"
    }]
  }));
  const overflowWrites = [];
  const overflowContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async () => ({
            gmgnFomoOfficialMonitorLedgerV4: {
              schemaVersion: 4,
              revision: 1,
              savedAt: overflowNow,
              ledgerStartedAt: overflowNow - 60_000,
              lastBlock: 0x1234,
              lastEventAt: overflowNow,
              seenLogs: [],
              tokens: overflowTokens
            },
            gmgnFomoTokenArchiveV3: [],
            gmgnFomoCoordinationHistoryV3: []
          }),
          set: async (payload) => { overflowWrites.push(payload); }
        }
      }
    },
    fetch: async (_endpoint, options) => {
      const requests = JSON.parse(options.body);
      return {
        ok: true,
        async json() {
          return requests.map((request) => ({
            jsonrpc: "2.0",
            id: request.id,
            result: request.method === "eth_blockNumber" ? "0x1234" : []
          }));
        }
      };
    }
  });
  vm.runInContext(source, overflowContext, { filename: "fomo-monitor-background-overflow.js" });
  await vm.runInContext("GmgnFomoMonitor.poll()", overflowContext);
  vm.runInContext("GmgnFomoMonitor.snapshot()", overflowContext);
  await new Promise((resolve) => setTimeout(resolve, 550));
  const overflowWrite = overflowWrites.find((payload) => Array.isArray(payload.gmgnFomoTokenArchiveV3));
  assert.equal(overflowWrite?.gmgnFomoOfficialMonitorLedgerV4?.tokens?.length, 500, "活动层最多保留最近500个完整代币状态");
  assert.equal(overflowWrite?.gmgnFomoTokenArchiveV3?.length, 1, "第501个代币必须进入本地压缩历史，不能直接丢失");
  const oldestToken = overflowTokens[0].token;
  overflowContext.oldestToken = oldestToken;
  const restoredOverflowItem = await vm.runInContext("GmgnFomoMonitor.pollToken(oldestToken)", overflowContext);
  assert.equal(restoredOverflowItem.item?.token, oldestToken, "重新打开已归档 CA 时必须自动恢复完整活动状态");
  assert.equal(restoredOverflowItem.item?.trackedCount, 1, "归档代币的钱包明细必须可以恢复并重新刷新余额");

  const slowRpcToken = overflowTokens[1];
  const slowRpcContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async () => ({
            gmgnFomoOfficialMonitorLedgerV4: {
              schemaVersion: 4,
              revision: 1,
              savedAt: overflowNow,
              ledgerStartedAt: overflowNow - 60_000,
              lastBlock: 0x1234,
              lastEventAt: overflowNow,
              seenLogs: [],
              tokens: [slowRpcToken]
            },
            gmgnFomoTokenArchiveV3: [],
            gmgnFomoCoordinationHistoryV3: []
          }),
          set: async () => {}
        }
      }
    },
    // 模拟公共 RPC 已连接但永久不返回。详情查询仍必须先返回持久快照。
    fetch: async () => new Promise(() => {})
  });
  vm.runInContext(source, slowRpcContext, { filename: "fomo-monitor-background-slow-rpc.js" });
  slowRpcContext.slowRpcToken = slowRpcToken.token;
  const immediateSnapshot = await Promise.race([
    vm.runInContext("GmgnFomoMonitor.pollToken(slowRpcToken)", slowRpcContext),
    new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 300))
  ]);
  assert.notEqual(immediateSnapshot?.timedOut, true, "RPC 卡住时详情快照也必须立即返回，不能一直监控读取中");
  assert.equal(immediateSnapshot.item?.token, slowRpcToken.token, "立即响应必须包含本地已持久化的当前 CA 快照");

  const firstRunRpcMethods = [];
  const firstRunRpcEndpoints = [];
  const firstRunWrites = [];
  const firstRunContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async () => ({}),
          set: async (payload) => { firstRunWrites.push(payload); }
        }
      }
    },
    fetch: async (endpoint, options) => {
      firstRunRpcEndpoints.push(String(endpoint));
      if (/publicnode|1rpc/.test(String(endpoint))) throw new Error("simulated log-node outage");
      const requests = JSON.parse(options.body);
      firstRunRpcMethods.push(...requests.map((request) => request.method));
      return {
        ok: true,
        async json() {
          return requests.map((request) => ({
            jsonrpc: "2.0",
            id: request.id,
            result: request.method === "eth_blockNumber" ? "0x200" : []
          }));
        }
      };
    }
  });
  vm.runInContext(source, firstRunContext, { filename: "fomo-monitor-background-first-run.js" });
  const firstRunStartedAt = Date.now();
  const firstRunImmediateSnapshot = await vm.runInContext("GmgnFomoMonitor.start()", firstRunContext);
  assert.ok(Date.now() - firstRunStartedAt < 200, "全新账本建立基线也不能阻塞页面首屏");
  assert.equal(firstRunImmediateSnapshot.lastBlock, 0, "首屏应先返回本地空账本，再在后台建立区块基线");
  let firstRunSnapshot = firstRunImmediateSnapshot;
  for (let attempt = 0; attempt < 30 && firstRunSnapshot.lastBlock !== 0x200; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    firstRunSnapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", firstRunContext);
  }
  assert.equal(firstRunSnapshot.lastBlock, 0x200, "全新 V3 账本必须以启用时当前区块建立基线");
  assert.ok(firstRunSnapshot.ledgerStartedAt > 0, "全新 V3 账本必须保存明确启用时间");
  assert.equal(firstRunSnapshot.items.length, 0, "首次启用不能导入插件运行前的旧代币历史");
  assert.equal(firstRunRpcMethods.includes("eth_getLogs"), false, "首次启用只能读取当前区块，禁止回扫历史日志");
  assert.ok(
    firstRunRpcEndpoints.some((endpoint) => /bsc-dataseed(?:-public)?\.bnbchain\.org/.test(endpoint)),
    "日志节点全部失败时也必须通过官方 BSC 节点在首轮建立基线"
  );
  assert.ok(
    firstRunWrites.some((payload) => payload.gmgnFomoOfficialMonitorLedgerV4?.lastBlock === 0x200),
    "首次启用基线必须立即写入 storage.local，关闭浏览器也不能丢失"
  );

  const websocketOnlyRequests = [];
  const websocketOnlyWrites = [];
  class BaselineWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor() {
      this.readyState = BaselineWebSocket.CONNECTING;
      this.listeners = new Map();
      setTimeout(() => {
        this.readyState = BaselineWebSocket.OPEN;
        this.emit("open", {});
      }, 0);
    }

    addEventListener(type, listener) {
      const listeners = this.listeners.get(type) || [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }

    emit(type, event) {
      for (const listener of this.listeners.get(type) || []) listener(event);
    }

    send(raw) {
      const request = JSON.parse(raw);
      websocketOnlyRequests.push(request.method);
      if (request.method === "eth_blockNumber") {
        setTimeout(() => this.emit("message", {
          data: JSON.stringify({ jsonrpc: "2.0", id: request.id, result: "0x345" })
        }), 0);
      } else if (request.method === "eth_subscribe") {
        setTimeout(() => this.emit("message", {
          data: JSON.stringify({ jsonrpc: "2.0", id: request.id, result: "0xfomo-subscription" })
        }), 0);
      }
    }

    close() {
      this.readyState = BaselineWebSocket.CLOSED;
      this.emit("close", {});
    }
  }
  const websocketOnlyContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    WebSocket: BaselineWebSocket,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async () => ({}),
          set: async (payload) => { websocketOnlyWrites.push(payload); }
        }
      }
    },
    fetch: async () => { throw new Error("simulated complete HTTP RPC outage"); }
  });
  vm.runInContext(source, websocketOnlyContext, { filename: "fomo-monitor-background-websocket-only.js" });
  let websocketOnlySnapshot = await vm.runInContext("GmgnFomoMonitor.start()", websocketOnlyContext);
  for (let attempt = 0; attempt < 30 && websocketOnlySnapshot.lastBlock !== 0x345; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    websocketOnlySnapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", websocketOnlyContext);
  }
  assert.equal(websocketOnlySnapshot.lastBlock, 0x345, "所有 HTTP RPC 失败时 WebSocket 必须独立建立区块基线");
  assert.equal(websocketOnlySnapshot.status, "live", "WebSocket 已建立基线并订阅后必须进入 live，不能继续显示正在建立");
  assert.ok(websocketOnlyRequests.includes("eth_blockNumber"), "WebSocket 打开后必须主动请求当前区块");
  assert.ok(websocketOnlyRequests.includes("eth_subscribe"), "WebSocket 打开后必须立即订阅官方转出日志");
  assert.ok(
    websocketOnlyWrites.some((payload) => payload.gmgnFomoOfficialMonitorLedgerV4?.lastBlock === 0x345),
    "WebSocket 建立的基线必须持久化，不能只保存在内存"
  );

  const resumeRanges = [];
  const resumeContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => {},
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async () => ({
            gmgnFomoOfficialMonitorLedgerV4: {
              schemaVersion: 4,
              revision: 7,
              savedAt: Date.now(),
              ledgerStartedAt: Date.now() - 60_000,
              lastBlock: 0x100,
              lastEventAt: 0,
              seenLogs: [],
              tokens: []
            },
            gmgnFomoTokenArchiveV3: [],
            gmgnFomoCoordinationHistoryV3: []
          }),
          set: async () => {}
        }
      }
    },
    fetch: async (_endpoint, options) => {
      const requests = JSON.parse(options.body);
      for (const request of requests) {
        if (request.method === "eth_getLogs") resumeRanges.push(request.params[0]);
      }
      return {
        ok: true,
        async json() {
          return requests.map((request) => ({
            jsonrpc: "2.0",
            id: request.id,
            result: request.method === "eth_blockNumber" ? "0x103" : []
          }));
        }
      };
    }
  });
  vm.runInContext(source, resumeContext, { filename: "fomo-monitor-background-resume.js" });
  const resumedImmediateSnapshot = await vm.runInContext("GmgnFomoMonitor.poll()", resumeContext);
  assert.equal(resumedImmediateSnapshot.lastBlock, 0x100, "重启首屏必须先立即返回持久化游标，不能被公共 RPC 阻塞");
  let resumedSnapshot = resumedImmediateSnapshot;
  for (let attempt = 0; attempt < 30 && resumedSnapshot.lastBlock !== 0x103; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    resumedSnapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", resumeContext);
  }
  assert.equal(resumedSnapshot.lastBlock, 0x103, "重启后必须把所有缺失区块完整续扫到最新高度");
  assert.ok(
    resumeRanges.some((range) => range.fromBlock === "0x101" && range.toBlock === "0x103"),
    "重启续扫必须严格从持久游标的下一块开始，不能跳块也不能重复回扫"
  );

  const hungStorageRpcMethods = [];
  const storageRecoveryContext = vm.createContext({
    console,
    Map,
    Set,
    Date,
    BigInt,
    TextDecoder,
    Uint8Array,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        session: {
          remove: async () => new Promise(() => {}),
          get: async () => new Promise(() => {}),
          set: async () => {}
        },
        local: {
          get: async () => new Promise(() => {}),
          set: async () => {}
        }
      }
    },
    fetch: async (_endpoint, options) => {
      const requests = JSON.parse(options.body);
      hungStorageRpcMethods.push(...requests.map((request) => request.method));
      return {
        ok: true,
        async json() {
          return requests.map((request) => ({
            jsonrpc: "2.0",
            id: request.id,
            result: request.method === "eth_blockNumber" ? "0x103" : []
          }));
        }
      };
    }
  });
  vm.runInContext(source, storageRecoveryContext, { filename: "fomo-monitor-background-storage-recovery.js" });
  const hungStorageStartedAt = Date.now();
  const hungStorageImmediateSnapshot = await vm.runInContext("GmgnFomoMonitor.start()", storageRecoveryContext);
  assert.ok(Date.now() - hungStorageStartedAt < 100, "storage 永久不返回时 start 也必须立即返回并先连接链上");
  assert.equal(hungStorageImmediateSnapshot.lastBlock, 0, "存储未恢复前允许先显示空本地快照，但不能阻塞首屏");
  const hungStoragePollStartedAt = Date.now();
  let recoveredSnapshot = await vm.runInContext("GmgnFomoMonitor.poll()", storageRecoveryContext);
  assert.ok(Date.now() - hungStoragePollStartedAt < 450, "storage 永久不返回时 poll 最迟 450ms 内也必须继续运行");
  for (let attempt = 0; attempt < 30 && recoveredSnapshot.lastBlock !== 0x103; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    recoveredSnapshot = vm.runInContext("GmgnFomoMonitor.snapshot()", storageRecoveryContext);
  }
  assert.equal(recoveredSnapshot.lastBlock, 0x103, "storage 永久卡住也必须在后台建立当前链上基线");
  assert.ok(
    hungStorageRpcMethods.includes("eth_blockNumber"),
    "storage 永久卡住后必须真正请求链上当前区块，不能永远停留在正在建立基线"
  );
}

const TRACKING_ACTIONS = [
  "build",
  "add",
  "reduce",
  "clear",
  "transfer-in",
  "transfer-out",
  "burn"
];
const TRACKING_ACTION_LABELS = {
  build: "建仓",
  add: "加仓",
  reduce: "减仓",
  clear: "清仓",
  "transfer-in": "转入",
  "transfer-out": "转出",
  burn: "销毁"
};

function trackingHtml() {
  const wallet = "0x1111111111111111111111111111111111111111";
  const token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const rows = TRACKING_ACTIONS.map((action, index) => {
    const suffix = String(index + 1);
    const txHash = `0x${suffix.repeat(64)}`;
    const amountColor = ["build", "add", "transfer-in"].includes(action)
      ? "rgb(52, 211, 153)"
      : ["reduce", "clear", "transfer-out"].includes(action)
        ? "rgb(248, 113, 113)"
        : "rgb(203, 213, 225)";
    const amountMarkup = action === "transfer-out"
      ? `<span class="amount-stack" data-testid="follow-tracking-row-amount">
          <span class="amount-line" style="color:${amountColor}">45.4K (60M)</span>
          <span class="amount-line" style="color:${amountColor}">12.17</span>
        </span>`
      : `<span data-testid="follow-tracking-row-amount" style="color:${amountColor}">1.25</span>`;
    return `<div data-index="${index}">
      <div id="tracking-${action}" data-sentry-component="TableItem">
        <a data-testid="follow-tracking-row-maker" href="/bsc/address/${wallet}">wallet</a>
        <a data-testid="follow-tracking-row-symbol" href="/bsc/token/${token}">TOKEN</a>
        <a class="tx-link" href="https://bscscan.com/tx/${txHash}"${index === 0 ? ' title="transfer out" aria-label="transfer out"' : ""}>tx</a>
        ${amountMarkup}
      </div>
    </div>`;
  }).join("");

  return `<!doctype html><html><head><style>
    body { margin: 0; background: #101010; color: white; font: 16px sans-serif; }
    [data-index] { height: 44px; }
    [data-sentry-component="TableItem"] { display: grid; grid-template-columns: 1fr 1fr 1fr; height: 44px; align-items: center; }
    .amount-stack { display: flex; flex-direction: column; }
  </style></head><body>
    <main class="virtual-list-container">${rows}</main>
    <button id="unrelated" data-sentry-component="Other">普通按钮</button>
  </body></html>`;
}

async function newTrackingPage(browser, profile, route = "/follow?chain=bsc", options = {}) {
  const page = await browser.newPage({
    viewport: profile.viewport,
    deviceScaleFactor: profile.deviceScaleFactor
  });
  await page.addInitScript(({ actions, failFirst, responseDelay }) => {
    window.__trackingMessages = [];
    window.__trackingAttempts = {};
    const runtime = {
      lastError: null,
      sendMessage(message, callback) {
        window.__trackingMessages.push(message);
        const digit = Number(message.txHash?.slice(-1));
        window.__trackingAttempts[digit] = (window.__trackingAttempts[digit] || 0) + 1;
        if (failFirst && digit === 1 && window.__trackingAttempts[digit] === 1) {
          setTimeout(() => callback({ ok: true, action: null, confidence: "rpc-unavailable", retry: true }), 5);
          return;
        }
        const action = actions[digit - 1] || null;
        setTimeout(() => callback({ ok: true, action, confidence: "test" }), responseDelay || 5);
      }
    };
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: runtime
    });
  }, {
    actions: TRACKING_ACTIONS,
    failFirst: options.failFirst === true,
    responseDelay: Number(options.responseDelay) || 0
  });
  await page.route("https://gmgn.ai/**", (request) => request.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: trackingHtml()
  }));
  await page.goto(`https://gmgn.ai${route}`);
  await page.evaluate(() => {
    window.__trackingAmountBaseline = Array.from(document.querySelectorAll(".amount-line")).map((element) => {
      const rect = element.getBoundingClientRect();
      return { text: element.textContent, top: rect.top, left: rect.left, width: rect.width, height: rect.height };
    });
  });
  if (profile.zoom && profile.zoom !== 1) {
    await page.evaluate((zoom) => {
      document.documentElement.style.zoom = String(zoom);
    }, profile.zoom);
  }
  await page.addStyleTag({ path: TRACKING_ACTION_STYLE });
  await page.addScriptTag({ path: TRACKING_ACTION_SCRIPT });
  return page;
}

async function testTrackingActions(browser) {
  for (const profile of [DESKTOP_PROFILES[0], DESKTOP_PROFILES[4], DESKTOP_PROFILES[7]]) {
    const page = await newTrackingPage(browser, profile);
    await page.waitForFunction(() => (
      document.querySelectorAll("[data-gmgn-tracking-action]").length === 7
    ));

    for (const action of TRACKING_ACTIONS) {
      const row = page.locator(`#tracking-${action}`);
      assert.equal(await row.getAttribute("data-gmgn-tracking-action"), action);
      const heights = await row.evaluate((element) => ({
        row: element.getBoundingClientRect().height,
        parent: element.parentElement.getBoundingClientRect().height
      }));
      assert.equal(heights.row, heights.parent, `${action} 着色不能改变虚拟列表行高`);
      const amountCell = row.locator('[data-testid="follow-tracking-row-amount"]');
      assert.equal(
        await amountCell.getAttribute("data-gmgn-action-label"),
        TRACKING_ACTION_LABELS[action],
        `${action} 应在金额单元格显示对应文字`
      );
      assert.equal(
        await amountCell.evaluate((element) => getComputedStyle(element, "::before").content),
        `"${TRACKING_ACTION_LABELS[action]}"`,
        `${action} 文字标签应由金额单元格内部伪元素渲染`
      );
      assert.equal(
        await amountCell.evaluate((element) => getComputedStyle(element, "::before").position),
        "absolute",
        `${action} 文字标签不能参与金额单元格排版`
      );
      assert.equal(
        await amountCell.evaluate((element) => getComputedStyle(element).position),
        "relative",
        `${action} 文字标签必须相对 GMGN 金额单元格定位`
      );
      assert.equal(
        await row.evaluate((element) => element.children.length),
        4,
        `${action} 不能给 GMGN 行新增网格列`
      );
    }

    const colors = await page.locator("[data-gmgn-tracking-action]").evaluateAll((rows) => (
      rows.map((row) => getComputedStyle(row).backgroundColor)
    ));
    assert.deepEqual(
      await page.evaluate(() => Array.from(document.querySelectorAll(".amount-line")).map((element) => {
        const rect = element.getBoundingClientRect();
        return { text: element.textContent, top: rect.top, left: rect.left, width: rect.width, height: rect.height };
      })),
      await page.evaluate(() => window.__trackingAmountBaseline),
      `${profile.name} 下文字标签不能挤动多行金额`
    );
    assert.equal(new Set(colors).size, 7, `${profile.name} 下七类背景色必须互不相同`);
    assert.equal((await page.evaluate(() => window.__trackingMessages)).length, 7);
    await page.close();
  }

  const virtualPage = await newTrackingPage(browser, DESKTOP_PROFILES[1]);
  await virtualPage.locator("#tracking-build").waitFor({ state: "visible" });
  await virtualPage.waitForFunction(() => (
    document.querySelector("#tracking-build")?.dataset.gmgnTrackingAction === "build"
  ));
  await virtualPage.locator("#tracking-build .tx-link").evaluate((link) => {
    link.href = `https://bscscan.com/tx/0x${"7".repeat(64)}`;
  });
  await virtualPage.waitForFunction(() => (
    document.querySelector("#tracking-build")?.dataset.gmgnTrackingAction === "burn"
  ));
  assert.equal(
    await virtualPage.locator("#tracking-build").getAttribute("data-gmgn-tracking-action"),
    "burn",
    "虚拟列表复用同一行时必须清掉旧操作并重新识别"
  );
  assert.equal(
    await virtualPage.locator('#tracking-build [data-testid="follow-tracking-row-amount"]')
      .getAttribute("data-gmgn-action-label"),
    "销毁",
    "虚拟列表复用后文字标签必须同步更新"
  );
  await virtualPage.close();

  const retryPage = await newTrackingPage(
    browser,
    DESKTOP_PROFILES[0],
    "/follow?chain=bsc",
    { failFirst: true }
  );
  await retryPage.waitForFunction(() => (
    document.querySelector("#tracking-build")?.dataset.gmgnTrackingAction === "build"
  ), null, { timeout: 3000 });
  assert.equal(
    await retryPage.evaluate(() => window.__trackingAttempts[1]),
    2,
    "RPC 临时失败后必须自动重试，不能让记录永久缺少标签"
  );

  const messagesBeforeHintChange = await retryPage.evaluate(() => window.__trackingMessages.length);
  await retryPage.locator("#tracking-build").evaluate((row) => {
    row.setAttribute("data-action", "buy");
  });
  await retryPage.waitForTimeout(100);
  assert.equal(
    await retryPage.evaluate(() => window.__trackingMessages.length),
    messagesBeforeHintChange,
    "同一交易的提示字段变化时应复用稳定缓存，不能重复请求 RPC"
  );
  assert.equal(
    await retryPage.locator("#tracking-build").getAttribute("data-gmgn-tracking-action"),
    "build"
  );
  await retryPage.close();

  const colorFallbackPage = await newTrackingPage(
    browser,
    DESKTOP_PROFILES[0],
    "/follow?chain=bsc",
    { responseDelay: 2000 }
  );
  await colorFallbackPage.waitForFunction(() => (
    document.querySelector("#tracking-build")?.dataset.gmgnTrackingAction === "trade-buy" &&
    document.querySelector("#tracking-reduce")?.dataset.gmgnTrackingAction === "trade-sell" &&
    document.querySelector("#tracking-burn")?.dataset.gmgnTrackingAction === "trade"
  ));
  assert.equal(
    await colorFallbackPage.locator('#tracking-build [data-testid="follow-tracking-row-amount"]')
      .getAttribute("data-gmgn-action-label"),
    "买入",
    "接口提示尚未桥接时，应按 GMGN 金额列颜色立即显示买入"
  );
  assert.equal(
    await colorFallbackPage.locator('#tracking-reduce [data-testid="follow-tracking-row-amount"]')
      .getAttribute("data-gmgn-action-label"),
    "卖出",
    "接口提示尚未桥接时，应按 GMGN 金额列颜色立即显示卖出"
  );
  assert.equal(
    await colorFallbackPage.locator('#tracking-burn [data-testid="follow-tracking-row-amount"]')
      .getAttribute("data-gmgn-action-label"),
    "交易",
    "方向暂不明确时不能留空，应先显示交易等待 RPC 细分"
  );
  await colorFallbackPage.waitForFunction(() => (
    document.querySelector("#tracking-build")?.dataset.gmgnTrackingAction === "build" &&
    document.querySelector("#tracking-reduce")?.dataset.gmgnTrackingAction === "reduce" &&
    document.querySelector("#tracking-burn")?.dataset.gmgnTrackingAction === "burn"
  ), null, { timeout: 5500 });
  await colorFallbackPage.close();

  const nonFollowPage = await newTrackingPage(
    browser,
    DESKTOP_PROFILES[2],
    "/bsc/token/0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  );
  await nonFollowPage.waitForTimeout(250);
  assert.equal(await nonFollowPage.locator("[data-gmgn-tracking-action]").count(), 0);
  assert.equal((await nonFollowPage.evaluate(() => window.__trackingMessages)).length, 0);
  await nonFollowPage.close();
}

async function testTrackingInstantData(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    const runtime = {
      lastError: null,
      sendMessage(message, callback) {
        const result = message.hint === "trade-sell"
          ? { action: "clear", confidence: "verified-chain" }
          : message.hint === "trade-buy"
            ? { action: "build", confidence: "verified-chain" }
            : message.hint === "transfer-out"
              ? { action: "transfer-out", confidence: "verified-chain" }
              : { action: null, confidence: "slow-chain" };
        // 模拟 RPC 很慢：GMGN 接口类型必须先显示，不能等待链上校验。
        setTimeout(() => callback({ ok: true, ...result }), 450);
      }
    };
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: runtime
    });
  });
  await page.route("https://gmgn.ai/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/follow/feed") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            list: [
              { transaction_hash: `0x${"1".repeat(64)}`, action_type: "open_position" },
              { tx: { txn_hash: `0x${"2".repeat(64)}` }, event: { operation_type: "increase_position" } },
              {
                transaction: { txHash: `0x${"3".repeat(64)}` },
                action_type: "transfer_out",
                trade: { type: "sell" }
              },
              {
                transaction_hash: `0x${"4".repeat(64)}`,
                trade_type: "buy",
                activity_type: "transfer",
                direction: "out"
              },
              { transaction_hash: `0x${"5".repeat(64)}`, action_type: "transfer_out" }
            ]
          }
        })
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: trackingHtml()
    });
  });
  await page.goto("https://gmgn.ai/follow?chain=bsc");
  await page.addScriptTag({ path: WALLET_SOURCE_BRIDGE_SCRIPT });

  // 模拟 GMGN 接口比 React 虚拟列表更早返回；隔离世界脚本通过握手读取已缓存类型。
  await page.evaluate(() => fetch("/api/v1/follow/feed").then((response) => response.json()));
  await page.addStyleTag({ path: TRACKING_ACTION_STYLE });
  const startedAt = Date.now();
  await page.addScriptTag({ path: TRACKING_ACTION_SCRIPT });
  await page.waitForFunction(() => (
    document.querySelector("#tracking-build")?.dataset.gmgnTrackingAction === "build" &&
    document.querySelector("#tracking-add")?.dataset.gmgnTrackingAction === "add" &&
    document.querySelector("#tracking-reduce")?.dataset.gmgnTrackingAction === "trade-sell" &&
    document.querySelector("#tracking-clear")?.dataset.gmgnTrackingAction === "trade-buy" &&
    document.querySelector("#tracking-transfer-in")?.dataset.gmgnTrackingAction === "transfer-out"
  ));
  const provisionalElapsed = Date.now() - startedAt;
  assert.ok(
    provisionalElapsed < 300,
    `GMGN 接口类型应在 300ms 内覆盖首屏，不能等待 RPC，实际 ${provisionalElapsed}ms`
  );
  assert.equal(
    await page.locator('#tracking-reduce [data-testid="follow-tracking-row-amount"]')
      .getAttribute("data-gmgn-action-label"),
    "卖出"
  );
  assert.equal(
    await page.locator('#tracking-clear [data-testid="follow-tracking-row-amount"]')
      .getAttribute("data-gmgn-action-label"),
    "买入"
  );

  await page.waitForFunction(() => (
    document.querySelector("#tracking-build")?.dataset.gmgnTrackingActionSource === "gmgn-data" &&
    document.querySelector("#tracking-add")?.dataset.gmgnTrackingActionSource === "gmgn-data" &&
    document.querySelector("#tracking-reduce")?.dataset.gmgnTrackingActionSource === "verified-chain" &&
    document.querySelector("#tracking-clear")?.dataset.gmgnTrackingActionSource === "verified-chain" &&
    document.querySelector("#tracking-transfer-in")?.dataset.gmgnTrackingActionSource === "verified-chain"
  ));
  assert.equal(await page.locator("#tracking-build").getAttribute("data-gmgn-tracking-action"), "build");
  assert.equal(await page.locator("#tracking-add").getAttribute("data-gmgn-tracking-action"), "add");
  assert.equal(
    await page.locator("#tracking-reduce").getAttribute("data-gmgn-tracking-action"),
    "clear",
    "接口里的 transfer_out 必须经过链上复核，卖光后应识别为清仓"
  );
  assert.equal(
    await page.locator("#tracking-clear").getAttribute("data-gmgn-tracking-action"),
    "build",
    "买入记录里的 transfer + direction=out 是支付资产流出，复核后应识别为建仓"
  );
  assert.equal(
    await page.locator("#tracking-transfer-in").getAttribute("data-gmgn-tracking-action"),
    "transfer-out",
    "明确的 transfer_out 应立即显示，并保持链上复核结果"
  );
  await page.close();
}

function xHtml() {
  return `<!doctype html><html><body>
    <article data-testid="tweet">
      <div data-testid="User-Name"><a href="/main">main</a></div>
      <button data-testid="reply" aria-label="183 Replies">183</button>
    </article>
    <article data-testid="tweet">
      <div data-testid="User-Name"><a href="/ca_author">ca author</a></div>
      <p>CA 0x1234567890abcdef1234567890abcdef12345678</p>
    </article>
    <article data-testid="tweet">
      <div data-testid="User-Name"><a href="/plain_author">plain author</a></div>
      <p>No address here</p>
    </article>
  </body></html>`;
}

async function testXInsights(browser) {
  for (const profile of [
    DESKTOP_PROFILES[0],
    DESKTOP_PROFILES[4],
    DESKTOP_PROFILES[7]
  ]) {
    const page = await browser.newPage({
      viewport: profile.viewport,
      deviceScaleFactor: profile.deviceScaleFactor
    });
    await page.route("https://x.com/**", (route) => route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: xHtml()
    }));
    await page.goto("https://x.com/main/status/123456789");
    await page.addScriptTag({ path: X_INSIGHTS_SCRIPT });
    await page.waitForTimeout(350);

    const panel = page.locator("#x-fast-insights-panel");
    assert.equal(await panel.count(), 1);
    assert.equal(await panel.locator("[data-x-stat=total]").textContent(), "183");
    assert.equal(await panel.locator("[data-x-stat=loaded]").textContent(), "2");
    assert.equal(await panel.locator("[data-x-stat=ca-replies]").textContent(), "1");
    assert.equal(await panel.locator("[data-x-stat=ca-authors]").textContent(), "1");

    await panel.click();
    assert.equal(await page.locator("article.x-fast-ca-current").count(), 1);

    await page.locator("article[data-testid=tweet]").evaluateAll((tweets) => {
      for (const tweet of tweets) tweet.remove();
    });
    await page.waitForTimeout(450);
    assert.equal(await panel.count(), 0, "推文重载为空时应清除旧统计");
    await page.close();
  }
}

function linkHtml() {
  return `<!doctype html><html><body>
    <article id="tweet-card">
      <span class="tweet-body">Tweet body</span>
      <a id="x-tweet" href="https://twitter.com/author/status/123" target="_blank"
         onclick="window.__gmgnOrdinaryOpen(this.href)"><span class="tweet-entry">Original post</span></a>
    </article>
    <a id="x-wrapped-tweet" href="https://x.com/quote/status/555" target="_blank"
       onclick="window.__gmgnOrdinaryOpen(this.href)"><span class="tweet-search-body">Searchable quoted text</span></a>
    <a id="x-user" href="https://x.com/author" target="_blank"
       onclick="window.__gmgnOrdinaryOpen(this.href)">@author</a>
    <a id="x-icon" aria-label="twitter" href="https://x.com/author/status/789" target="_blank"
       onclick="window.__gmgnOrdinaryOpen(this.href)"><svg><path></path></svg></a>
    <a id="x-modifier" href="https://x.com/author/status/456"
       onclick="window.__modifierClicked = event.metaKey || event.ctrlKey; event.preventDefault()">X modifier</a>
    <a id="normal-link" href="https://example.test/next"
       onclick="window.__normalClicked = true; event.preventDefault()">Normal link</a>
  </body></html>`;
}

async function newLinkPage(browser, responseMode, gmgnPage = true) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await page.addInitScript(({ mode, gmgnPage }) => {
    window.__xFastMessages = [];
    window.__gmgnOrdinaryOpenCount = 0;
    window.__windowOpenCount = 0;
    window.__tweetSearchCount = 0;
    if (gmgnPage) {
      window.addEventListener("click", (event) => {
        if (!event.target?.closest?.(".tweet-search-body")) return;
        window.__tweetSearchCount += 1;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }, true);
    }
    window.open = () => {
      window.__windowOpenCount += 1;
      return null;
    };
    window.__gmgnOrdinaryOpen = (url) => {
      window.__gmgnOrdinaryOpenCount += 1;
      window.open(url, "_blank");
      window.location.assign(url);
    };
    const runtime = {
      lastError: null,
      sendMessage(message, callback) {
        window.__xFastMessages.push(message);
        if (mode === "success") {
          setTimeout(() => callback({ ok: true, tabId: 99 }), 10);
        } else if (mode === "failure") {
          setTimeout(() => callback({ ok: false }), 10);
        } else if (mode === "delayed-success") {
          setTimeout(() => callback({ ok: true, tabId: 99 }), 2200);
        }
      }
    };
    Object.defineProperty(window.chrome, "runtime", {
      configurable: true,
      value: runtime
    });
  }, { mode: responseMode, gmgnPage });
  await page.route("**/*", (route) => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: linkHtml()
  }));
  await page.goto(gmgnPage ? "https://gmgn.ai/source" : "https://example.test/source");
  if (gmgnPage) await page.addScriptTag({ path: TWITTER_LINK_MAIN_SCRIPT });
  await page.addScriptTag({ path: TWITTER_LINK_SCRIPT });
  return page;
}

async function testTwitterLinks(browser) {
  const successPage = await newLinkPage(browser, "success");
  await successPage.locator("#x-tweet .tweet-entry").click();
  await successPage.waitForTimeout(80);
  assert.equal(successPage.url(), "https://gmgn.ai/source");
  assert.deepEqual(
    await successPage.evaluate(() => window.__xFastMessages),
    [{ type: "OPEN_X_FAST", url: "https://x.com/author/status/123" }]
  );
  assert.equal(await successPage.evaluate(() => window.__gmgnOrdinaryOpenCount), 0);
  assert.equal(await successPage.evaluate(() => window.__windowOpenCount), 0);
  assert.equal(await successPage.locator("#x-fast-opening-toast").count(), 0);

  await successPage.locator("#x-user").click();
  await successPage.locator("#x-icon svg").click();
  await successPage.waitForTimeout(80);
  assert.deepEqual(
    await successPage.evaluate(() => window.__xFastMessages),
    [
      { type: "OPEN_X_FAST", url: "https://x.com/author/status/123" },
      { type: "OPEN_X_FAST", url: "https://x.com/author" },
      { type: "OPEN_X_FAST", url: "https://x.com/author/status/789" }
    ],
    "GMGN 内推文入口、用户名和仅图标入口都必须各发送一次后台打开消息"
  );
  assert.equal(successPage.url(), "https://gmgn.ai/source");
  assert.equal(await successPage.evaluate(() => window.__gmgnOrdinaryOpenCount), 0);
  assert.equal(await successPage.evaluate(() => window.__windowOpenCount), 0);

  await successPage.locator("#x-wrapped-tweet .tweet-search-body").click();
  assert.equal(await successPage.evaluate(() => window.__tweetSearchCount), 1);
  assert.equal((await successPage.evaluate(() => window.__xFastMessages)).length, 3);
  assert.equal(await successPage.evaluate(() => window.__gmgnOrdinaryOpenCount), 0);

  await successPage.locator("#normal-link").click();
  assert.equal(await successPage.evaluate(() => window.__normalClicked), true);
  assert.equal((await successPage.evaluate(() => window.__xFastMessages)).length, 3);

  await successPage.locator("#x-modifier").click({ modifiers: ["Meta"] });
  assert.equal(await successPage.evaluate(() => window.__modifierClicked), true);
  assert.equal((await successPage.evaluate(() => window.__xFastMessages)).length, 3);
  await successPage.close();

  const failurePage = await newLinkPage(browser, "timeout");
  await failurePage.locator("#x-icon svg").click();
  await failurePage.waitForTimeout(1800);
  assert.equal(failurePage.url(), "https://gmgn.ai/source");
  assert.deepEqual(
    await failurePage.evaluate(() => window.__xFastMessages),
    [{ type: "OPEN_X_FAST", url: "https://x.com/author/status/789" }]
  );
  assert.equal(await failurePage.evaluate(() => window.__gmgnOrdinaryOpenCount), 0);
  assert.equal(await failurePage.evaluate(() => window.__windowOpenCount), 0);
  assert.equal(await failurePage.locator("#x-fast-opening-toast").count(), 0);
  await failurePage.close();

  const genericPage = await newLinkPage(browser, "success", false);
  await genericPage.locator("#x-tweet .tweet-entry").click();
  await genericPage.waitForTimeout(80);
  assert.equal(genericPage.url(), "https://example.test/source");
  assert.deepEqual(
    await genericPage.evaluate(() => window.__xFastMessages),
    [{ type: "OPEN_X_FAST", url: "https://x.com/author/status/123" }]
  );
  assert.equal(await genericPage.evaluate(() => window.__gmgnOrdinaryOpenCount), 0);
  assert.equal(await genericPage.evaluate(() => window.__windowOpenCount), 0);
  await genericPage.close();
}

async function testBackground() {
  const source = fs.readFileSync(path.join(ROOT, "background.js"), "utf8");
  const tabs = new Map([
    [77, { id: 77, windowId: 1, incognito: false, url: "https://x.com/user/status/777", active: true }]
  ]);
  const storage = {};
  const windowModes = new Map([[1, false], [9, true]]);
  let nextTabId = 100;
  let createCount = 0;
  const tabUpdateCalls = [];
  const notificationCreates = [];
  let focusedWindowId = null;
  const listeners = {};

  const chrome = {
    runtime: {
      getURL: (value) => `chrome-extension://test/${String(value || "")}`,
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
      onMessage: { addListener: (fn) => { listeners.message = fn; } }
    },
    alarms: {
      create: async () => {},
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } }
    },
    notifications: {
      onClicked: { addListener: (fn) => { listeners.notification = fn; } },
      create: async (id, options) => { notificationCreates.push({ id, options }); },
      clear: async () => true
    },
    storage: {
      session: {
        get: async (key) => ({ [key]: storage[key] }),
        set: async (values) => Object.assign(storage, values),
        remove: async (key) => { delete storage[key]; }
      },
      local: {
        get: async (key) => ({ [key]: storage[key] }),
        set: async (values) => Object.assign(storage, values),
        remove: async (key) => { delete storage[key]; }
      }
    },
    tabs: {
      get: async (id) => {
        if (!tabs.has(id)) throw new Error("No tab");
        return { ...tabs.get(id) };
      },
      create: async ({ windowId, url, active }) => {
        createCount += 1;
        const tab = {
          id: nextTabId++, windowId, url, active,
          incognito: windowModes.get(windowId) === true
        };
        tabs.set(tab.id, tab);
        return { ...tab };
      },
      update: async (id, changes) => {
        tabUpdateCalls.push({ id, changes: { ...changes } });
        const tab = { ...tabs.get(id), ...changes };
        tabs.set(id, tab);
        return { ...tab };
      }
    },
    windows: {
      getLastFocused: async () => ({ id: 9, incognito: true }),
      update: async (windowId) => {
        focusedWindowId = windowId;
        return {};
      }
    }
  };

  const eventWarnings = [];
  const testConsole = {
    log: (...args) => console.log(...args),
    error: (...args) => console.error(...args),
    warn: (...args) => eventWarnings.push(args)
  };
  const context = vm.createContext({ chrome, URL, console: testConsole, Map });
  vm.runInContext(source, context, { filename: "background.js" });

  assert.match(source, /chrome\.runtime\.onMessage\.addListener\(safeChromeEventHandler\("runtime\.onMessage"/, "后台消息事件必须有统一异常边界");
  assert.match(source, /function safeSendResponse\(sendResponse, payload\)/, "异步消息响应必须通过安全发送封装");
  context.GmgnFomoMonitor = {
    start() {
      throw new Error("simulated monitor start failure");
    },
    updateTokenMetadata() {
      return true;
    }
  };
  assert.doesNotThrow(() => listeners.installed(), "监控启动异常不能逃逸到 Chrome 事件处理器");
  assert.doesNotThrow(() => listeners.message(
    { type: "UPDATE_GMGN_FOMO_TOKEN_METADATA" },
    {},
    () => { throw new Error("The message port closed before a response was received."); }
  ), "消息端口关闭不能逃逸到 Chrome 事件处理器");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    eventWarnings.filter((args) => String(args[0] || "").includes("fomo.start")).length,
    1,
    "非良性后台异常必须保留可定位的事件名称"
  );
  assert.equal(
    eventWarnings.some((args) => args.some((value) => /message port closed/i.test(String(value || "")))),
    false,
    "消息端口关闭属于扩展重载时的良性错误，不能污染扩展错误页"
  );
  context.GmgnFomoMonitor = undefined;

  context.gmgnPlatformTitle = "The Fastest Multi-Chain Meme Trading Terminal";
  assert.equal(
    vm.runInContext("safeFomoTokenSymbol(gmgnPlatformTitle)", context),
    "",
    "后台不能把 GMGN 网页标题保存为代币 symbol"
  );
  assert.equal(
    vm.runInContext("safeFomoTokenLabel(gmgnPlatformTitle, 80)", context),
    "",
    "后台不能把 GMGN 网页标题保存为代币 name"
  );

  const first = await vm.runInContext(
    "openXFast('https://x.com/first/status/100', { windowId: 1, incognito: false })",
    context
  );
  assert.notEqual(first.id, 77, "不能占用用户已有的任意 X 标签页");
  assert.equal(first.url, "https://x.com/first/status/100", "专用标签不存在时必须直接创建目标地址");
  assert.equal(first.active, true);
  assert.equal(createCount, 1);
  assert.equal(tabUpdateCalls.length, 0, "首次创建目标标签后不能再重复更新同一 URL");
  assert.equal(focusedWindowId, 1);

  tabs.set(first.id, { ...tabs.get(first.id), active: false });

  const opened = await vm.runInContext(
    "openXFast('https://x.com/target/status/999', { windowId: 1, incognito: false })",
    context
  );
  assert.equal(opened.id, first.id);
  assert.equal(opened.url, "https://x.com/target/status/999");
  assert.equal(opened.active, true);
  assert.deepEqual(
    tabUpdateCalls.slice(-2),
    [
      { id: first.id, changes: { active: true } },
      { id: first.id, changes: { url: "https://x.com/target/status/999" } }
    ],
    "已有专用标签必须先立即激活，再加载新的 X 地址"
  );
  assert.equal(createCount, 1, "同一窗口必须复用仍存在的专用 X 标签页");
  assert.equal(focusedWindowId, 1);
  assert.equal(tabs.get(77).url, "https://x.com/user/status/777", "用户自己的 X 页面不能被改写");

  const createCountBeforeFailure = createCount;
  const originalTabsUpdate = chrome.tabs.update;
  chrome.tabs.update = async () => { throw new Error("simulated dedicated tab update failure"); };
  let failedOpenResponse = null;
  assert.equal(listeners.message(
    { type: "OPEN_X_FAST", url: "https://x.com/failure/status/1" },
    { tab: { windowId: 1, incognito: false } },
    (response) => { failedOpenResponse = response; }
  ), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(failedOpenResponse?.ok, false);
  assert.equal(createCount, createCountBeforeFailure, "专用标签更新失败时不能再创建普通 X 回退标签");
  chrome.tabs.update = originalTabsUpdate;
  assert.doesNotMatch(source, /openXFallbackTab|fallback:\s*true/, "后台只能保留一条 X 标签打开路径");
  assert.doesNotMatch(source, /X_HOME_URL|warmLastFocusedWindow/, "后台不能预建或中转 x.com 首页标签");

  await vm.runInContext(`Promise.all([
    openXFast('https://x.com/incognito/status/1', { windowId: 9, incognito: true }),
    openXFast('https://x.com/incognito/status/1', { windowId: 9, incognito: true })
  ])`, context);
  assert.equal(createCount, 2, "隐身窗口并发首次点击只能创建一个目标标签页");
  const incognitoTab = Array.from(tabs.values()).find((tab) => tab.windowId === 9);
  assert.equal(incognitoTab?.incognito, true);
  assert.equal(incognitoTab?.url, "https://x.com/incognito/status/1");

  const wallet = "0x1111111111111111111111111111111111111111";
  const other = "0x2222222222222222222222222222222222222222";
  const pair = "0x3333333333333333333333333333333333333333";
  const token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const cachedTxHash = `0x${"f".repeat(64)}`;
  const cachedStableKey = `bsc:${cachedTxHash}:${wallet}:${token}`;
  storage.gmgnTrackingActionResultsV2 = {
    [cachedStableKey]: {
      action: "reduce",
      confidence: "chain",
      updatedAt: Date.now()
    }
  };
  context.cachedTrackingMessage = {
    chain: "bsc",
    txHash: cachedTxHash,
    wallet,
    token,
    hint: "trade-sell"
  };
  const cachedTrackingResult = await vm.runInContext(
    "classifyTrackingAction(cachedTrackingMessage)",
    context
  );
  assert.equal(
    cachedTrackingResult.action,
    "reduce",
    "页面刷新或 Service Worker 重启后必须从 session 缓存恢复已确认标签"
  );
  const topic = (address) => `0x${"0".repeat(24)}${address.slice(2)}`;
  const transfer = (from, to, value = "1") => ({
    address: token,
    topics: [
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      topic(from),
      topic(to)
    ],
    data: `0x${BigInt(value).toString(16)}`
  });
  context.fomoReceiptCase = {
    receipt: { logs: [transfer(FOMO_OFFICIAL_SOURCE, wallet, "99")] },
    token,
    holder: wallet
  };
  assert.equal(
    vm.runInContext(
      "receiptHasOfficialFomoTransfer(fomoReceiptCase.receipt, fomoReceiptCase.token, fomoReceiptCase.holder)",
      context
    ),
    true,
    "官方 FOMO 合约转入当前持有人必须由交易回执识别"
  );
  context.fomoReceiptCase.receipt = { logs: [transfer(other, wallet, "99")] };
  assert.equal(
    vm.runInContext(
      "receiptHasOfficialFomoTransfer(fomoReceiptCase.receipt, fomoReceiptCase.token, fomoReceiptCase.holder)",
      context
    ),
    false,
    "普通地址转入不能误算为 FOMO 官方来源"
  );
  context.fomoLogCase = {
    token,
    logs: [
      transfer(FOMO_OFFICIAL_SOURCE, token, "1"),
      transfer(FOMO_OFFICIAL_SOURCE, wallet, "99"),
      transfer(other, pair, "7")
    ]
  };
  const fomoLogSummary = vm.runInContext(
    "summarizeOfficialFomoLogs(fomoLogCase.logs, fomoLogCase.token)",
    context
  );
  assert.equal(
    fomoLogSummary.historyStartFound,
    true,
    "官方地址转入代币合约自身应标记已经覆盖 FOMO 发射起点"
  );
  assert.equal(
    fomoLogSummary.recipients.has(wallet),
    true,
    "即使 GMGN 不返回来源字段或交易哈希，也必须从链上日志识别官方地址转入的钱包"
  );
  assert.equal(
    fomoLogSummary.recipients.has(token),
    false,
    "代币合约自身不能计入 FOMO 钱包数量"
  );
  const abiAddress = (address) => `0x${address.slice(2).padStart(64, "0")}`;
  context.fomoPoolCase = {
    token,
    other,
    token0: abiAddress(token),
    token1: abiAddress(other)
  };
  assert.equal(
    vm.runInContext(
      "isAmmLiquidityPoolResponse(fomoPoolCase.token0, fomoPoolCase.token1, fomoPoolCase.token)",
      context
    ),
    true,
    "实现 token0/token1 且包含当前代币的 AMM Pair/Pool 必须排除"
  );
  assert.equal(
    vm.runInContext(
      "isAmmLiquidityPoolResponse('0x', '0x', fomoPoolCase.token)",
      context
    ),
    false,
    "普通钱包的空 eth_call 结果不能误判成 AMM 池"
  );
  context.firstFomoAppearance = {
    chain: "bsc",
    token,
    tokenSymbol: "FIRST",
    tokenName: "First Token",
    observedAt: Date.now() - 1000,
    strictComplete: true,
    tokenMarketCapUsd: 10000,
    tokenPriceUsd: 0.00001,
    appearances: [{
      address: wallet,
      percentage: 0.0123,
      sourceAddress: FOMO_OFFICIAL_SOURCE,
      verificationSource: "gmgn-wallet-activity",
      entryAt: Date.now() - 60000,
      entryPriceUsd: 0.00001,
      entryMarketCapUsd: 10000,
      totalSupply: 1000000000,
      tokenAmount: 12300000,
      txHash: `0x${"a".repeat(64)}`,
      officialTransferCount: 1,
      historyComplete: true,
      entryComplete: true
    }]
  };
  await vm.runInContext("recordFomoAppearances(firstFomoAppearance)", context);
  context.latestFomoSnapshot = {
    chain: "bsc",
    token,
    observedAt: Date.now(),
    tokenMarketCapUsd: 12000,
    tokenPriceUsd: 0.000012,
    appearances: []
  };
  await vm.runInContext("recordFomoAppearances(latestFomoSnapshot)", context);
  const history = await vm.runInContext("getFomoAppearanceHistory()", context);
  assert.equal(history.length, 1, "相同代币和钱包只能保存一条首次出现记录");
  assert.equal(history[0].entryMarketCapUsd, 10000, "后续刷新不能覆盖官方首次转入市值");
  assert.equal(history[0].latestMarketCapUsd, 12000, "钱包离开 Top100 后仍应更新该代币最新市值");
  assert.equal(history[0].peakMarketCapUsd, 12000, "历史质量必须保存本机实际观察到的最高市值");
  assert.equal(history[0].entryPriceUsd, 0.00001);
  assert.equal(history[0].latestPriceUsd, 0.000012);
  assert.equal(history[0].latestHolderPercentage, 0.0123);
  assert.equal(history[0].tokenSymbol, "FIRST");
  assert.equal(history[0].tokenName, "First Token");
  context.token = token;
  const currentStrictSnapshot = vm.runInContext("currentStrictFomoSnapshot(token)", context);
  assert.equal(currentStrictSnapshot.count, 1, "全局候选面板必须复用当前详情页的严格 Top100 数量");
  assert.equal(currentStrictSnapshot.share, 0.0123, "全局候选面板必须复用当前详情页的严格 Top100 持仓");
  context.invalidFomoAppearance = {
    chain: "bsc",
    token,
    appearances: [{
      address: other,
      percentage: 0.02,
      sourceAddress: other,
      verificationSource: "gmgn-wallet-activity",
      entryAt: Date.now() - 50000,
      entryPriceUsd: 0.00001,
      entryMarketCapUsd: 10000,
      historyComplete: true,
      entryComplete: true
    }]
  };
  await vm.runInContext("recordFomoAppearances(invalidFomoAppearance)", context);
  assert.equal(
    (await vm.runInContext("getFomoAppearanceHistory()", context)).length,
    1,
    "来源不是指定官方地址的记录必须在写入本地历史前再次拒绝"
  );
  context.repeatFomoAppearance = {
    chain: "bsc",
    token: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    tokenMarketCapUsd: 20000,
    tokenPriceUsd: 0.00002,
    appearances: [{
      address: wallet,
      percentage: 0.01,
      sourceAddress: FOMO_OFFICIAL_SOURCE,
      verificationSource: "gmgn-wallet-activity",
      entryAt: Date.now() - 40000,
      entryPriceUsd: 0.00001,
      entryMarketCapUsd: 10000,
      totalSupply: 1000000000,
      historyComplete: true,
      entryComplete: true
    }]
  };
  await vm.runInContext("recordFomoAppearances(repeatFomoAppearance)", context);
  context.currentInsightToken = token;
  const historyInsights = vm.runInContext(
    "buildFomoHistoryInsights([...fomoHistoryRecords.values()], currentInsightToken)",
    context
  );
  assert.equal(historyInsights.repeatedWalletCount, 1, "同一已确认钱包跨两个代币出现时必须计入重复钱包");
  assert.equal(historyInsights.currentRepeatWalletCount, 1, "当前代币应显示其中的跨币重复钱包数量");
  context.qualityHistoryRecords = [{
    token: "0x1000000000000000000000000000000000000001",
    wallet,
    sourceAddress: FOMO_OFFICIAL_SOURCE,
    verificationSource: "gmgn-wallet-activity",
    peakMarketCapUsd: 600000
  }, {
    token: "0x1000000000000000000000000000000000000002",
    wallet: other,
    sourceAddress: FOMO_OFFICIAL_SOURCE,
    verificationSource: "gmgn-wallet-activity",
    entryMarketCapUsd: 700000,
    latestMarketCapUsd: 1200000
  }, {
    token,
    wallet: "0x4444444444444444444444444444444444444444",
    sourceAddress: FOMO_OFFICIAL_SOURCE,
    verificationSource: "gmgn-wallet-activity",
    peakMarketCapUsd: 2000000
  }, {
    token: "0x1000000000000000000000000000000000000003",
    wallet: "0x5555555555555555555555555555555555555555",
    sourceAddress: FOMO_OFFICIAL_SOURCE,
    verificationSource: "gmgn-wallet-activity",
    peakMarketCapUsd: 3000000
  }, {
    token: "0x1000000000000000000000000000000000000004",
    wallet: "0x6666666666666666666666666666666666666666",
    sourceAddress: "0x7777777777777777777777777777777777777777",
    verificationSource: "gmgn-wallet-activity",
    peakMarketCapUsd: 5000000
  }];
  context.qualityMonitorItem = {
    token,
    wallets: [
      { address: wallet, percentage: 0.001 },
      { address: other, percentage: 0.002 },
      { address: "0x4444444444444444444444444444444444444444", percentage: 0.004 }
    ]
  };
  const quality = vm.runInContext(
    "buildOfficialMonitorHistoryQuality(qualityHistoryRecords, qualityMonitorItem)",
    context
  );
  assert.equal(quality.sampleRecordCount, 4, "历史质量样本必须再次排除非官方来源记录");
  assert.equal(quality.repeatedWalletCount, 2, "只统计在其他代币中已有严格历史的当前钱包");
  assert.equal(quality.high500kWalletCount, 2, "$500K 档必须按不同当前钱包去重");
  assert.equal(quality.high500kTokenCount, 2, "$500K 档必须按历史代币去重");
  assert.equal(quality.high500kCurrentShare, 0.003, "$500K 历史钱包应汇总其当前持仓占比");
  assert.equal(quality.high1mWalletCount, 1, "$1M 档只统计历史最高市值达到阈值的钱包");
  assert.equal(quality.high1mCurrentShare, 0.002);
  context.qualityMonitorItem.wallets[1].percentage = null;
  assert.equal(
    vm.runInContext(
      "buildOfficialMonitorHistoryQuality(qualityHistoryRecords, qualityMonitorItem).high1mCurrentShare",
      context
    ),
    null,
    "高质量钱包存在未知当前占比时不能拿部分持仓冒充完整合计"
  );
  const radarToken = "0xcccccccccccccccccccccccccccccccccccccccc";
  const radarWallets = [wallet, other, "0x4444444444444444444444444444444444444444"];
  const radarAppearance = (address, percentage = 0.005) => ({
    address,
    percentage,
    status: true,
    noBuy: true,
    excludedLiquidityPool: false,
    sourceAddress: FOMO_OFFICIAL_SOURCE,
    verificationSource: "chain-official-transfer+gmgn-top100",
    entryAt: Date.now() - 60000,
    entryPriceUsd: 0.00001,
    entryMarketCapUsd: 10000,
    totalSupply: 1000000000,
    tokenAmount: 1000000,
    txHash: `0x${address.slice(2).padStart(64, "0")}`,
    officialTransferCount: 1,
    historyComplete: true,
    entryComplete: true
  });
  context.radarCase = {
    chain: "bsc",
    token: radarToken,
    officialSourceAddress: FOMO_OFFICIAL_SOURCE,
    complete: true,
    dataComplete: true,
    unresolved: 0,
    observedAt: Date.now(),
    tokenMarketCapUsd: 12000,
    tokenPriceUsd: 0.000012,
    holders: radarWallets.map((address) => radarAppearance(address))
  };
  const radarStrong = await vm.runInContext("evaluateFomoRadar(radarCase)", context);
  assert.equal(radarStrong.recentCount, 3, "雷达只统计 10 分钟内精确命中官方来源的直转钱包");
  assert.equal(radarStrong.recentShare, 0.015, "雷达持仓占比必须由已确认钱包逐项相加");
  assert.equal(radarStrong.level, "strong", "存在历史强势重复钱包时应提升为强预警");
  assert.equal(radarStrong.shouldAlert, true);
  const radarCooldown = await vm.runInContext("evaluateFomoRadar(radarCase)", context);
  assert.equal(radarCooldown.shouldAlert, false, "同代币同等级十分钟内不能重复弹窗");

  const notificationsBeforeHighMarketCap = notificationCreates.length;
  context.radarHighMarketCapCase = {
    ...context.radarCase,
    token: "0xcacacacacacacacacacacacacacacacacacacaca",
    tokenMarketCapUsd: 5_000_000
  };
  const radarHighMarketCap = await vm.runInContext(
    "evaluateFomoRadar(radarHighMarketCapCase)",
    context
  );
  assert.notEqual(radarHighMarketCap.level, "watch", "$5M 代币仍应完成异动分级和数据记录");
  assert.equal(radarHighMarketCap.shouldAlert, false, "当前市值达到 $5M 后不得触发系统提醒");
  assert.equal(
    notificationCreates.length,
    notificationsBeforeHighMarketCap,
    "$5M 及以上异动不能创建 Chrome 通知"
  );

  context.radarAccumulatingCase = {
    ...context.radarCase,
    token: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    holders: radarWallets.slice(0, 2).map((address) => radarAppearance(address, 0.0025))
  };
  const radarAccumulating = await vm.runInContext("evaluateFomoRadar(radarAccumulatingCase)", context);
  assert.equal(radarAccumulating.recentCount, 2);
  assert.equal(radarAccumulating.recentShare, 0.005);
  assert.equal(radarAccumulating.level, "accumulating", "两个严格确认钱包合计 0.5% 应提前显示吸筹");
  assert.equal(radarAccumulating.shouldAlert, true);

  context.radarSingleWhaleCase = {
    ...context.radarCase,
    token: "0xffffffffffffffffffffffffffffffffffffffff",
    holders: [radarAppearance(radarWallets[0], 0.02)]
  };
  const radarSingleWhale = await vm.runInContext("evaluateFomoRadar(radarSingleWhaleCase)", context);
  assert.equal(radarSingleWhale.level, "watch", "单一大户不能伪装成批量 FOMO 吸筹");
  assert.equal(radarSingleWhale.shouldAlert, false);

  context.radarIncompleteCase = {
    ...context.radarCase,
    token: "0xdddddddddddddddddddddddddddddddddddddddd",
    holders: context.radarCase.holders.map((holder, index) => ({
      ...holder,
      address: `0x${String(index + 80).padStart(40, "0")}`,
      percentage: 0.002,
      historyComplete: index !== 0
    }))
  };
  const radarIncompleteEntry = await vm.runInContext("evaluateFomoRadar(radarIncompleteCase)", context);
  assert.equal(radarIncompleteEntry.recentCount, 3, "精确官方转入一旦命中即可计入分钟窗口，完整历史只影响成绩补全");
  assert.equal(radarIncompleteEntry.level, "accumulating");
  assert.equal(radarIncompleteEntry.shouldAlert, true);

  context.radarUnresolvedCase = { ...context.radarCase, unresolved: 1 };
  const radarUnresolved = await vm.runInContext("evaluateFomoRadar(radarUnresolvedCase)", context);
  assert.equal(radarUnresolved.level, "verifying", "存在未完成候选时必须失败关闭");
  assert.equal(radarUnresolved.shouldAlert, false);
  const swap = {
    address: pair,
    topics: ["0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822"],
    data: "0x"
  };
  const classify = (receipt, transaction, extra = {}) => {
    context.trackingCase = { receipt, transaction, wallet, token, ...extra };
    return vm.runInContext("classifyActionFromChainData(trackingCase)", context);
  };

  assert.equal(
    classify(
      { logs: [transfer(other, wallet)] },
      { from: other, to: token, input: "0xa9059cbb", value: "0x0" }
    ).action,
    "transfer-in"
  );
  assert.equal(
    classify(
      { logs: [transfer(wallet, other)] },
      { from: wallet, to: token, input: "0xa9059cbb", value: "0x0" }
    ).action,
    "transfer-out"
  );
  assert.equal(
    classify(
      { logs: [transfer(wallet, "0x000000000000000000000000000000000000dead")] },
      { from: wallet, to: token, input: "0xa9059cbb", value: "0x0" }
    ).action,
    "burn"
  );

  const buyReceipt = { logs: [swap, transfer(pair, wallet)] };
  const buyTx = { from: wallet, to: pair, input: "0x12345678", value: "0x1" };
  assert.equal(classify(buyReceipt, buyTx).balancePhase, "before");
  assert.equal(classify(buyReceipt, buyTx, { balancePhase: "before", balance: 0n }).action, "build");
  assert.equal(classify(buyReceipt, buyTx, { balancePhase: "before", balance: 5n }).action, "add");

  const sellReceipt = { logs: [transfer(wallet, pair), swap] };
  const sellTx = { from: wallet, to: pair, input: "0x12345678", value: "0x0" };
  assert.equal(classify(sellReceipt, sellTx).balancePhase, "after");
  assert.equal(classify(sellReceipt, sellTx, { balancePhase: "after", balance: 0n }).action, "clear");
  assert.equal(classify(sellReceipt, sellTx, { balancePhase: "after", balance: 5n }).action, "reduce");
  assert.equal(
    classify(sellReceipt, sellTx, { hint: "transfer-out", balancePhase: "after", balance: 0n }).action,
    "clear",
    "接口提示 transfer_out 不能覆盖标准 Swap 卖出后的清仓结论"
  );

  const customLaunchpadBuyReceipt = { logs: [transfer(pair, wallet)] };
  const customLaunchpadBuyTx = { from: wallet, to: pair, input: "0x12345678", value: "0x0" };
  assert.equal(
    classify(customLaunchpadBuyReceipt, customLaunchpadBuyTx, { hint: "trade-buy" }).balancePhase,
    "before",
    "非标准发射台买入可由 GMGN 买入语义提示进入余额复核"
  );
  assert.equal(
    classify(customLaunchpadBuyReceipt, customLaunchpadBuyTx, {
      hint: "trade-buy",
      balancePhase: "before",
      balance: 7n
    }).action,
    "add"
  );

  const customLaunchpadSellReceipt = { logs: [transfer(wallet, pair)] };
  const customLaunchpadSellTx = { from: wallet, to: pair, input: "0x12345678", value: "0x0" };
  assert.equal(
    classify(customLaunchpadSellReceipt, customLaunchpadSellTx, { hint: "transfer-out" }).action,
    null,
    "合约交互中的 transfer_out 提示不能自行证明是纯转出"
  );
  assert.equal(
    classify(customLaunchpadSellReceipt, customLaunchpadSellTx, { hint: "trade-sell" }).balancePhase,
    "after",
    "非标准发射台卖出可由 GMGN 卖出语义提示进入余额复核"
  );
  assert.equal(
    classify(customLaunchpadSellReceipt, customLaunchpadSellTx, {
      hint: "trade-sell",
      balancePhase: "after",
      balance: 0n
    }).action,
    "clear"
  );

  const taxedSellReceipt = {
    logs: [
      transfer(wallet, pair, "90"),
      transfer(wallet, "0x000000000000000000000000000000000000dead", "10"),
      swap
    ]
  };
  assert.equal(
    classify(taxedSellReceipt, sellTx, { balancePhase: "after", balance: 5n }).action,
    "reduce",
    "带销毁税的卖出不能把整笔操作误标成销毁"
  );

  assert.equal(
    classify(
      { logs: [transfer(wallet, other)] },
      { from: wallet, to: pair, input: "0x12345678", value: "0x0" }
    ).action,
    null,
    "无法确认用途的合约交互不能误标成转出"
  );
}

(async () => {
  const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined
  });
  try {
    await testGmgn(browser);
    await testWalletSourceStats(browser);
    await testExtensionContextInvalidation(browser);
    await testFomoRadarDrag(browser);
    await testOfficialFomoMonitor(browser);
    await testTrackingActions(browser);
    await testTrackingInstantData(browser);
    await testXInsights(browser);
    await testTwitterLinks(browser);
    await testBackground();
    console.log(`PASS: ${DESKTOP_PROFILES.length} 组桌面分辨率 / DPR / 页面缩放`);
    console.log("PASS: GMGN 战壕、监控正文、工具栏排除、详情页与慢电脑搜索");
    console.log("PASS: GMGN FOMO 钱包来源识别、Top100 三秒刷新、动态列表与 Tab 隔离");
    console.log("PASS: 扩展更新后旧页面上下文失效静默停机，无未捕获错误");
    console.log("PASS: FOMO 启动器自由拖动、边界约束、单击隔离与刷新位置恢复");
    console.log("PASS: BSC 官方直转链上确认、无 GMGN 二次请求、动态更新与多分辨率面板");
    console.log("PASS: GMGN 追踪十类即时/精确操作、链上方向、动态虚拟行与详情页隔离");
    console.log("PASS: GMGN 追踪接口类型首屏直达，慢 RPC 不阻塞即时标签");
    console.log("PASS: X 推文/用户名/图标单击单消息、来源页不跳转、无延迟与无普通回退");
    console.log("PASS: X 统计清理、CA 跳转、专用标签页与隐身窗口");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
