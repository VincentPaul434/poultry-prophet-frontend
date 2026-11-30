import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });

test("a handler refresh removes a manager-deleted task online and from the offline working set", async ({ page, baseURL }) => {
  if (!baseURL || new URL(baseURL).hostname !== "localhost") throw new Error("Local fixture only");
  const origin = new URL(baseURL).origin;
  const user = { userId: 918, farmId: 919, role: "HANDLER", email: "handler@example.test", fullName: "Fixture Handler" };
  const task = { id: 910, farmId: 919, batchId: null, title: "Task removed by manager", status: "TODO", priority: "NORMAL",
    assignmentScope: "FARM_TEAM", dueAt: null, visibleFrom: null, sourceType: null, createdAt: "2026-01-01T00:00:00Z" };
  let deleted = false, unavailable = false;
  await page.addInitScript(profile => {
    localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "task-fixture", user: profile }));
    localStorage.setItem("pp_language", "en");
  }, user);
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort("blockedbyclient");
    if (!url.pathname.startsWith("/api/backend/")) return route.continue();
    const path = url.pathname.slice("/api/backend".length);
    if (path === "/auth/refresh") return route.fulfill({ json: { ...user, token: "fixture-token" } });
    if (path === "/health") return route.fulfill(unavailable ? { status: 503, json: {} } : { json: { status: "UP" } });
    if (path === "/tasks/handler-queue") return route.fulfill(unavailable ? { status: 503, json: {} } : { json: { items: deleted ? [] : [task], page: 0, size: 10, totalItems: deleted ? 0 : 1, totalPages: 1, hasNext: false, hasPrevious: false } });
    if (path === "/tasks/handler-queue/summary") return route.fulfill(unavailable ? { status: 503, json: {} } : { json: { now: deleted ? 0 : 1, upcoming: 0, completed: 0, vaccinationReminders: 0 } });
    if (path === "/tasks/offline") return route.fulfill(unavailable ? { status: 503, json: {} } : { json: deleted ? [] : [task] });
    if (path === "/offline/bootstrap") return route.fulfill(unavailable ? { status: 503, json: {} } : { json: { ...user, batches: [], dashboard: [], products: [], tasks: deleted ? [] : [task], vaccinationPlans: {}, overviews: {}, events: {}, inputs: {} } });
    if (path === "/farm") return route.fulfill({ json: { id: 919, name: "Fixture farm" } });
    if (path === "/version") return route.fulfill({ json: { application: "poultry-prophet", version: "test", environment: "test" } });
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 0, critical: 0, warning: 0, info: 0 } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/tasks");
  await expect(page.getByText(task.title)).toBeVisible();
  const cachedIds = () => page.evaluate(async () => await new Promise<number[]>((resolve, reject) => {
    const open = indexedDB.open("poultry-prophet-offline-v1"); open.onerror = () => reject(open.error);
    open.onsuccess = () => { const db = open.result; const request = db.transaction("fieldBootstrapSnapshots").objectStore("fieldBootstrapSnapshots").get("918:919");
      request.onsuccess = () => { resolve((request.result?.data?.tasks ?? []).map((item: { id: number }) => item.id)); db.close(); }; request.onerror = () => reject(request.error); };
  }));
  await expect.poll(cachedIds).toContain(task.id);
  await page.evaluate(async () => await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("poultry-prophet-offline-v1"); request.onerror = () => reject(request.error);
    request.onsuccess = () => { const db = request.result; const tx = db.transaction("outbox", "readwrite");
      tx.objectStore("outbox").put({ operationId: "fixture-pending-task", schemaVersion: 1, entityType: "TASK_STATUS",
        userId: 918, farmId: 919, batchId: 0, payload: { taskId: 910, status: "COMPLETED" },
        occurredAt: "2026-11-19T00:00:00Z", queuedAt: "2026-11-19T00:00:00Z", sequence: 1,
        status: "RETRY_WAIT", attemptCount: 1, nextAttemptAt: new Date(Date.now() + 300_000).toISOString() });
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  }));
  deleted = true;
  const isHandlerQueue = (url: string) => new URL(url).pathname === "/api/backend/tasks/handler-queue";
  await Promise.all([
    page.waitForResponse(response => isHandlerQueue(response.url()) && response.ok()),
    page.getByRole("button", { name: "Refresh", exact: true }).click(),
  ]);
  await expect(page.getByText(task.title)).toHaveCount(0);
  await expect.poll(cachedIds).not.toContain(task.id);
  unavailable = true;
  await Promise.all([
    page.waitForResponse(response => isHandlerQueue(response.url()) && response.status() === 503),
    page.reload(),
  ]);
  await expect(page.getByText("No tasks for now", { exact: true })).toBeVisible();
  await expect(page.getByText(task.title)).toHaveCount(0);
  const pendingExists = await page.evaluate(async () => await new Promise<boolean>((resolve, reject) => {
    const open = indexedDB.open("poultry-prophet-offline-v1"); open.onerror = () => reject(open.error);
    open.onsuccess = () => { const db = open.result; const request = db.transaction("outbox").objectStore("outbox").get("fixture-pending-task");
      request.onsuccess = () => { resolve(!!request.result); db.close(); }; request.onerror = () => reject(request.error); };
  }));
  expect(pendingExists).toBe(true);
});
