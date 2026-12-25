const APP_CACHE = "safedrive-ai-shell-v2";
const MODEL_CACHE = "safedrive-ai-models-v1";

const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./detector.js",
  "./audio.js",
  "./lowlight.js",
  "./trip-logger.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
];

function isModelOrCdnRequest(url) {
  return (
    url.hostname === "storage.googleapis.com" ||
    url.hostname === "cdn.jsdelivr.net" ||
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(APP_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== APP_CACHE && k !== MODEL_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Cache-first cho mô hình AI (.task), WASM và font từ CDN
  if (isModelOrCdnRequest(url)) {
    event.respondWith(
      caches.open(MODEL_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const response = await fetch(req);
        if (response && (response.ok || response.type === "opaque")) {
          cache.put(req, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // Same-origin app shell: network-first (để nhận bản cập nhật mới), lỗi mạng thì dùng cache
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(APP_CACHE).then(async (cache) => {
        try {
          const response = await fetch(req);
          if (response && response.ok) {
            cache.put(req, response.clone()).catch(() => {});
          }
          return response;
        } catch {
          const cached = await cache.match(req);
          return cached || cache.match("./index.html");
        }
      })
    );
  }
});
