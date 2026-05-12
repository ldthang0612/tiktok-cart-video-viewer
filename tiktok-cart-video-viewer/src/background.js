chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.set({
    highlightCards: true,
    showFloatingPanel: true
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "TTCV_RESOLVE_VIDEO") {
    resolveTikTokVideo(message.url)
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "Resolve failed" }));
    return true;
  }

  if (message?.type === "TTCV_OPEN_OPTIONS") {
    chrome.runtime.openOptionsPage?.();
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

async function resolveTikTokVideo(url) {
  if (!/^https:\/\/([^/]+\.)?tiktok\.com\//i.test(url || "")) {
    throw new Error("Unsupported TikTok URL");
  }

  const endpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`;
  const response = await fetch(endpoint, {
    headers: {
      "accept": "application/json"
    }
  });

  if (!response.ok) {
    throw new Error(`Resolver HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (payload?.code !== 0 || !payload?.data) {
    throw new Error(payload?.msg || "Resolver returned no data");
  }

  const data = payload.data;
  const source = data.hdplay || data.play || data.wmplay || "";
  if (!source) {
    throw new Error("Resolver returned no video source");
  }

  return {
    source,
    poster: data.cover || data.origin_cover || "",
    title: data.title || "",
    stats: {
      views: numberOrNull(data.play_count),
      likes: numberOrNull(data.digg_count),
      comments: numberOrNull(data.comment_count),
      shares: numberOrNull(data.share_count),
      saves: numberOrNull(data.collect_count),
      downloads: numberOrNull(data.download_count)
    },
    commerce: buildCommerceSummary(data)
  };
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseJsonObject(value) {
  if (!value || typeof value !== "string") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function buildCommerceSummary(data) {
  const anchorsExtras = parseJsonObject(data.anchors_extras) || {};
  const ecInfo = anchorsExtras.ec_anchor_info || {};
  const commerceInfo = data.commerce_info || {};
  const anchors = Array.isArray(data.anchors) ? data.anchors : [];
  const shopAnchors = anchors.filter((anchor) => /shop|product|commerce/i.test(`${anchor.component_key || ""} ${anchor.keyword || ""} ${anchor.description || ""}`));

  return {
    isEcVideo: Boolean(anchorsExtras.is_ec_video || ecInfo.anchor_tag || shopAnchors.length),
    isAd: Boolean(data.is_ad || commerceInfo.is_diversion_ad || ecInfo.add_is_ad),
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
