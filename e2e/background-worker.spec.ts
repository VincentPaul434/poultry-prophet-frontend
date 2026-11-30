import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import ts from "typescript";

async function setup(page: Page, baseURL: string) {
  await page.goto(`${baseURL}/offline`);
  const dbSource = ts.transpileModule(readFileSync("lib/offline-db.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const swSource = readFileSync("public/sw.js", "utf8");
  await page.addScriptTag({ content: `window.offlineDb={}; (function(exports){${dbSource}})(window.offlineDb);` });
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("poultry-prophet-auth-lock", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("leases");
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => { const tx = db.transaction("leases", "readwrite"); tx.objectStore("leases").put({ owner: null, fence: 0, expiresAt: 0 }, "credentials"); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
    db.close();
  });
  await page.evaluate((source) => {
    const w = window as unknown as { worker: { deliver: () => Promise<void> }; requests: number; pauseVersion: boolean; versionEntered: boolean; resumeVersion: () => void; effects: number; dropFirst: boolean; snapshot?: object; duringCommand?: () => Promise<void>; respondCommand?: (body: { operation: { operationId: string; batchId: number } }) => Promise<Response> };
    w.requests = 0; w.effects = 0; w.pauseVersion = false; w.versionEntered = false; w.dropFirst = false;
    w.snapshot = { workingSet: { userId: 7, farmId: 12, role: "HANDLER", batches: [{ id: 4 }], dashboard: [{ batch: { id: 4 } }], products: [], tasks: [], vaccinationPlans: { 4: [] }, overviews: { 4: { batch: { id: 4 }, recentRecords: [] } }, inputs: { 4: [] }, events: { 4: [{ id: 9, operationId: "11111111-2222-4333-8444-555555555555", eventDate: "2026-11-01", createdAt: "2026-11-01T00:00:00Z" }] } }, reviews: { 4: { population: { totalDeaths: 0 } } }, sessions: {} };
    const fakeSelf = { location: new URL("http://localhost/sw.js?version=test"), addEventListener: () => {}, registration: { sync: { register: async () => {} } } };
    const fakeFetch = async (url: string, options: RequestInit) => {
      if (url.endsWith("/version")) {
        if (w.pauseVersion) { w.versionEntered = true; await new Promise<void>(resolve => { w.resumeVersion = resolve; }); }
        return Response.json({ offlineCapabilities: { commandReceipts: true, schemaReady: true, protocolVersions: [2], vaccinationSchedulePreconditions: true, receiptEntityTypes: ["BATCH_EVENT", "FARM_INPUT", "TASK_STATUS", "SELECTION_SESSION", "SELECTION_SESSION_UPDATE", "VACCINATION_PLAN", "VACCINATION_SCHEDULE", "DAILY_RECORD", "SEX_COMPOSITION"] } });
      }
      w.requests++;
      const body = JSON.parse(String(options.body));
      if (w.duringCommand) await w.duringCommand();
      if (w.respondCommand) return w.respondCommand(body);
      if (w.effects === 0) w.effects++;
      if (w.dropFirst) { w.dropFirst = false; throw new TypeError("Response lost"); }
      return Response.json({ operationId: body.operation.operationId, status: w.requests === 1 ? "APPLIED" : "ALREADY_APPLIED", serverId: 9, serverTime: new Date().toISOString(), snapshot: w.snapshot });
    };
    // Run the real worker source against a controlled transport.
    w.worker = new Function("self", "fetch", `${source}\nreturn { deliver: deliverBackgroundOutbox };`)(fakeSelf, fakeFetch);
  }, swSource);
}

test("a background acknowledgement saves authoritative batch history and totals atomically", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { snapshot: object; worker: { deliver: () => Promise<void> }; offlineDb: {
      saveBatchSnapshots: (u: number, f: number, rows: object[]) => Promise<void>;
      saveDashboardSnapshot: (u: number, f: number, rows: object[]) => Promise<void>;
      saveBatchOverviewSnapshot: (u: number, f: number, row: object) => Promise<void>;
      saveBatchEventSnapshot: (u: number, f: number, b: number, rows: object[]) => Promise<void>;
      getBatchSnapshot: (u: number, f: number, b: number) => Promise<unknown>;
      getDashboardSnapshot: (u: number, f: number) => Promise<unknown>;
      getBatchOverviewSnapshot: (u: number, f: number, b: number) => Promise<unknown>;
      getBatchEventSnapshot: (u: number, f: number, b: number) => Promise<unknown>;
      saveSelectionReviewSnapshot: (u: number, f: number, b: number, payload: object, params: undefined, role: string) => Promise<void>;
      getSelectionReviewSnapshot: (u: number, f: number, b: number, params: undefined, role: string) => Promise<unknown>;
      listOutbox: (u: number, f: number) => Promise<unknown[]>;
    } };
    const db = w.offlineDb, old = { id: 4, currentPopulation: 200 }, batch = { id: 4, currentPopulation: 150 };
    const event = { id: 9, batchId: 4, operationId: "11111111-2222-4333-8444-555555555555", eventDate: "2026-11-01", createdAt: "2026-11-01T00:00:00Z", eventType: "HEALTH_DEATH", affectedCount: 50 };
    await db.saveBatchSnapshots(7, 12, [old]);
    await db.saveDashboardSnapshot(7, 12, [{ batch: old, summary: { totalDeaths: 0 } }]);
    await db.saveBatchOverviewSnapshot(7, 12, { batch: old, recentRecords: [], activeAlerts: [] });
    await db.saveBatchEventSnapshot(7, 12, 4, []);
    await db.saveSelectionReviewSnapshot(7, 12, 4, { population: { totalDeaths: 0 } }, undefined, "HANDLER");
    w.snapshot = { workingSet: { userId: 7, farmId: 12, role: "HANDLER", batches: [batch], dashboard: [{ batch, summary: { totalDeaths: 50 } }], products: [], tasks: [], vaccinationPlans: { 4: [] }, inputs: { 4: [] }, overviews: { 4: { batch, recentRecords: [], activeAlerts: [] } }, events: { 4: [event] } }, reviews: { 4: { population: { totalDeaths: 50 } } }, sessions: {} };
    await w.worker.deliver();
    return { batch: await db.getBatchSnapshot(7, 12, 4), dashboard: await db.getDashboardSnapshot(7, 12), overview: await db.getBatchOverviewSnapshot(7, 12, 4), events: await db.getBatchEventSnapshot(7, 12, 4), review: await db.getSelectionReviewSnapshot(7, 12, 4, undefined, "HANDLER"), pending: await db.listOutbox(7, 12) };
  });
  expect(result).toMatchObject({ batch: { currentPopulation: 150 }, dashboard: [{ batch: { currentPopulation: 150 }, summary: { totalDeaths: 50 } }], overview: { batch: { currentPopulation: 150 } }, events: [{ id: 9, affectedCount: 50 }], review: { population: { totalDeaths: 50 } }, pending: [] });
});

