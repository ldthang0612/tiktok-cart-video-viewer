const statusEl = document.getElementById("status");
const listEl = document.getElementById("list");
const template = document.getElementById("video-template");
const refreshBtn = document.getElementById("refresh");
const highlightInput = document.getElementById("highlightCards");
const floatingInput = document.getElementById("showFloatingPanel");

const DEFAULT_SETTINGS = {
  highlightCards: true,
  showFloatingPanel: true
};

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isTikTokTab(tab) {
  return /^https:\/\/([^/]+\.)?tiktok\.com\//i.test(tab?.url || "");
}

async function sendToActiveTab(message) {
  const tab = await getActiveTab();
  if (!isTikTokTab(tab)) {
    throw new Error("Hãy mở một trang TikTok trước.");
  }

  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (error) {
    await chrome.scripting.insertCSS({
      target: { tabId: tab.id },
      files: ["src/content.css"]
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["src/content.js"]
    });
    return chrome.tabs.sendMessage(tab.id, message);
  }
}

function renderEmpty(message) {
  listEl.innerHTML = "";
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.textContent = message;
  listEl.append(empty);
}

function renderVideos(videos) {
  listEl.innerHTML = "";

  if (!videos.length) {
    renderEmpty("Chưa phát hiện video có giỏ hàng. Hãy cuộn TikTok để tải thêm video, rồi bấm quét lại.");
    return;
  }

  for (const video of videos) {
    const node = template.content.firstElementChild.cloneNode(true);
    const thumb = node.querySelector(".thumb");
    const title = node.querySelector("h2");
    const meta = node.querySelector(".meta");
    const products = node.querySelector(".products");
    const focus = node.querySelector(".focus");
    const open = node.querySelector(".open");

    if (video.poster) {
      thumb.src = video.poster;
    }

    title.textContent = video.title || "TikTok video";
    meta.textContent = [video.author, video.visible ? "đang hiện trên trang" : "đã tải trong trang"].filter(Boolean).join(" - ");
    products.textContent = `${video.products?.length || 1} tín hiệu giỏ hàng/sản phẩm`;
    open.href = video.url;
    focus.addEventListener("click", async () => {
      await sendToActiveTab({ type: "TTCV_FOCUS_VIDEO", id: video.id });
      window.close();
    });

    listEl.append(node);
  }
}

async function refresh() {
  statusEl.textContent = "Đang quét trang TikTok hiện tại...";
  try {
    const response = await sendToActiveTab({ type: "TTCV_GET_VIDEOS" });
    const videos = response?.videos || [];
    statusEl.textContent = `Phát hiện ${videos.length} video có giỏ hàng.`;
    renderVideos(videos);
  } catch (error) {
    statusEl.textContent = "Chưa kết nối được với trang TikTok.";
    renderEmpty(error.message || "Mở TikTok và tải lại trang sau khi cài extension.");
  }
}

async function loadSettings() {
  const settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  highlightInput.checked = settings.highlightCards;
  floatingInput.checked = settings.showFloatingPanel;
}

async function saveSettings() {
  const settings = {
    highlightCards: highlightInput.checked,
    showFloatingPanel: floatingInput.checked
  };
  await chrome.storage.sync.set(settings);
  try {
    await sendToActiveTab({ type: "TTCV_UPDATE_SETTINGS", settings });
  } catch {
    // The popup can be opened away from TikTok; settings still persist.
  }
}

refreshBtn.addEventListener("click", refresh);
highlightInput.addEventListener("change", saveSettings);
floatingInput.addEventListener("change", saveSettings);

loadSettings().then(refresh);
