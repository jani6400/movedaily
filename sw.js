// Service Worker: macht die App offline nutzbar.
// Bei jeder Änderung an den Dateien VERSION erhöhen, damit Handys die neue Version laden.
const VERSION = 'movedaily-v17';

const FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/exercises.js',
  './js/figure.js',
  './js/figure3d.js',
  './js/body3d.js',
  './js/skin3d.js',
  './js/meshgen.js',
  './js/humanmodel.js',
  './js/generator.js',
  './js/meditations.js',
  './js/player.js',
  './js/signals.js',
  './js/storage.js',
  './js/ui.js',
  // Körpermodell (MakeHuman, CC0) – Netz + Texturen, je Figur ca. 1 MB
  './models/body-m.bin',
  './models/body-f.bin',
  './models/skin-m.webp',
  './models/skin-f.webp',
  './models/hair-m.webp',
  './models/hair-f.webp',
  './models/eye.webp',
  './models/brow.webp',
  './models/brow-m.webp',
  './models/lash.webp',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Erst Netz (damit Updates schnell ankommen), sonst Cache (offline)
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))),
  );
});
