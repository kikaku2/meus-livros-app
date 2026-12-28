'use strict';
/* Meus Livros — service worker: app offline depois do primeiro acesso.
   Ao publicar uma nova versão, suba o número do CACHE e mantenha a
   MESMA origem/endereço: os dados (IndexedDB) ficam preservados. */
const CACHE = 'meus-livros-v1';
const ASSETS = [
  '.', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'
];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(async c => { await c.addAll(ASSETS.slice(0,5)); await Promise.allSettled(ASSETS.slice(5).map(a => c.add(a))); }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  /* busca de capas/dados: sempre rede, sem cache do service worker */
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(hit =>
      hit || fetch(event.request).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(event.request, copy));
        return res;
      }).catch(() => caches.match('index.html'))
    )
  );
});
