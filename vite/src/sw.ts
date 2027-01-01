/** What the service worker is built from */
export interface WorkerSettings {
  /** The app's base path, `/` or `/sub/` */
  base: string;
  /** The cache's name: changes with any precached file */
  cache: string;
  /** Paths under `base` to cache at install: the app shell */
  precache: string[];
  /** Navigations to unknown paths get the cached `index.html` */
  spa: boolean;
  /** Notification title when a push names no sender or app */
  name: string;
  /** Path under `base` of the notification icon */
  icon: string;
}

/**
 * The service worker's source. Installs the app shell, serves it cache-first
 * (the app starts offline), the offline page for uncached pages without a
 * connection, shows Bazaar's pushes. A new version waits until the page says
 * `SKIP_WAITING` (the update prompt) or every tab is closed
 */
export function serviceWorker(s: WorkerSettings): string {
  return `// Made by @bzr/vite
const BASE = ${JSON.stringify(s.base)};
const CACHE = ${JSON.stringify(s.cache)};
const PRECACHE = ${JSON.stringify(s.precache)};
const SPA = ${JSON.stringify(s.spa)};
const NAME = ${JSON.stringify(s.name)};
const ICON = BASE + ${JSON.stringify(s.icon)};
const url = (path) => new URL(BASE + path, self.location.origin).href;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(PRECACHE.map((p) => new Request(url(p), { cache: "reload" }))),
      ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("bzr-precache-") && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const at = new URL(req.url);
  if (at.origin !== self.location.origin || !at.pathname.startsWith(BASE)) return;
  const path = at.pathname.slice(BASE.length);
  if (req.mode === "navigate") {
    event.respondWith(navigate(req, path));
    return;
  }
  if (PRECACHE.includes(path)) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => (await cache.match(url(path))) ?? fetch(req)),
    );
  }
});

/** The page itself, its index.html, or the app's; else the network; else the offline page */
async function navigate(req, path) {
  const cache = await caches.open(CACHE);
  const candidates = path === "" || path.endsWith("/")
    ? [path + "index.html"]
    : [path, path + "/index.html"];
  if (SPA) candidates.push("index.html");
  for (const c of candidates) {
    if (!PRECACHE.includes(c)) continue;
    const hit = await cache.match(url(c));
    if (hit) return hit;
  }
  try {
    return await fetch(req);
  } catch {
    return (await cache.match(url("offline.html"))) ?? Response.error();
  }
}

// Bazaar's push notifications (bzr.notifications.push.enable())
self.addEventListener("push", (event) => {
  const n = event.data ? event.data.json() : {};
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      await self.registration.showNotification(n.senderName ?? n.appName ?? NAME, {
        body: n.message,
        // One per chat, post, …: a newer one replaces it without a new alert
        tag: n.path ?? n.id,
        // No sound while the user is in the app, which shows it itself
        silent: windows.some((w) => w.focused),
        icon: ICON,
        data: { path: n.path ?? "" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = String(event.notification.data?.path ?? "").replace(/^\\/+/, "");
  const target = url(path);
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const tab = open.find((c) => c.url.startsWith(url("")));
      if (tab) {
        await tab.focus();
        // Refused for a tab this service worker doesn't control yet
        return tab.navigate(target).catch(() => self.clients.openWindow(target));
      }
      return self.clients.openWindow(target);
    })(),
  );
});
`;
}
