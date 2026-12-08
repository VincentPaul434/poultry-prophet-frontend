import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block" });

const manager = {
  userId: 7,
  email: "manager@example.test",
  fullName: "Fixture Manager",
  role: "MANAGER",
  farmId: 1,
};

async function mockManagerBackend(page: Page) {
  await page.addInitScript((profile) => {
    localStorage.setItem("pp_auth_session", JSON.stringify({ sessionId: "products-manager", user: profile }));
  }, manager);

  await page.route("**/api/backend/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/backend", "");

    if (path === "/auth/refresh") return route.fulfill({ json: { ...manager, token: "products-manager-token" } });
    if (path === "/farm") return route.fulfill({ json: { id: 1, name: "Sunrise Farm" } });
    if (path === "/alerts") return route.fulfill({ json: [] });
    if (path === "/alerts/page") {
      return route.fulfill({
        json: { items: [], page: 0, size: 20, totalItems: 0, totalPages: 0, hasPrevious: false, hasNext: false },
      });
    }
    if (path === "/alerts/summary") return route.fulfill({ json: { activeTotal: 0, critical: 0, warning: 0, info: 0 } });
    if (path === "/batches") return route.fulfill({ json: [{ id: 1, name: "October Hatch" }] });
    if (path === "/inventory/products" || path === "/inventory/pending-review") return route.fulfill({ json: [] });
    if (path === "/inputs/page") {
      return route.fulfill({
        json: {
          items: [{
            id: 1,
            farmId: 1,
            batchId: 1,
            incubationCycleId: null,
            recordedAt: "2026-11-17T08:00:00Z",
            productType: "MEDICINE",
            brandName: "Recovery Plus",
            productName: null,
            quantity: 2,
            unit: "sachets",
            purpose: "Supportive care",
            notes: null,
            farmProductId: 1,
            calculatedCost: 120,
            inventoryStatus: "DEDUCTED",
          }],
          page: 0,
          size: 20,
          totalItems: 1,
          totalPages: 1,
          hasPrevious: false,
          hasNext: false,
        },
      });
    }
    if (path === "/offline/bootstrap") {
      return route.fulfill({
        json: { userId: 7, farmId: 1, batches: [], dashboard: [], products: [], tasks: [], vaccinationPlans: {}, overviews: {}, events: {}, inputs: {} },
      });
    }
    if (path === "/version") {
      return route.fulfill({
        json: { application: "poultry-prophet", version: "e2e", commitSha: "e2e", buildTime: "2026-11-17T00:00:00Z", environment: "test", compatibleFrontendVersion: "0.1.0-validation" },
      });
    }
    if (path === "/health") return route.fulfill({ json: { status: "UP" } });

    return route.fulfill({ json: {} });
  });
}

test("manager products separates inventory from handler-recorded usage history", async ({ page }, testInfo) => {
  await mockManagerBackend(page);
  await page.goto("/inputs");

  await expect(page.getByRole("heading", { name: "Products", exact: true })).toBeVisible();
  await expect(page.getByText("Manage inventory and review product history.")).toBeVisible();

  const tabs = page.getByTestId("product-tabs");
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  await expect(tabs.getByRole("tab", { name: "Inventory" })).toHaveAttribute("aria-selected", "true");
  await expect(tabs.getByRole("tab", { name: "History (1)" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: /record usage/i })).toHaveCount(0);
  await expect(page.getByText("Record product used", { exact: true })).toHaveCount(0);

  await tabs.getByRole("tab", { name: "History (1)" }).click();
  const history = page.getByRole("region", { name: "Product history" });
  if (testInfo.project.name.startsWith("mobile-chromium-")) {
    const record = history.getByRole("article").filter({ has: page.getByRole("heading", { name: "Recovery Plus" }) });
    await expect(record).toBeVisible();
    await expect(record.getByText("October Hatch", { exact: true })).toBeVisible();
  } else {
    const table = history.getByRole("table");
    await expect(table).toBeVisible();
    await expect(table.getByText("Recovery Plus", { exact: true })).toBeVisible();
    await expect(table.getByRole("cell", { name: "October Hatch" })).toBeVisible();
  }
});

