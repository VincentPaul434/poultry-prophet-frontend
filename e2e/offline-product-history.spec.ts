import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });

test("a queued product remains visible after an offline reload and reconciles after sync", async ({ page }) => {
  test.setTimeout(90_000);
  const user = { userId: 7, email: "manager@example.test", fullName: "Fixture Manager", role: "MANAGER", farmId: 1 };
  const operationId = "11111111-2222-4333-8444-555555555555";
  const recordedAt = "2026-11-29T01:00:00Z";
  const previous = { id: 10, farmId: 1, batchId: 4, incubationCycleId: null, recordedAt, productType: "FEED", brandName: "Earlier feed", productName: null, quantity: 5, unit: "kg", route: null, purpose: null, notes: null, recordedBy: 7, operationId: null, inventoryStatus: "DEDUCTED" };
  const saved = { ...previous, id: 11, productType: "MEDICINE", brandName: "Queued medicine", quantity: 2, unit: "vial", operationId };
  const bootstrap = { userId: 7, farmId: 1, role: "MANAGER", generatedAt: recordedAt, batches: [{ id: 4, name: "Fixture batch" }], dashboard: [], products: [], tasks: [], vaccinationPlans: { "4": [] }, overviews: { "4": { batch: { id: 4, name: "Fixture batch" }, recentRecords: [] } }, events: { "4": [] }, inputs: { "4": [previous] } };
  let offline = false;
  let synced = false;
  let effects = 0;
  await page.addInitScript((profile) => {
    localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "product-history-fixture", user: profile }));
    localStorage.setItem("pp_language", "en");
  }, user);
  await page.route("**/api/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/backend", "");
    if (path === "/auth/refresh") return route.fulfill({ json: { ...user, token: "fixture-token" } });
    if (offline) return route.abort("internetdisconnected");
    if (path === "/sync/v2/operations") {
      const request = route.request().postDataJSON() as { operations: Array<{ operationId: string }> };
      if (!synced) { synced = true; effects++; }
      return route.fulfill({ json: { results: request.operations.map(operation => ({ operationId: operation.operationId, status: "APPLIED", serverId: 11, serverTime: recordedAt })) } });
    }
    if (path === "/inputs/page") {
      const items = synced ? [saved, previous] : [previous];
      return route.fulfill({ json: { items, page: 0, size: 20, totalItems: items.length, totalPages: 1, hasPrevious: false, hasNext: false } });
    }
    if (path === "/offline/bootstrap") return route.fulfill({ json: bootstrap });
    if (path === "/offline/reconcile-snapshot") return route.fulfill({ json: { workingSet: { ...bootstrap, inputs: { "4": [saved, previous] } }, reviews: { "4": { population: { totalDeaths: 0 } } }, sessions: {} } });
    if (path === "/farm") return route.fulfill({ json: { id: 1, name: "Fixture Farm" } });
    if (path === "/batches") return route.fulfill({ json: [{ id: 4, name: "Fixture batch" }] });
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 0, critical: 0, warning: 0, info: 0 } });
    if (path === "/version") return route.fulfill({ json: { application: "poultry-prophet", version: "fixture", environment: "test", offlineCapabilities: { schemaReady: true, commandReceipts: true, protocolVersions: [2], receiptEntityTypes: ["BATCH_EVENT", "FARM_INPUT"] } } });
    if (path === "/health") return route.fulfill({ json: { status: "UP" } });
    if (path === "/alerts" || path === "/batches/dashboard" || path === "/inventory/products" || path === "/inventory/pending-review") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await page.goto("/inputs");
  await expect(page.getByRole("tab", { name: /History/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => new Promise<boolean>((resolve) => {
    const request = indexedDB.open("poultry-prophet-offline-v1");
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("fieldBootstrapSnapshots")) { db.close(); resolve(false); return; }
      const read = db.transaction("fieldBootstrapSnapshots", "readonly").objectStore("fieldBootstrapSnapshots").get("7:1");
      read.onsuccess = () => { db.close(); resolve(Boolean(read.result)); };
      read.onerror = () => { db.close(); resolve(false); };
    };
  }))).toBe(true);
  offline = true;
  await page.evaluate(({ id, at }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("poultry-prophet-offline-v1");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("outbox", "readwrite");
      tx.objectStore("outbox").put({ operationId: id, schemaVersion: 1, entityType: "FARM_INPUT", userId: 7, farmId: 1, batchId: 4,
        payload: { operationId: id, batchId: 4, recordedAt: at, productType: "MEDICINE", brandName: "Queued medicine", quantity: 2, unit: "vial" },
        occurredAt: at, queuedAt: at, sequence: 99, status: "PENDING", attemptCount: 0 });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { id: operationId, at: recordedAt });
  await page.reload();
  await page.getByRole("tab", { name: /History/ }).click();
  const history = page.getByRole("region", { name: "Product history" });
  const pending = history.getByRole("article").filter({ has: page.getByRole("heading", { name: "Queued medicine" }) });
  await expect(pending).toBeVisible();
  await expect(pending).toContainText("Saved on phone");
  await expect(history.getByText("Showing recent records saved offline.")).toBeVisible();
  await expect(history.getByRole("heading", { name: "Earlier feed" })).toBeVisible();

  offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => effects, { timeout: 60_000 }).toBe(1);
  await expect.poll(() => page.evaluate((id) => new Promise<boolean>((resolve) => {
    const request = indexedDB.open("poultry-prophet-offline-v1");
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("outbox", "readonly").objectStore("outbox").get(id);
      read.onsuccess = () => { db.close(); resolve(Boolean(read.result)); };
    };
  }), operationId), { timeout: 40_000 }).toBe(false);
  await expect(history.getByRole("heading", { name: "Queued medicine" })).toHaveCount(1);
  await expect(history.getByRole("article").filter({ has: page.getByRole("heading", { name: "Queued medicine" }) })).toContainText("Stock deducted");
  expect(effects).toBe(1);
});
