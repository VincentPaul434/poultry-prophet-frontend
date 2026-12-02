const VERSION = new URL(self.location.href).searchParams.get("version") || "legacy-v7";
const CACHE_PREFIX = "poultry-prophet-shell-";
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
const OFFLINE_URL = "/offline";
const MAX_PREPARED_BATCHES = 30;
const PREPARATION_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 4000;
const PREPARATION_BUDGET_MS = 20000;
const assetFetches = new Map();
const visitedRoutePreparations = new Map();

async function withinPreparationDeadline(deadline, run) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Offline preparation timed out");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(REQUEST_TIMEOUT_MS, remaining));
  try { return await run(controller.signal); }
  finally { clearTimeout(timer); }
}

// Match the foreground history order before trimming the background snapshot.
function compareBatchEvents(a, b) {
  const left = a.occurredAt ?? a.createdAt;
  const right = b.occurredAt ?? b.createdAt;
  return b.eventDate.localeCompare(a.eventDate)
    || Date.parse(right) - Date.parse(left)
    || Number(right?.match(/\.\d+/)?.[0] ?? 0) - Number(left?.match(/\.\d+/)?.[0] ?? 0)
    || b.id - a.id;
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

async function hasOnlySafeClients(clientId) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return clientId ? windows.length === 1 && windows[0].id === clientId : windows.length === 0;
}

function registeredCacheNames() {
  const names = new Set([CACHE_NAME]);
  for (const worker of [self.registration.active, self.registration.waiting, self.registration.installing]) {
    if (!worker) continue;
    const script = new URL(worker.scriptURL);
    const version = script.searchParams.get("version");
    if (script.origin !== self.location.origin || script.pathname !== "/sw.js" || !version) return null;
    names.add(`${CACHE_PREFIX}${version}`);
  }
  return names;
}

async function retireOldShellCaches(cache, clientId = null) {
  try {
    const status = await cache.match("/.offline-preparation-status");
    if (!status || (await status.json()).complete !== true || !await hasOnlySafeClients(clientId)) return;
    const names = await caches.keys();
    const protectedNames = registeredCacheNames();
    if (!protectedNames) return;
    const old = names.filter(name => name.startsWith(CACHE_PREFIX) && !protectedNames.has(name));
    // Keep one previous shell as a fallback and to preserve recently visited routes.
    if (old.length) protectedNames.add(old[old.length - 1]);
    for (const name of old) {
      if (protectedNames.has(name)) continue;
      // A newly opened page or a concurrent worker update defers cleanup.
      if (!await hasOnlySafeClients(clientId)) return;
      const currentWorkers = registeredCacheNames();
      if (!currentWorkers) return;
      if (!currentWorkers.has(name)) await caches.delete(name);
    }
  } catch {
    // Unknown client state or storage errors fail closed; no records are deleted.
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
    await retireOldShellCaches(cache);
  }).catch(() => {}));
});

self.addEventListener("message", (event) => {
  if (event.data?.version !== VERSION || !event.source?.id) return;
  if (event.data.type === "RETIRE_OLD_SHELL_CACHES") {
    // An open current-build page can retry retirement once all other pages close.
    // IndexedDB snapshots and the outbox are never part of shell-cache cleanup.
    event.waitUntil(caches.open(CACHE_NAME).then(cache => retireOldShellCaches(cache, event.source.id)));
    return;
  }
  if (event.data.type !== "PREPARE_VISITED_BATCH_ROUTE" || event.source.type !== "window"
      || new URL(event.source.url).origin !== self.location.origin || typeof event.data.path !== "string") return;
  const route = batchRoute(event.data.path);
  if (!route) return;

  const path = `/batches/${route.id}${route.page ? `/${route.page}` : ""}`;
  let preparation = visitedRoutePreparations.get(path);
  if (!preparation) {
    preparation = caches.open(CACHE_NAME).then(async (cache) => {
      if (!await cache.match(path)) await precacheAppRoute(cache, path, Date.now() + PREPARATION_BUDGET_MS);
    }).finally(() => visitedRoutePreparations.delete(path));
    visitedRoutePreparations.set(path, preparation);
  }
  event.waitUntil(preparation);
});

