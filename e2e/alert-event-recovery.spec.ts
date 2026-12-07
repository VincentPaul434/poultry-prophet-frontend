import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });

test("a handler corrects a rejected date in Alerts and queued events sync in order", async ({ page }) => {
  test.setTimeout(60_000);
  const user = { userId: 8, farmId: 1, role: "HANDLER", email: "handler@example.test", fullName: "Fixture Handler" };
  const batch = { id: 42, name: "Fixture batch" };
  const bootstrap = { userId: 8, farmId: 1, role: "HANDLER", batches: [batch], dashboard: [], products: [], tasks: [], vaccinationPlans: { 42: [] }, overviews: { 42: { batch, recentRecords: [] } }, events: { 42: [] }, inputs: { 42: [] } };
  const sent: Array<{ operationId: string; payload: Record<string, unknown> }> = [];
  await page.addInitScript(profile => {
    localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "event-date-recovery", user: profile }));
    localStorage.setItem("pp_language", "en");
  }, user);
  await page.route("**/api/backend/**", route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/backend", "");
    if (path === "/auth/refresh") return route.fulfill({ json: { ...user, token: "fixture-token" } });
    if (path === "/sync/v2/operations") {
      const operations = request.postDataJSON().operations as typeof sent;
      sent.push(...operations);
      return route.fulfill({ json: { results: operations.map(item => ({ operationId: item.operationId, status: "APPLIED", serverId: 91, serverTime: new Date().toISOString() })) } });
    }
    if (path === "/offline/reconcile-snapshot") return route.fulfill({ json: { workingSet: { ...bootstrap, events: { 42: sent.map(item => ({ ...item.payload, operationId: item.operationId })) } }, reviews: { 42: {} }, sessions: {} } });
    if (path === "/offline/bootstrap") return route.fulfill({ json: bootstrap });
    if (path === "/sync/v2/history") return route.fulfill({ json: { entries: [] } });
    if (path === "/health") return route.fulfill({ json: { status: "UP" } });
    if (path === "/version") return route.fulfill({ json: { version: "test", offlineCapabilities: { protocolVersions: [2], commandReceipts: true, schemaReady: true, receiptEntityTypes: ["BATCH_EVENT"] } } });
    if (path === "/farm") return route.fulfill({ json: { id: 1, name: "Fixture farm" } });
    if (path === "/batches") return route.fulfill({ json: [batch] });
    if (path === "/alerts/page") return route.fulfill({ json: { items: [], page: 0, size: 20, totalItems: 0, totalPages: 0, hasPrevious: false, hasNext: false } });
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 0, critical: 0, warning: 0, info: 0 } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/alerts");
  await expect(page.getByRole("heading", { name: "Alerts" })).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("poultry-prophet-offline-v1"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("outbox", "readwrite"), store = tx.objectStore("outbox");
      const base = { schemaVersion: 1, entityType: "BATCH_EVENT", userId: 8, farmId: 1, batchId: 42, occurredAt: "2026-01-02T01:00:00Z", queuedAt: "2026-01-02T01:00:00Z", attemptCount: 0 };
      const old = "11111111-1111-4111-8111-111111111111", next = "22222222-2222-4222-8222-222222222222";
      store.put({ ...base, operationId: old, sequence: 1, status: "REJECTED", lastErrorMessage: "Date must be between 2026-01-01 and 2026-01-02", payload: { operationId: old, eventDate: "2025-12-31", eventType: "BEHAVIOR_OBSERVATION", title: "Staying away", tags: "Huddling together" } });
      store.put({ ...base, operationId: next, sequence: 2, status: "PENDING", payload: { operationId: next, eventDate: "2026-01-02", eventType: "BEHAVIOR_OBSERVATION", title: "Later observation" } });
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
    db.close(); window.dispatchEvent(new Event("pp-offline-outbox-changed"));
  });
  const section = page.getByRole("region", { name: "Events needing attention on this device" });
  await expect(section).toContainText("Staying away");
  await expect(section).toContainText("2025-12-31");
  expect(sent).toHaveLength(0);
  await section.getByRole("button", { name: "Resolve date issue" }).click();
  await section.getByLabel("Actual event date").fill("2026-01-01");
  await section.getByRole("button", { name: "Save correction and send" }).click({ timeout: 10_000 });
  await expect.poll(() => sent.length, { timeout: 40_000 }).toBe(2);
  expect(sent[0]).toMatchObject({ payload: { title: "Staying away", eventDate: "2026-01-01" } });
  expect(sent[0].operationId).not.toBe("11111111-1111-4111-8111-111111111111");
  expect(sent[1]).toMatchObject({ operationId: "22222222-2222-4222-8222-222222222222", payload: { title: "Later observation" } });
  const original = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("poultry-prophet-offline-v1"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    return await new Promise<unknown>((resolve, reject) => { const r = db.transaction("outbox").objectStore("outbox").get("11111111-1111-4111-8111-111111111111"); r.onsuccess = () => { db.close(); resolve(r.result); }; r.onerror = () => reject(r.error); });
  });
  expect(original).toMatchObject({ status: "ARCHIVED", payload: { eventDate: "2025-12-31", title: "Staying away" } });
});
