(() => {
  if (window.__TTCV_LOADED__) return;
  window.__TTCV_LOADED__ = true;

  const STATE = {
    videos: [],
    settings: {
      highlightCards: true,
      showFloatingPanel: true
    },
    scanTimer: 0,
    lastUrl: location.href,
    hydrationSignature: "",
    hydrationItems: new Map(),
    remoteHydrationItems: new Map(),
    mediaUrls: new Set(),
    fetchedPageUrls: new Set(),
    externalSources: new Map(),
    resolvingIds: new Set(),
    panelPosition: null
  };

  const SHOP_PATTERNS = [
    /tiktok\s*shop/i,
    /\bshop\b/i,
    /\bcart\b/i,
    /\bbuy\b/i,
    /\bproduct\b/i,
    /\baffiliate\b/i,
    /gio\s*hang/i,
    /gi\u1ecf\s*h\u00e0ng/i,
    /san\s*pham/i,
    /s\u1ea3n\s*ph\u1ea9m/i,
    /\bmua\b/i
  ];

  const PRODUCT_URL_PATTERNS = [
    /\/shop\b/i,
    /\/product\b/i,
    /\/view\/product\b/i,
    /\/goods\b/i,
    /\/affiliate\b/i,
    /tiktokglobalshop/i,
    /seller-[a-z]+\.tiktok/i
  ];

  const COMMERCE_FIELD_PATTERNS = [
    /anchor_shop/i,
    /tiktok\s*shop/i,
    /isECVideo"?\s*:\s*1/i,
    /"AnchorTypes"\s*:\s*\[\s*"33"/i,
    /product_id/i,
    /seller_id/i,
    /seo_url/i,
    /ecommerce/i
  ];

  function textLooksLikeShop(text) {
    if (!text) return false;
    return SHOP_PATTERNS.some((pattern) => pattern.test(text));
  }

  function sendRuntimeMessage(message) {
    try {
      chrome.runtime.sendMessage(message, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // TikTok can keep old content scripts alive after extension reloads.
    }
  }

  function requestRuntimeMessage(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const error = chrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function urlLooksLikeProduct(url) {
    if (!url) return false;
    return PRODUCT_URL_PATTERNS.some((pattern) => pattern.test(url));
  }

  function isPlayableVideoUrl(url) {
    if (!url || typeof url !== "string") return false;
    if (/^(blob|data):/i.test(url)) return true;
    return /\/video\/tos-|mime_type=video|video_mp4|playwm|v\d+[a-z-]*\.tiktokcdn|akamaized\.net|byteoversea/i.test(url);
  }

  function rememberMediaUrl(url) {
    if (!isPlayableVideoUrl(url)) return;
    STATE.mediaUrls.add(url);
    if (STATE.mediaUrls.size > 20) {
      STATE.mediaUrls = new Set(Array.from(STATE.mediaUrls).slice(-20));
    }
  }

  function collectMediaUrlsFromPerformance() {
    try {
      performance.getEntriesByType("resource").forEach((entry) => rememberMediaUrl(entry.name));
    } catch {
      // Some pages restrict performance entries.
    }
  }

  function getCurrentVideoId() {
    return location.pathname.match(/\/video\/(\d+)/)?.[1] || "";
  }

  function updatePageClass() {
    document.body?.classList.toggle("ttcv-video-page", Boolean(getCurrentVideoId()));
  }

  function updatePanelMode(panel) {
    panel?.classList.toggle("ttcv-video-mode", Boolean(getCurrentVideoId()));
  }

  function resetPanelPosition() {
    STATE.panelPosition = null;
    const panel = document.getElementById("ttcv-panel");
    if (!panel) return;
    panel.classList.remove("ttcv-dragged");
    panel.style.left = "";
    panel.style.top = "";
    panel.style.width = "";
    panel.style.height = "";
  }

  function applyPanelPosition(panel) {
    if (!STATE.panelPosition) return;
    panel.classList.add("ttcv-dragged");
    panel.style.left = `${STATE.panelPosition.left}px`;
    panel.style.top = `${STATE.panelPosition.top}px`;
  }

  function installPanelDrag(panel) {
    if (panel.dataset.ttcvDragInstalled) return;
    panel.dataset.ttcvDragInstalled = "1";
    panel.classList.add("ttcv-draggable");

    let drag = null;
    const header = panel.querySelector(".ttcv-panel-header");
    header?.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      const rect = panel.getBoundingClientRect();
      drag = {
        dx: event.clientX - rect.left,
        dy: event.clientY - rect.top
      };
      header.setPointerCapture?.(event.pointerId);
    });

    header?.addEventListener("pointermove", (event) => {
      if (!drag) return;
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, event.clientX - drag.dx));
      const top = Math.max(8, Math.min(window.innerHeight - height - 8, event.clientY - drag.dy));
      STATE.panelPosition = { left, top };
      applyPanelPosition(panel);
    });

    header?.addEventListener("pointerup", () => {
      drag = null;
    });

    header?.addEventListener("pointercancel", () => {
      drag = null;
    });
  }

  function resetPageScopedState() {
    STATE.hydrationSignature = "";
    STATE.hydrationItems = new Map();
    STATE.remoteHydrationItems = new Map();
    STATE.mediaUrls = new Set();
    STATE.fetchedPageUrls = new Set();
    STATE.videos = [];

    const player = document.querySelector("#ttcv-panel .ttcv-player");
    if (player) {
      player.replaceChildren();
      player.hidden = true;
      delete player.dataset.videoId;
    }
  }

  function safeParseJson(value) {
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (!text || !/^[{[]/.test(text)) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  function normalizeNestedJson(value, depth = 0) {
    if (depth > 4) return value;

    if (typeof value === "string") {
      const parsed = safeParseJson(value);
      return parsed ? normalizeNestedJson(parsed, depth + 1) : value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => normalizeNestedJson(item, depth + 1));
    }

    if (!value || typeof value !== "object") return value;

    for (const key of Object.keys(value)) {
      value[key] = normalizeNestedJson(value[key], depth + 1);
    }
    return value;
  }

  function stringifySmall(value) {
    try {
      return JSON.stringify(value).slice(0, 300000);
    } catch {
      return "";
    }
  }

  function hasCommerceFields(value) {
    const text = stringifySmall(value);
    return COMMERCE_FIELD_PATTERNS.some((pattern) => pattern.test(text));
  }

  function getFirstUrl(value) {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return getFirstUrl(value[0]);
    if (Array.isArray(value.urlList)) return getFirstUrl(value.urlList);
    if (Array.isArray(value.url_list)) return getFirstUrl(value.url_list);
    return "";
  }

  function extractProductsFromValue(value, products = [], seen = new Set()) {
    if (!value || products.length >= 12) return products;

    if (typeof value === "string") {
      const parsed = safeParseJson(value);
      if (parsed) extractProductsFromValue(parsed, products, seen);
      return products;
    }

    if (Array.isArray(value)) {
      value.forEach((item) => extractProductsFromValue(item, products, seen));
      return products;
    }

    if (typeof value !== "object") return products;

    const label = value.title || value.keyword || value.elastic_title || value.name || "";
    const id = String(value.product_id || value.id || value.material_id || "");
    const href = value.seo_url || value.detail_url || value.final_url || value.schema || "";
    const isProduct = value.product_id || value.seller_id || value.source === "TikTok Shop" || urlLooksLikeProduct(href) || /anchor_shop/i.test(value.component_key || "");

    if ((label || id) && isProduct) {
      const key = `${id}-${label}-${href}`;
      if (!seen.has(key)) {
        seen.add(key);
        products.push({
          label: String(label || `TikTok Shop product ${id}`).slice(0, 120),
          href: String(href || "")
        });
      }
    }

    for (const child of Object.values(value)) {
      extractProductsFromValue(child, products, seen);
    }

    return products;
  }

  function numberOrNull(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function firstDefined(...values) {
    return values.find((value) => value !== undefined && value !== null && value !== "");
  }

  function extractStatsFromValue(value) {
    const stats = value.stats || value.statistics || value.statsV2 || {};
    return {
      views: numberOrNull(firstDefined(value.playCount, value.play_count, stats.playCount, stats.play_count, stats.viewCount, stats.view_count)),
      likes: numberOrNull(firstDefined(value.diggCount, value.digg_count, stats.diggCount, stats.digg_count, stats.likeCount, stats.like_count)),
      comments: numberOrNull(firstDefined(value.commentCount, value.comment_count, stats.commentCount, stats.comment_count)),
      shares: numberOrNull(firstDefined(value.shareCount, value.share_count, stats.shareCount, stats.share_count)),
      saves: numberOrNull(firstDefined(value.collectCount, value.collect_count, stats.collectCount, stats.collect_count, stats.saveCount, stats.save_count)),
      downloads: numberOrNull(firstDefined(value.downloadCount, value.download_count, stats.downloadCount, stats.download_count))
    };
  }

  function parseJsonObject(value) {
    if (!value || typeof value !== "string") return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  function extractCommerceFromValue(value) {
    const anchorsExtras = parseJsonObject(value.anchors_extras) || value.anchorsExtras || {};
    const ecInfo = anchorsExtras.ec_anchor_info || {};
    const commerceInfo = value.commerce_info || value.commerceInfo || {};
    const anchors = Array.isArray(value.anchors) ? value.anchors : [];
    const shopAnchors = anchors.filter((anchor) => /shop|product|commerce|anchor_shop/i.test(`${anchor.component_key || ""} ${anchor.keyword || ""} ${anchor.description || ""}`));

    return {
      isEcVideo: Boolean(value.isECVideo || value.is_ec_video || anchorsExtras.is_ec_video || ecInfo.anchor_tag || shopAnchors.length),
      isAd: Boolean(value.isAd || value.is_ad || commerceInfo.is_diversion_ad || ecInfo.add_is_ad),
      brandedContent: commerceInfo.bc_label_test_text || "",
      shopTag: ecInfo.anchor_tag || ecInfo.ads_anchor_tag || "",
      adsShopTag: ecInfo.da_ads_anchor_tag || ecInfo.ads_anchor_tag || "",
      adInvited: Boolean(commerceInfo.auction_ad_invited),
      promotable: Boolean(commerceInfo.adv_promotable),
      productCount: shopAnchors.length,
      revenueStatus: "Doanh thu affiliate/GMV không được TikTok công khai qua web/API công khai.",
      revenueEstimate: null
    };
  }

  function extractHydrationItem(item, videoId) {
    if (!item || typeof item !== "object") return null;

    const normalized = normalizeNestedJson(structuredCloneSafe(item));
    if (!hasCommerceFields(normalized)) return null;

    const products = extractProductsFromValue(normalized);
    const video = normalized.video || {};
    const author = normalized.author || {};
    const title = normalized.desc || normalized.contents?.[0]?.desc || normalized.shareMeta?.desc || document.title;

    return {
      id: String(normalized.id || normalized.awemeId || videoId),
      title: String(title || "TikTok video").replace(/\s+/g, " ").slice(0, 180),
      author: author.uniqueId ? `@${author.uniqueId}` : (author.nickname || ""),
      url: normalized.shareUrl || getVideoUrl(null),
      poster: getFirstUrl(video.cover) || getFirstUrl(video.dynamicCover) || getFirstUrl(video.originCover),
      currentSrc: getFirstUrl(video.playAddr) || getFirstUrl(video.downloadAddr) || getFirstUrl(video.bitrateInfo?.[0]?.PlayAddr) || "",
      products: products.length ? products : [{ label: "TikTok Shop product anchor", href: "" }],
      stats: extractStatsFromValue(normalized),
      commerce: extractCommerceFromValue(normalized),
      visible: true,
      source: "hydration"
    };
  }

  function structuredCloneSafe(value) {
    if (typeof structuredClone === "function") {
      try {
        return structuredClone(value);
      } catch {
        // Fall through to JSON clone.
      }
    }

    return JSON.parse(JSON.stringify(value));
  }

  function collectHydrationItems() {
    const scripts = Array.from(document.querySelectorAll("script[type='application/json'], script#__UNIVERSAL_DATA_FOR_REHYDRATION__"));
    const signature = scripts.map((script) => `${script.id}:${script.textContent?.length || 0}`).join("|");
    if (signature === STATE.hydrationSignature) return STATE.hydrationItems;

    STATE.hydrationSignature = signature;
    STATE.hydrationItems = new Map();

    for (const script of scripts) {
      const text = script.textContent || "";
      if (!/ItemModule|isECVideo|AnchorTypes|anchor_shop|product_id|commerce/i.test(text)) continue;

      const parsed = safeParseJson(text);
      if (!parsed) continue;

      collectItemsFromParsedHydration(parsed);
    }

    for (const [id, item] of STATE.remoteHydrationItems) {
      STATE.hydrationItems.set(id, item);
    }

    return STATE.hydrationItems;
  }

  function collectItemsFromParsedHydration(parsed, target = STATE.hydrationItems) {
    walkHydration(parsed, (key, value) => {
      if (!/^\d{12,}$/.test(String(key)) || !value || typeof value !== "object") return;
      const item = extractHydrationItem(value, String(key));
      if (item) {
        if (item.currentSrc) rememberMediaUrl(item.currentSrc);
        target.set(item.id, item);
      }
    });
  }

  function fetchCurrentPageHydration() {
    const videoId = getCurrentVideoId();
    const url = location.href;
    if (!videoId || STATE.fetchedPageUrls.has(url)) return;
    STATE.fetchedPageUrls.add(url);

    fetch(url, {
      credentials: "include",
      cache: "no-store"
    })
      .then((response) => response.ok ? response.text() : "")
      .then((html) => {
        if (!html || !/ItemModule|isECVideo|AnchorTypes|anchor_shop|product_id|playAddr|downloadAddr/i.test(html)) return;
        const doc = new DOMParser().parseFromString(html, "text/html");
        const scripts = Array.from(doc.querySelectorAll("script[type='application/json'], script#__UNIVERSAL_DATA_FOR_REHYDRATION__"));
        let found = false;

        for (const script of scripts) {
          const text = script.textContent || "";
          if (!/ItemModule|isECVideo|AnchorTypes|anchor_shop|product_id|playAddr|downloadAddr/i.test(text)) continue;
          const parsed = safeParseJson(text);
          if (!parsed) continue;
          collectItemsFromParsedHydration(parsed, STATE.remoteHydrationItems);
          found = true;
        }

        if (found) {
          for (const [id, item] of STATE.remoteHydrationItems) {
            STATE.hydrationItems.set(id, item);
          }
          queueScan();
        }
      })
      .catch(() => {});
  }

  function walkHydration(value, visitor, key = "", seen = new WeakSet()) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    visitor(key, value);

    if (Array.isArray(value)) {
      value.forEach((item, index) => walkHydration(item, visitor, String(index), seen));
      return;
    }

    for (const [childKey, childValue] of Object.entries(value)) {
      walkHydration(childValue, visitor, childKey, seen);
    }
  }

  function closestVideoContainer(video) {
    return video.closest("article, [data-e2e*='recommend-list-item'], [data-e2e*='user-post-item'], [class*='DivItemContainer'], [class*='DivVideoWrapper']") || video.parentElement;
  }

  function getVideoUrl(container) {
    const currentVideoId = getCurrentVideoId();
    if (currentVideoId) {
      return location.href.split("?")[0];
    }

    const anchor = container?.querySelector("a[href*='/video/']");
    if (anchor?.href) return anchor.href.split("?")[0];

    const canonicalMatch = location.href.match(/https:\/\/(?:www\.)?tiktok\.com\/@[^/]+\/video\/\d+/i);
    return canonicalMatch?.[0] || location.href.split("?")[0];
  }

  function getAuthor(container) {
    const authorLink = container?.querySelector("a[href^='/@'], a[href*='tiktok.com/@']");
    if (!authorLink) return "";
    const text = authorLink.textContent?.trim();
    if (text) return text.replace(/\s+/g, " ");
    try {
      return new URL(authorLink.href).pathname.split("/").find((part) => part.startsWith("@")) || "";
    } catch {
      return "";
    }
  }

  function getTitle(container) {
    const candidates = [
      "[data-e2e='browse-video-desc']",
      "[data-e2e='video-desc']",
      "h1",
      "h2",
      "strong",
      "span"
    ];

    for (const selector of candidates) {
      const element = container?.querySelector(selector);
      const text = element?.textContent?.trim().replace(/\s+/g, " ");
      if (text && text.length > 5) return text.slice(0, 180);
    }

    return document.title.replace(/\s+\|\s+TikTok.*$/i, "").trim() || "TikTok video";
  }

  function getProducts(container) {
    const links = Array.from(container?.querySelectorAll("a[href]") || []);
    const products = [];

    for (const link of links) {
      const label = link.textContent?.trim().replace(/\s+/g, " ");
      const href = link.href;
      if (!urlLooksLikeProduct(href) && !textLooksLikeShop(label)) continue;

      products.push({
        label: label?.slice(0, 90) || "Product link",
        href
      });
    }

    if (products.length > 0) return products;

    const shopText = Array.from(container?.querySelectorAll("span, div, button") || [])
      .map((element) => element.textContent?.trim().replace(/\s+/g, " "))
      .filter((text) => text && text.length <= 120 && textLooksLikeShop(text))
      .slice(0, 4);

    return shopText.map((label) => ({ label, href: "" }));
  }

  function containerHasCart(container) {
    if (!container) return false;
    if (getProducts(container).length > 0) return true;

    const aria = Array.from(container.querySelectorAll("[aria-label], [title], [data-e2e]"))
      .map((element) => `${element.getAttribute("aria-label") || ""} ${element.getAttribute("title") || ""} ${element.getAttribute("data-e2e") || ""}`);

    return aria.some((value) => textLooksLikeShop(value) || urlLooksLikeProduct(value));
  }

  function getHydrationItemForUrl(url) {
    const id = url?.match(/\/video\/(\d+)/)?.[1] || getCurrentVideoId();
    if (!id) return null;
    return collectHydrationItems().get(id) || null;
  }

  function getPageShopSignals() {
    const nodes = Array.from(document.querySelectorAll("button, a, div, span, p, [aria-label], [title]"));
    const signals = [];

    for (const node of nodes) {
      const text = [
        node.textContent,
        node.getAttribute?.("aria-label"),
        node.getAttribute?.("title"),
        node.getAttribute?.("data-e2e")
      ]
        .filter(Boolean)
        .join(" ")
        .trim()
        .replace(/\s+/g, " ");

      if (!text || text.length > 220) continue;

      const strongTikTokShopSignal = /tiktok\s*shop/i.test(text) && /(video|xem|view|app|\u1ee9ng d\u1ee5ng|ung dung)/i.test(text);
      const directCartSignal = /(xem|view|mua|buy|shop|product|s\u1ea3n ph\u1ea9m|san pham|gi\u1ecf h\u00e0ng|gio hang)/i.test(text) && /\/shop|product_id|anchor_shop/i.test(text);
      const looseVideoPageSignal = Boolean(getCurrentVideoId()) && /(gi\u1ecf h\u00e0ng|gio hang)/i.test(text) && /(mua|buy|shop|sop|sp|s\u1ea3n ph\u1ea9m|san pham)/i.test(text);

      if (strongTikTokShopSignal || directCartSignal || looseVideoPageSignal) {
        signals.push(text);
      }
    }

    return Array.from(new Set(signals)).slice(0, 5);
  }

  function buildCurrentPageFallbackItem() {
    const videoId = getCurrentVideoId();
    if (!videoId) return null;

    const signals = getPageShopSignals();
    if (!signals.length) return null;

    const video = Array.from(document.querySelectorAll("video")).find(isElementVisible) || document.querySelector("video");

    return {
      id: videoId,
      title: getTitle(document.body),
      author: getAuthor(document.body),
      url: location.href.split("?")[0],
      poster: video?.poster || "",
      currentSrc: video?.currentSrc || video?.src || "",
      products: signals.map((label) => ({ label, href: "" })),
      stats: {},
      commerce: {
        isEcVideo: true,
        isAd: false,
        revenueStatus: "Doanh thu affiliate/GMV không được TikTok công khai qua web/API công khai.",
        revenueEstimate: null
      },
      visible: true,
      source: "page-signal"
    };
  }

  function normalizeVideo(video, index) {
    const container = closestVideoContainer(video);
    const url = getVideoUrl(container);
    const idMatch = url.match(/\/video\/(\d+)/);
    const hydrationItem = getHydrationItemForUrl(url);
    const products = [...getProducts(container), ...(hydrationItem?.products || [])];

    return {
      id: idMatch?.[1] || `${index}-${url}`,
      title: hydrationItem?.title || getTitle(container),
      author: hydrationItem?.author || getAuthor(container),
      url: hydrationItem?.url || url,
      poster: video.poster || hydrationItem?.poster || "",
      currentSrc: video.currentSrc || video.src || hydrationItem?.currentSrc || "",
      products,
      stats: hydrationItem?.stats || {},
      commerce: hydrationItem?.commerce || {},
      visible: isElementVisible(video)
    };
  }

  function isElementVisible(element) {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
  }

  function applyHighlights(matchedContainers) {
    document.querySelectorAll(".ttcv-cart-match").forEach((element) => {
      if (!matchedContainers.has(element)) element.classList.remove("ttcv-cart-match");
    });

    if (!STATE.settings.highlightCards) return;
    matchedContainers.forEach((container) => container?.classList.add("ttcv-cart-match"));
  }

  function performScanVideos() {
    collectMediaUrlsFromPerformance();
    fetchCurrentPageHydration();
    const videos = Array.from(document.querySelectorAll("video"));
    const matchedContainers = new Set();
    const matches = [];
    const seen = new Set();

    videos.forEach((video, index) => {
      const container = closestVideoContainer(video);
      const item = normalizeVideo(video, index);
      if (!containerHasCart(container) && !item.products.length) return;
      if (seen.has(item.id)) return;

      seen.add(item.id);
      matches.push(item);
      matchedContainers.add(container);
    });

    for (const item of collectHydrationItems().values()) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      matches.push(item);
    }

    const fallbackItem = buildCurrentPageFallbackItem();
    if (fallbackItem && !seen.has(fallbackItem.id)) {
      seen.add(fallbackItem.id);
      matches.push(fallbackItem);
    }

    STATE.videos = matches;
    applyHighlights(matchedContainers);
    updateFloatingPanel();
    sendRuntimeMessage({ type: "TTCV_COUNT", count: matches.length });
  }

  function scanVideos() {
    try {
      performScanVideos();
    } catch (error) {
      console.warn("[TikTok Cart Video Viewer] scan failed", error);
    }
  }

  function queueScan() {
    window.clearTimeout(STATE.scanTimer);
    STATE.scanTimer = window.setTimeout(scanVideos, 350);
  }

  function ensureFloatingPanel() {
    if (document.getElementById("ttcv-floating-button")) return;

    updatePageClass();
    const button = document.createElement("button");
    button.id = "ttcv-floating-button";
    button.className = "ttcv-floating-button";
    button.type = "button";
    button.innerHTML = `<span>Video giỏ hàng</span><span class="ttcv-count">0</span>`;
    button.addEventListener("click", () => {
      document.getElementById("ttcv-panel")?.classList.toggle("ttcv-open");
    });

    const panel = document.createElement("section");
    panel.id = "ttcv-panel";
    panel.className = "ttcv-panel";
    panel.innerHTML = `
      <div class="ttcv-panel-header">
        <div class="ttcv-panel-title">Video TikTok có giỏ hàng</div>
        <div class="ttcv-panel-tools">
          <button class="ttcv-panel-reset" type="button" title="Đưa về vùng video đen">Vị trí</button>
          <button class="ttcv-panel-close" type="button" aria-label="Đóng">x</button>
        </div>
      </div>
      <div class="ttcv-player" hidden></div>
      <div class="ttcv-panel-list"></div>
    `;
    panel.querySelector(".ttcv-panel-close")?.addEventListener("click", () => panel.classList.remove("ttcv-open"));
    panel.querySelector(".ttcv-panel-reset")?.addEventListener("click", resetPanelPosition);
    installPanelDrag(panel);

    document.documentElement.append(button, panel);
  }

  function updateFloatingPanel() {
    ensureFloatingPanel();

    const button = document.getElementById("ttcv-floating-button");
    const panel = document.getElementById("ttcv-panel");
    if (!button || !panel) return;
    updatePageClass();
    updatePanelMode(panel);
    applyPanelPosition(panel);

    button.style.display = STATE.settings.showFloatingPanel ? "flex" : "none";
    if (!STATE.settings.showFloatingPanel) {
      panel.style.display = "none";
    } else {
      panel.style.display = panel.classList.contains("ttcv-open") ? "flex" : "";
    }
    button.querySelector(".ttcv-count").textContent = String(STATE.videos.length);

    const list = panel.querySelector(".ttcv-panel-list");
    if (!list) return;

    if (STATE.videos.length === 0) {
      list.innerHTML = `<div class="ttcv-empty">Chưa phát hiện video TikTok Shop/giỏ hàng trên trang này. Hãy cuộn feed để TikTok tải thêm video.</div>`;
      renderPanelPlayer(null);
      return;
    }

    const currentVideoId = getCurrentVideoId();
    const currentPageItem = STATE.videos.find((item) => item.id === currentVideoId);
    const currentPlayerId = panel.querySelector(".ttcv-player")?.dataset.videoId;
    if (currentPageItem && currentPlayerId !== currentPageItem.id) {
      renderPanelPlayer(currentPageItem, { autoplay: false });
    } else if (!currentPlayerId || !STATE.videos.some((item) => item.id === currentPlayerId)) {
      renderPanelPlayer(currentPageItem || STATE.videos[0], { autoplay: false });
    } else {
      const activeItem = STATE.videos.find((item) => item.id === currentPlayerId);
      const playerHasVideo = Boolean(panel.querySelector(".ttcv-player-video"));
      if (activeItem && !playerHasVideo && getPlayableSourceForItem(activeItem)) {
        renderPanelPlayer(activeItem, { autoplay: false });
      }
    }

    list.replaceChildren(...STATE.videos.map((item) => {
      const buttonItem = document.createElement("article");
      buttonItem.className = "ttcv-item";
      buttonItem.addEventListener("click", () => renderPanelPlayer(item, { autoplay: true }));

      const thumb = document.createElement("img");
      thumb.className = "ttcv-thumb";
      thumb.alt = "";
      if (item.poster) thumb.src = item.poster;

      const body = document.createElement("div");
      const title = document.createElement("p");
      title.className = "ttcv-item-title";
      title.textContent = item.title;

      const meta = document.createElement("div");
      meta.className = "ttcv-item-meta";
      meta.textContent = [item.author, item.visible ? "đang hiện" : "đã tải"].filter(Boolean).join(" - ");

      const products = document.createElement("div");
      products.className = "ttcv-products";
      products.textContent = `${item.products.length || 1} tín hiệu giỏ hàng/sản phẩm`;

      const actions = document.createElement("div");
      actions.className = "ttcv-item-actions";

      const playButton = document.createElement("button");
      playButton.className = "ttcv-action";
      playButton.type = "button";
      playButton.textContent = "Phát video";
      playButton.addEventListener("click", (event) => {
        event.stopPropagation();
        renderPanelPlayer(item, { autoplay: true });
      });

      const pageButton = document.createElement("button");
      pageButton.className = "ttcv-action ttcv-secondary";
      pageButton.type = "button";
      pageButton.textContent = "Xem trên trang";
      pageButton.addEventListener("click", (event) => {
        event.stopPropagation();
        focusVideo(item.id);
      });

      actions.append(playButton, pageButton);
      body.append(title, meta, products, actions);
      buttonItem.append(thumb, body);
      return buttonItem;
    }));
  }

  function findVideoById(id) {
    const videos = Array.from(document.querySelectorAll("video"));
    return videos.find((video, index) => normalizeVideo(video, index).id === id) || null;
  }

  function getPlayableSourceForItem(item) {
    const pageVideo = findVideoById(item.id);
    collectMediaUrlsFromPerformance();
    const cachedExternal = STATE.externalSources.get(item.id);
    if (isPlayableVideoUrl(cachedExternal?.source)) {
      mergeResolvedData(item, cachedExternal);
      return cachedExternal.source;
    }
    if (isPlayableVideoUrl(item.currentSrc)) return item.currentSrc;
    const pageSource = pageVideo?.currentSrc || pageVideo?.src || "";
    if (isPlayableVideoUrl(pageSource)) return pageSource;
    if (item.id === getCurrentVideoId()) {
      return Array.from(STATE.mediaUrls).find(isPlayableVideoUrl) || "";
    }
    return "";
  }

  async function resolveExternalSource(item) {
    if (!item?.url || STATE.externalSources.has(item.id)) {
      const cached = STATE.externalSources.get(item.id) || null;
      if (cached) mergeResolvedData(item, cached);
      return cached;
    }

    const response = await requestRuntimeMessage({
      type: "TTCV_RESOLVE_VIDEO",
      url: item.url
    });

    if (!response?.ok || !response.source) {
      throw new Error(response?.error || "Không lấy được nguồn video");
    }

    const resolved = {
      source: response.source,
      poster: response.poster || "",
      title: response.title || "",
      stats: response.stats || {},
      commerce: response.commerce || {}
    };

    STATE.externalSources.set(item.id, resolved);
    mergeResolvedData(item, resolved);
    return resolved;
  }

  function mergeResolvedData(item, resolved) {
    if (!item || !resolved) return;
    item.currentSrc = resolved.source;
    if (resolved.poster && !item.poster) item.poster = resolved.poster;
    if (resolved.title && (!item.title || item.title === "TikTok video")) item.title = resolved.title;
    item.stats = { ...(item.stats || {}), ...(resolved.stats || {}) };
    item.commerce = { ...(item.commerce || {}), ...(resolved.commerce || {}) };
    if (resolved.source) rememberMediaUrl(resolved.source);
  }

  function hasUsableStats(item) {
    const stats = item?.stats || {};
    return ["views", "likes", "shares", "saves", "comments", "downloads"].some((key) => stats[key] !== null && stats[key] !== undefined);
  }

  function refreshDetailsInBackground(item) {
    if (!item?.id || STATE.resolvingIds.has(item.id)) return;
    if (hasUsableStats(item) && item.commerce?.revenueStatus) return;

    STATE.resolvingIds.add(item.id);
    resolveExternalSource(item)
      .then(() => {
        const player = document.querySelector("#ttcv-panel .ttcv-player");
        if (player?.dataset.videoId === item.id) {
          renderPanelPlayer(item, { autoplay: false, skipResolve: true });
        }
        updateFloatingPanel();
      })
      .catch(() => {})
      .finally(() => {
        STATE.resolvingIds.delete(item.id);
      });
  }

  function formatMetric(value) {
    if (value === null || value === undefined || value === "") return "-";
    const number = Number(value);
    if (!Number.isFinite(number)) return String(value);
    return new Intl.NumberFormat("vi-VN", {
      notation: number >= 10000 ? "compact" : "standard",
      maximumFractionDigits: 1
    }).format(number);
  }

  function formatBoolean(value) {
    return value ? "Có" : "Không";
  }

  function renderAnalytics(item) {
    const wrapper = document.createElement("div");
    wrapper.className = "ttcv-analytics";

    const stats = item.stats || {};
    const metrics = [
      ["Lượt xem", stats.views],
      ["Tym", stats.likes],
      ["Share", stats.shares],
      ["Luu", stats.saves],
      ["Bình luận", stats.comments],
      ["Tải xuống", stats.downloads]
    ];

    const metricGrid = document.createElement("div");
    metricGrid.className = "ttcv-metrics";
    metrics.forEach(([label, value]) => {
      const cell = document.createElement("div");
      cell.className = "ttcv-metric";
      const valueEl = document.createElement("strong");
      valueEl.textContent = formatMetric(value);
      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      cell.append(valueEl, labelEl);
      metricGrid.append(cell);
    });

    const commerce = item.commerce || {};
    const commerceBox = document.createElement("div");
    commerceBox.className = "ttcv-commerce";

    const rows = [
      ["Video Shop", formatBoolean(commerce.isEcVideo || item.products?.length)],
      ["Đang cắn ads", commerce.isAd ? "Có dấu hiệu ads" : "Chưa thấy dấu hiệu ads công khai"],
      ["Shop/anchor", commerce.shopTag || commerce.adsShopTag || (item.products?.length ? "TikTok Shop" : "-")],
      ["Doanh thu", commerce.revenueEstimate ? formatMetric(commerce.revenueEstimate) : "Không có dữ liệu công khai"]
    ];

    rows.forEach(([label, value]) => {
      const row = document.createElement("div");
      row.className = "ttcv-commerce-row";
      const labelEl = document.createElement("span");
      labelEl.textContent = label;
      const valueEl = document.createElement("strong");
      valueEl.textContent = value;
      row.append(labelEl, valueEl);
      commerceBox.append(row);
    });

    const note = document.createElement("p");
    note.className = "ttcv-commerce-note";
    note.textContent = commerce.revenueStatus || "Doanh thu thật cần quyền seller/affiliate TikTok Shop; web công khai không trả số đơn, hoa hồng hoặc GMV.";
    commerceBox.append(note);

    wrapper.append(metricGrid, commerceBox);
    return wrapper;
  }

  function renderPanelPlayer(item, options = {}) {
    const player = document.querySelector("#ttcv-panel .ttcv-player");
    if (!player) return;

    player.replaceChildren();
    player.hidden = !item;
    delete player.dataset.videoId;
    if (!item) return;

    player.dataset.videoId = item.id;

    const source = getPlayableSourceForItem(item);
    const title = document.createElement("div");
    title.className = "ttcv-player-title";
    title.textContent = item.title || "TikTok video";

    if (source) {
      const video = document.createElement("video");
      video.className = "ttcv-player-video";
      video.controls = true;
      video.playsInline = true;
      video.src = source;
      if (item.poster) video.poster = item.poster;
      player.append(video, title, renderAnalytics(item));

      if (options.autoplay) {
        video.muted = false;
        video.play().catch(() => {
          focusVideo(item.id);
        });
      }
      refreshDetailsInBackground(item);
      return;
    }

    if (!options.skipResolve) {
      const loading = document.createElement("div");
      loading.className = "ttcv-player-message";
      loading.textContent = "Đang lấy nguồn video MP4...";
      player.append(title, loading);

      resolveExternalSource(item)
        .then(() => renderPanelPlayer(item, { autoplay: options.autoplay, skipResolve: true }))
        .catch((error) => {
      player.replaceChildren();
      player.dataset.videoId = item.id;
      player.append(title, renderAnalytics(item), buildFallbackMessage(item, error.message));
        });
      return;
    }

    player.append(title, renderAnalytics(item), buildFallbackMessage(item));
    if (options.autoplay) focusVideo(item.id);
  }

  function buildFallbackMessage(item, errorText = "") {
    const wrapper = document.createElement("div");
    const message = document.createElement("div");
    message.className = "ttcv-player-message";
    message.textContent = errorText || "TikTok không cung cấp nguồn video cho panel. Bấm nút dưới để phát video trên trang.";

    const playOnPage = document.createElement("button");
    playOnPage.className = "ttcv-player-button";
    playOnPage.type = "button";
    playOnPage.textContent = "Phát trên trang";
    playOnPage.addEventListener("click", () => focusVideo(item.id));

    wrapper.append(message, playOnPage);
    return wrapper;
  }

  function clickVisiblePlayButton() {
    const buttons = Array.from(document.querySelectorAll("button, [role='button']"));
    const candidate = buttons.find((button) => {
      const rect = button.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20 || rect.bottom < 0 || rect.top > window.innerHeight) return false;
      const label = `${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""} ${button.textContent || ""}`;
      const isPlayLabel = /play|phat|ph\u00e1t/i.test(label);
      const isLargeCenterButton = rect.width >= 48 && rect.height >= 48 && rect.left < window.innerWidth * 0.7;
      return isPlayLabel || isLargeCenterButton;
    });

    candidate?.click();
    return Boolean(candidate);
  }

  function clickVideoCenter(video) {
    const rect = video?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;

    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    const target = document.elementFromPoint(x, y) || video;

    ["pointerdown", "mousedown", "mouseup", "click"].forEach((type) => {
      target.dispatchEvent(new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        view: window
      }));
    });

    return true;
  }

  function focusVideo(id) {
    const match = findVideoById(id);
    if (!match) return false;

    match.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => {
      match.muted = false;
      match.play().catch(() => {
        if (!clickVisiblePlayButton()) clickVideoCenter(match);
      });
      clickVideoCenter(match);
    }, 350);
    return true;
  }

  function installObservers() {
    const observer = new MutationObserver(queueScan);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "aria-label", "title", "data-e2e", "src", "poster"]
    });

    window.addEventListener("scroll", queueScan, { passive: true });
    if ("PerformanceObserver" in window) {
      try {
        const performanceObserver = new PerformanceObserver((list) => {
          let foundMedia = false;
          list.getEntries().forEach((entry) => {
            const before = STATE.mediaUrls.size;
            rememberMediaUrl(entry.name);
            if (STATE.mediaUrls.size !== before) foundMedia = true;
          });
          if (foundMedia) queueScan();
        });
        performanceObserver.observe({ entryTypes: ["resource"] });
      } catch {
        // PerformanceObserver is best-effort.
      }
    }
    window.setInterval(() => {
      if (STATE.lastUrl !== location.href) {
        STATE.lastUrl = location.href;
        updatePageClass();
        resetPageScopedState();
        queueScan();
      }
    }, 1000);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "TTCV_GET_VIDEOS") {
      scanVideos();
      sendResponse({ ok: true, videos: STATE.videos, url: location.href });
      return true;
    }

    if (message?.type === "TTCV_FOCUS_VIDEO") {
      sendResponse({ ok: focusVideo(message.id) });
      return true;
    }

    if (message?.type === "TTCV_UPDATE_SETTINGS") {
      STATE.settings = { ...STATE.settings, ...message.settings };
      queueScan();
      sendResponse({ ok: true });
      return true;
    }

    return false;
  });

  chrome.storage.sync.get(STATE.settings, (settings) => {
    STATE.settings = settings;
    ensureFloatingPanel();
    installObservers();
    queueScan();
  });
})();
