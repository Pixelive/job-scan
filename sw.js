// Opens the app without signal. Each version is saved whole, so files never mix.
// Raise the number on every release: that is what makes phones update.
const CACHE = 'job-scan-v2';
const FILES = ['./', 'styles.css', 'app.js', 'db.js', 'message.js', 'scanner.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'vendor/atkinson.woff2', 'vendor/zxing_reader.js', 'vendor/zxing_reader.wasm'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
  e.respondWith(caches.open(CACHE).then(c => c.match(key)).then(saved => saved ?? fetch(request)));
});
