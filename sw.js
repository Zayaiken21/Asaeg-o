/* Asaeg-o Store Service Worker (subpath-safe, self-healing, MIME-validated)
 * - Works identically at root (/) and GitHub Pages subpaths (/Asaeg-o/)
 * - Clears all legacy caches on activation so bad/redirected entries never stick
 * - Network-first for HTML, CSS, and JS so updates and styles always render reliably
 * - Strictly validates status 200, non-redirected, same-origin, and matching Content-Type
 * - Never returns undefined from event.respondWith()
 */
const CACHE_NAME = 'asaeg-o-v20261227g';
const PRECACHE_URLS = [
  'manifest.webmanifest',
  'assets/icons/icon.svg',
  'assets/icons/apple-touch-icon.png',
  'assets/icons/pwa-192x192.png',
  'assets/icons/pwa-512x512.png'
];

function resolveScoped(rel) {
  return new URL(rel, self.registration.scope).href;
}

function isCacheableFor(pathname, res) {
  if (!res || res.status !== 200 || res.redirected || res.type !== 'basic') return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (/\.css$/i.test(pathname)) return ct.includes('text/css');
  if (/\.m?js$/i.test(pathname)) return ct.includes('javascript');
  if (/\.(png|jpe?g|svg|webp|gif|ico)$/i.test(pathname)) return ct.startsWith('image/');
  if (/\.webmanifest$/i.test(pathname)) return ct.includes('manifest') || ct.includes('json');
  if (ct.includes('text/html')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        PRECACHE_URLS.map((rel) => {
          const abs = resolveScoped(rel);
          return fetch(abs, { cache: 'reload' })
            .then((res) => (isCacheableFor(new URL(abs).pathname, res) ? cache.put(abs, res) : undefined))
            .catch(() => undefined);
        })
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.includes('/dashboard') ||
    url.pathname.includes('/admin') ||
    url.pathname.includes('/__') ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  // Network-first for navigations, CSS, and JS (never poison styles or scripts)
  const isDoc = req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html');
  const isCode = /\.(css|m?js)$/i.test(url.pathname);
  if (isDoc || isCode) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (isCacheableFor(url.pathname, res)) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then((hit) => {
            if (hit && isCacheableFor(url.pathname, hit)) return hit;
            if (isDoc) {
              return caches.match(self.registration.scope).then((home) => home || Response.error());
            }
            return Response.error();
          })
        )
    );
    return;
  }

  // Safe stale-while-revalidate for images, icons, manifest & fonts only
  if (/\.(png|jpe?g|svg|webp|webmanifest|woff2?)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const validCache = cached && isCacheableFor(url.pathname, cached) ? cached : null;
        const network = fetch(req)
          .then((res) => {
            if (isCacheableFor(url.pathname, res)) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => undefined);
            }
            return res;
          })
          .catch(() => validCache || Response.error());
        return validCache || network;
      })
    );
  }
});