test("refreshes an expired access token and retries adding a product after a 401", async ({ page }) => {
  await mockManagerBackend(page);
  let refreshes = 0;
  const authorizations: string[] = [];
  let created = 0;
  await page.route("**/api/backend/auth/refresh", (route) => {
    refreshes++;
    return route.fulfill({ json: { ...manager, token: refreshes === 1 ? "expired-access" : "renewed-access" } });
  });
  await page.route("**/api/backend/inventory/products", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const authorization = route.request().headers().authorization ?? "";
    authorizations.push(authorization);
    if (authorization !== "Bearer renewed-access") return route.fulfill({ status: 401, json: { message: "Authentication required" } });
    created++;
    return route.fulfill({ status: 201, json: { id: 10, brandName: "Test feed", productType: "MEDICINE", stockUnit: "sachet", stockOnHand: 0, active: true } });
  });
  await page.goto("/inputs");
  await page.getByRole("button", { name: "Add product" }).click();
  const dialog = page.getByRole("dialog", { name: "Add farm product" });
  await dialog.getByLabel("Product / brand").fill("Test feed");
  await dialog.getByRole("button", { name: "Save product" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => created).toBe(1);
  expect(authorizations).toEqual(["Bearer expired-access", "Bearer renewed-access"]);
  expect(refreshes).toBe(2);
});

test("labels only products with demo stock history on mobile", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith("mobile-chromium-"), "Mobile inventory cards.");
  await mockManagerBackend(page);
  await page.route("**/api/backend/inventory/products?*", (route) => route.fulfill({ json: [
    { id: 1, brandName: "Mixed demo feed", productType: "FEED", stockUnit: "pack", stockOnHand: 70, averageUnitCost: 65, inventoryValue: 4550, valuationStatus: "VALUED", active: true, lowStock: false, demoStockHistory: true },
    { id: 2, brandName: "Ordinary feed", productType: "FEED", stockUnit: "pack", stockOnHand: 20, averageUnitCost: 70, inventoryValue: 1400, valuationStatus: "VALUED", active: true, lowStock: false, demoStockHistory: false },
  ] }));
  await page.goto("/inputs");
  const demo = page.locator("article").filter({ hasText: "Mixed demo feed" });
  const ordinary = page.locator("article").filter({ hasText: "Ordinary feed" });
  await expect(demo.getByText("Demo stock in history · verify on hand and cost")).toBeVisible();
  await expect(ordinary.getByText(/Demo stock/)).toHaveCount(0);
});

test("refreshes the displayed stock after an addition without a manual reload", async ({ page }, testInfo) => {
  await mockManagerBackend(page);
  let stockOnHand = 10;
  const product = {
    id: 2,
    brandName: "Vaccine A",
    productType: "VACCINE",
    stockUnit: "vial",
    stockOnHand,
    averageUnitCost: 10,
    inventoryValue: 100,
    valuationStatus: "VALUED",
    active: true,
    allowFractionalQuantity: false,
    lowStock: false,
  };

  await page.route("**/api/backend/inventory/products?*", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({ json: [{ ...product, stockOnHand }] });
  });
  await page.route("**/api/backend/inventory/products/2/stock-ins", async (route) => {
    const payload = route.request().postDataJSON() as { quantity: number; operationId?: string };
    stockOnHand += Number(payload.quantity);
    return route.fulfill({ json: {
      id: 22,
      farmProductId: 2,
      movementType: "STOCK_IN",
      quantityDelta: payload.quantity,
      balanceAfter: stockOnHand,
      unitCostSnapshot: 10,
      inventoryValueDelta: Number(payload.quantity) * 10,
      costStatus: "VALUED",
      costedAt: "2026-11-30T00:00:00Z",
      occurredAt: "2026-11-30T00:00:00Z",
      batchId: null,
      farmInputLogId: null,
      financialTransactionId: null,
      reversesMovementId: null,
      reason: null,
      recordedBy: 7,
      operationId: payload.operationId ?? null,
      averageUnitCostAfter: 10,
      inventoryValueAfter: stockOnHand * 10,
    } });
  });

  await page.goto("/inputs");
  const visibleStock = (value: string) => {
    const matches = page.getByText(`${value} vial`, { exact: true });
    return testInfo.project.name.startsWith("mobile-chromium-") ? matches.first() : matches.nth(1);
  };
  await expect(visibleStock("10")).toBeVisible();
  await page.getByRole("button", { name: "More actions for Vaccine A" }).first().click();
  await page.getByRole("menuitem", { name: "Add stock" }).click();
  const dialog = page.getByRole("dialog", { name: "Add stock" });
  await dialog.getByLabel("Quantity purchased").fill("5");
  await dialog.getByLabel("Price per vial").fill("10");
  await dialog.getByRole("button", { name: "Record purchase" }).click();

  await expect(dialog).toBeHidden();
  await expect(visibleStock("15")).toBeVisible();
});

