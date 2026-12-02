import { expect, test, type Page, type Route } from "@playwright/test";

test.use({ serviceWorkers: "block" });

type EventPayload = { eventType: string; details: string | null; tags: string | null; affectedCount: number; sexAllocation?: { maleDelta: number; femaleDelta: number; unclassifiedDelta: number } | null };
type SyncOperation = { operationId: string; entityType: string; payload: EventPayload };

const handler = { userId: 2, email: "handler@example.test", fullName: "Fixture Handler", role: "HANDLER", farmId: 1 };
const manager = { userId: 1, email: "manager@example.test", fullName: "Fixture Manager", role: "MANAGER", farmId: 1 };
const batch = { id: 2, farmId: 1, name: "Fixture flock", currentPopulation: 100, initialPopulation: 100, populationStatus: "VALID", populationWarning: null, startDate: "2026-01-01", hatchDate: "2026-01-01", farmEntryDate: "2026-01-01", stageId: 1, stageName: "Brooding", stageAuto: true, status: "ACTIVE", handlerUserIds: [2] };

async function mockBackend(page: Page, withSexComposition = false) {
  const synced: SyncOperation[] = [];
  const eventRows = () => synced.map((command, index) => ({
    ...command.payload, id: 71 + index, batchId: batch.id, handlerId: handler.userId, handlerName: handler.fullName,
    operationId: command.operationId, createdAt: new Date().toISOString(), deathCauseRevision: 0,
  }));
  const workingSet = () => ({
    userId: handler.userId, farmId: handler.farmId, role: handler.role, batches: [batch], dashboard: [{ batch }], products: [], tasks: [],
    vaccinationPlans: { 2: [] }, overviews: { 2: { batch, recentRecords: [] } }, events: { 2: eventRows() }, inputs: { 2: [] },
  });
  await page.addInitScript(user => { if (!localStorage.getItem("pp_auth_session")) localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "health-death-test", user })); }, handler);
  await page.route("**/api/backend/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/backend", "");
    if (path === "/auth/refresh") return route.fulfill({ json: { ...handler, token: "fixture-token" } });
    if (path === "/farm") return route.fulfill({ json: { id: 1, name: "Fixture Farm" } });
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 0, critical: 0, warning: 0, info: 0 } });
    if (path === "/health") return route.fulfill({ json: { status: "UP" } });
    if (path === "/version") return route.fulfill({ json: { application: "poultry-prophet", version: "e2e", commitSha: "e2e", buildTime: "2026-11-19T00:00:00Z", environment: "test", compatibleFrontendVersion: "0.1.0-validation", offlineCapabilities: { protocolVersions: [2], commandReceipts: true, schemaReady: true, receiptEntityTypes: ["BATCH_EVENT"] } } });
    if (path === "/offline/bootstrap") return route.fulfill({ json: workingSet() });
    if (path === "/offline/reconcile-snapshot") return route.fulfill({ json: { workingSet: workingSet(), reviews: { 2: {} }, sessions: { 2: [] } } });
    if (path === "/batches/2/events") return route.fulfill({ json: eventRows() });
    if (path === "/sync/v2/operations" && request.method() === "POST") {
      const operations = (request.postDataJSON() as { operations: SyncOperation[] }).operations;
      const results = operations.map((item) => {
        const index = synced.findIndex((command) => command.operationId === item.operationId);
        if (index >= 0) return { operationId: item.operationId, status: "ALREADY_APPLIED", serverId: 71 + index };
        synced.push(item);
        return { operationId: item.operationId, status: "APPLIED", serverId: 70 + synced.length };
      });
      return route.fulfill({ json: { results } });
    }
    if (path === "/batches/2") return route.fulfill({ json: batch });
    if (path === "/batches") return route.fulfill({ json: [batch] });
    if (path === "/batches/2/sex-composition") return route.fulfill({ json: withSexComposition ? { observedOn: "2026-11-18", maleCount: 50, femaleCount: 50, unclassifiedCount: 0, projectionStatus: "VALID" } : null });
    if (["/alerts", "/invites/pending", "/batches/2/records", "/inventory/products"].includes(path)) return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  return synced;
}

