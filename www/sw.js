// Versioned same-origin cache; Android WebView serves bundled assets natively.
const CACHE_NAME = 'pure-sudoku-v0.2.6';

const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles/tokens.css',
  './styles/app.css',
  './js/engine.js',
  './js/worker.js',
  './js/audio.js',
  './js/storage.js',
  './js/app.js',
  './icons/icon.svg'
];

const OPTIONAL_ICON_ASSETS = [
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon-180.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(CORE_ASSETS);
      // Generated raster icons are precached best-effort so direct static hosting never breaks install.
      await Promise.allSettled(
        OPTIONAL_ICON_ASSETS.map((asset) =>
          fetch(asset).then((res) => {
            if (res && res.ok && res.type === 'basic') {
              return cache.put(asset, res);
            }
            return undefined;
          })
        )
      );
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('pure-sudoku-v') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
    ])
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Cache-first for navigations against this versioned cache to avoid HTML/JS skew; falls back to network.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match('./index.html', { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          return fetch(event.request)
            .then((response) => {
              if (response && response.ok && response.type === 'basic') {
                cache.put('./index.html', response.clone());
              }
              return response;
            })
            .catch(() => new Response('Offline', { status: 503, statusText: 'Offline' }));
        })
      )
    );
    return;
  }

  // Cache-first with query-string tolerance and offline fallback for static assets.
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(event.request, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(event.request)
          .then((response) => {
            if (response && response.ok && response.type === 'basic') {
              cache.put(event.request, response.clone());
            }
            return response;
          })
          .catch(() => new Response('', { status: 504, statusText: 'Offline' }));
      })
    )
  );
});
