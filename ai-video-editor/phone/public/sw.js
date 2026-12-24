// Hai việc: thêm header để bộ nghe chạy nhiều nhân (GitHub Pages không cho đặt header), và giữ bản sao của trang để mở được khi mất mạng.
const STORE = "trang", FILES = ["./", "./ung-dung.webmanifest", "./loai-canh.bin", "./tim-mat.onnx", "./tach-nguoi.onnx",
  ...["bevietnam", "inter", "inter-nghieng", "montserrat", "playfair", "roboto-nghieng", "serif-nghieng"].map((f) => `./chu-${f}.woff2`)];
const isolate = (r) => {
  const headers = new Headers(r.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response([204, 304].includes(r.status) ? null : r.body, { status: r.status, statusText: r.statusText, headers });
};
const stem = (url) => new URL(url).pathname.replace(/-[\w-]{8}(\.\w+)$/, "$1"); // tên tệp bỏ mã phiên bản

async function save(request, response) {
  const store = await caches.open(STORE);
  // Bản mới của cùng một tệp thay bản cũ, để không đầy máy.
  if (request.url.includes("/assets/")) for (const old of await store.keys()) if (old.url !== request.url && stem(old.url) === stem(request.url)) await store.delete(old);
  await store.put(request, response);
}
async function answer(e) {
  const kept = () => caches.open(STORE).then((s) => s.match(e.request, { ignoreSearch: true }));
  if (e.request.url.includes("/assets/")) { const old = await kept(); if (old) return isolate(old); } // tên có mã phiên bản nên không bao giờ cũ
  try {
    const r = await fetch(e.request);
    if (r.status === 0) return r;
    if (r.ok) e.waitUntil(save(e.request, r.clone()).catch(() => {}));
    return isolate(r);
  } catch (error) {
    const old = await kept();
    if (old) return isolate(old);
    throw error;
  }
}
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(STORE).then((s) => Promise.all(FILES.map((f) => s.add(f).catch(() => {}))))); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method === "GET" && new URL(e.request.url).origin === location.origin) e.respondWith(answer(e));
});
