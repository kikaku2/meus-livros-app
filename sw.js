'use strict';
/* Meus Livros — service worker: app offline depois do primeiro acesso.
   Ao publicar uma nova versão, suba o número do CACHE e mantenha a
   MESMA origem/endereço: os dados (IndexedDB) ficam preservados.
   HTML/JS/CSS: stale-while-revalidate (serve o cache e atualiza em
   segundo plano) para nunca ficar preso numa versão velha; só
   respostas ok entram no cache (nada de cachear 404). */
const CACHE = 'meus-livros-v4';
const ASSETS = [
  '.', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'icon.svg',
  'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'
];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(async c => {
    await c.addAll(ASSETS.slice(0, 6));
    await Promise.allSettled(ASSETS.slice(6).map(a => c.add(a)));
  }).then(() => self.skipWaiting()));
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
  const revalidate = /\.(html|js|css|webmanifest)$/.test(url.pathname) ||
    url.pathname.endsWith('/');
  event.respondWith(
    caches.open(CACHE).then(async cache => {
      const hit = await cache.match(event.request, { ignoreSearch: true });
      const network = fetch(event.request).then(res => {
        if (res.ok) cache.put(event.request, res.clone());
        return res;
      });
      if (hit){
        if (revalidate) event.waitUntil(network.catch(() => {}));
        return hit;
      }
      return network.catch(() => cache.match('index.html'));
    })
  );
});