// Background delivery must share both the foreground queue lease and the
// credential lock. No bearer or refresh token is stored in worker storage.
const BACKGROUND_SYNC_TAG = "poultry-prophet-outbox-v1";
self.addEventListener("sync", (event) => {
  if (event.tag === BACKGROUND_SYNC_TAG) event.waitUntil(deliverBackgroundOutbox());
});

async function openBackgroundDatabase(name, version) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = () => { request.transaction.abort(); };
    request.onerror = () => reject(request.error || new Error("Offline storage unavailable"));
    request.onblocked = () => reject(new Error("Offline storage blocked"));
    request.onsuccess = () => resolve(request.result);
  });
}

function backgroundRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Offline storage unavailable"));
  });
}

const SYNC_HISTORY_LIMIT = 40;
function syncHistoryKey(userId, farmId) { return `syncHistory:${userId}:${farmId}`; }
function mergeSyncHistory(entries, update) {
  const merged = new Map((entries || []).map(entry => [entry.operationId, entry]));
  const previous = merged.get(update.operationId);
  merged.set(update.operationId, { ...previous, ...update, queuedAt: previous?.queuedAt || update.queuedAt, occurredAt: previous?.occurredAt || update.occurredAt });
  return [...merged.values()].sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)).slice(0, SYNC_HISTORY_LIMIT);
}
function syncHistoryEntry(item, status, updatedAt, lastErrorMessage) {
  return { operationId: item.operationId, entityType: item.entityType, batchId: item.batchId, occurredAt: item.occurredAt, queuedAt: item.queuedAt, updatedAt, status, ...(lastErrorMessage ? { lastErrorMessage } : {}) };
}

function backgroundTransaction(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = tx.onerror = () => reject(tx.error || new Error("Offline storage transaction failed"));
  });
}

async function backgroundScope(db) {
  const tx = db.transaction("syncMeta", "readonly");
  const done = backgroundTransaction(tx);
  const marker = await backgroundRequest(tx.objectStore("syncMeta").get("backgroundSession"));
  await done;
  const scope = marker?.value;
  if (!scope || typeof scope.sessionId !== "string" || !Number.isSafeInteger(scope.userId) || scope.userId <= 0
      || !Number.isSafeInteger(scope.farmId) || scope.farmId <= 0) return null;
  return scope;
}

async function backgroundClaim(db, scope, owner, deferredBatches = new Set()) {
  const tx = db.transaction("outbox", "readwrite");
  const done = backgroundTransaction(tx);
  const store = tx.objectStore("outbox");
  const items = await backgroundRequest(store.index("byUserFarm").getAll([scope.userId, scope.farmId]));
  const heads = new Map();
  for (const item of items.sort((a, b) => a.sequence - b.sequence)) {
    if (item.status !== "ARCHIVED" && !heads.has(item.batchId)) heads.set(item.batchId, item);
  }
  const now = Date.now();
  const item = [...heads.values()].find(value => !deferredBatches.has(value.batchId) && (value.status === "PENDING"
    || (value.status === "RETRY_WAIT" && (!value.nextAttemptAt || Date.parse(value.nextAttemptAt) <= now))
    || (value.status === "SYNCING" && (!value.leaseUntil || value.leaseUntil <= now))));
  if (item) store.put({ ...item, status: "SYNCING", leaseOwner: owner, leaseUntil: now + 60000, lastAttemptAt: new Date(now).toISOString() });
  await done;
  return { item: item || null, retryWaiting: [...heads.values()].some(value => value.status === "RETRY_WAIT" || value.status === "SYNCING") };
}

