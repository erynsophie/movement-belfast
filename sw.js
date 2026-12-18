// Makes the portal installable and gives a friendly screen when there's no signal.
// Always tries the network first, so updates show straight away; the saved copy is only a fallback.
const CACHE = 'movement-v5';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'db.js', 'config.js', 'offline.html', 'manifest.webmanifest', 'icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;   // never touch sign-in, data or photo requests
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(async () => (await caches.match(req, { ignoreSearch:true })) || (req.mode === 'navigate' ? caches.match('offline.html') : Response.error())));
});
