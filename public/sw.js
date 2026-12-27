const CACHE_NAME = 'salon-almoallem-v9';
const STATIC_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/assets/favicon.svg',
  '/css/tokens.css',
  '/css/base.css',
  '/css/pages.css',
  '/logic/time.js',
  '/logic/validation.js',
  '/logic/booking.js',
  '/logic/queue.js',
  '/logic/admin.js',
  '/logic/shop.js',
  '/logic/requests.js',
  '/logic/retention.js',
  '/js/api.js',
  '/js/ui.js',
  '/js/boot.js',
  '/js/pay.js',
  '/js/pages/setup.js',
  '/js/pages/home.js',
  '/js/pages/booking.js',
  '/js/pages/queue.js',
  '/js/pages/confirmation.js',
  '/js/pages/my-bookings.js',
  '/js/pages/request.js',
  '/js/pages/account.js',
  '/js/pages/cashier.js',
  '/js/pages/shop.js',
  '/js/pages/barber.js',
  '/js/pages/admin.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache SSE or API requests: try network cleanly and return structured JSON offline error if unreachable
  if (url.pathname === '/api/events') return;
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request).catch(() =>
        new Response(
          JSON.stringify({ ok: false, error: 'OFFLINE', message: 'أنت غير متصل بالإنترنت حالياً.' }),
          { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
        ),
      ),
    );
    return;
  }

  // Network-first for HTML shell, fallback to cached shell
  if (request.mode === 'navigate' || url.pathname === '/') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  // Stale-while-revalidate / cache-first for static assets
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    }),
  );
});
