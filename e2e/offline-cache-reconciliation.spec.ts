import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import ts from "typescript";

type TestDb = {
  saveBatchSnapshots: (...args: unknown[]) => Promise<unknown>; saveDashboardSnapshot: (...args: unknown[]) => Promise<unknown>;
  saveFarmProductSnapshots: (...args: unknown[]) => Promise<unknown>; putOutboxOperation: (...args: unknown[]) => Promise<unknown>;
  claimOutboxOperations: (...args: unknown[]) => Promise<unknown[]>; commitAcknowledgedOfflineSnapshot: (...args: unknown[]) => Promise<boolean>;
  listOutbox: (...args: unknown[]) => Promise<Array<{ status: string }>>; getBatchSnapshot: (...args: unknown[]) => Promise<unknown>;
  getFarmProductSnapshots: (...args: unknown[]) => Promise<unknown>; getOfflineBootstrap: (...args: unknown[]) => Promise<unknown>;
  getSelectionReviewSnapshot: (...args: unknown[]) => Promise<unknown>; getDashboardSnapshot: (...args: unknown[]) => Promise<unknown>;
  saveSelectionReviewSnapshot: (...args: unknown[]) => Promise<unknown>;
  saveBatchOverviewSnapshot: (...args: unknown[]) => Promise<unknown>; getBatchOverviewSnapshot: (...args: unknown[]) => Promise<unknown>;
  saveBatchEventSnapshot: (...args: unknown[]) => Promise<unknown>; getBatchEventSnapshot: (...args: unknown[]) => Promise<unknown>;
  saveSelectionSessionSnapshot: (...args: unknown[]) => Promise<unknown>; getSelectionSessionSnapshot: (...args: unknown[]) => Promise<unknown>;
};

test.beforeEach(async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("baseURL required");
  await page.goto(`${baseURL}/offline`);
  const source = ts.transpileModule(readFileSync("lib/offline-db.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  await page.addScriptTag({ content: `window.offlineDb={}; (function(exports){${source}})(window.offlineDb);` });
});

test("older and simultaneous cache responses cannot replace independently newer scoped data", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    const user = 7, farm = 12, batchId = 4, newer = Date.now(), older = newer - 100;
    const batch = (count: number, id = batchId) => ({ id, currentPopulation: count });
    const event = (detail: string) => ({ id: 3, eventDate: "2026-11-01", createdAt: "2026-11-01T00:00:00Z", details: detail });
    await db.putOutboxOperation({ operationId: "preserve-pending", schemaVersion: 1, entityType: "TASK_STATUS", userId: user, farmId: farm, batchId: 0, payload: { taskId: 1 }, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    await db.saveDashboardSnapshot(8, farm, [{ batch: batch(777) }], newer);
    const results: Record<string, unknown[]> = {};
    results.batch = [await db.saveBatchSnapshots(user, farm, [batch(90)], newer), await db.saveBatchSnapshots(user, farm, [batch(100), batch(22, 5)], older), await db.saveBatchSnapshots(user, farm, [batch(110)], newer)];
    results.dashboard = [await db.saveDashboardSnapshot(user, farm, [{ batch: batch(90) }], newer), await db.saveDashboardSnapshot(user, farm, [{ batch: batch(100) }], older), await db.saveDashboardSnapshot(user, farm, [{ batch: batch(110) }], newer)];
    results.products = [await db.saveFarmProductSnapshots(user, farm, [{ id: 8, quantityOnHand: 90 }], newer), await db.saveFarmProductSnapshots(user, farm, [{ id: 8, quantityOnHand: 100 }], older), await db.saveFarmProductSnapshots(user, farm, [{ id: 8, quantityOnHand: 110 }], newer)];
    results.overview = [await db.saveBatchOverviewSnapshot(user, farm, { batch: batch(90) }, newer), await db.saveBatchOverviewSnapshot(user, farm, { batch: batch(100) }, older), await db.saveBatchOverviewSnapshot(user, farm, { batch: batch(110) }, newer)];
    results.events = [await db.saveBatchEventSnapshot(user, farm, batchId, [event("new")], newer), await db.saveBatchEventSnapshot(user, farm, batchId, [event("old")], older), await db.saveBatchEventSnapshot(user, farm, batchId, [event("tie")], newer)];
    results.review = [await db.saveSelectionReviewSnapshot(user, farm, batchId, { marker: "new" }, undefined, "HANDLER", newer), await db.saveSelectionReviewSnapshot(user, farm, batchId, { marker: "old" }, undefined, "HANDLER", older), await db.saveSelectionReviewSnapshot(user, farm, batchId, { marker: "tie" }, undefined, "HANDLER", newer)];
    results.sessions = [await db.saveSelectionSessionSnapshot(user, farm, batchId, [{ id: 1, marker: "new" }], newer), await db.saveSelectionSessionSnapshot(user, farm, batchId, [{ id: 1, marker: "old" }], older), await db.saveSelectionSessionSnapshot(user, farm, batchId, [{ id: 1, marker: "tie" }], newer)];
    await db.saveSelectionReviewSnapshot(user, farm, batchId, { marker: "other filter" }, { periodStart: "2026-01-01" }, "HANDLER", older);
    return { results, batch: await db.getBatchSnapshot(user, farm, batchId), untouchedBatch: await db.getBatchSnapshot(user, farm, 5),
      dashboard: await db.getDashboardSnapshot(user, farm), other: await db.getDashboardSnapshot(8, farm), products: await db.getFarmProductSnapshots(user, farm),
      overview: await db.getBatchOverviewSnapshot(user, farm, batchId), events: await db.getBatchEventSnapshot(user, farm, batchId),
      review: await db.getSelectionReviewSnapshot(user, farm, batchId, undefined, "HANDLER"), otherReview: await db.getSelectionReviewSnapshot(user, farm, batchId, { periodStart: "2026-01-01" }, "HANDLER"),
      sessions: await db.getSelectionSessionSnapshot(user, farm, batchId), pending: await db.listOutbox(user, farm) };
  });
  for (const values of Object.values(value.results)) expect(values).toEqual([true, false, false]);
  expect(value).toMatchObject({ batch: { currentPopulation: 90 }, untouchedBatch: { currentPopulation: 22 }, dashboard: [{ batch: { currentPopulation: 90 } }], other: [{ batch: { currentPopulation: 777 } }], products: [{ quantityOnHand: 90 }], overview: { batch: { currentPopulation: 90 } }, events: [{ details: "new" }], review: { marker: "new" }, otherReview: { marker: "other filter" }, sessions: [{ marker: "new" }], pending: [{ operationId: "preserve-pending" }] });
});