test("a missing authoritative snapshot retains an acknowledged event for retry", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { snapshot: null; worker: { deliver: () => Promise<void> }; offlineDb: { listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>> } };
    w.snapshot = null;
    try { await w.worker.deliver(); } catch { /* Retry when a safe snapshot becomes available. */ }
    return (await w.offlineDb.listOutbox(7, 12)).map(item => item.status);
  });
  expect(result).toEqual(["RETRY_WAIT"]);
});

test("an acknowledgement with another farm's snapshot is retained for retry", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { snapshot: { workingSet: { farmId: number } }; worker: { deliver: () => Promise<void> }; offlineDb: { listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>> } };
    w.snapshot.workingSet.farmId = 13;
    try { await w.worker.deliver(); } catch { /* A response from a different farm is not safe to cache. */ }
    return (await w.offlineDb.listOutbox(7, 12)).map(item => item.status);
  });
  expect(result).toEqual(["RETRY_WAIT"]);
});

test("an event missing from the snapshot stays queued", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { snapshot: { workingSet: { events: Record<string, unknown[]> } }; worker: { deliver: () => Promise<void> }; offlineDb: { listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>> } };
    w.snapshot.workingSet.events["4"] = [];
    try { await w.worker.deliver(); } catch { /* Retry until history contains the confirmed event. */ }
    return (await w.offlineDb.listOutbox(7, 12)).map(item => item.status);
  });
  expect(result).toEqual(["RETRY_WAIT"]);
});