function backgroundSnapshotIsComplete(item, result) {
  const snapshot = result?.snapshot, data = snapshot?.workingSet;
  if (!data || data.userId !== item.userId || data.farmId !== item.farmId || !["MANAGER", "HANDLER"].includes(data.role)
      || !Array.isArray(data.batches) || !Array.isArray(data.dashboard) || !Array.isArray(data.products) || !Array.isArray(data.tasks)
      || !data.events || !data.inputs || !data.overviews || !data.vaccinationPlans || !snapshot.reviews || !snapshot.sessions) return false;
  const key = String(item.batchId);
  if (item.batchId > 0 && (!data.batches.some(batch => batch.id === item.batchId) || !data.overviews[key]
      || !Array.isArray(data.events[key]) || !Array.isArray(data.inputs[key]) || !Array.isArray(data.vaccinationPlans[key])
      || !snapshot.reviews[key])) return false;
  if (item.entityType === "BATCH_EVENT" && !data.events[key].some(event => event.operationId === item.operationId)) return false;
  if (item.entityType === "FARM_INPUT" && !data.inputs[key].some(input => input.operationId === item.operationId)) return false;
  if (item.entityType === "TASK_STATUS") {
    const taskId = Number(item.payload.taskId);
    const wasDeleted = Number.isSafeInteger(taskId) && taskId > 0 && result.serverId === taskId
      && Array.isArray(snapshot.deletedTaskIds) && snapshot.deletedTaskIds.includes(taskId);
    if (!data.tasks.some(task => task.id === taskId) && !wasDeleted) return false;
  }
  if (item.entityType === "VACCINATION_PLAN" && !data.vaccinationPlans[key].some(plan => plan.id === Number(item.payload.planId))) return false;
  if (item.entityType === "DAILY_RECORD" && (!result.serverId || !data.overviews[key].recentRecords?.some(record => record.id === result.serverId))) return false;
  if ((item.entityType === "SELECTION_SESSION" || item.entityType === "SELECTION_SESSION_UPDATE")
      && (!result.serverId || !snapshot.sessions[key]?.some(session => session.id === result.serverId))) return false;
  if (item.entityType === "SEX_COMPOSITION" && !snapshot.reviews[key]?.sexComposition) return false;
  return true;
}