test("request-start ordering allows a newer request to finish after an older one", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    const oldStart = Date.now() - 200, newStart = oldStart + 100;
    await db.saveDashboardSnapshot(7, 12, [{ batch: { id: 4, currentPopulation: 100 } }], oldStart);
    const accepted = await db.saveDashboardSnapshot(7, 12, [{ batch: { id: 4, currentPopulation: 90 } }], newStart);
    return { accepted, dashboard: await db.getDashboardSnapshot(7, 12) };
  });
  expect(value).toEqual({ accepted: true, dashboard: [{ batch: { id: 4, currentPopulation: 90 } }] });
});

test("legacy cached rows reject older in-flight reads", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    await db.saveDashboardSnapshot(7, 12, [{ batch: { id: 4, currentPopulation: 90 } }]);
    const startedAt = Date.now() - 1_000;
    const accepted = await db.saveDashboardSnapshot(7, 12, [{ batch: { id: 4, currentPopulation: 100 } }], startedAt);
    return { accepted, dashboard: await db.getDashboardSnapshot(7, 12) };
  });
  expect(value).toEqual({ accepted: false, dashboard: [{ batch: { id: 4, currentPopulation: 90 } }] });
});

test("foreground acknowledgement retains the queue on a same-millisecond cache write", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    await db.saveDashboardSnapshot(7, 12, [{ batch: { id: 4, currentPopulation: 90 } }]);
    const savedAt = await new Promise<number>((resolve, reject) => {
      const open = indexedDB.open("poultry-prophet-offline-v1"); open.onerror = () => reject(open.error);
      open.onsuccess = () => { const idb = open.result; const read = idb.transaction("dashboardSnapshots").objectStore("dashboardSnapshots").get("7:12");
        read.onsuccess = () => { resolve(Date.parse(read.result.savedAt)); idb.close(); }; read.onerror = () => reject(read.error); };
    });
    await db.putOutboxOperation({ operationId: "same-millisecond", schemaVersion: 1, entityType: "TASK_STATUS", userId: 7, farmId: 12, batchId: 0, payload: { taskId: 1 }, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    const claimed = await db.claimOutboxOperations(7, 12, "owner", Date.now(), 60_000);
    const snapshot = { userId: 7, farmId: 12, role: "HANDLER", batches: [], dashboard: [{ batch: { id: 4, currentPopulation: 100 } }], products: [], tasks: [], overviews: {}, events: {}, inputs: {}, vaccinationPlans: {} };
    const accepted = await db.commitAcknowledgedOfflineSnapshot(claimed, "owner", snapshot, {}, {}, savedAt);
    return { accepted, dashboard: await db.getDashboardSnapshot(7, 12), pending: await db.listOutbox(7, 12) };
  });
  expect(value).toMatchObject({ accepted: false, dashboard: [{ batch: { currentPopulation: 90 } }], pending: [{ operationId: "same-millisecond" }] });
});