test("a background snapshot does not overwrite a newer foreground batch cache", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { duringCommand: () => Promise<void>; worker: { deliver: () => Promise<void> }; offlineDb: {
      saveBatchSnapshots: (u: number, f: number, batches: object[]) => Promise<void>;
      getBatchSnapshot: (u: number, f: number, b: number) => Promise<unknown>;
      listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>>;
    } };
    w.duringCommand = async () => { await new Promise(resolve => setTimeout(resolve, 20)); await w.offlineDb.saveBatchSnapshots(7, 12, [{ id: 4, currentPopulation: 123 }]); };
    try { await w.worker.deliver(); } catch { /* A concurrent cache write requires a fresh snapshot. */ }
    return { batch: await w.offlineDb.getBatchSnapshot(7, 12, 4), status: (await w.offlineDb.listOutbox(7, 12)).map(item => item.status) };
  });
  expect(result).toEqual({ batch: { id: 4, currentPopulation: 123 }, status: ["RETRY_WAIT"] });
});

test("a same-millisecond foreground cache write keeps the background acknowledgement queued", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { duringCommand: () => Promise<void>; worker: { deliver: () => Promise<void> }; offlineDb: {
      getDashboardSnapshot: (u: number, f: number) => Promise<unknown>; listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>>;
    } };
    const originalNow = Date.now, fixed = Date.now();
    Date.now = () => fixed;
    try {
      w.duringCommand = async () => await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("poultry-prophet-offline-v1"); open.onerror = () => reject(open.error);
        open.onsuccess = () => { const idb = open.result; const tx = idb.transaction("dashboardSnapshots", "readwrite");
          tx.objectStore("dashboardSnapshots").put({ key: "7:12", userId: 7, farmId: 12, items: [{ batch: { id: 4, currentPopulation: 90 } }], savedAt: new Date(fixed).toISOString() });
          tx.oncomplete = () => { idb.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
      });
      try { await w.worker.deliver(); } catch { /* Same-timestamp writes require a fresh reconciliation. */ }
      return { dashboard: await w.offlineDb.getDashboardSnapshot(7, 12), status: (await w.offlineDb.listOutbox(7, 12)).map(item => item.status) };
    } finally { Date.now = originalNow; }
  });
  expect(result).toEqual({ dashboard: [{ batch: { id: 4, currentPopulation: 90 } }], status: ["RETRY_WAIT"] });
});

test("a newer foreground review is not replaced by an older background snapshot", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { duringCommand: () => Promise<void>; worker: { deliver: () => Promise<void> }; offlineDb: {
      saveSelectionReviewSnapshot: (u: number, f: number, b: number, payload: object, params: undefined, role: string) => Promise<void>;
      getSelectionReviewSnapshot: (u: number, f: number, b: number, params: undefined, role: string) => Promise<unknown>;
      listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>>;
    } };
    w.duringCommand = async () => { await new Promise(resolve => setTimeout(resolve, 20)); await w.offlineDb.saveSelectionReviewSnapshot(7, 12, 4, { population: { totalDeaths: 99 } }, undefined, "HANDLER"); };
    try { await w.worker.deliver(); } catch { /* Retry with a fresh snapshot. */ }
    return { review: await w.offlineDb.getSelectionReviewSnapshot(7, 12, 4, undefined, "HANDLER"), status: (await w.offlineDb.listOutbox(7, 12)).map(item => item.status) };
  });
  expect(result).toEqual({ review: { population: { totalDeaths: 99 } }, status: ["RETRY_WAIT"] });
});