async function openHealthDeath(page: Page) {
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Bird died", exact: true }).click();
  await dialog.getByLabel("Cause of death").selectOption("HEALTH_DEATH");
  return dialog;
}

// Route fulfillments can still succeed while a Playwright browser context is
// offline. Drop those mocked API requests too, as a real loss of signal would.
const disconnected = (route: Route) => route.abort("internetdisconnected");
async function setSignal(page: Page, connected: boolean) {
  if (connected) await page.unroute("**/api/backend/**", disconnected);
  else await page.route("**/api/backend/**", disconnected);
  await page.context().setOffline(!connected);
}

async function queuedOperations(page: Page): Promise<SyncOperation[]> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("poultry-prophet-offline-v1");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<SyncOperation[]>((resolve, reject) => {
      const request = db.transaction("outbox").objectStore("outbox").getAll();
      request.onsuccess = () => resolve(request.result as SyncOperation[]);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return rows;
  });
}

test("requires a real observation choice and rejects blank signs", async ({ page }) => {
  const synced = await mockBackend(page);
  const dialog = await openHealthDeath(page);
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog.getByRole("alert")).toContainText(/choose|observ/i);
  expect(synced).toHaveLength(0);
  await dialog.getByRole("radio", { name: "Signs noticed", exact: true }).check();
  const signs = dialog.getByLabel("Describe the signs");
  await signs.fill("   ");
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog.getByRole("alert")).toContainText(/describe|sign/i);
  expect(synced).toHaveLength(0);
  await signs.fill("  Difficulty breathing before death  ");
  await dialog.getByLabel(/^Additional notes/).fill("  Observed during morning check  ");
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  expect(synced[0].payload).toMatchObject({ eventType: "HEALTH_DEATH", deathObservation: "SIGNS", deathSigns: "Difficulty breathing before death", details: "Signs noticed: Difficulty breathing before death\nObserved during morning check" });
});

