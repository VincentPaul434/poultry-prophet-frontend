import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block", viewport: { width: 320, height: 721 } });
test.setTimeout(90_000);

async function openDashboard(page: Page, origin: string, manager = false) {
  const profile = { userId: 8, farmId: 1, role: manager ? "MANAGER" : "HANDLER", email: "worker@example.test", fullName: "Fixture User" };
  const items = Array.from({ length: 7 }, (_, index) => {
    const batch = {
      id: index + 1, farmId: 1, name: `Fixture batch ${index + 1}`, initialPopulation: 30,
      currentPopulation: 25, populationStatus: manager && index === 1 ? "RECONCILIATION_REQUIRED" : "VALID", populationWarning: null,
      startDate: "2026-11-01", hatchDate: "2026-11-01", farmEntryDate: "2026-11-01",
      bloodline: "Fixture", source: null, stageId: 1, stageName: "Brooding", stageAuto: true,
      status: "ACTIVE", handlerUserIds: [8], createdAt: "2026-11-01T00:00:00Z",
    };
    return { batch, summary: {
      healthRelatedDeaths: 0, accidentalDeaths: 0, totalDeaths: 0, recordedHealthEvents: 0,
      activeAlertCount: index === (manager ? 0 : 6) ? 1 : 0, highestActiveAlertSeverity: index === (manager ? 0 : 6) ? "WARNING" : null,
      lastEventDate: null, finance: null, tasks: { open: 0, overdue: 0 },
    } };
  });
  const alerts = [1, 2].map((id, index) => ({
    id, batchId: items[index].batch.id, batchName: items[index].batch.name,
    severity: "WARNING", message: `Fixture alert ${id}`, indicatorType: "HEALTH_CONCERN",
    acknowledged: false, createdAt: "2026-11-25T09:00:00Z",
  }));
  await page.addInitScript((user) => {
    localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "attention-count-fixture", user }));
    localStorage.setItem("pp_language", "en");
  }, profile);
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort("blockedbyclient");
    if (!url.pathname.startsWith("/api/backend/")) return ["GET", "HEAD"].includes(request.method()) ? route.continue() : route.abort("blockedbyclient");
    const path = url.pathname.slice("/api/backend".length);
    if (path === "/auth/refresh" && request.method() === "POST") return route.fulfill({ json: { ...profile, token: "fixture-token" } });
    if (manager && path === "/alerts/1/acknowledge" && request.method() === "POST") {
      alerts[0].acknowledged = true;
      items[0].summary.activeAlertCount = 0;
      items[0].summary.highestActiveAlertSeverity = null;
      return route.fulfill({ json: alerts[0] });
    }
    if (request.method() !== "GET") return route.abort("blockedbyclient");
    if (path === "/batches/1/overview") return route.fulfill({ json: {
      batch: items[0].batch, latestIndicator: null, recentRecords: [],
      activeAlerts: alerts.filter(alert => alert.batchId === 1 && !alert.acknowledged),
    } });
    if (path === "/batches/dashboard") return route.fulfill({ json: items });
    if (path === "/farm") return route.fulfill({ json: { id: 1, name: "Fixture farm", location: null, description: null } });
    if (path === "/alerts") return route.fulfill({ json: alerts });
    if (path === "/alerts/page") {
      const visible = url.searchParams.get("activeOnly") === "true" ? alerts.filter(alert => !alert.acknowledged) : alerts;
      return route.fulfill({ json: { items: visible, page: 0, size: 20, totalItems: visible.length, totalPages: 1, hasNext: false, hasPrevious: false } });
    }
    const targetBatch = items.find(item => path === `/batches/${item.batch.id}`);
    if (targetBatch) return route.fulfill({ json: targetBatch.batch });
    if (path === "/batches" || path === "/batches/archived" || path === "/incubation-cycles/attention" || path === "/invites/pending") return route.fulfill({ json: [] });
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 2, critical: 0, warning: 2, info: 0 } });
    if (path === "/tasks/handler-queue/summary") return route.fulfill({ json: { now: 0, upcoming: 0, done: 0 } });
    if (path === "/tasks/handler-queue") return route.fulfill({ json: { items: [], page: 0, size: 10, totalItems: 0, totalPages: 0, hasPrevious: false, hasNext: false } });
    if (path === "/offline/bootstrap") return route.fulfill({ json: { userId: 8, farmId: 1, batches: items.map(({ batch }) => batch), dashboard: items, products: [], tasks: [], vaccinationPlans: {}, overviews: {}, events: {}, inputs: {} } });
    if (path === "/version") return route.fulfill({ json: { application: "poultry-prophet", version: "test", environment: "test" } });
    if (path === "/health") return route.fulfill({ json: { status: "UP" } });
    return route.fulfill({ status: 404, json: { message: "Unexpected fixture request" } });
  });
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Active batches: 7")).toBeVisible({ timeout: 45_000 });
  return page.getByRole("region", { name: "Batches with alerts or count issues" });
}

test("search brings a flagged batch beyond the first page into its group", async ({ page, baseURL }) => {
  if (!baseURL || new URL(baseURL).hostname !== "localhost") throw new Error("The fixture requires localhost");
  const count = await openDashboard(page, new URL(baseURL).origin);
  await expect(page.getByText("Fixture batch 7", { exact: true })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Search batches" }).fill("Fixture batch 7");
  await expect(count.getByRole("link", { name: "Fixture batch 7", exact: true })).toBeVisible();
});

test("searching for a healthy batch keeps the home summary tiles removed", async ({ page, baseURL }) => {
  if (!baseURL || new URL(baseURL).hostname !== "localhost") throw new Error("The fixture requires localhost");
  const count = await openDashboard(page, new URL(baseURL).origin);
  await page.getByRole("textbox", { name: "Search batches" }).fill("Fixture batch 1");
  await expect(page.getByText("Fixture batch 1", { exact: true })).toBeVisible();
  await expect(count).toHaveCount(0);
  await expect(page.getByTestId("dashboard-summary")).toHaveCount(0);
});

test("View batch clears the alerts badge for that batch and leaves another batch unread", async ({ page, baseURL }) => {
  await openDashboard(page, new URL(baseURL!).origin);
  const badge = page.getByTestId("alerts-nav-badge").filter({ visible: true });
  await expect(badge).toHaveText("2");
  await page.goto("/alerts");
  await page.getByRole("link", { name: "View batch", exact: true }).first().click();
  await expect(page).toHaveURL(/\/batches\/\d+$/);
  await expect(badge).toHaveText("1");
  await page.reload();
  await expect(badge).toHaveText("1");
});


test("acknowledging inside the batch updates Needs action and preserves a count issue", async ({ page, baseURL }) => {
  const attention = await openDashboard(page, new URL(baseURL!).origin, true);
  await attention.getByRole("link", { name: "Fixture batch 1", exact: true }).click();
  await page.getByRole("link", { name: "1 alert", exact: true }).click();
  const alerts = page.getByRole("complementary", { name: "1 active alert" });
  await expect(alerts.getByText("Fixture alert 1")).toBeVisible();
  await alerts.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await expect(alerts).toHaveCount(0);
  await page.getByRole("button", { name: "Back to dashboard" }).click({ timeout: 10_000 });
  await expect(attention.getByRole("link", { name: "Fixture batch 1", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Fixture batch 1", exact: true })).toBeVisible();
  await expect(attention.getByRole("link", { name: "Fixture batch 2", exact: true })).toBeVisible();
});
