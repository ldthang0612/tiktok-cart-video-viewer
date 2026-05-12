# TikTok Cart Video Viewer

Chrome extension that detects TikTok videos containing TikTok Shop/cart/product signals and lists them in a popup plus an in-page floating panel.

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `C:\Users\Thang\Documents\New project 4`.
5. Open or reload `https://www.tiktok.com`.

## Use

- Scroll TikTok so videos load.
- Click the extension icon to see detected cart videos.
- Use **View on page** to jump to a detected video.
- Use **Open** to open the video URL in a new tab.
- Toggle highlighting or the floating page panel from the popup.

## Notes

TikTok changes its page markup frequently. The detector uses multiple product/cart signals instead of one fixed selector: TikTok Shop text, product links, cart/shop words, and product-related URLs.