test("a background product use refreshes stock and product history before clearing the queue", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { snapshot: object; worker: { deliver: () => Promise<void> }; offlineDb: {
      setBackgroundSession: (s: object) => Promise<void>; putOutboxOperation: (o: object) => Promise<void>;
      getFarmProductSnapshots: (u: number, f: number) => Promise<unknown[]>; getOfflineBootstrap: (u: number, f: number) => Promise<unknown>;
      listOutbox: (u: number, f: number) => Promise<unknown[]>;
    } };
    const op = "33333333-2222-4333-8444-555555555555", batch = { id: 4, currentPopulation: 10 };
    await w.offlineDb.setBackgroundSession({ sessionId: "fixture", userId: 7, farmId: 12 });
    await w.offlineDb.putOutboxOperation({ operationId: op, schemaVersion: 1, entityType: "FARM_INPUT", userId: 7, farmId: 12, batchId: 4, payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    w.snapshot = { workingSet: { userId: 7, farmId: 12, role: "HANDLER", batches: [batch], dashboard: [{ batch }], products: [{ id: 8, quantityOnHand: 6 }], tasks: [], vaccinationPlans: { 4: [] }, inputs: { 4: [{ id: 15, operationId: op }] }, overviews: { 4: { batch, recentRecords: [] } }, events: { 4: [] } }, reviews: { 4: { population: { totalDeaths: 0 } } }, sessions: {} };
    await w.worker.deliver();
    return { products: await w.offlineDb.getFarmProductSnapshots(7, 12), bootstrap: await w.offlineDb.getOfflineBootstrap(7, 12), pending: await w.offlineDb.listOutbox(7, 12) };
  });
  expect(result).toMatchObject({ products: [{ quantityOnHand: 6 }], bootstrap: { inputs: { 4: [{ id: 15 }] } }, pending: [] });
});

for (const [label, deletedTaskIds, taskId, expected] of [["matching", [9], 9, []], ["unrelated", [8], 9, ["RETRY_WAIT"]], ["wrong receipt", [8], 8, ["RETRY_WAIT"]]] as const) {
  test(`a ${label} deleted-task acknowledgement is handled safely by the background worker`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("baseURL required");
    await setup(page, baseURL);
    const result = await page.evaluate(async ({ deletedIds, targetTaskId }) => {
      const w = window as unknown as { snapshot: object; worker: { deliver: () => Promise<void> }; offlineDb: {
        setBackgroundSession: (s: object) => Promise<void>; putOutboxOperation: (o: object) => Promise<void>;
        listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>>; getOfflineBootstrap: (u: number, f: number) => Promise<{ tasks: unknown[] } | null>;
      } };
      await w.offlineDb.setBackgroundSession({ sessionId: "fixture", userId: 7, farmId: 12 });
      await w.offlineDb.putOutboxOperation({ operationId: "11111111-2222-4333-8444-555555555555", schemaVersion: 1,
        entityType: "TASK_STATUS", userId: 7, farmId: 12, batchId: 0, payload: { taskId: targetTaskId, status: "COMPLETED" },
        occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
      w.snapshot = { workingSet: { userId: 7, farmId: 12, role: "HANDLER", batches: [], dashboard: [], products: [], tasks: [], vaccinationPlans: {}, overviews: {}, events: {}, inputs: {} }, reviews: {}, sessions: {}, deletedTaskIds: deletedIds };
      try { await w.worker.deliver(); } catch { /* Unmatched acknowledgements must be retained for retry. */ }
      return { statuses: (await w.offlineDb.listOutbox(7, 12)).map(item => item.status), tasks: (await w.offlineDb.getOfflineBootstrap(7, 12))?.tasks };
    }, { deletedIds: deletedTaskIds, targetTaskId: taskId });
    expect(result.statuses).toEqual(expected);
    if (label === "matching") expect(result.tasks).toEqual([]);
  });
}

test("a background task completion updates the offline task list before clearing the queue", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { snapshot: object; worker: { deliver: () => Promise<void> }; offlineDb: {
      setBackgroundSession: (s: object) => Promise<void>; putOutboxOperation: (o: object) => Promise<void>;
      getOfflineBootstrap: (u: number, f: number) => Promise<unknown>; listOutbox: (u: number, f: number) => Promise<unknown[]>;
    } };
    const op = "44444444-2222-4333-8444-555555555555";
    await w.offlineDb.setBackgroundSession({ sessionId: "fixture", userId: 7, farmId: 12 });
    await w.offlineDb.putOutboxOperation({ operationId: op, schemaVersion: 1, entityType: "TASK_STATUS", userId: 7, farmId: 12, batchId: 0, payload: { taskId: 8, status: "COMPLETED" }, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    w.snapshot = { workingSet: { userId: 7, farmId: 12, role: "HANDLER", batches: [], dashboard: [], products: [], tasks: [{ id: 8, status: "COMPLETED" }], vaccinationPlans: {}, inputs: {}, overviews: {}, events: {} }, reviews: {}, sessions: {} };
    await w.worker.deliver();
    return { bootstrap: await w.offlineDb.getOfflineBootstrap(7, 12), pending: await w.offlineDb.listOutbox(7, 12) };
  });
  expect(result).toMatchObject({ bootstrap: { tasks: [{ id: 8, status: "COMPLETED" }] }, pending: [] });
});