test("foreground acknowledgement atomically refreshes product, task, batch and review caches", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    const oldBatch = { id: 4, currentPopulation: 20 }, batch = { id: 4, currentPopulation: 19 }, batch5 = { id: 5, currentPopulation: 10 };
    const base = { userId: 7, farmId: 12, role: "HANDLER", generatedAt: new Date().toISOString(), batches: [batch, batch5], dashboard: [{ batch, summary: { totalDeaths: 1 } }], products: [{ id: 8, quantityOnHand: 6 }], tasks: [{ id: 3, status: "COMPLETED" }], vaccinationPlans: { 4: [], 5: [] }, overviews: { 4: { batch, recentRecords: [], activeAlerts: [] }, 5: { batch: batch5, recentRecords: [], activeAlerts: [] } }, events: { 4: [{ id: 10, eventDate: "2026-11-01", createdAt: "2026-11-01T00:00:00Z", operationId: "11111111-2222-4333-8444-555555555555" }], 5: [] }, inputs: { 4: [], 5: [{ id: 11, operationId: "22222222-2222-4333-8444-555555555555" }] } };
    await db.saveBatchSnapshots(7, 12, [oldBatch]);
    await db.saveFarmProductSnapshots(7, 12, [{ id: 8, quantityOnHand: 10 }]);
    for (const [id, type, batchId] of [["11111111-2222-4333-8444-555555555555", "BATCH_EVENT", 4], ["22222222-2222-4333-8444-555555555555", "FARM_INPUT", 5]] as const) {
      await db.putOutboxOperation({ operationId: id, schemaVersion: 1, entityType: type, userId: 7, farmId: 12, batchId, payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    }
    const claimed = await db.claimOutboxOperations(7, 12, "owner", Date.now(), 60_000);
    const result = await db.commitAcknowledgedOfflineSnapshot(claimed, "owner", base, { 4: { population: { totalDeaths: 1 } } }, {}, Date.now());
    return { result, pending: await db.listOutbox(7, 12), batch: await db.getBatchSnapshot(7, 12, 4), products: await db.getFarmProductSnapshots(7, 12), bootstrap: await db.getOfflineBootstrap(7, 12), review: await db.getSelectionReviewSnapshot(7, 12, 4, undefined, "HANDLER") };
  });
  expect(value).toMatchObject({ result: true, pending: [], batch: { currentPopulation: 19 }, products: [{ quantityOnHand: 6 }], bootstrap: { tasks: [{ status: "COMPLETED" }] }, review: { population: { totalDeaths: 1 } } });
});

test("a failed or cross-account snapshot cannot remove the acknowledged command", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    await db.putOutboxOperation({ operationId: "11111111-2222-4333-8444-555555555555", schemaVersion: 1, entityType: "TASK_STATUS", userId: 7, farmId: 12, batchId: 0, payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    const claimed = await db.claimOutboxOperations(7, 12, "owner", Date.now(), 60_000);
    let rejected = false;
    try { await db.commitAcknowledgedOfflineSnapshot(claimed, "owner", { userId: 7, farmId: 13, role: "HANDLER" }, {}, {}, Date.now()); } catch { rejected = true; }
    return { rejected, pending: (await db.listOutbox(7, 12)).map((x: { status: string }) => x.status) };
  });
  expect(value).toEqual({ rejected: true, pending: ["SYNCING"] });
});

