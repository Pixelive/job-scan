// Opens the app without signal. Saved files are shown at once and refreshed in the background,
// so a new version appears the second time the app is opened after an update.
const CACHE = 'job-scan-v1';
const FILES = ['./', 'styles.css', 'app.js', 'db.js', 'message.js', 'scanner.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'vendor/atkinson.woff2', 'vendor/zxing_reader.js', 'vendor/zxing_reader.wasm'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('job-scan-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const key = request.mode === 'navigate' ? self.registration.scope : request.url;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(key);
    const fresh = fetch(key, { cache: 'no-cache' }).then(async r => {
      if (r.ok) await cache.put(key, r.clone());
      return r;
    });
    if (!saved) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return saved;
  })());
});