for (const type of ["VACCINATION_PLAN", "VACCINATION_SCHEDULE", "DAILY_RECORD", "SEX_COMPOSITION", "SELECTION_SESSION"] as const) {
  test(`a background ${type} acknowledgement saves the relevant working set`, async ({ page, baseURL }) => {
    if (!baseURL) throw new Error("baseURL required");
    await setup(page, baseURL);
    const result = await page.evaluate(async (entityType) => {
      const w = window as unknown as { snapshot: object; worker: { deliver: () => Promise<void> }; offlineDb: {
        setBackgroundSession: (s: object) => Promise<void>; putOutboxOperation: (o: object) => Promise<void>;
        getOfflineBootstrap: (u: number, f: number) => Promise<unknown>; getSelectionSessionSnapshot: (u: number, f: number, b: number) => Promise<unknown>;
        listOutbox: (u: number, f: number) => Promise<unknown[]>;
      } };
      const op = "55555555-2222-4333-8444-555555555555", batch = { id: 4, currentPopulation: 10 };
      await w.offlineDb.setBackgroundSession({ sessionId: "fixture", userId: 7, farmId: 12 });
      await w.offlineDb.putOutboxOperation({ operationId: op, schemaVersion: 1, entityType, userId: 7, farmId: 12, batchId: 4, payload: { planId: 22 }, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
      w.snapshot = { workingSet: { userId: 7, farmId: 12, role: "MANAGER", batches: [batch], dashboard: [{ batch }], products: [], tasks: [], vaccinationPlans: { 4: [{ id: 22, status: "COMPLETED" }] }, inputs: { 4: [] }, overviews: { 4: { batch, recentRecords: [{ id: 9 }] } }, events: { 4: [] } }, reviews: { 4: { population: {}, sexComposition: { maleCount: 4 } } }, sessions: { 4: [{ id: 9 }] } };
      await w.worker.deliver();
      return { bootstrap: await w.offlineDb.getOfflineBootstrap(7, 12), pending: await w.offlineDb.listOutbox(7, 12), sessions: await w.offlineDb.getSelectionSessionSnapshot(7, 12, 4) };
    }, type);
    expect(result.pending).toEqual([]);
    expect(result.bootstrap).toMatchObject({ vaccinationPlans: { 4: [{ id: 22, status: "COMPLETED" }] }, overviews: { 4: { recentRecords: [{ id: 9 }] } } });
    expect(result.sessions).toMatchObject([{ id: 9 }]);
  });
}

async function seed(page: Page) {
  await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: { setBackgroundSession: (scope: object | null) => Promise<void>; putOutboxOperation: (value: object) => Promise<void> } }).offlineDb;
    await db.setBackgroundSession({ sessionId: "fixture", userId: 7, farmId: 12 });
    await db.putOutboxOperation({ operationId: "11111111-2222-4333-8444-555555555555", schemaVersion: 1, entityType: "BATCH_EVENT", userId: 7, farmId: 12, batchId: 4, payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
  });
}

