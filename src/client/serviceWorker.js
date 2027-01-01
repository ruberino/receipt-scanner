/* global self, caches, fetch, Request, URL, AbortController, setTimeout, clearTimeout, VERSION, FILES */
// ADR-0027. The build puts VERSION and FILES above this and writes it to dist/client/sw.js.
// Only the app shell is cached here; API answers never are, the login least of all.

const PREFIX = 'kvitteringer-shell-';
const CACHE = PREFIX + VERSION;
const NAVIGATION_TIMEOUT_MS = 4000;

async function install() {
  const cache = await caches.open(CACHE);
  // Past the HTTP cache, so that a version is never built from an older one's files.
  await cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })));
  await self.skipWaiting();
}

async function activate() {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(PREFIX) && name !== CACHE)
      .map((name) => caches.delete(name)),
  );
  await self.clients.claim();
}

async function cached(path) {
  const cache = await caches.open(CACHE);
  return cache.match(path, { ignoreVary: true });
}

/** The network first, so a new deploy shows on the next open; the cached page when it cannot
 * be had in time. */
async function openPage(request) {
  const shell = await cached('/index.html');
  if (!shell) {
    return fetch(request);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal });
    return response.status >= 500 ? shell : response;
  } catch {
    return shell;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => event.waitUntil(install()));
self.addEventListener('activate', (event) => event.waitUntil(activate()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(openPage(request));
  } else if (FILES.includes(url.pathname)) {
    event.respondWith(cached(url.pathname).then((hit) => hit ?? fetch(request)));
  }
});
