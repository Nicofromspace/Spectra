// Keep the cache separate from other Pages projects on the same origin.
// Change the version when publishing changes to any of the listed files.
const root = self.registration.scope;
const prefix = 'spectra:' + root + ':';
const version = prefix + '2.1.0';
const files = [
  'index.html', 'app.css', 'app.js', 'hud.js', 'motion.js', 'inference.js', 'engine.js', 'worker.js',
  'space.ttf', 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-192.png',
  'icon-512.png', 'lens.webp', 'vision.js', 'vision_wasm_internal.js',
  'vision_wasm_internal.wasm', 'efficientdet-lite0.tflite', 'efficientdet-lite2.tflite', 'efficientnet-lite0.tflite'
].map(name => new URL(name, root).href);
const index = files[0];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    // These large binaries are byte-identical in 2.0 and 2.1. Reuse only
    // that specific cache, falling back to the network for missing entries.
    const previous = prefix + '2.0.0';
    const old = await caches.has(previous) ? await caches.open(previous) : null;
    const download = [];
    for (const url of files) {
      const reusable = /\.(tflite|wasm)$/.test(url);
      const hit = reusable && old && await old.match(url);
      if (hit) await cache.put(url, hit);
      else download.push(new Request(url, {cache: 'reload'}));
    }
    await cache.addAll(download);
    // The detector also accepts earlier callers. New launches can use the
    // upgrade even when another Safari tab still has the old UI open.
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  const target = url.href === root ? index : url.href;
  if (!files.includes(target)) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    const hit = await cache.match(target);
    if (hit) return hit;
    const response = await fetch(event.request);
    if (response.ok) await cache.put(target, response.clone()).catch(() => {});
    return response;
  })());
});

self.addEventListener('message', event => {
  if (event.data !== 'check-cache') return;
  event.waitUntil((async () => {
    const entries = await (await caches.open(version)).keys();
    const ready = files.every(url => entries.some(req => req.url === url));
    event.ports[0].postMessage(ready);
  })());
});
