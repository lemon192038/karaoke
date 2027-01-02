// 通信できないときも開けるように、アプリ本体だけを保存する(通信できるときは常に最新版)
const CACHE = 'karaoke-app';
const FILES = ['./', 'style.css', 'js/app.js', 'js/version.js', 'js/db.js', 'js/engine.js', 'js/sync.js', 'js/mic.js', 'js/technique.js', 'js/effects.js', 'js/score.js', 'js/guide.js', 'js/guide-worker.js', 'manifest.webmanifest', 'icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(CACHE).then(x => x.put(e.request, c))); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
