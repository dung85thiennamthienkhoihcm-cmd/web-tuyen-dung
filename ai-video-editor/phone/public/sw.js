// GitHub Pages không cho đặt header. Hai header này bật bộ nhớ chung, nhờ đó bộ nghe chạy được trên nhiều nhân.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.status === 0) return r;
    const headers = new Headers(r.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return new Response([204, 304].includes(r.status) ? null : r.body, { status: r.status, statusText: r.statusText, headers });
  }));
});
