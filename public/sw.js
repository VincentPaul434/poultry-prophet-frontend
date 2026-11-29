const VERSION = new URL(self.location.href).searchParams.get("version") || "legacy-v7";
const CACHE_PREFIX = "poultry-prophet-shell-";
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
const OFFLINE_URL = "/offline";
const MAX_PREPARED_BATCHES = 30;
const PREPARATION_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 4000;
const PREPARATION_BUDGET_MS = 20000;
const assetFetches = new Map();

async function withinPreparationDeadline(deadline, run) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Offline preparation timed out");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(REQUEST_TIMEOUT_MS, remaining));
  try { return await run(controller.signal); }
  finally { clearTimeout(timer); }
}

function batchRoute(pathname) {
  const match = pathname.match(/^\/batches\/([1-9]\d*)(?:\/(data-entry|selection))?\/?$/);
  if (!match || !Number.isSafeInteger(Number(match[1]))) return null;
  return { id: match[1], page: match[2] || "" };
}

function isImmutableAsset(url) {
  return url.pathname.startsWith("/_next/static/") && /(?:^|[\/.-])[a-f0-9]{8,}\.[a-z0-9]+$/i.test(url.pathname);
}

async function cacheSuccessfulResponse(request, response) {
  if (response.status !== 200 || response.type === "opaque") return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch {
    // A quota or cache error should not turn a successful network response into a failure.
  }
}

async function prepareAsset(cache, url, deadline) {
  const key = url.href;
  let pending = assetFetches.get(key);
  if (!pending) {
    pending = (async () => {
      if (await cache.match(url)) return;
      await withinPreparationDeadline(deadline, async (signal) => {
        const response = await fetch(url, { cache: "reload", credentials: "omit", redirect: "error", signal });
        if (response.status !== 200 || response.redirected) throw new Error("Offline asset unavailable");
        await cache.put(url, response);
      });
    })();
    assetFetches.set(key, pending);
  }
  try { await pending; }
  finally { if (assetFetches.get(key) === pending) assetFetches.delete(key); }
}

async function precacheAppRoute(cache, path, deadline) {
  try {
    const routeUrl = new URL(path, self.location.origin);
    // Preparation must never cache HTML personalized for a previous account.
    const { response, html } = await withinPreparationDeadline(deadline, async (signal) => {
      const response = await fetch(routeUrl, { cache: "reload", credentials: "omit", redirect: "error", signal });
      if (response.status !== 200 || response.redirected) throw new Error("Offline route unavailable");
      return { response, html: await response.clone().text() };
    });
    const assetUrls = [...html.matchAll(/(?:src|href)=["']([^"']*\/_next\/static\/[^"']+)["']/g)]
      .map((match) => new URL(match[1], self.location.origin))
      .filter((url) => url.origin === self.location.origin && isImmutableAsset(url));

    for (const url of assetUrls) await prepareAsset(cache, url, deadline);
    await cache.put(routeUrl, response);
    return true;
  } catch {
    // Do not advertise a route as prepared when its current-build assets failed.
    return false;
  }
}

async function prepareRememberedBatchRoutes(cache, deadline) {
  // Re-fetch URLs, never HTML or data, from older versions. Batch and event
  // data remain in the separately scoped IndexedDB snapshots and outbox.
  const batches = new Map();
  let truncated = false;
  for (const name of (await caches.keys()).reverse()) {
    if (!name.startsWith(CACHE_PREFIX) || name === CACHE_NAME) continue;
    const prior = await caches.open(name);
    for (const request of (await prior.keys()).reverse()) {
      const url = new URL(request.url);
      if (url.origin !== self.location.origin) continue;
      const route = batchRoute(url.pathname);
      if (!route) continue;
      if (!batches.has(route.id) && batches.size >= MAX_PREPARED_BATCHES) { truncated = true; continue; }
      if (!batches.has(route.id)) batches.set(route.id, new Set(["", "data-entry"]));
      if (route.page) batches.get(route.id).add(route.page);
    }
  }
  const routes = [...batches].flatMap(([id, pages]) => [...pages].map((page) => `/batches/${id}${page ? `/${page}` : ""}`));
  let next = 0;
  let failures = 0;
  const prepareNext = async () => {
    while (next < routes.length) {
      const route = routes[next++];
      if (!await cache.match(new URL(route, self.location.origin)) && !await precacheAppRoute(cache, route, deadline)) failures++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(PREPARATION_CONCURRENCY, routes.length) }, prepareNext));
  return !truncated && failures === 0;
}

async function savePreparationStatus(cache, batchRoutesReady) {
  try {
    const dashboard = await cache.match(new URL('/dashboard', self.location.origin));
    const tasks = await cache.match(new URL('/tasks', self.location.origin));
    await cache.put('/.offline-preparation-status', new Response(JSON.stringify({ complete: Boolean(dashboard && tasks && batchRoutesReady) }), {
      headers: { 'content-type': 'application/json' },
    }));
  } catch {
    // The app treats a missing status as incomplete, including quota failures.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then(async (cache) => {
    const deadline = Date.now() + PREPARATION_BUDGET_MS;
    try {
      await Promise.all([OFFLINE_URL, "/icon.svg"].map((path) => withinPreparationDeadline(deadline, async (signal) => {
        const response = await fetch(new URL(path, self.location.origin), { cache: "reload", credentials: "omit", redirect: "error", signal });
        if (response.status !== 200 || response.redirected) throw new Error("Required offline asset unavailable");
        await cache.put(path, response);
      })));
    } catch { throw new Error("offline fallback unavailable"); }
    await Promise.all(["/dashboard", "/tasks"].map((path) => precacheAppRoute(cache, path, deadline)));
    await savePreparationStatus(cache, await prepareRememberedBatchRoutes(cache, deadline));
    // Use the browser's waiting lifecycle. Taking over an open document can
    // mix its old Next chunks with a new worker while records are pending.
    // The update activates after all pages controlled by the old worker close.
  }));
});

self.addEventListener("activate", (event) => {
  // A batch might have been opened in an old tab while this worker waited.
  const deadline = Date.now() + PREPARATION_BUDGET_MS;
  event.waitUntil(caches.open(CACHE_NAME).then(async (cache) => {
    await savePreparationStatus(cache, await prepareRememberedBatchRoutes(cache, deadline));
  }).catch(() => {}));
});

// Do not claim existing documents or delete other deployments' caches here.
// An old document may still require its own assets. Cache retirement requires
// a separate readiness/retention protocol; it must never touch the outbox.

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate" || !isImmutableAsset(url)) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: "no-cache" });
        await cacheSuccessfulResponse(request, response);
        return response;
      } catch {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) return cached;
        // Logging origins are client-side query state; use only this version's
        // canonical batch HTML when an exact navigation URL was not cached.
        if (request.mode === "navigate" && batchRoute(url.pathname)) {
          const canonical = await cache.match(new URL(url.pathname.replace(/\/$/, ""), self.location.origin));
          if (canonical) return canonical;
        }
        if (request.mode === "navigate") return cache.match(OFFLINE_URL);
        throw new TypeError("Network unavailable and no cached response exists.");
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    await cacheSuccessfulResponse(request, response);
    return response;
  })());
});