test("a foreground response started before reconciliation cannot overwrite the newer cache", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    const batch = { id: 4, currentPopulation: 19 };
    const data = { userId: 7, farmId: 12, role: "HANDLER", generatedAt: new Date().toISOString(), batches: [batch], dashboard: [{ batch }], products: [], tasks: [], vaccinationPlans: { 4: [] }, overviews: { 4: { batch, recentRecords: [], activeAlerts: [] } }, events: { 4: [] }, inputs: { 4: [] } };
    await db.putOutboxOperation({ operationId: "11111111-2222-4333-8444-555555555555", schemaVersion: 1, entityType: "TASK_STATUS", userId: 7, farmId: 12, batchId: 4, payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    const claimed = await db.claimOutboxOperations(7, 12, "owner", Date.now(), 60_000);
    const oldRequest = Date.now() - 10_000;
    await db.commitAcknowledgedOfflineSnapshot(claimed, "owner", data, {}, {}, Date.now());
    await db.saveBatchSnapshots(7, 12, [{ id: 4, currentPopulation: 20 }], oldRequest);
    await db.saveDashboardSnapshot(7, 12, [{ batch: { id: 4, currentPopulation: 20 } }], oldRequest);
    return { batch: await db.getBatchSnapshot(7, 12, 4), dashboard: await db.getDashboardSnapshot(7, 12) };
  });
  expect(value).toMatchObject({ batch: { currentPopulation: 19 }, dashboard: [{ batch: { currentPopulation: 19 } }] });
});

test("acknowledgement invalidates old custom-period reviews without touching another user", async ({ page }) => {
  const value = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb }).offlineDb;
    const batch = { id: 4, currentPopulation: 19 }, params = { periodStart: "2026-11-01", periodEnd: "2026-11-15" };
    const data = { userId: 7, farmId: 12, role: "HANDLER", generatedAt: new Date().toISOString(), batches: [batch], dashboard: [], products: [], tasks: [], vaccinationPlans: { 4: [] }, overviews: { 4: { batch, recentRecords: [], activeAlerts: [] } }, events: { 4: [] }, inputs: { 4: [] } };
    await db.saveSelectionReviewSnapshot(7, 12, 4, { population: { totalDeaths: 0 } }, params, "HANDLER");
    await db.saveSelectionReviewSnapshot(8, 12, 4, { population: { totalDeaths: 7 } }, params, "HANDLER");
    await db.putOutboxOperation({ operationId: "11111111-2222-4333-8444-555555555555", schemaVersion: 1, entityType: "TASK_STATUS", userId: 7, farmId: 12, batchId: 4, payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    const claimed = await db.claimOutboxOperations(7, 12, "owner", Date.now(), 60_000);
    await db.commitAcknowledgedOfflineSnapshot(claimed, "owner", data, { 4: { population: { totalDeaths: 1 } } }, {}, Date.now());
    return { own: await db.getSelectionReviewSnapshot(7, 12, 4, params, "HANDLER"), other: await db.getSelectionReviewSnapshot(8, 12, 4, params, "HANDLER"), current: await db.getSelectionReviewSnapshot(7, 12, 4, undefined, "HANDLER") };
  });
  expect(value).toEqual({ own: null, other: { population: { totalDeaths: 7 } }, current: { population: { totalDeaths: 1 } } });
});

