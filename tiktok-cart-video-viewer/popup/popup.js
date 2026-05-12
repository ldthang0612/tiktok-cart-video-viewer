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
    throw new Error("Hay mo mot trang TikTok truoc.");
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
    renderEmpty("Chua phat hien video co gio hang. Hay cuon TikTok de tai them video, roi bam quet lai.");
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
    meta.textContent = [video.author, video.visible ? "dang hien tren trang" : "da tai trong trang"].filter(Boolean).join(" - ");
    products.textContent = `${video.products?.length || 1} tin hieu gio hang/san pham`;
    open.href = video.url;
    focus.addEventListener("click", async () => {
      await sendToActiveTab({ type: "TTCV_FOCUS_VIDEO", id: video.id });
      window.close();
    });

    listEl.append(node);
  }
}

async function refresh() {
  statusEl.textContent = "Dang quet trang TikTok hien tai...";
  try {
    const response = await sendToActiveTab({ type: "TTCV_GET_VIDEOS" });
    const videos = response?.videos || [];
    statusEl.textContent = `Phat hien ${videos.length} video co gio hang.`;
    renderVideos(videos);
  } catch (error) {
    statusEl.textContent = "Chua ket noi duoc voi trang TikTok.";
    renderEmpty(error.message || "Mo TikTok va tai lai trang sau khi cai extension.");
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