for (const [choice, expected, observation] of [["No signs noticed", "No signs noticed.", "NO_SIGNS"], ["Not observed / unknown", "Signs not observed / unknown.", "UNKNOWN"]] as const) {
  test(`records '${choice}' without inventing a diagnosis`, async ({ page }) => {
    const synced = await mockBackend(page);
    const dialog = await openHealthDeath(page);
    await dialog.getByRole("radio", { name: choice, exact: true }).check();
    await dialog.getByRole("button", { name: "Save population event" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(() => synced.length).toBe(1);
    expect(synced[0].payload).toMatchObject({ eventType: "HEALTH_DEATH", deathObservation: observation, deathSigns: null, details: expected });
  });
}

test("preserves observations with sex allocation and keeps non-health events independent", async ({ page }) => {
  const synced = await mockBackend(page, true);
  const dialog = await openHealthDeath(page);
  await dialog.getByRole("radio", { name: "Signs noticed", exact: true }).check();
  await dialog.getByLabel("Describe the signs").fill("Not eating");
  await dialog.getByLabel("Cause of death").selectOption("ACCIDENTAL_DEATH");
  await expect(dialog.getByRole("radio", { name: "Signs noticed", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Male", exact: true }).click();
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  expect(synced[0].payload).toMatchObject({ eventType: "ACCIDENTAL_DEATH", details: null });
  await page.getByRole("button", { name: "Bird count change" }).click();
  await dialog.getByRole("button", { name: "Bird died", exact: true }).click();
  await dialog.getByLabel("Cause of death").selectOption("HEALTH_DEATH");
  await dialog.getByRole("radio", { name: "Signs noticed", exact: true }).check();
  await dialog.getByLabel("Describe the signs").fill("Not eating");
  await dialog.getByRole("button", { name: "Male", exact: true }).click();
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(2);
  expect(synced[1].payload).toMatchObject({ eventType: "HEALTH_DEATH", deathObservation: "SIGNS", deathSigns: "Not eating", details: "Signs noticed: Not eating", sexAllocation: { maleDelta: -1, femaleDelta: 0, unclassifiedDelta: 0 } });
});

test("retains the observation in the offline queue and sends it after reconnecting", async ({ page }) => {
  const synced = await mockBackend(page);
  const dialog = await openHealthDeath(page);
  await setSignal(page, false);
  await dialog.getByRole("radio", { name: "Signs noticed", exact: true }).check();
  await dialog.getByLabel("Describe the signs").fill("Ruffled feathers and weakness");
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await queuedOperations(page)).length).toBe(1);
  expect((await queuedOperations(page))[0].payload).toMatchObject({ eventType: "HEALTH_DEATH", deathObservation: "SIGNS", deathSigns: "Ruffled feathers and weakness", details: "Signs noticed: Ruffled feathers and weakness" });
  await setSignal(page, true);
  await expect.poll(() => synced.length, { timeout: 30000 }).toBe(1);
  expect(synced[0].payload.details).toBe("Signs noticed: Ruffled feathers and weakness");
});

test("shows the handler's recorded signs in the manager's death summary", async ({ page }) => {
  const synced = await mockBackend(page);
  const dialog = await openHealthDeath(page);
  await dialog.getByRole("radio", { name: "Signs noticed", exact: true }).check();
  await dialog.getByLabel("Describe the signs").fill("Breathing difficulty and stopped eating");
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  const details = synced[0].payload.details;
  expect(details).toBe("Signs noticed: Breathing difficulty and stopped eating");
  const event = { id: 71, batchId: 2, handlerId: 2, handlerName: "Fixture Handler", eventDate: "2026-11-19", eventType: "HEALTH_DEATH", title: "Health-related death", affectedCount: 1, details, tags: null, populationDelta: -1, createdAt: "2026-11-19T08:00:00Z" };
  const payload = {
    reportTitle: "Batch review report", disclaimer: "Recorded history for human review.", payloadVersion: "1", periodStart: "2026-01-01", periodEnd: "2026-11-19", asOfDate: "2026-11-19",
    batch: { batchId: 2, batchName: batch.name, bloodline: null, source: null, initialPopulation: 100, currentPopulation: 99, currentPopulationDisplay: "99 / 100", ageDays: 323, stageName: "Brooding", startDate: "2026-01-01", lastRecordedEventDate: "2026-11-19" },
    population: { initialPopulation: 100, currentPopulation: 99, calculatedPopulationFromEvents: 99, reconciliationRequired: false, reconciliationMessage: null, healthRelatedDeaths: 1, healthRelatedLossPercentage: 1, totalDeaths: 1, accidentalDeaths: 0, predation: 0, missing: 0, returned: 0, transfersOut: 0, transfersIn: 0, sales: 0, culling: 0, countCorrections: 0, legacyMortalityRecords: 0, sourceEventCount: 1, categoryCounts: {} },
    healthEvents: [{ sourceEventId: 71, eventDate: event.eventDate, eventType: event.eventType, title: event.title, severity: null, affectedCount: 1, details, tags: null, recordedBy: 2 }],
    productUse: [], incubation: null, finance: null, dataAvailability: [], selectionSummary: null, sexComposition: null, reviewInstructions: { status: "NOT_REVIEWED", managerNotes: null, nextReviewDate: null, reviewedBy: null, reviewedAt: null },
  };
  await page.evaluate(user => localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "manager-review-test", user })), manager);
  await page.route("**/api/backend/auth/refresh", route => route.fulfill({ json: { ...manager, token: "manager-fixture-token" } }));
  await page.route("**/api/backend/batches/2/selection-review/preview", route => route.fulfill({ json: payload }));
  await page.route("**/api/backend/batches/2/selection-reviews", route => route.fulfill({ json: [] }));
  await page.route("**/api/backend/batches/2/vaccination-plan", route => route.fulfill({ json: [] }));
  await page.route("**/api/backend/batches/2/events/page?**", route => {
    const type = new URL(route.request().url()).searchParams.get("type");
    return route.fulfill({ json: { items: type === "HEALTH_DEATH" ? [event] : [], page: 0, size: 100, totalItems: type === "HEALTH_DEATH" ? 1 : 0, totalPages: type === "HEALTH_DEATH" ? 1 : 0, hasPrevious: false, hasNext: false } });
  });
  await page.goto("/batches/2/selection");
  await page.getByLabel("Report summary").getByRole("button", { name: /recorded deaths/i }).click();
  const summary = page.getByRole("dialog", { name: "Recorded deaths" });
  await expect(summary).toContainText("Breathing difficulty and stopped eating");
  await expect(summary).toContainText("not a diagnosis");
});