async function backgroundSettle(db, item, owner, patch, result, requestStartedAt) {
  if (!patch && !backgroundSnapshotIsComplete(item, result)) throw new Error("The server did not provide a complete, scoped working set");
  const stores = patch ? ["outbox", "syncMeta"] : ["outbox", "syncMeta", "batchSnapshots", "dashboardSnapshots", "batchOverviewSnapshots", "batchEventSnapshots", "fieldBootstrapSnapshots", "productSnapshots", "selectionSessionSnapshots"];
  const tx = db.transaction(stores, "readwrite");
  const done = backgroundTransaction(tx);
  const store = tx.objectStore("outbox");
  const metadata = tx.objectStore("syncMeta");
  const existing = await backgroundRequest(store.get(item.operationId));
  if (existing?.status === "SYNCING" && existing.leaseOwner === owner) {
    if (patch) {
      const updated = { ...existing, ...patch, leaseOwner: undefined, leaseUntil: undefined };
      store.put(updated);
      const history = await backgroundRequest(metadata.get(syncHistoryKey(item.userId, item.farmId)));
      const status = ["PENDING", "SYNCING", "RETRY_WAIT"].includes(updated.status) ? "PENDING" : "FAILED";
      metadata.put({ key: syncHistoryKey(item.userId, item.farmId), entries: mergeSyncHistory(history?.entries, syncHistoryEntry(updated, status, new Date().toISOString(), updated.lastErrorMessage)) });
    }
    else {
      const data = result.snapshot.workingSet, farmKey = `${item.userId}:${item.farmId}`;
      const [batchRows, dashboard, product, overviews, events, field, meta, sessions] = await Promise.all([
        backgroundRequest(tx.objectStore("batchSnapshots").getAll()),
        backgroundRequest(tx.objectStore("dashboardSnapshots").get(farmKey)),
        backgroundRequest(tx.objectStore("productSnapshots").get(farmKey)),
        backgroundRequest(tx.objectStore("batchOverviewSnapshots").getAll()),
        backgroundRequest(tx.objectStore("batchEventSnapshots").getAll()),
        backgroundRequest(tx.objectStore("fieldBootstrapSnapshots").get(farmKey)),
        backgroundRequest(tx.objectStore("syncMeta").getAll()),
        backgroundRequest(tx.objectStore("selectionSessionSnapshots").getAll()),
      ]);
      const same = value => value.userId === item.userId && value.farmId === item.farmId;
      const prefix = `review:${farmKey}:`;
      if ([...batchRows.filter(same), ...overviews.filter(same), ...events.filter(same), ...sessions.filter(same),
          ...meta.filter(value => value.key.startsWith(prefix)), dashboard, product].some(value =>
            value && (value.requestedAt ?? Date.parse(value.savedAt)) >= requestStartedAt)
          || (field && Math.max(field.bootstrapRequestedAt ?? Date.parse(field.savedAt),
            field.tasksRequestedAt ?? Date.parse(field.savedAt)) >= requestStartedAt)) {
        tx.abort(); await done.catch(() => {}); throw new Error("A newer local snapshot needs reconciliation");
      }
      const savedAt = new Date().toISOString(), scope = { userId: item.userId, farmId: item.farmId, savedAt };
      tx.objectStore("fieldBootstrapSnapshots").put({ key: farmKey, ...scope, data });
      tx.objectStore("productSnapshots").put({ key: farmKey, ...scope, products: data.products });
      tx.objectStore("dashboardSnapshots").put({ key: farmKey, ...scope, items: data.dashboard });
      for (const batch of data.batches) tx.objectStore("batchSnapshots").put({ key: `${farmKey}:${batch.id}`, ...scope, batch });
      for (const [batchId, overview] of Object.entries(data.overviews)) tx.objectStore("batchOverviewSnapshots").put({ key: `${farmKey}:${batchId}`, ...scope, batchId: Number(batchId), overview });
      for (const [batchId, rows] of Object.entries(data.events)) {
        const old = events.find(value => same(value) && value.batchId === Number(batchId));
        const merged = new Map((old?.events || []).map(value => [value.id, value]));
        for (const row of rows) merged.set(row.id, row);
        tx.objectStore("batchEventSnapshots").put({ key: `${farmKey}:${batchId}`, ...scope, batchId: Number(batchId),
          events: [...merged.values()].sort(compareBatchEvents).slice(0, 200) });
      }
      for (const row of meta) {
        if (item.batchId > 0 && row.key.startsWith(`${prefix}${item.batchId}:${data.role}:`)) metadata.delete(row.key);
      }
      for (const [batchId, payload] of Object.entries(result.snapshot.reviews)) metadata.put({ key: `review:${farmKey}:${batchId}:${data.role}:[null,null,null]`, payload, savedAt });
      for (const [batchId, values] of Object.entries(result.snapshot.sessions)) tx.objectStore("selectionSessionSnapshots").put({ key: `${farmKey}:${batchId}`, ...scope, batchId: Number(batchId), sessions: values });
      store.delete(item.operationId);
       const history = meta.find(value => value.key === syncHistoryKey(item.userId, item.farmId));
       metadata.put({ key: syncHistoryKey(item.userId, item.farmId), entries: mergeSyncHistory(history?.entries, { ...syncHistoryEntry(item, "SYNCED", savedAt), syncedAt: savedAt }) });
      metadata.put({ key: `lastSuccessfulSync:${farmKey}`, value: savedAt });
      metadata.put({ key: `snapshotFence:${farmKey}`, value: Date.now() });
    }
  }
  await done;
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel("pp-offline-outbox-changed"); channel.postMessage("changed"); channel.close();
  }
}

function backgroundSupported(capability, operation) {
  return capability?.commandReceipts === true && capability.schemaReady === true
    && Array.isArray(capability.protocolVersions) && capability.protocolVersions.includes(2)
    && Array.isArray(capability.receiptEntityTypes) && capability.receiptEntityTypes.includes(operation.entityType)
    && (!(operation.entityType === "VACCINATION_SCHEDULE" && (operation.payload?.action === "REPLACE"
      || (operation.payload?.action === "CREATE_AND_ASSIGN" && operation.payload?.replace === true)))
      || capability.vaccinationSchedulePreconditions === true);
}

