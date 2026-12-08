const cacheName = 'sprungwerk-v3.10.0';
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(['./', './index.html', './style.css?v=3.10.0', './spiel.js?v=3.10.0', './versus.js?v=3.10.0', './qrcode.js?v=3.10.0', './account.js?v=3.10.0', './supabase.js?v=3.10.0', './icon.svg', './spiel.webmanifest'])
  ).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('sprungwerk-') && key !== cacheName).map(key => caches.delete(key)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', event => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('./')));
    return;
  }
  if (event.request.method === 'GET' && new URL(event.request.url).origin === self.location.origin)
    event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
});
