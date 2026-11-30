import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block" });

async function handlerSession(page: Page, privilegedRequests: string[]) {
  const handler = { userId: 7, email: "handler@example.test", fullName: "Fixture Handler", role: "HANDLER", farmId: 1 };
  await page.addInitScript((profile) => {
    localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "access-fixture", user: profile }));
    localStorage.setItem("pp_language", "en");
  }, handler);
  await page.route("**/api/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/backend", "");
    if (path.startsWith("/analytics/operations") || path.startsWith("/financial-transactions")) {
      privilegedRequests.push(path);
      return route.fulfill({ status: 403, json: { message: "Manager access required" } });
    }
    if (path === "/auth/refresh") return route.fulfill({ json: { ...handler, token: "handler-fixture" } });
    if (path === "/farm") return route.fulfill({ json: { id: 1, name: "Fixture Farm" } });
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 0, critical: 0, warning: 0, info: 0 } });
    if (path === "/offline/bootstrap") return route.fulfill({ json: { userId: 7, farmId: 1, role: "HANDLER", batches: [], dashboard: [], products: [], tasks: [], vaccinationPlans: {}, overviews: {}, events: {}, inputs: {} } });
    if (path === "/version") return route.fulfill({ json: { application: "poultry-prophet", version: "fixture", environment: "test" } });
    if (path === "/health") return route.fulfill({ json: { status: "UP" } });
    if (path === "/batches" || path === "/batches/dashboard" || path === "/alerts") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
}

for (const route of ["/operations", "/finance"] as const) {
  test(`a handler opening ${route} is redirected before privileged requests`, async ({ page }) => {
    const requests: string[] = [];
    await handlerSession(page, requests);
    await page.goto(route);
    await expect(page).toHaveURL(/\/dashboard(?:\?|$)/, { timeout: 8_000 });
    await expect(page.getByRole("heading", { name: "Farm overview" })).toHaveCount(0);
    expect(requests).toEqual([]);
  });
}