test("a scoped acknowledgement retains other batches and only advances its own claimed command", async ({ page }) => {
  const state = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb & { saveOfflineBootstrap: (...args: unknown[]) => Promise<unknown> } }).offlineDb;
    const userId = 7, farmId = 12;
    const oldBatch = { id: 4, currentPopulation: 20 };
    const updated = { id: 4, currentPopulation: 19 };
    const unrelated = { id: 5, currentPopulation: 30 };
    const initial = {
      userId, farmId, role: "HANDLER", generatedAt: "2026-11-01T00:00:00Z",
      batches: [oldBatch, unrelated], dashboard: [{ batch: oldBatch }, { batch: unrelated }],
      products: [{ id: 1, quantityOnHand: 4 }], tasks: [{ id: 5, status: "TODO" }],
      overviews: { 4: { batch: oldBatch }, 5: { batch: unrelated } },
      events: { 4: [], 5: [{ id: 17 }] }, inputs: { 4: [], 5: [{ id: 18 }] },
      vaccinationPlans: { 4: [], 5: [{ id: 19 }] },
    };
    await db.saveOfflineBootstrap(userId, farmId, initial, Date.now() - 10_000);
    await db.saveDashboardSnapshot(userId, farmId, initial.dashboard, Date.now() - 10_000);
    for (const [operationId, batchId] of [["fixture-acknowledged", 4], ["fixture-pending", 5]] as const) {
      await db.putOutboxOperation({ userId, farmId, batchId, operationId, entityType: "BATCH_EVENT", schemaVersion: 1,
        payload: {}, occurredAt: "2026-11-01T00:00:00Z", queuedAt: "2026-11-01T00:00:00Z" });
    }
    const claimed = await db.claimOutboxOperations(userId, farmId, "owner", Date.now(), 60_000);
    const scoped = {
      ...initial, batches: [updated], dashboard: [{ batch: updated }], tasks: [{ id: 5, status: "COMPLETED" }],
      products: [{ id: 1, quantityOnHand: 3 }], overviews: { 4: { batch: updated } },
      events: { 4: [] }, inputs: { 4: [] }, vaccinationPlans: { 4: [] },
    };
    const accepted = await db.commitAcknowledgedOfflineSnapshot([claimed[0]], "owner", scoped, {}, {}, Date.now(), [4]);
    return { accepted, data: await db.getOfflineBootstrap(userId, farmId), dashboard: await db.getDashboardSnapshot(userId, farmId),
      pending: await db.listOutbox(userId, farmId) };
  });
  expect(state).toMatchObject({
    accepted: true,
    data: {
      batches: [{ id: 4, currentPopulation: 19 }, { id: 5, currentPopulation: 30 }],
      events: { 5: [{ id: 17 }] }, inputs: { 5: [{ id: 18 }] }, vaccinationPlans: { 5: [{ id: 19 }] },
      tasks: [{ id: 5, status: "COMPLETED" }], products: [{ quantityOnHand: 3 }],
    },
    dashboard: [{ batch: { id: 4, currentPopulation: 19 } }, { batch: { id: 5, currentPopulation: 30 } }],
    pending: [{ operationId: "fixture-pending" }],
  });
});

test("a late cache read cannot hold a confirmed handler sex count in Pending", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: TestDb & {
      saveOfflineBootstrap: (...args: unknown[]) => Promise<unknown>;
      getSyncHistory: (...args: unknown[]) => Promise<unknown>;
    } }).offlineDb;
    const batch = { id: 4 };
    const data = { userId: 7, farmId: 12, role: "HANDLER", batches: [batch], dashboard: [{ batch }],
      tasks: [], products: [], overviews: { 4: { batch } }, vaccinationPlans: { 4: [] }, inputs: { 4: [] }, events: { 4: [] } };
    const op = { userId: 7, farmId: 12, batchId: 4, operationId: "count-receipt", entityType: "SEX_COMPOSITION",
      schemaVersion: 1, payload: {}, occurredAt: "2026-12-03", queuedAt: new Date().toISOString() };
    await db.putOutboxOperation(op);
    const claimed = await db.claimOutboxOperations(7, 12, "handler", Date.now(), 60000);
    const start = Date.now() - 100;
    // These requests started before reconciliation but finished while the phone was confirming the count.
    await db.saveOfflineBootstrap(7, 12, data, start - 1);
    await db.saveSelectionReviewSnapshot(7, 12, 4, { sexComposition: null }, undefined, "HANDLER", start - 1);
    // A different pen can be opened while the count is being confirmed.
    await db.saveBatchSnapshots(7, 12, [{ id: 5, currentPopulation: 42 }], start + 1);
    const review = { sexComposition: { recordId: 21, maleCount: 17, femaleCount: 20 } };
    const committed = await db.commitAcknowledgedOfflineSnapshot(claimed, "handler", data, { 4: review }, {}, start, [4]);
    return { committed, history: await db.getSyncHistory(7, 12), pending: await db.listOutbox(7, 12),
      other: await db.getBatchSnapshot(7, 12, 5), review: await db.getSelectionReviewSnapshot(7, 12, 4, undefined, "HANDLER") };
  });
  expect(result).toMatchObject({ committed: true, pending: [], other: { currentPopulation: 42 },
    history: [{ operationId: "count-receipt", status: "SYNCED" }], review: { sexComposition: { recordId: 21 } } });
});
