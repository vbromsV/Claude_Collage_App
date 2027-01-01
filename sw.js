// Service worker: keeps the app shell available offline.
// Bump VERSION whenever app files change: that is what makes phones and PCs fetch the new version.
const VERSION = 'collage-v3.1.0';
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/gif.js',
  './js/store.js',
  './js/video.js',
  './js/heic.js',
  './js/folders.js',
  './js/desktop.js',
  './lib/libheif-bundle.mjs',
  './lib/gifenc.esm.js',
  './lib/omggif.js',
  './lib/mp4-muxer.mjs',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // 'reload' skips the browser's own cache, so a version never contains older files.
    await cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('collage-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Every file comes from the cache of this exact version (fast, works offline, and old and
// new files are never mixed). A new version arrives as a whole when VERSION changes.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const cached = await cache.match(req.mode === 'navigate' ? './index.html' : req, { ignoreSearch: true });
    if (cached) return cached;
    try {
      return await fetch(req);
    } catch {
      return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }
  })());
});
