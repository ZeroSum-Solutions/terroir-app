/*
 * Terroir's service worker. It does one thing: when a page can't be opened
 * because there is no connection, it shows /offline.html.
 *
 * It stores that one public page and nothing else. It never reads, stores or
 * answers API calls, signed-in pages, photos, exports or any other request.
 *
 * Changing /offline.html: put the first 12 characters of its SHA-256 in
 * CACHE_NAME below (pwa-offline.test.ts checks this). The new worker then
 * replaces the old page and deletes every older copy of it. Other caches on
 * this address are left alone.
 * If its <style> changed, also update the style hash in
 * src/lib/security/response-headers.ts (next-config.test.ts checks this).
 *
 * Removing it from every device: keep this file at /sw.js, because browsers
 * only replace a worker that still answers, and replace its contents with:
 *
 *   self.addEventListener("install", () => self.skipWaiting());
 *   self.addEventListener("activate", (event) => event.waitUntil((async () => {
 *     try {
 *       for (const name of await caches.keys()) {
 *         if (name.startsWith("terroir-offline-")) await caches.delete(name);
 *       }
 *     } finally {
 *       await self.registration.unregister();
 *     }
 *   })()));
 *
 * Also remove RegisterOfflinePage from src/app/pilot/layout.tsx, or the next
 * visit registers it again. On one device: browser developer tools,
 * Application, Service workers, Unregister.
 */
const OFFLINE_PAGE = "/offline.html";
const CACHE_PREFIX = "terroir-offline-";
const CACHE_NAME = "terroir-offline-d2d497c35021";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const response = await fetch(OFFLINE_PAGE, { cache: "reload", credentials: "omit" });
    if (!response.ok || response.redirected) throw new Error("The offline page could not be saved.");
    const cache = await caches.open(CACHE_NAME);
    await cache.put(OFFLINE_PAGE, response);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      for (const name of await caches.keys()) {
        if (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) await caches.delete(name);
      }
    } finally {
      await self.clients.claim();
    }
  })());
});

function isPageOpen(request) {
  if (request.method !== "GET" || request.mode !== "navigate" || request.destination !== "document") return false;
  const url = new URL(request.url);
  return url.origin === self.location.origin && !/^\/(api|_next)(\/|$)/i.test(url.pathname);
}

self.addEventListener("fetch", (event) => {
  if (!isPageOpen(event.request)) return;
  event.respondWith((async () => {
    try {
      return await fetch(event.request);
    } catch {
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match(OFFLINE_PAGE)) ?? Response.error();
    }
  })());
});