test("background worker retains uncertain sends and retries without applying twice", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { worker: { deliver: () => Promise<void> }; requests: number; effects: number; dropFirst: boolean; offlineDb: { listOutbox: (u: number, f: number) => Promise<Array<{ operationId: string; status: string }>>; updateOutboxOperation: (id: string, patch: object) => Promise<void> } };
    w.dropFirst = true;
    try { await w.worker.deliver(); } catch { /* The browser should retry after a lost response. */ }
    const before = await w.offlineDb.listOutbox(7, 12);
    await w.offlineDb.updateOutboxOperation(before[0].operationId, { status: "PENDING", nextAttemptAt: undefined });
    await w.worker.deliver();
    return { before: before.map(x => x.status), remaining: await w.offlineDb.listOutbox(7, 12), requests: w.requests, effects: w.effects };
  });
  expect(result).toEqual({ before: ["RETRY_WAIT"], remaining: [], requests: 2, effects: 1 });
});

test("a sign-out fence stops a claimed background record before dispatch", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  await page.evaluate(() => {
    const w = window as unknown as { worker: { deliver: () => Promise<void> }; pauseVersion: boolean; finished: boolean };
    w.pauseVersion = true; void w.worker.deliver().then(() => { w.finished = true; });
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { versionEntered: boolean }).versionEntered)).toBe(true);
  await page.evaluate(async () => { const w = window as unknown as { offlineDb: { setBackgroundSession: (v: null) => Promise<void> }; resumeVersion: () => void }; await w.offlineDb.setBackgroundSession(null); w.resumeVersion(); });
  await expect.poll(() => page.evaluate(() => (window as unknown as { finished: boolean }).finished)).toBe(true);
  const result = await page.evaluate(async () => { const w = window as unknown as { requests: number; offlineDb: { listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>> } }; return { requests: w.requests, statuses: (await w.offlineDb.listOutbox(7, 12)).map(x => x.status) }; });
  expect(result).toEqual({ requests: 0, statuses: ["PENDING"] });
});

test("an abandoned credential lease prevents background dispatch", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { worker: { deliver: () => Promise<void> }; requests: number; offlineDb: { listOutbox: (u: number, f: number) => Promise<Array<{ status: string }>> } };
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("poultry-prophet-auth-lock", 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    await new Promise<void>((resolve, reject) => { const tx = db.transaction("leases", "readwrite"); tx.objectStore("leases").put({ owner: "closed-tab", fence: 2, expiresAt: 0 }, "credentials"); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }); db.close();
    let rejected = false; try { await w.worker.deliver(); } catch { rejected = true; }
    return { rejected, requests: w.requests, statuses: (await w.offlineDb.listOutbox(7, 12)).map(x => x.status) };
  });
  expect(result).toEqual({ rejected: true, requests: 0, statuses: ["PENDING"] });
});