async function deliverBackgroundOutbox() {
  if (!navigator.locks?.request) throw new Error("Background credential coordination unavailable");
  return navigator.locks.request("poultry-prophet-auth-refresh", async () => {
    // An abandoned foreground credential lease must never be silently stolen.
    const auth = await openBackgroundDatabase("poultry-prophet-auth-lock", 1);
    try {
      const tx = auth.transaction("leases", "readonly"); const done = backgroundTransaction(tx);
      const lease = await backgroundRequest(tx.objectStore("leases").get("credentials")); await done;
      if (lease?.owner) throw new Error("Credential coordination is busy or abandoned");
    } finally { auth.close(); }
    const db = await openBackgroundDatabase("poultry-prophet-offline-v1", 5);
    try {
      const scope = await backgroundScope(db);
      if (!scope) return;
      const version = await fetch("/api/backend/version", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!version.ok) throw new Error("Server capabilities unavailable");
      const capability = (await version.json()).offlineCapabilities;
      // Preserve ordering within a batch without letting one transient failure
      // prevent ready records for other batches from being attempted.
      const deferredBatches = new Set();
      for (let count = 0; count < 10; count++) {
        const owner = crypto.randomUUID();
        const { item, retryWaiting } = await backgroundClaim(db, scope, owner, deferredBatches);
        if (!item) { if (retryWaiting || deferredBatches.size) throw new Error("A queued record is waiting to retry"); return; }
        const currentScope = await backgroundScope(db);
        if (!currentScope || currentScope.sessionId !== scope.sessionId || currentScope.userId !== scope.userId || currentScope.farmId !== scope.farmId) {
          await backgroundSettle(db, item, owner, { status: "PENDING" });
          return;
        }
        if (!backgroundSupported(capability, item)) {
          await backgroundSettle(db, item, owner, { status: "RETRY_WAIT", nextAttemptAt: new Date(Date.now() + 60000).toISOString(), lastErrorMessage: "The server is not ready for safe background sync." });
          deferredBatches.add(item.batchId);
          continue;
        }
        try {
          const operation = { operationId: item.operationId, schemaVersion: item.schemaVersion, entityType: item.entityType,
            batchId: item.batchId, occurredAt: item.occurredAt, payload: item.payload };
          const requestStartedAt = Date.now();
          const response = await fetch("/api/backend/auth/background-sync", { method: "POST", credentials: "same-origin", cache: "no-store",
            headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedUserId: scope.userId, expectedFarmId: scope.farmId, operation }),
            signal: AbortSignal.timeout(15000) });
          if (response.status === 401 || response.status === 403) {
            await backgroundSettle(db, item, owner, { status: "AUTH_REQUIRED", lastErrorMessage: "Sign in to sync this record." });
            return;
          }
          if (!response.ok) throw new Error("Background request failed");
          const result = await response.json();
          if (result.operationId !== item.operationId || !["APPLIED", "ALREADY_APPLIED", "CONFLICT", "REJECTED", "RETRYABLE"].includes(result.status)) throw new Error("Invalid acknowledgement");
          const requiresServerId = item.entityType === "DAILY_RECORD" || item.entityType === "SELECTION_SESSION" || item.entityType === "SELECTION_SESSION_UPDATE";
          if ((result.status === "APPLIED" || result.status === "ALREADY_APPLIED")
              && (!requiresServerId || (Number.isSafeInteger(result.serverId) && result.serverId > 0))) {
            await backgroundSettle(db, item, owner, null, result, requestStartedAt);
          } else if (result.status === "CONFLICT" || result.status === "REJECTED") {
            await backgroundSettle(db, item, owner, { status: result.status, lastErrorCode: result.status, lastErrorMessage: result.message || "This record needs review." });
          } else {
            await backgroundSettle(db, item, owner, { status: "RETRY_WAIT", attemptCount: item.attemptCount + 1, nextAttemptAt: new Date(Date.now() + 5000).toISOString(), lastErrorMessage: result.message || "This record will retry." });
            throw new Error("Server requested retry");
          }
        } catch {
          await backgroundSettle(db, item, owner, { status: "RETRY_WAIT", attemptCount: item.attemptCount + 1, nextAttemptAt: new Date(Date.now() + 5000).toISOString(), lastErrorMessage: "The server could not confirm this record yet." });
          deferredBatches.add(item.batchId);
        }
      }
      if (deferredBatches.size) throw new Error("A queued record is waiting to retry");
      await self.registration.sync.register(BACKGROUND_SYNC_TAG);
    } finally { db.close(); }
  });
}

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