test("manager can edit product details after an accidental submission", async ({ page }) => {
  await mockManagerBackend(page);
  let updated: Record<string, unknown> | null = null;
  const product = { id: 2, brandName: "Vaccine A", productType: "VACCINE", stockUnit: "vial", stockOnHand: 10, averageUnitCost: 10, active: true, allowFractionalQuantity: false, lowStock: false };
  await page.route("**/api/backend/inventory/products?*", route => route.fulfill({ json: [product] }));
  await page.route("**/api/backend/inventory/movements/page?*", route => route.fulfill({ json: { items: [], page: 0, size: 20, totalItems: 0, totalPages: 0, hasPrevious: false, hasNext: false } }));
  await page.route("**/api/backend/inventory/products/2", async route => {
    if (route.request().method() !== "PATCH") return route.fallback();
    updated = route.request().postDataJSON();
    return route.fulfill({ json: { ...product, ...updated, id: 2 } });
  });

  await page.goto("/inputs");
  await page.getByRole("button", { name: "More actions for Vaccine A" }).first().click();
  await page.getByRole("menuitem", { name: "Edit product" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit product" });
  await dialog.getByLabel("Product / brand").fill("Vaccine A corrected");
  await dialog.getByLabel("Generic name / variant").fill("Booster");
  await dialog.getByLabel("Low-stock reminder (optional)").fill("3");
  await dialog.getByRole("button", { name: "Save changes" }).click();

  await expect(dialog).toBeHidden();
  expect(updated).toMatchObject({ brandName: "Vaccine A corrected", productName: "Booster", reorderLevel: 3, stockUnit: "vial", allowFractionalQuantity: false });
});

test("manager can edit the stock count directly from inventory", async ({ page }) => {
  await mockManagerBackend(page);
  let corrected: Record<string, unknown> | null = null;
  const product = { id: 2, brandName: "Vaccine A", productType: "VACCINE", stockUnit: "vial", stockOnHand: 10, averageUnitCost: 10, active: true, allowFractionalQuantity: false, lowStock: false, hasStockAdded: true };
  await page.route("**/api/backend/inventory/products?*", route => route.fulfill({ json: [product] }));
  await page.route("**/api/backend/inventory/movements/page?*", route => route.fulfill({ json: { items: [], page: 0, size: 20, totalItems: 0, totalPages: 0, hasPrevious: false, hasNext: false } }));
  await page.route("**/api/backend/inventory/products/2/adjustments", async route => {
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    corrected = payload;
    return route.fulfill({ json: { id: 87, farmProductId: 2, quantityDelta: payload.quantityDelta, balanceAfter: 8 } });
  });

  await page.goto("/inputs");
  await page.getByRole("button", { name: "More actions for Vaccine A" }).first().click();
  await page.getByRole("menuitem", { name: "Edit stock", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit stock" });
  await expect(dialog.getByLabel("Quantity on hand (vial)")).toHaveValue("10");
  await dialog.getByLabel("Quantity on hand (vial)").fill("8");
  await dialog.getByLabel("Average cost per unit").fill("12");
  await dialog.getByRole("button", { name: "Save changes" }).click();

  await expect(dialog).toBeHidden();
  expect(corrected).toMatchObject({ quantityDelta: -2, correctedUnitCost: 12, expectedStockOnHand: 10, expectedUnitCost: 10, reason: "Stock count and cost correction" });
  await expect(page.getByRole("tab", { name: "Inventory" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /History/ }).click();
  await page.getByRole("button", { name: "Stock movements" }).click();
  await expect(page.getByRole("region", { name: "Stock movement history" }).getByRole("button", { name: "Edit stock" })).toHaveCount(0);
});

test("stock must be added before it can be edited", async ({ page }) => {
  await mockManagerBackend(page);
  await page.route("**/api/backend/inventory/products?*", route => route.fulfill({ json: [
    { id: 1, brandName: "New product", productType: "FEED", stockUnit: "bag", stockOnHand: 0, active: true, lowStock: false, hasStockAdded: false },
    { id: 2, brandName: "Previously stocked", productType: "FEED", stockUnit: "bag", stockOnHand: 0, active: true, lowStock: false, hasStockAdded: true },
  ] }));
  await page.goto("/inputs");
  await page.getByRole("button", { name: "More actions for New product" }).first().click();
  await expect(page.getByRole("menuitem", { name: "Edit stock", exact: true })).toBeDisabled();
  await expect(page.getByText("Add stock before editing it.")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Add stock", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "More actions for Previously stocked" }).first().click();
  await expect(page.getByRole("menu", { name: "Actions for Previously stocked" }).getByRole("menuitem", { name: "Edit stock", exact: true })).toBeEnabled();
});

test("manager sets a low-stock threshold for an existing product", async ({ page }) => {
  await mockManagerBackend(page);
  let sent: unknown;
  await page.route("**/api/backend/inventory/products/2/reorder-level", async route => { sent = route.request().postDataJSON(); return route.fulfill({ json: { id: 2, reorderLevel: 5, lowStock: true } }); });
  await page.route("**/api/backend/inventory/products?*", route => route.fulfill({ json: [
    { id: 2, brandName: "Vaccine A", productType: "VACCINE", stockUnit: "vial", stockOnHand: 5, active: true, lowStock: false, demoStockHistory: false },
  ] }));
  await page.goto("/inputs");
  await page.getByRole("button", { name: "More actions for Vaccine A" }).first().click();
  await page.getByRole("menuitem", { name: "Low-stock reminder" }).click();
  const dialog = page.getByRole("dialog", { name: "Low-stock reminder" });
  await dialog.getByLabel("Remind at or below").fill("5");
  await dialog.getByRole("button", { name: "Save reminder" }).click();
  await expect.poll(() => sent).toEqual({ reorderLevel: 5 });
});

test("shows paid stock additions and opening balances in stock history", async ({ page }) => {
  await mockManagerBackend(page);
  await page.route("**/api/backend/inventory/products?*", (route) => route.fulfill({ json: [
    { id: 29, brandName: "Fixture vaccine", productType: "VACCINE", stockUnit: "vial", stockOnHand: 8, active: true },
    { id: 30, brandName: "Fixture syringes", productType: "OTHER", stockUnit: "pc", stockOnHand: 50, active: true },
  ] }));
  const purchase = { id: 87, farmProductId: 29, movementType: "STOCK_IN", quantityDelta: 5, balanceAfter: 8, occurredAt: "2026-12-01T00:00:00Z", financialTransactionId: 33, calculatedTotal: 1100 };
  const opening = { id: 86, farmProductId: 30, movementType: "OPENING_BALANCE", quantityDelta: 50, balanceAfter: 50, occurredAt: "2026-12-01T04:28:15Z", financialTransactionId: null, calculatedTotal: 250 };
  await page.route("**/api/backend/inventory/movements/page?*", (route) => {
    const product = new URL(route.request().url()).searchParams.get("productId");
    const items = [purchase, opening].filter(row => !product || String(row.farmProductId) === product);
    return route.fulfill({ json: { items, page: 0, size: 20, totalItems: items.length, totalPages: 1, hasPrevious: false, hasNext: false } });
  });
  await page.route("**/api/backend/financial-transactions/page?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("sourceType")).toBe("INVENTORY_PURCHASE");
    expect(params.get("farmWide")).toBe("true");
    expect(params.get("start")).toBe("2026-12-01");
    expect(params.get("end")).toBe("2026-12-01");
    return route.fulfill({ json: { items: [{ id: 33, category: "VACCINE", sourceType: "INVENTORY_PURCHASE", type: "EXPENSE", amount: 1100, currency: "PHP", transactionDate: "2026-12-01" }], page: 0, size: 10, totalItems: 1, totalPages: 1, hasPrevious: false, hasNext: false } });
  });
  await page.goto("/inputs");
  await page.getByRole("tab", { name: /^History/ }).click();
  await page.getByRole("button", { name: "Stock movements", exact: true }).click();
  const history = page.getByRole("region", { name: "Stock movement history" });
  const vaccine = history.getByRole("listitem").filter({ hasText: "Fixture vaccine" });
  await expect(vaccine).toContainText("5 vial");
  await expect(vaccine).toContainText("₱1,100.00");
  await expect(vaccine.getByRole("link", { name: "View cash purchase" })).toHaveAttribute("href", /\/finance\?.*source=INVENTORY_PURCHASE/);
  const syringes = history.getByRole("listitem").filter({ hasText: "Fixture syringes" });
  await expect(syringes).toContainText("Opening balance");
  await expect(syringes).toContainText("₱250.00");
  await expect(syringes.getByRole("link", { name: "View cash purchase" })).toHaveCount(0);
  await history.getByRole("combobox", { name: "Filter stock movements by product" }).selectOption("29");
  await expect(vaccine).toBeVisible();
  await expect(syringes).toHaveCount(0);
  await vaccine.getByRole("link", { name: "View cash purchase" }).click();
  const transactions = page.getByTestId("finance-transaction-list");
  await expect(transactions.getByText("Inventory purchase", { exact: true })).toBeVisible();
  await expect(transactions).toContainText("−₱1,100");
});

test("a new product can continue to purchase without an opening balance", async ({ page }) => {
  await mockManagerBackend(page);
  let created: Record<string, unknown> | null = null;
  let submittedStock: Record<string, unknown> | null = null;
  const product = { id: 30, brandName: "Fixture syringes", productType: "OTHER", stockUnit: "pc", stockOnHand: 0, averageUnitCost: null, active: true, allowFractionalQuantity: false };
  await page.route("**/api/backend/inventory/products**", (route) => {
    if (route.request().url().endsWith("/stock-ins")) {
      submittedStock = route.request().postDataJSON();
      return route.fulfill({ json: { id: 88, farmProductId: 30, financialTransactionId: 34, occurredAt: "2026-12-01T00:00:00Z" } });
    }
    if (route.request().method() === "POST") {
      created = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: product });
    }
    return route.fulfill({ json: created ? [product] : [] });
  });
  await page.goto("/inputs");
  await page.getByRole("button", { name: "Add product", exact: true }).click();
  const create = page.getByRole("dialog", { name: "Add farm product" });
  await expect(create.getByLabel(/Starting stock/)).toHaveAttribute("step", "1");
  await create.getByLabel("Product / brand").fill("Fixture syringes");
  await create.getByLabel("Inventory unit").fill("pc");
  await create.getByLabel(/Starting stock/).fill("50");
  const continueButton = create.getByRole("button", { name: "Save and record purchase" });
  await expect(continueButton).toBeDisabled();
  await create.getByLabel(/Starting stock/).clear();
  await continueButton.click();
  const stock = page.getByRole("dialog", { name: "Add stock" });
  await expect(stock.getByText(/Fixture syringes/)).toBeVisible();
  expect(created).toMatchObject({ openingQuantity: 0, openingUnitCost: null });
  await stock.getByLabel("Quantity purchased").fill("50");
  await stock.getByLabel("Price per pc").fill("5");
  await stock.getByRole("button", { name: "Record purchase" }).click();
  await expect(stock).toBeHidden();
  expect(submittedStock).toMatchObject({ quantity: 50, purchaseUnitCost: 5, freeOfCharge: false });
});
