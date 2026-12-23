// Encore service worker: keeps the app's own files (HTML, CSS, JS, icons) so Encore opens offline
// and can be installed. Network first, so a new version is picked up as soon as it's online;
// the saved copy is only used when the network fails. Music and API calls are never touched.
const CACHE = 'encore-shell-v10';
const SHELL = ['./', './index.html', './css/app.css', './js/main.js', './js/engine.js', './js/sources.js', './js/media.js', './js/store.js', './js/lyrics.js', './js/cloud.js', './js/config.js',
  './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './icons/favicon-64.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Audius, YouTube, images: straight to the network
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' && await cache.match('./index.html')) || Response.error();
    }
  })());
});