test("counts three found dead once and updates the original cause after sync", async ({ page }) => {
  const synced = await mockBackend(page);
  const changes: Array<{ eventType: string; expectedRevision: number; operationId: string }> = [];
  const row = () => ({
    ...synced[0].payload, id: 71, batchId: 2, handlerId: handler.userId, handlerName: handler.fullName, syncStatus: "SYNCED",
    operationId: synced[0].operationId, createdAt: new Date().toISOString(), deathCauseRevision: changes.length,
    ...(changes.length ? { eventType: "DEATH_SUSPECTED_PREDATION", title: "Found dead — suspected predation" } : {}),
  });
  await page.route("**/api/backend/batches/2/events?**", (route) => route.fulfill({ json: synced.length ? [row()] : [] }));
  await page.route("**/api/backend/offline/reconcile-snapshot", (route) => route.fulfill({ json: {
    workingSet: {
      userId: handler.userId, farmId: handler.farmId, role: handler.role, batches: [batch], dashboard: [], tasks: [], products: [],
      events: { 2: [row()] }, inputs: { 2: [] }, overviews: { 2: { batch, recentRecords: [] } }, vaccinationPlans: { 2: [] },
    },
    reviews: { 2: {} }, sessions: { 2: [] },
  } }));
  await page.route("**/api/backend/batches/2/events/71/death-cause", (route) => {
    expect(route.request().method()).toBe("PUT");
    changes.push(route.request().postDataJSON());
    return route.fulfill({ json: row() });
  });
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Population change" });
  await form.getByRole("button", { name: "Bird died", exact: true }).click();
  await expect(form.getByLabel("Cause of death")).toHaveValue("DEATH_UNDER_INVESTIGATION");
  await form.getByLabel("How many?").fill("3");
  await setSignal(page, false);
  await form.getByRole("button", { name: "Save population event" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText("Found dead — cause under investigation", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Update cause" })).toHaveCount(0);
  await setSignal(page, true);
  await expect.poll(() => synced.length, { timeout: 30000 }).toBe(1);
  await page.getByRole("button", { name: "Update cause" }).click();
  await page.getByLabel("Cause of death").selectOption("DEATH_SUSPECTED_PREDATION");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Found dead — suspected predation", { exact: true })).toBeVisible();
  expect(changes).toEqual([{ eventType: "DEATH_SUSPECTED_PREDATION", expectedRevision: 0, operationId: expect.stringMatching(/^[\da-f-]{36}$/i) }]);
  expect(synced).toHaveLength(1);
  expect(synced[0].payload).toMatchObject({ eventType: "DEATH_UNDER_INVESTIGATION", affectedCount: 3 });
});

test("offers under investigation without a diagnosis in Tagalog", async ({ page }) => {
  await mockBackend(page);
  await page.addInitScript(() => localStorage.setItem("pp_language", "taglish"));
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Pagbabago sa bilang", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Pagbabago sa bilang" });
  await form.getByRole("button", { name: "May namatay", exact: true }).click();
  const cause = form.getByLabel("Sanhi ng pagkamatay");
  await expect(cause.locator("option:checked")).toHaveText("Inaalam pa ang sanhi");
  await cause.selectOption({ label: "Pinaghihinalaang inatake ng hayop" });
  await expect(cause).toHaveValue("DEATH_SUSPECTED_PREDATION");
});

test("puts common count changes behind one entry while keeping other adjustments reachable", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/batches/2/data-entry");
  await expect(page.getByRole("button", { name: "Found dead", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Bird count change", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  for (const name of ["Bird died", "Sale", "Missing bird", "Other count change"]) {
    await expect(dialog.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Other count change", exact: true }).click();
  const other = dialog.getByLabel("Other count change");
  for (const value of ["FOUND_RETURNED", "TRANSFER_IN", "TRANSFER_OUT", "CULLING", "COUNT_CORRECTION", "SUSPECTED_PREDATION", "CONFIRMED_PREDATION"]) {
    await expect(other.locator(`option[value="${value}"]`)).toHaveCount(1);
  }
});

test("sale remains a sale with amount and never a death", async ({ page }) => {
  const synced = await mockBackend(page);
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Sale", exact: true }).click();
  await dialog.getByLabel(/Total amount received/).fill("1250");
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  expect(synced[0].payload).toMatchObject({ eventType: "SALE", affectedCount: 1, saleDetails: { amount: 1250, currency: "PHP" } });
});

test("a missing bird remains a non-death population loss", async ({ page }) => {
  const synced = await mockBackend(page);
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Missing bird", exact: true }).click();
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  expect(synced[0].payload).toMatchObject({ eventType: "MISSING", affectedCount: 1 });
});

test("other count adjustments retain signed correction semantics", async ({ page }) => {
  const synced = await mockBackend(page);
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Other count change", exact: true }).click();
  await dialog.getByLabel("Other count change").selectOption("COUNT_CORRECTION");
  await dialog.getByLabel("Signed adjustment").fill("-2");
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  expect(synced[0].payload).toMatchObject({ eventType: "COUNT_CORRECTION", affectedCount: 0, populationDelta: -2 });
});

test("switching a negative correction to transfer in does not retain an invalid negative quantity", async ({ page }) => {
  const synced = await mockBackend(page);
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Other count change", exact: true }).click();
  const other = dialog.getByLabel("Other count change");
  await other.selectOption("COUNT_CORRECTION");
  await dialog.getByLabel("Signed adjustment").fill("-2");
  await other.selectOption("TRANSFER_IN");
  const count = dialog.getByLabel("How many?");
  const value = await count.inputValue();
  expect(value === "" || Number(value) >= 1).toBe(true);
  await count.fill("2");
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  expect(synced[0].payload).toMatchObject({ eventType: "TRANSFER_IN", affectedCount: 2 });
});

test("a positive count correction can add more males than the previously recorded male count", async ({ page }) => {
  const synced = await mockBackend(page, true);
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Other count change", exact: true }).click();
  await dialog.getByLabel("Other count change").selectOption("COUNT_CORRECTION");
  await dialog.getByLabel("Signed adjustment").fill("51");
  await dialog.getByRole("button", { name: "Male", exact: true }).click();
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => synced.length).toBe(1);
  expect(synced[0].payload).toMatchObject({ eventType: "COUNT_CORRECTION", affectedCount: 0, populationDelta: 51, sexAllocation: { maleDelta: 51, femaleDelta: 0, unclassifiedDelta: 0 } });
});

test("rejects a negative count correction larger than the current population while offline", async ({ page }) => {
  const synced = await mockBackend(page);
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Other count change", exact: true }).click();
  await dialog.getByLabel("Other count change").selectOption("COUNT_CORRECTION");
  await dialog.getByLabel("Signed adjustment").fill("-101");
  await setSignal(page, false);
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText(/100|population|bird/i);
  expect(await queuedOperations(page)).toHaveLength(0);
  expect(synced).toHaveLength(0);
});

test("rejects an offline mixed-sex removal exceeding the available male count", async ({ page }) => {
  const synced = await mockBackend(page, true);
  await page.goto("/batches/2/data-entry");
  await page.getByRole("button", { name: "Bird count change" }).click();
  const dialog = page.getByRole("dialog", { name: "Population change" });
  await dialog.getByRole("button", { name: "Missing bird", exact: true }).click();
  await dialog.getByLabel("How many?").fill("51");
  await dialog.getByRole("button", { name: "Mixed", exact: true }).click();
  await dialog.getByLabel("Male allocation", { exact: true }).fill("51");
  await dialog.getByLabel("Female allocation", { exact: true }).fill("0");
  await dialog.getByLabel("Unclassified allocation", { exact: true }).fill("0");
  await setSignal(page, false);
  await dialog.getByRole("button", { name: "Save population event" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText(/male|sex|50|bird/i);
  expect(await queuedOperations(page)).toHaveLength(0);
  expect(synced).toHaveLength(0);
});
