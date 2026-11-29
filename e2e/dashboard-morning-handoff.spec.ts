import { expect, test, type BrowserContext } from "@playwright/test";

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });
test.setTimeout(90_000);

const batch = {
  id: 7,
  farmId: 1,
  name: "Fixture batch",
  initialPopulation: 30,
  currentPopulation: 25,
  populationStatus: "VALID",
  populationWarning: null,
  startDate: "2026-11-01",
  hatchDate: "2026-11-01",
  farmEntryDate: "2026-11-01",
  bloodline: "Fixture",
  source: "Own hatch",
  stageId: 1,
  stageName: "Brooding",
  stageAuto: true,
  status: "ACTIVE",
  handlerUserIds: [8],
  createdAt: "2026-11-01T00:00:00Z",
};

const summary = {
  healthRelatedDeaths: 0,
  accidentalDeaths: 0,
  totalDeaths: 0,
  recordedHealthEvents: 0,
  activeAlertCount: 0,
  highestActiveAlertSeverity: null,
  lastEventDate: null,
  finance: null,
  tasks: { open: 0, overdue: 0 },
};

async function mockDashboard(context: BrowserContext, role: "MANAGER" | "HANDLER", baseURL: string | undefined) {
  if (!baseURL || new URL(baseURL).hostname !== "localhost") throw new Error("The fixture requires localhost");
  const origin = new URL(baseURL).origin;
  const user = { userId: 8, farmId: 1, role, email: "fixture@example.test", fullName: "Fixture User" };
  const dashboard = [{ batch, summary }];
  await context.addInitScript((profile) => {
    localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "morning-handoff-fixture", user: profile }));
    localStorage.setItem("pp_language", "en");
  }, user);
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort("blockedbyclient");
    if (!url.pathname.startsWith("/api/backend/")) return ["GET", "HEAD"].includes(request.method()) ? route.continue() : route.abort("blockedbyclient");
    const path = url.pathname.slice("/api/backend".length);
    if (path === "/auth/refresh" && request.method() === "POST") return route.fulfill({ json: { ...user, token: "fixture-token" } });
    if (request.method() !== "GET") return route.abort("blockedbyclient");
    if (path === "/batches/dashboard") return route.fulfill({ json: dashboard });
    if (path === "/farm") return route.fulfill({ json: { id: 1, name: "Fixture farm" } });
    if (path === "/tasks/summary") return route.fulfill({ json: { open: 0, late: 0, today: 0, upcoming: 0, noDueDate: 0, completed: 0, cancelled: 0 } });
    if (path === "/alerts" || path === "/batches" || path === "/batches/archived" || path === "/incubation-cycles/attention" || path === "/invites/pending") return route.fulfill({ json: [] });
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 0, critical: 0, warning: 0, info: 0 } });
    if (path === "/tasks/handler-queue/summary") return route.fulfill({ json: { now: 0, upcoming: 0, done: 0 } });
    if (path === "/tasks/handler-queue") return route.fulfill({ json: { items: [], page: 0, size: 10, totalItems: 0, totalPages: 0, hasNext: false, hasPrevious: false } });
    if (path === "/offline/bootstrap") return route.fulfill({ json: { userId: 8, farmId: 1, batches: [batch], dashboard, products: [], tasks: [], vaccinationPlans: {}, overviews: {}, events: {}, inputs: {} } });
    if (path === "/version") return route.fulfill({ json: { application: "poultry-prophet", version: "test", environment: "test" } });
    if (path === "/health") return route.fulfill({ json: { status: "UP" } });
    return route.fulfill({ status: 404, json: { message: "Unexpected fixture request" } });
  });
}

test("manager morning handoff keeps search, filter, open, and create actions reachable", async ({ page, context, baseURL }) => {
  await mockDashboard(context, "MANAGER", baseURL);
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Active batches: 1")).toBeVisible({ timeout: 45_000 });

  const search = page.getByRole("textbox", { name: "Search batches" });
  await search.fill("Fixture batch");
  await expect(page.getByText("Fixture batch", { exact: true })).toBeVisible();
  await page.getByLabel("Filter batches by stage").selectOption("Brooding");
  await expect(page.locator('a[href="/batches/7"]').first()).toBeVisible();

  await page.setViewportSize({ width: 280, height: 653 });
  const narrowBeforeDialog = await page.evaluate(() => ({ documentWidth: document.documentElement.scrollWidth, viewportWidth: window.innerWidth }));
  expect(narrowBeforeDialog.documentWidth).toBeLessThanOrEqual(narrowBeforeDialog.viewportWidth + 1);

  await page.getByRole("button", { name: /new batch/i }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("heading")).toBeVisible();

  const narrowViewport = await page.evaluate(() => ({ documentWidth: document.documentElement.scrollWidth, viewportWidth: window.innerWidth }));
  expect(narrowViewport.documentWidth).toBeLessThanOrEqual(narrowViewport.viewportWidth + 1);
});

test("handler morning handoff keeps the dashboard Log now destination", async ({ page, context, baseURL }) => {
  await mockDashboard(context, "HANDLER", baseURL);
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Active batches: 1")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("link", { name: "Log an event for Fixture batch" })).toHaveAttribute(
    "href",
    "/batches/7/data-entry?from=dashboard#record-event",
  );
  await page.setViewportSize({ width: 280, height: 653 });
  const narrowViewport = await page.evaluate(() => ({ documentWidth: document.documentElement.scrollWidth, viewportWidth: window.innerWidth }));
  expect(narrowViewport.documentWidth).toBeLessThanOrEqual(narrowViewport.viewportWidth + 1);
});
