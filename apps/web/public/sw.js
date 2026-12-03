/*
 * Tapserve service worker: keeps the POS usable when the internet drops.
 * - App code (/_next/static) is cached on first use and served from cache afterwards.
 * - Pages are fetched from the network first; the last good copy of each work screen
 *   (POS, orders, tables, kitchen) is kept, so it still opens offline.
 * - Right after sign-in the app asks for its work screens to be saved ("warm"), together with the
 *   code files each one needs, so a device that has never opened a screen still has it offline.
 * - Orders and sales taken offline are queued in IndexedDB by the page itself and sent on reconnect.
 * Nothing is cached for public receipts, and caches are cleared on log-out.
 */
const VERSION = "tapserve-v6";
const STATIC = `${VERSION}-static`;
const PAGES = `${VERSION}-pages`;
const WORK_SCREENS = /^\/(am|en)\/(pos|orders|tables|kitchen|dashboard|hotel|housekeeping)(\/|$)/;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC).then((c) => c.addAll(["/offline.html", "/icon.svg"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "logout") event.waitUntil(caches.delete(PAGES));
  if (event.data && event.data.type === "warm" && Array.isArray(event.data.urls)) event.waitUntil(warm(event.data.urls));
});

/** Saves the code files a page needs (scripts, styles, fonts) so it also works, not just shows, offline. */
async function cacheAssets(html) {
  const cache = await caches.open(STATIC);
  // Pages name some files with raw brackets ("[locale]"), but the browser asks for them encoded
  // ("%5Blocale%5D"); save them under the address the browser will actually request.
  const encode = (path) => path.replace(/\[/g, "%5B").replace(/\]/g, "%5D");
  // Script tags name files as "/_next/static/…"; the page data names code loaded later as "static/chunks/…".
  const found = html.match(/(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s<>]+/g) || [];
  const assets = [...new Set(found.map((p) => encode(p.startsWith("/_next/") ? p : `/_next/${p}`)))];
  await Promise.all(assets.map(async (path) => {
    if (await cache.match(path)) return;
    try {
      const res = await fetch(path);
      if (res.ok) await cache.put(path, res);
    } catch {
      // Offline again: the rest is saved next time.
    }
  }));
}

let lastWarm = 0;
async function warm(urls) {
  if (Date.now() - lastWarm < 5 * 60_000) return; // at most every 5 minutes once it has worked
  const pages = await caches.open(PAGES);
  for (const path of urls) {
    if (typeof path !== "string" || !WORK_SCREENS.test(path)) continue;
    try {
      const res = await fetch(path, { credentials: "same-origin" });
      if (!res.ok || res.redirected) continue;
      await pages.put(path, res.clone());
      lastWarm = Date.now();
      await cacheAssets(await res.text());
    } catch {
      return; // the connection dropped; stop for now
    }
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // server actions and form posts always go to the network
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/icon.svg") {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(STATIC).then((c) => c.put(req, copy));
        }
        return res;
      })),
    );
    return;
  }

  if (req.mode === "navigate") {
    const cacheable = WORK_SCREENS.test(url.pathname);
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (cacheable && res.ok && !res.redirected) {
            const copy = res.clone();
            const text = res.clone();
            event.waitUntil(caches.open(PAGES).then((c) => c.put(url.pathname, copy))
              .then(() => text.text()).then(cacheAssets));
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(PAGES);
          const locale = url.pathname.split("/")[1] === "en" ? "en" : "am";
          return (await cache.match(url.pathname))
            || (await cache.match(`/${locale}/pos`))
            || (await caches.match("/offline.html"));
        }),
    );
  }
});
