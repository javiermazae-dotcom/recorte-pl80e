/*
 * RecortePL80E · Service Worker
 * ---------------------------------------------------------------------------
 * - Precachea el shell de la app y las librerías fijadas de jsDelivr para que
 *   la PWA funcione sin conexión a partir de la primera visita completa.
 * - No cachea blobs, PDFs del usuario ni peticiones que no sean GET http(s).
 * - Al cambiar APP_VERSION se renuevan las cachés; las antiguas se borran.
 */

const APP_VERSION = '1.1.0';
const CACHE_PREFIX = 'recorte-pl80e-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-${APP_VERSION}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${APP_VERSION}`;

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon.svg',
  './icons/favicon-64.png',
];

/* Versiones fijadas: si se actualizan, cambia también las URLs en index.html. */
const VENDOR_CDN = 'https://cdn.jsdelivr.net';
const VENDOR_ASSETS = [
  'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
  'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
];

/* -------------------------------------------------------------------------- */
/* Instalación                                                                */
/* -------------------------------------------------------------------------- */

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);

    // El shell es obligatorio: si falla, la instalación falla y se reintenta.
    await shell.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'reload' })));

    // Las librerías CDN son opcionales en instalación (la primera carga puede
    // estar aún descargándolas). Si fallan, el fetch handler las cacheará.
    await Promise.allSettled(VENDOR_ASSETS.map(async (url) => {
      try {
        const previous = await caches.match(url, { ignoreVary: true });
        if (previous) {
          await shell.put(url, previous.clone());
          return;
        }
        const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
        if (!response || !response.ok) throw new Error(`HTTP ${response ? response.status : '?'}`);
        await shell.put(url, response.clone());
      } catch (error) {
        console.warn('[SW] No se pudo precachear', url, error);
      }
    }));
  })());
  // No llamamos a skipWaiting aquí: las actualizaciones esperan a que la
  // persona usuaria pulse «Actualizar» (o se aplican en la siguiente visita).
});

/* -------------------------------------------------------------------------- */
/* Activación                                                                 */
/* -------------------------------------------------------------------------- */

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE && key !== RUNTIME_CACHE)
        .map((key) => caches.delete(key)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/* -------------------------------------------------------------------------- */
/* Estrategias de red                                                         */
/* -------------------------------------------------------------------------- */

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    // Último recurso: puede estar precacheado en otra caché de la app.
    const fallback = await caches.match(request, { ignoreVary: true });
    if (fallback) return fallback;
    throw error;
  }
}

async function networkFirstNavigation(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);

  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    if (response && response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put('./index.html', response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    clearTimeout(timer);
    const cache = await caches.open(SHELL_CACHE);
    const fallback = (await cache.match('./index.html')) || (await cache.match('./'));
    if (fallback) return fallback;
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>Sin conexión</title><p>RecortePL80E no está disponible sin conexión todavía. Abre la app una vez con internet para guardarla.</p>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Latido del servidor local del instalador (servidor.ps1): ni se intercepta
  // ni se cachea; debe llegar siempre al servidor para mantenerlo despierto.
  if (url.origin === self.location.origin && url.pathname.startsWith('/__')) return;

  // Navegaciones: red primero (para detectar versiones nuevas), caché como red de seguridad.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  // Shell y recursos propios: cache-first (las URLs cambian con APP_VERSION).
  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request, SHELL_CACHE));
    return;
  }

  // Librerías, worker, cmaps y fuentes estándar de pdf.js desde jsDelivr.
  // Son URLs versionadas e inmutables: cache-first con relleno en segundo plano.
  if (url.origin === VENDOR_CDN) {
    event.respondWith(cacheFirst(request, RUNTIME_CACHE));
  }
});
