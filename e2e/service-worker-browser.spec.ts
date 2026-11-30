import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("real service worker restores a visited page offline and falls back for an unvisited page", async ({ context, page }) => {
  const worker = readFileSync(join(process.cwd(), "public/sw.js"));
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/sw.js") { response.writeHead(200, { "Content-Type": "text/javascript" }); response.end(worker); return; }
    if (path === "/icon.svg") { response.writeHead(200, { "Content-Type": "image/svg+xml" }); response.end('<svg xmlns="http://www.w3.org/2000/svg"/>'); return; }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(path === "/offline" ? "<h1>Offline fallback fixture</h1>" : `<h1>Visited fixture ${path}</h1>`);
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    await page.goto(`${origin}/start`);
    await page.evaluate(async () => { await navigator.serviceWorker.register('/sw.js?version=qa-browser'); await navigator.serviceWorker.ready; });
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await page.goto(`${origin}/batches/1`);
    await expect(page.getByRole("heading", { name: "Visited fixture /batches/1" })).toBeVisible();
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Visited fixture /batches/1" })).toBeVisible();
    // The installed worker prepares the task route even before a user visits it.
    await page.goto(`${origin}/tasks`);
    await expect(page.getByRole("heading", { name: "Visited fixture /tasks" })).toBeVisible();
    await page.goto(`${origin}/batches/not-cached`);
    await expect(page.getByRole("heading", { name: "Offline fallback fixture" })).toBeVisible();
  } finally {
    await context.setOffline(false);
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("a worker update prepares previously visited batch pages from the new build and preserves the outbox", async ({ context, page }) => {
  const worker = readFileSync(join(process.cwd(), "public/sw.js"));
  let release = "old";
  const preparationCookies: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (release === "new" && path.startsWith("/batches/")) preparationCookies.push(request.headers.cookie);
    if (path === "/sw.js") { response.writeHead(200, { "Content-Type": "text/javascript" }); response.end(worker); return; }
    if (path === "/icon.svg") { response.writeHead(200, { "Content-Type": "image/svg+xml" }); response.end('<svg xmlns="http://www.w3.org/2000/svg"/>'); return; }
    if (path.startsWith("/_next/static/")) { response.writeHead(200, { "Content-Type": "text/javascript" }); response.end(`window.fixtureAsset=${JSON.stringify(release)}`); return; }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(path === "/offline" ? "<h1>Offline fallback fixture</h1>" :
      `<h1>${release} ${path}</h1><script src="/_next/static/chunks/${release === "old" ? "aaaaaaaa" : "bbbbbbbb"}.js"></script>`);
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    await context.addCookies([{ name: "fixture-session", value: "private", url: origin }]);
    await page.goto(`${origin}/start`);
    await page.evaluate(async () => { await navigator.serviceWorker.register("/sw.js?version=old"); await navigator.serviceWorker.ready; });
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await page.evaluate(() => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("fixture-outbox", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("records");
      request.onsuccess = () => { const tx = request.result.transaction("records", "readwrite"); tx.objectStore("records").put("pending-note", "one"); tx.oncomplete = () => { request.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
      request.onerror = () => reject(request.error);
    }));
    await page.goto(`${origin}/batches/123`);
    await page.goto(`${origin}/batches/123/data-entry?from=batch`);
    release = "new";
    await page.evaluate(() => navigator.serviceWorker.register("/sw.js?version=new"));
    await expect.poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))).toBe(true);
    expect(preparationCookies.length).toBeGreaterThan(0);
    expect(preparationCookies.every((cookie) => cookie == null)).toBe(true);
    await page.close();
    page = await context.newPage();
    await page.goto(`${origin}/dashboard`);
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL.includes("version=new"))).toBe(true);
    await context.setOffline(true);
    await page.goto(`${origin}/batches/123`);
    await expect(page.getByRole("heading", { name: "new /batches/123" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { fixtureAsset: string }).fixtureAsset)).toBe("new");
    await page.goto(`${origin}/batches/123/data-entry?from=dashboard`);
    await expect(page.getByRole("heading", { name: "new /batches/123/data-entry" })).toBeVisible();
    const queued = await page.evaluate(() => new Promise<string>((resolve, reject) => {
      const request = indexedDB.open("fixture-outbox", 1);
      request.onsuccess = () => { const read = request.result.transaction("records").objectStore("records").get("one"); read.onsuccess = () => { request.result.close(); resolve(read.result); }; read.onerror = () => reject(read.error); };
      request.onerror = () => reject(request.error);
    }));
    expect(queued).toBe("pending-note");
  } finally {
    await context.setOffline(false);
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("shell cleanup waits for other pages and preserves the offline outbox", async ({ context, page }) => {
  const worker = readFileSync(join(process.cwd(), "public/sw.js"));
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path === "/sw.js") { response.writeHead(200, { "Content-Type": "text/javascript" }); response.end(worker); return; }
    if (path === "/icon.svg") { response.writeHead(200, { "Content-Type": "image/svg+xml" }); response.end('<svg xmlns="http://www.w3.org/2000/svg"/>'); return; }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<h1>Fixture ${path}</h1>`);
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    await page.goto(`${origin}/start`);
    await page.evaluate(async () => {
      for (const name of ['poultry-prophet-shell-old-1', 'poultry-prophet-shell-old-2', 'poultry-prophet-shell-old-3', 'other-app']) {
        await caches.open(name);
      }
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('cleanup-fixture', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('outbox');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction('outbox', 'readwrite');
          transaction.objectStore('outbox').put('queued measurement', 'operation-1');
          transaction.oncomplete = () => { db.close(); resolve(); };
          transaction.onerror = () => reject(transaction.error);
        };
      });
      await navigator.serviceWorker.register('/sw.js?version=cleanup');
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    const otherPage = await context.newPage();
    await otherPage.goto(`${origin}/other-page`);
    await page.evaluate(() => navigator.serviceWorker.controller?.postMessage({ type: 'RETIRE_OLD_SHELL_CACHES', version: 'cleanup' }));
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => caches.has('poultry-prophet-shell-old-1'))).toBe(true);
    await otherPage.close();
    await page.evaluate(() => navigator.serviceWorker.controller?.postMessage({ type: 'RETIRE_OLD_SHELL_CACHES', version: 'cleanup' }));
    await expect.poll(() => page.evaluate(() => caches.has('poultry-prophet-shell-old-1'))).toBe(false);
    expect((await page.evaluate(() => caches.keys())).sort()).toEqual(['other-app', 'poultry-prophet-shell-cleanup', 'poultry-prophet-shell-old-3']);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Fixture /start' })).toBeVisible();
    const queued = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('cleanup-fixture');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const read = db.transaction('outbox', 'readonly').objectStore('outbox').get('operation-1');
        read.onsuccess = () => { db.close(); resolve(read.result); };
        read.onerror = () => reject(read.error);
      };
    }));
    expect(queued).toBe('queued measurement');
  } finally {
    await context.setOffline(false);
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
