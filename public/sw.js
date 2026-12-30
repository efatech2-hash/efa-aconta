// Service Worker EFA Aconta (Offline shell cache + cache long images publiques Storage sans jamais interférer avec DB, Auth, ni Realtime)
const CACHE_NAME = 'efa-aconta-pwa-v8';
const IMG_CACHE_NAME = 'efa-aconta-img-cache-v1';
const IMG_CACHE_MAX_ENTRIES = 150;
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon-192x192.png',
  '/icon-512x512.png',
  '/apple-touch-icon.png',
  '/logo.png',
];

async function trimImageCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length > IMG_CACHE_MAX_ENTRIES) {
      const toDelete = keys.slice(0, keys.length - IMG_CACHE_MAX_ENTRIES);
      await Promise.all(toDelete.map((req) => cache.delete(req)));
    }
  } catch {
    // Ignore cache trim failures
  }
}

function isPublicProductPhotoUrl(url) {
  return (
    (url.hostname.includes('supabase.co') || url.hostname.includes('supabase.in')) &&
    url.pathname.includes('/storage/v1/object/public/efa-photos/')
  );
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          SHELL_ASSETS.map((asset) =>
            cache.add(new Request(asset, { cache: 'reload' })).catch(() => undefined)
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames.map((cacheName) => {
            if (cacheName !== CACHE_NAME && cacheName !== IMG_CACHE_NAME) {
              return caches.delete(cacheName);
            }
            return Promise.resolve(false);
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') {
    return;
  }

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Cache-First STRICT uniquement pour les images publiques immutables (noms horodatés) du bucket efa-photos.
  // Réduit massivement l'egress Supabase Storage et accélère l'affichage sur faible connexion.
  if (isPublicProductPhotoUrl(url) && !req.headers.has('authorization')) {
    event.respondWith(
      caches.open(IMG_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) {
          return cached;
        }
        try {
          const networkResponse = await fetch(req);
          if (networkResponse && networkResponse.ok && (networkResponse.type === 'basic' || networkResponse.type === 'cors' || networkResponse.type === 'opaque')) {
            const copy = networkResponse.clone();
            cache.put(req, copy).then(() => trimImageCache(cache)).catch(() => {});
          }
          return networkResponse;
        } catch (err) {
          if (cached) return cached;
          throw err;
        }
      })
    );
    return;
  }

  // Ne JAMAIS intercepter Supabase (DB, Auth, Storage privé, Realtime), API backend, sessions, ni HMR Vite
  if (
    url.origin !== self.location.origin ||
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('supabase.in') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/auth/') ||
    url.pathname.startsWith('/rest/') ||
    url.pathname.startsWith('/storage/') ||
    url.pathname.startsWith('/.well-known/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.includes('hot-update') ||
    url.pathname.startsWith('/src/') ||
    req.headers.has('authorization')
  ) {
    return;
  }

  // Navigation HTML : Network-First avec fallback offline sur l'app shell en cache
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkResponse;
        })
        .catch(async () => {
          const cachedPage = await caches.match(req);
          if (cachedPage) return cachedPage;
          return (await caches.match('/index.html')) || (await caches.match('/'));
        })
    );
    return;
  }

  // Ressources statiques mêmes-origine (JS, CSS, images, icônes, manifest) : Network-First avec cache hors ligne
  event.respondWith(
    fetch(req)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkResponse;
      })
      .catch(() => caches.match(req))
  );
});

// GESTION DES NOTIFICATIONS LOCALES & PUSH (RAPPEL QUOTIDIEN 9H EFA ACONTA)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
    })
  );
});