test("a background selection acknowledgement updates the saved snapshot", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { snapshot: object; worker: { deliver: () => Promise<void> }; offlineDb: {
      setBackgroundSession: (scope: object) => Promise<void>; putOutboxOperation: (value: object) => Promise<void>;
      saveSelectionSessionSnapshot: (u: number, f: number, b: number, rows: object[]) => Promise<void>;
      getSelectionSessionSnapshot: (u: number, f: number, b: number) => Promise<Array<{ id: number; evaluatedCount: number; sourceDataAcknowledged: boolean }>>;
      listOutbox: (u: number, f: number) => Promise<unknown[]>;
    } };
    const db = w.offlineDb;
    await db.setBackgroundSession({ sessionId: "fixture", userId: 7, farmId: 12 });
    await db.saveSelectionSessionSnapshot(7, 12, 4, [{ id: 9, selectionDate: "2026-11-01", createdAt: "2026-11-01T00:00:00Z", evaluatedCount: 5, acceptedCount: 3, sourceDataAcknowledged: true }]);
    await db.putOutboxOperation({ operationId: "22222222-2222-4333-8444-555555555555", schemaVersion: 1, entityType: "SELECTION_SESSION_UPDATE", userId: 7, farmId: 12, batchId: 4, payload: { sessionId: 9, evaluatedCount: 8, acceptedCount: 4, sourceDataAcknowledged: false }, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    w.snapshot = { workingSet: { userId: 7, farmId: 12, role: "MANAGER", batches: [{ id: 4 }], dashboard: [{ batch: { id: 4 } }], products: [], tasks: [], vaccinationPlans: { 4: [] }, inputs: { 4: [] }, overviews: { 4: { batch: { id: 4 }, recentRecords: [] } }, events: { 4: [] } }, reviews: { 4: { population: { totalDeaths: 0 } } }, sessions: { 4: [{ id: 9, selectionDate: "2026-11-01", createdAt: "2026-11-01T00:00:00Z", evaluatedCount: 8, sourceDataAcknowledged: false }] } };
    await w.worker.deliver();
    return { snapshot: await db.getSelectionSessionSnapshot(7, 12, 4), pending: await db.listOutbox(7, 12) };
  });
  expect(result.pending).toEqual([]);
  expect(result.snapshot).toMatchObject([{ id: 9, evaluatedCount: 8, sourceDataAcknowledged: false }]);
});


test("a failed batch does not block an independent batch in the same background sync", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await setup(page, baseURL); await seed(page);
  const result = await page.evaluate(async () => {
    const w = window as unknown as { respondCommand: (body: { operation: { operationId: string; batchId: number } }) => Promise<Response>; worker: { deliver: () => Promise<void> }; offlineDb: { putOutboxOperation: (o: object) => Promise<void>; listOutbox: (u: number, f: number) => Promise<Array<{ operationId: string; status: string }>> } };
    const blocked = "11111111-2222-4333-8444-555555555555", other = "22222222-2222-4333-8444-555555555555", sameBatch = "33333333-2222-4333-8444-555555555555";
    const event = { id: 9, operationId: other, eventDate: "2026-11-01", createdAt: "2026-11-01T00:00:00Z" }, batch = { id: 5 };
    for (const [id, batchId] of [[other, 5], [sameBatch, 4]] as const) await w.offlineDb.putOutboxOperation({ operationId: id, schemaVersion: 1, entityType: "BATCH_EVENT", userId: 7, farmId: 12, batchId, payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    w.respondCommand = async body => body.operation.operationId === blocked ? new Response("temporarily unavailable", { status: 503 }) : Response.json({ operationId: other, status: "APPLIED", serverId: 9, snapshot: { workingSet: { userId: 7, farmId: 12, role: "HANDLER", batches: [batch], dashboard: [], products: [], tasks: [], vaccinationPlans: { 5: [] }, overviews: { 5: { batch, recentRecords: [] } }, inputs: { 5: [] }, events: { 5: [event] } }, reviews: { 5: { population: { totalDeaths: 0 } } }, sessions: {} } });
    try { await w.worker.deliver(); } catch { /* Browser must retry the failed batch. */ }
    return (await w.offlineDb.listOutbox(7, 12)).map(x => ({ id: x.operationId, status: x.status }));
  });
  expect(result).toEqual([{ id: "11111111-2222-4333-8444-555555555555", status: "RETRY_WAIT" }, { id: "33333333-2222-4333-8444-555555555555", status: "PENDING" }]);
});
