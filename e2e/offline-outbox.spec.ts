import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

test("background session fencing preserves queued records and is shared across pages", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([loadDatabase(first), loadDatabase(second)]);
  await first.evaluate(async () => {
    const db = (window as unknown as { offlineDb: { putOutboxOperation: (value: object) => Promise<void>; setBackgroundSession: (value: object | null) => Promise<void> } }).offlineDb;
    await db.putOutboxOperation({ operationId: "fence-test", schemaVersion: 1, entityType: "BATCH_EVENT", userId: 7, farmId: 12, batchId: 4, payload: {}, occurredAt: "2026-11-01", queuedAt: "2026-11-01" });
    await db.setBackgroundSession({ sessionId: "session-one", userId: 7, farmId: 12 });
  });
  const active = await second.evaluate(() => (window as unknown as { offlineDb: { getBackgroundSession: () => Promise<unknown> } }).offlineDb.getBackgroundSession());
  expect(active).toEqual({ sessionId: "session-one", userId: 7, farmId: 12 });
  await first.evaluate(() => (window as unknown as { offlineDb: { setBackgroundSession: (value: null) => Promise<void> } }).offlineDb.setBackgroundSession(null));
  const result = await second.evaluate(async () => { const db = (window as unknown as { offlineDb: { getBackgroundSession: () => Promise<unknown>; listOutbox: (user: number, farm: number) => Promise<{ operationId: string }[]> } }).offlineDb; return { scope: await db.getBackgroundSession(), entries: await db.listOutbox(7, 12) }; });
  expect(result.scope).toBeNull();
  expect(result.entries.map((entry: { operationId: string }) => entry.operationId)).toEqual(["fence-test"]);
});

test("farm profile survives reopening and stays scoped to the signed-in user and farm", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: { saveFarmProfileSnapshot: (user: number, farm: number, profile: object) => Promise<void> } }).offlineDb;
    await db.saveFarmProfileSnapshot(1, 2, { id: 2, name: "Test farm", location: null, description: null });
  });
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: { getFarmProfileSnapshot: (user: number, farm: number) => Promise<unknown> } }).offlineDb;
    return [await db.getFarmProfileSnapshot(1, 2), await db.getFarmProfileSnapshot(3, 2), await db.getFarmProfileSnapshot(1, 3)];
  });
  expect(result).toEqual([{ id: 2, name: "Test farm", location: null, description: null }, null, null]);
});

test("removing a task snapshot preserves queued work and other accounts", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      saveOfflineBootstrap: (user: number, farm: number, data: object) => Promise<void>;
      getOfflineBootstrap: (user: number, farm: number) => Promise<{ tasks: { id: number }[] }>;
      removeDeletedTaskSnapshot: (user: number, farm: number, id: number) => Promise<void>;
      putOutboxOperation: (operation: object) => Promise<void>;
      listOutbox: (user: number, farm: number) => Promise<{ operationId: string }[]>;
    } }).offlineDb;
    await db.saveOfflineBootstrap(1, 2, { tasks: [{ id: 7 }, { id: 8 }] });
    await db.saveOfflineBootstrap(3, 2, { tasks: [{ id: 7 }] });
    await db.putOutboxOperation({ operationId: "pending-task", schemaVersion: 1, entityType: "TASK_STATUS", userId: 1, farmId: 2, batchId: 4, payload: { taskId: 7 }, occurredAt: "2026-11-01", queuedAt: "2026-11-01" });
    await db.removeDeletedTaskSnapshot(1, 2, 7);
    return { own: (await db.getOfflineBootstrap(1, 2)).tasks, other: (await db.getOfflineBootstrap(3, 2)).tasks, pending: await db.listOutbox(1, 2) };
  });
  expect(result.own).toEqual([{ id: 8 }]);
  expect(result.other).toEqual([{ id: 7 }]);
  expect(result.pending.map((entry) => entry.operationId)).toEqual(["pending-task"]);
});

test("concurrent task refresh preserves its task changes without discarding fresh farm data", async ({ context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      saveOfflineBootstrap: (u:number, f:number, data:object, started?:number) => Promise<boolean>;
      saveOfflineTaskSnapshot: (u:number, f:number, tasks:object[], started:number) => Promise<boolean>;
      getOfflineBootstrap: (u:number, f:number) => Promise<{ batches: {name:string}[]; tasks:{id:number}[] }>;
      putOutboxOperation: (operation:object) => Promise<void>;
      listOutbox: (u:number, f:number) => Promise<{operationId:string}[]>;
    } }).offlineDb;
    const pause = () => new Promise(resolve => setTimeout(resolve, 10));
    const original = { batches:[{name:"old"}], tasks:[{id:7}] };
    await db.saveOfflineBootstrap(1,2,original);
    await db.saveOfflineBootstrap(3,2,original);
    await db.putOutboxOperation({ operationId:"pending-test", schemaVersion:1, entityType:"TASK_STATUS", userId:1, farmId:2, batchId:4, payload:{taskId:7}, occurredAt:"2026-11-01", queuedAt:"2026-11-01" });
    await pause(); const fullStarted = Date.now(); await pause();
    const taskSaved = await db.saveOfflineTaskSnapshot(1,2,[],Date.now()); await pause();
    const fullSaved = await db.saveOfflineBootstrap(1,2,{batches:[{name:"fresh"}],tasks:[{id:7}]},fullStarted);
    return {taskSaved,fullSaved,own:await db.getOfflineBootstrap(1,2),other:await db.getOfflineBootstrap(3,2),pending:await db.listOutbox(1,2)};
  });
  expect(result.taskSaved).toBe(true);
  expect(result.fullSaved).toBe(true);
  expect(result.own).toEqual({batches:[{name:"fresh"}],tasks:[]});
  expect(result.other).toEqual({batches:[{name:"old"}],tasks:[{id:7}]});
  expect(result.pending.map(x=>x.operationId)).toEqual(["pending-test"]);
});

test("older full and task refreshes cannot overwrite a newer full snapshot", async ({ context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({ contentType:"text/html",body:"<html></html>" }));
  const page=await context.newPage(); await loadDatabase(page);
  const result=await page.evaluate(async()=>{
    const db=(window as unknown as {offlineDb:{saveOfflineBootstrap:(u:number,f:number,d:object,s?:number)=>Promise<boolean>;saveOfflineTaskSnapshot:(u:number,f:number,t:object[],s:number)=>Promise<boolean>;getOfflineBootstrap:(u:number,f:number)=>Promise<unknown>}}).offlineDb;
    const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
    await db.saveOfflineBootstrap(1,2,{batches:[{name:"old"}],tasks:[{id:7}]}); await pause(); const started=Date.now(); await pause();
    await db.saveOfflineBootstrap(1,2,{batches:[{name:"new"}],tasks:[]}); await pause();
    return {fullSaved:await db.saveOfflineBootstrap(1,2,{batches:[{name:"stale"}],tasks:[{id:7}]},started),taskSaved:await db.saveOfflineTaskSnapshot(1,2,[{id:7}],started),own:await db.getOfflineBootstrap(1,2)};
  });
  expect(result).toEqual({fullSaved:false,taskSaved:false,own:{batches:[{name:"new"}],tasks:[]}});
});

test("a newer task request can finish after an older full request without reviving deleted tasks", async ({ context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({ contentType:"text/html",body:"<html></html>" }));
  const page=await context.newPage(); await loadDatabase(page);
  const result=await page.evaluate(async()=>{
    const db=(window as unknown as {offlineDb:{saveOfflineBootstrap:(u:number,f:number,d:object,s?:number)=>Promise<boolean>;saveOfflineTaskSnapshot:(u:number,f:number,t:object[],s:number)=>Promise<boolean>;getOfflineBootstrap:(u:number,f:number)=>Promise<unknown>}}).offlineDb;
    const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
    await db.saveOfflineBootstrap(1,2,{batches:[{name:"old"}],tasks:[{id:7}]}); await pause();
    const fullStarted=Date.now(); await pause(); const taskStarted=Date.now(); await pause();
    const fullSaved=await db.saveOfflineBootstrap(1,2,{batches:[{name:"fresh"}],tasks:[{id:7}]},fullStarted); await pause();
    const taskSaved=await db.saveOfflineTaskSnapshot(1,2,[],taskStarted);
    return {fullSaved,taskSaved,own:await db.getOfflineBootstrap(1,2)};
  });
  expect(result).toEqual({fullSaved:true,taskSaved:true,own:{batches:[{name:"fresh"}],tasks:[]}});
});

test("same-millisecond task and full requests never replace the first task result", async ({ context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({contentType:"text/html",body:"<html></html>"}));
  const page=await context.newPage(); await loadDatabase(page);
  const result=await page.evaluate(async()=>{
    const db=(window as unknown as {offlineDb:{saveOfflineBootstrap:(u:number,f:number,d:object,s?:number)=>Promise<boolean>;saveOfflineTaskSnapshot:(u:number,f:number,t:object[],s:number)=>Promise<boolean>;getOfflineBootstrap:(u:number,f:number)=>Promise<unknown>}}).offlineDb;
    const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
    await db.saveOfflineBootstrap(1,2,{batches:[{name:"old"}],tasks:[{id:7}]}); await pause(); const t=Date.now(); await pause();
    const taskFirst=await db.saveOfflineTaskSnapshot(1,2,[],t);
    const fullSecond=await db.saveOfflineBootstrap(1,2,{batches:[{name:"fresh"}],tasks:[{id:7}]},t);
    const own=await db.getOfflineBootstrap(1,2);
    await db.saveOfflineBootstrap(3,2,{batches:[{name:"old"}],tasks:[{id:7}]}); await pause(); const t2=Date.now(); await pause();
    const fullFirst=await db.saveOfflineBootstrap(3,2,{batches:[{name:"fresh"}],tasks:[]},t2);
    const taskSecond=await db.saveOfflineTaskSnapshot(3,2,[{id:7}],t2);
    return {taskFirst,fullSecond,own,fullFirst,taskSecond,other:await db.getOfflineBootstrap(3,2)};
  });
  expect(result).toEqual({taskFirst:true,fullSecond:true,own:{batches:[{name:"fresh"}],tasks:[]},fullFirst:true,taskSecond:false,other:{batches:[{name:"fresh"}],tasks:[]}});
});

test("a manager task deletion fences older in-flight task and full reads", async ({ context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({contentType:"text/html",body:"<html></html>"}));
  const page=await context.newPage(); await loadDatabase(page);
  const result=await page.evaluate(async()=>{
    const db=(window as unknown as {offlineDb:{saveOfflineBootstrap:(u:number,f:number,d:object,s?:number)=>Promise<boolean>;saveOfflineTaskSnapshot:(u:number,f:number,t:object[],s:number)=>Promise<boolean>;removeDeletedTaskSnapshot:(u:number,f:number,id:number)=>Promise<void>;getOfflineBootstrap:(u:number,f:number)=>Promise<unknown>}}).offlineDb;
    const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
    await db.saveOfflineBootstrap(1,2,{batches:[{name:"old"}],tasks:[{id:7}]}); await pause(); const started=Date.now(); await pause();
    await db.removeDeletedTaskSnapshot(1,2,7); await pause();
    const taskSaved=await db.saveOfflineTaskSnapshot(1,2,[{id:7}],started);
    const fullSaved=await db.saveOfflineBootstrap(1,2,{batches:[{name:"fresh"}],tasks:[{id:7}]},started);
    return {taskSaved,fullSaved,own:await db.getOfflineBootstrap(1,2)};
  });
  expect(result).toEqual({taskSaved:false,fullSaved:true,own:{batches:[{name:"fresh"}],tasks:[]}});
});

test("a rejected removed-task completion can retain its note and unblock later records only after review", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<void>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      archiveRejectedTaskStatus: (id: string, user: number, farm: number) => Promise<void>;
      listArchivedCopies: (user: number, farm: number) => Promise<{ payload: { note: string }; status: string }[]>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<{ operationId: string }[]>;
    } }).offlineDb;
    const base = { schemaVersion: 1, userId: 1, farmId: 2, batchId: 4, occurredAt: "2026-11-01", queuedAt: "2026-11-01" };
    await db.putOutboxOperation({ ...base, operationId: "task", entityType: "TASK_STATUS", payload: { taskId: 7, note: "Message to manager" } });
    await db.putOutboxOperation({ ...base, operationId: "later", entityType: "BATCH_EVENT", payload: {} });
    await db.putOutboxOperation({ ...base, batchId: 8, operationId: "unrelated", entityType: "TASK_STATUS", payload: { taskId: 9 } });
    await db.updateOutboxOperation("task", { status: "REJECTED", lastErrorMessage: "Task 7 not found" });
    await db.updateOutboxOperation("unrelated", { status: "REJECTED", lastErrorMessage: "Another validation problem" });
    const before = await db.claimOutboxOperations(1, 2, "owner", 1000, 1000);
    let wrongOwnerRejected = false, unrelatedRejected = false;
    try { await db.archiveRejectedTaskStatus("task", 3, 2); } catch { wrongOwnerRejected = true; }
    try { await db.archiveRejectedTaskStatus("unrelated", 1, 2); } catch { unrelatedRejected = true; }
    await db.archiveRejectedTaskStatus("task", 1, 2);
    return { before, after: await db.claimOutboxOperations(1, 2, "owner", 2000, 1000), saved: await db.listArchivedCopies(1, 2), other: await db.listArchivedCopies(3, 2), wrongOwnerRejected, unrelatedRejected };
  });
  expect(result.before).toEqual([]);
  expect(result.after.map((item) => item.operationId)).toEqual(["later"]);
  expect(result.saved[0]).toMatchObject({ status: "ARCHIVED", payload: { note: "Message to manager" } });
  expect(result.other).toEqual([]);
  expect(result.wrongOwnerRejected).toBe(true);
  expect(result.unrelatedRejected).toBe(true);
});

test("a duplicate-date measurement can be kept for review without blocking later records", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  expect(await page.evaluate(() => typeof (window as unknown as { offlineDb: Record<string, unknown> }).offlineDb.archiveDuplicateMeasurement)).toBe("function");
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<void>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      archiveDuplicateMeasurement: (id: string, user: number, farm: number) => Promise<void>;
      listArchivedCopies: (user: number, farm: number) => Promise<Array<{ operationId: string; status: string; payload: object }>>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
    } }).offlineDb;
    const base = { schemaVersion: 1, userId: 1, farmId: 2, batchId: 4, occurredAt: "2026-11-01", queuedAt: "2026-11-01" };
    const payload = { recordDate: "2026-11-01", temperatureC: 29.5, feedIntakeG: 123, waterIntakeMl: 456, behaviorNotes: "Share this" };
    await db.putOutboxOperation({ ...base, operationId: "measurement", entityType: "DAILY_RECORD", payload });
    await db.putOutboxOperation({ ...base, operationId: "later", entityType: "BATCH_EVENT", payload: {} });
    await db.putOutboxOperation({ ...base, batchId: 8, operationId: "uncertain", entityType: "DAILY_RECORD", payload });
    await db.updateOutboxOperation("measurement", { status: "CONFLICT", lastErrorMessage: "A measurement already exists for this batch and date; review the queued record." });
    await db.updateOutboxOperation("uncertain", { status: "CONFLICT", lastErrorMessage: "This command ID is already bound to different details or ownership." });
    const before = await db.claimOutboxOperations(1, 2, "owner", 1000, 1000);
    let wrongOwner = false, wrongError = false;
    try { await db.archiveDuplicateMeasurement("measurement", 3, 2); } catch { wrongOwner = true; }
    try { await db.archiveDuplicateMeasurement("uncertain", 1, 2); } catch { wrongError = true; }
    await db.archiveDuplicateMeasurement("measurement", 1, 2);
    return { before, after: await db.claimOutboxOperations(1, 2, "owner", 2000, 1000),
      archived: await db.listArchivedCopies(1, 2), other: await db.listArchivedCopies(3, 2), wrongOwner, wrongError, payload };
  });
  expect(result.before).toEqual([]);
  expect(result.after.map(item => item.operationId)).toEqual(["later"]);
  expect(result.archived).toMatchObject([{ operationId: "measurement", status: "ARCHIVED", payload: result.payload }]);
  expect(result.other).toEqual([]);
  expect(result.wrongOwner && result.wrongError).toBe(true);
});

test("successful sync timestamps stay scoped to the user and farm", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      setLastSuccessfulSync: (user: number, farm: number, value: string) => Promise<void>;
      getLastSuccessfulSync: (user: number, farm: number) => Promise<string | null>;
    } }).offlineDb;
    await db.setLastSuccessfulSync(1, 2, "2026-11-25T00:01:00.000Z");
    const otherBefore = await db.getLastSuccessfulSync(7, 2);
    const otherFarmBefore = await db.getLastSuccessfulSync(1, 3);
    await db.setLastSuccessfulSync(7, 2, "2026-11-25T00:02:00.000Z");
    return { first: await db.getLastSuccessfulSync(1, 2), otherBefore, otherFarmBefore, second: await db.getLastSuccessfulSync(7, 2) };
  });
  expect(result).toEqual({ first: "2026-11-25T00:01:00.000Z", otherBefore: null, otherFarmBefore: null, second: "2026-11-25T00:02:00.000Z" });
});

for (const [name, initial, acknowledgment, expected] of [
  ["clear", true, false, false],
  ["clear an omitted legacy", true, undefined, false],
  ["set", false, true, true],
] as const) test(`acknowledged selection updates ${name} cached newer-data acknowledgment`, async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  const result = await page.evaluate(async ({ initial, acknowledgment }) => {
    const db = (window as unknown as { offlineDb: {
      upsertSelectionSessionSnapshot: (user: number, farm: number, batch: number, session: object) => Promise<void>;
      commitSyncedSelectionSession: (operation: object, serverId: number, serverTime: string) => Promise<void>;
      getSelectionSessionSnapshot: (user: number, farm: number, batch: number) => Promise<Array<{ sourceDataAcknowledged: boolean }> | null>;
    } }).offlineDb;
    await db.upsertSelectionSessionSnapshot(1, 2, 3, {
      id: 4, batchId: 3, farmId: 2, sourceDataAcknowledged: initial, selectionDate: "2026-11-25",
      createdAt: "2026-11-25T00:00:00Z", evaluatedCount: 1, acceptedCount: 1,
    });
    await db.commitSyncedSelectionSession({ entityType: "SELECTION_SESSION_UPDATE", userId: 1, farmId: 2, batchId: 3,
      payload: { sessionId: 4, ...(acknowledgment === undefined ? {} : { sourceDataAcknowledged: acknowledgment }) } }, 4, "2026-11-25T00:01:00Z");
    return (await db.getSelectionSessionSnapshot(1, 2, 3))?.[0]?.sourceDataAcknowledged;
  }, { initial, acknowledgment });
  expect(result).toBe(expected);
});

async function loadDatabase(page: import("@playwright/test").Page) {
  const source = readFileSync(join(process.cwd(), "lib/offline-db.ts"), "utf8");
  const script = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  await page.goto("http://offline.test/");
  await page.addScriptTag({ content: `window.offlineDb = {}; (function(exports){${script}})(window.offlineDb);` });
}

test("correcting a rejected event date preserves the original and releases later batch records in order", async ({ page, context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      correctRejectedEventDate: (id: string, user: number, farm: number, date: string, today: string, replacement: string) => Promise<void>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ operationId: string; status: string; payload: Record<string, unknown> }>>;
      listArchivedCopies: (user: number, farm: number) => Promise<Array<{ operationId: string; payload: Record<string, unknown> }>>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
      updateClaimedOutboxOperation: (id: string, owner: string, patch: null) => Promise<boolean>;
    } }).offlineDb;
    const base = { schemaVersion: 1, entityType: "BATCH_EVENT", userId: 1, farmId: 2, batchId: 7, occurredAt: "2026-12-07T08:00:00Z", queuedAt: "2026-12-07T08:00:00Z" };
    const old = "11111111-1111-4111-8111-111111111111", next = "22222222-2222-4222-8222-222222222222", corrected = "33333333-3333-4333-8333-333333333333";
    await db.putOutboxOperation({ ...base, operationId: old, payload: { operationId: old, eventDate: "2026-11-26", eventType: "BEHAVIOR_OBSERVATION", title: "Original observation" } });
    await db.updateOutboxOperation(old, { status: "REJECTED", lastErrorMessage: "Date must be between 2026-12-07 and 2026-12-07" });
    await db.putOutboxOperation({ ...base, operationId: next, payload: { operationId: next, eventDate: "2026-12-07" } });
    const blocked = await db.claimOutboxOperations(1, 2, "owner", 1000, 1000);
    const rejected = [];
    for (const args of [[3, 2, "2026-12-07", corrected], [1, 2, "2026-11-26", corrected], [1, 2, "2026-12-08", corrected], [1, 2, "2026-12-07", next]] as const) {
      try { await db.correctRejectedEventDate(old, args[0], args[1], args[2], "2026-12-07", args[3]); rejected.push(false); } catch { rejected.push(true); }
    }
    await db.correctRejectedEventDate(old, 1, 2, "2026-12-07", "2026-12-07", corrected);
    const active = await db.listOutbox(1, 2), copies = await db.listArchivedCopies(1, 2);
    const first = await db.claimOutboxOperations(1, 2, "owner", 2000, 1000);
    await db.updateClaimedOutboxOperation(corrected, "owner", null);
    const second = await db.claimOutboxOperations(1, 2, "owner", 4000, 1000);
    return { blocked, rejected, active, copies, first, second };
  });
  expect(result.blocked).toEqual([]);
  expect(result.rejected).toEqual([true, true, true, true]);
  expect(result.active.map(item => item.operationId)).toEqual(["33333333-3333-4333-8333-333333333333", "22222222-2222-4222-8222-222222222222"]);
  expect(result.active[0].payload).toMatchObject({ title: "Original observation", eventDate: "2026-12-07" });
  expect(result.copies).toHaveLength(1);
  expect(result.copies[0].payload).toMatchObject({ title: "Original observation", eventDate: "2026-11-26" });
  expect(result.first.map(item => item.operationId)).toEqual(["33333333-3333-4333-8333-333333333333"]);
  expect(result.second.map(item => item.operationId)).toEqual(["22222222-2222-4222-8222-222222222222"]);
});

test("retries an owned schedule rejected by the old role check without changing its intent or queue order", async ({ page, context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      retryRejectedSchedulePermission: (id: string, user: number, farm: number) => Promise<void>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ operationId: string; sequence: number; status: string; payload: object }>>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
      updateClaimedOutboxOperation: (id: string, owner: string, patch: object | null) => Promise<boolean>;
    } }).offlineDb;
    const base = { schemaVersion: 1, userId: 1, farmId: 2, batchId: 7, occurredAt: "2026-01-01", queuedAt: "2026-01-01" };
    const payload = { operationId: "schedule", action: "ASSIGN", programId: 17 };
    await db.putOutboxOperation({ ...base, operationId: "schedule", entityType: "VACCINATION_SCHEDULE", payload });
    await db.putOutboxOperation({ ...base, operationId: "later", entityType: "VACCINATION_PLAN", payload: { planId: 4 } });
    await db.putOutboxOperation({ ...base, batchId: 8, operationId: "other-error", entityType: "VACCINATION_SCHEDULE", payload });
    await db.putOutboxOperation({ ...base, batchId: 9, operationId: "old-replacement", entityType: "VACCINATION_SCHEDULE", payload: { operationId: "old-replacement", action: "CREATE_AND_ASSIGN", replace: true } });
    const message = "Only farm managers can sync selection sessions or vaccination schedules";
    await db.updateOutboxOperation("schedule", { status: "REJECTED", lastErrorMessage: message });
    await db.updateOutboxOperation("other-error", { status: "REJECTED", lastErrorMessage: "The product is unavailable" });
    await db.updateOutboxOperation("old-replacement", { status: "REJECTED", lastErrorMessage: message });
    const before = await db.listOutbox(1, 2);
    let wrongOwner = false, otherError = false, unverifiable = false;
    try { await db.retryRejectedSchedulePermission("schedule", 3, 2); } catch { wrongOwner = true; }
    try { await db.retryRejectedSchedulePermission("other-error", 1, 2); } catch { otherError = true; }
    try { await db.retryRejectedSchedulePermission("old-replacement", 1, 2); } catch { unverifiable = true; }
    await db.retryRejectedSchedulePermission("schedule", 1, 2);
    const after = await db.listOutbox(1, 2);
    const first = await db.claimOutboxOperations(1, 2, "owner", 1000, 1000);
    await db.updateClaimedOutboxOperation("schedule", "owner", null);
    const second = await db.claimOutboxOperations(1, 2, "owner", 2000, 1000);
    return { before, after, first, second, wrongOwner, otherError, unverifiable };
  });
  expect(result.wrongOwner && result.otherError && result.unverifiable).toBe(true);
  expect(result.after[0]).toMatchObject({ operationId: "schedule", sequence: result.before[0].sequence, status: "PENDING", payload: { operationId: "schedule", action: "ASSIGN", programId: 17 } });
  expect(result.after.find((item) => item.operationId === "other-error")?.status).toBe("REJECTED");
  expect(result.first.map((item) => item.operationId)).toEqual(["schedule"]);
  expect(result.second.map((item) => item.operationId)).toEqual(["later"]);
});

test("an explicitly archived unverifiable schedule remains readable and unblocks only its own batch", async ({ page, context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      archiveUnverifiableSchedule: (id: string, user: number, farm: number) => Promise<void>;
      listArchivedSchedules: (user: number, farm: number) => Promise<Array<{ operationId: string; status: string; payload: object; sequence: number }>>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ operationId: string; status: string }>>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
    } }).offlineDb;
    const base = { schemaVersion: 1, userId: 1, farmId: 2, batchId: 7, occurredAt: "2026-01-01", queuedAt: "2026-01-01" };
    const payload = { action: "CREATE_AND_ASSIGN", replace: true, program: { name: "Keep this copy" }, operationId: "old" };
    await db.putOutboxOperation({ ...base, operationId: "old", entityType: "VACCINATION_SCHEDULE", payload });
    await db.putOutboxOperation({ ...base, operationId: "later", entityType: "VACCINATION_PLAN", payload: { planId: 4 } });
    await db.putOutboxOperation({ ...base, batchId: 8, operationId: "unrelated", entityType: "BATCH_EVENT", payload: {} });
    await db.updateOutboxOperation("old", { status: "REJECTED", lastErrorMessage: "Only farm managers can sync selection sessions or vaccination schedules" });
    await db.updateOutboxOperation("unrelated", { status: "REJECTED", lastErrorMessage: "Some other issue" });
    let wrongOwner = false, unrelated = false;
    try { await db.archiveUnverifiableSchedule("old", 3, 2); } catch { wrongOwner = true; }
    try { await db.archiveUnverifiableSchedule("unrelated", 1, 2); } catch { unrelated = true; }
    const before = await db.claimOutboxOperations(1, 2, "owner", 1000, 1000);
    await db.archiveUnverifiableSchedule("old", 1, 2);
    const archived = await db.listArchivedSchedules(1, 2);
    const otherUserArchived = await db.listArchivedSchedules(3, 2);
    const otherFarmArchived = await db.listArchivedSchedules(1, 3);
    const active = await db.listOutbox(1, 2);
    const after = await db.claimOutboxOperations(1, 2, "owner", 2000, 1000);
    return { wrongOwner, unrelated, before, archived, otherUserArchived, otherFarmArchived, active, after };
  });
  expect(result.wrongOwner && result.unrelated).toBe(true);
  expect(result.before).toEqual([]);
  expect(result.archived).toMatchObject([{ operationId: "old", sequence: 1, status: "ARCHIVED", payload: { program: { name: "Keep this copy" } } }]);
  expect(result.otherUserArchived).toEqual([]);
  expect(result.otherFarmArchived).toEqual([]);
  expect(result.active.map((item) => item.operationId)).toEqual(["later", "unrelated"]);
  expect(result.after.map((item) => item.operationId)).toEqual(["later"]);
});

// Exercise the real IndexedDB implementation in two browser tabs, without an API server.
test("claims batch heads atomically and fences expired owners", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const first = await context.newPage();
  const second = await context.newPage();
  for (const page of [first, second]) {
    await loadDatabase(page);
  }
  const result = await first.evaluate(async () => {
    const db = (window as unknown as { offlineDb: Record<string, (...args: never[]) => Promise<unknown>> }).offlineDb;
    const put = db.putOutboxOperation as (value: object) => Promise<unknown>;
    const claim = db.claimOutboxOperations as (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
    const update = db.updateClaimedOutboxOperation as (id: string, owner: string, patch: object) => Promise<boolean>;
    const list = db.listOutbox as (user: number, farm: number) => Promise<Array<{ operationId: string; status: string }>>;
    const base = { schemaVersion: 1, entityType: "BATCH_EVENT", userId: 1, farmId: 2, payload: {}, occurredAt: "2026-01-01", queuedAt: "2026-01-01" };
    await put({ ...base, operationId: "a", batchId: 1 });
    await put({ ...base, operationId: "b", batchId: 1 });
    await put({ ...base, operationId: "c", batchId: 2 });
    const initial = await claim(1, 2, "first", 1000, 1000);
    const concurrent = await claim(1, 2, "second", 1500, 1000);
    const recovered = await claim(1, 2, "second", 2001, 1000);
    const staleUpdate = await update("a", "first", { status: "REJECTED" });
    return { initial, concurrent, recovered, staleUpdate, items: await list(1, 2) };
  });
  expect(result.initial.map((item) => item.operationId)).toEqual(["a", "c"]);
  expect(result.concurrent).toEqual([]);
  expect(result.recovered.map((item) => item.operationId)).toEqual(["a", "c"]);
  expect(result.staleUpdate).toBe(false);
  expect(result.items.find((item) => item.operationId === "a")?.status).toBe("SYNCING");
});

test("competing tabs claim each record only once", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([loadDatabase(first), loadDatabase(second)]);
  await first.evaluate(async () => {
    const db = (window as unknown as { offlineDb: { putOutboxOperation: (value: object) => Promise<unknown> } }).offlineDb;
    await db.putOutboxOperation({ operationId: "one", schemaVersion: 1, entityType: "BATCH_EVENT", userId: 1, farmId: 2, batchId: 1, payload: {}, occurredAt: "2026-01-01", queuedAt: "2026-01-01" });
  });
  const claim = (owner: string) => {
    const db = (window as unknown as { offlineDb: { claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<unknown[]> } }).offlineDb;
    return db.claimOutboxOperations(1, 2, owner, Date.now(), 60_000);
  };
  const results = await Promise.all([first.evaluate(claim, "first"), second.evaluate(claim, "second")]);
  expect(results.map((items) => items.length).sort()).toEqual([0, 1]);
});

test("blocked heads, retry deadlines, legacy claims and reauthentication respect scope", async ({ page, context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
      retryOutboxIssues: (user: number, farm: number) => Promise<number>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ operationId: string; status: string }>>;
    } }).offlineDb;
    const base = { schemaVersion: 1, entityType: "BATCH_EVENT", userId: 1, farmId: 2, payload: {}, occurredAt: "2026-01-01", queuedAt: "2026-01-01" };
    for (const [operationId, batchId] of [["blocked", 1], ["later", 1], ["retry", 2], ["legacy", 3], ["auth", 4]] as const) {
      await db.putOutboxOperation({ ...base, operationId, batchId });
    }
    await db.putOutboxOperation({ ...base, userId: 3, operationId: "other", batchId: 4 });
    await db.updateOutboxOperation("blocked", { status: "CONFLICT" });
    await db.updateOutboxOperation("retry", { status: "RETRY_WAIT", nextAttemptAt: new Date(5000).toISOString() });
    await db.updateOutboxOperation("legacy", { status: "SYNCING" });
    await db.updateOutboxOperation("auth", { status: "AUTH_REQUIRED" });
    await db.updateOutboxOperation("other", { status: "AUTH_REQUIRED" });
    const before = await db.claimOutboxOperations(1, 2, "owner", 4000, 1000);
    const recovered = await db.retryOutboxIssues(1, 2);
    const after = await db.claimOutboxOperations(1, 2, "owner2", 5000, 1000);
    return { before, recovered, after, other: await db.listOutbox(3, 2) };
  });
  expect(result.before.map((item) => item.operationId)).toEqual(["legacy"]);
  expect(result.recovered).toBe(1);
  expect(result.after.map((item) => item.operationId)).toEqual(["retry", "legacy", "auth"]);
  expect(result.other[0].status).toBe("AUTH_REQUIRED");
});

test("queued measurements cannot replace an earlier payload and remain scoped and ordered", async ({ page, context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ operationId: string; payload: { temperatureC: number } }>>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
    } }).offlineDb;
    const base = { schemaVersion: 1, entityType: "DAILY_RECORD", userId: 1, farmId: 2, batchId: 7, occurredAt: "2026-01-01", queuedAt: "2026-01-01" };
    await db.putOutboxOperation({ ...base, operationId: "first", payload: { temperatureC: 10 } });
    let rejected = false;
    try { await db.putOutboxOperation({ ...base, operationId: "first", payload: { temperatureC: 20 } }); } catch { rejected = true; }
    await db.putOutboxOperation({ ...base, operationId: "second", payload: { temperatureC: 30 } });
    return { rejected, own: await db.listOutbox(1, 2), otherUser: await db.listOutbox(3, 2), otherFarm: await db.listOutbox(1, 3), claimed: await db.claimOutboxOperations(1, 2, "owner", 1000, 1000) };
  });
  expect(result.rejected).toBe(true);
  expect(result.own.map((item) => item.payload.temperatureC)).toEqual([10, 30]);
  expect(result.otherUser).toEqual([]);
  expect(result.otherFarm).toEqual([]);
  expect(result.claimed.map((item) => item.operationId)).toEqual(["first"]);
});

test("corrects only owned rejected legacy deaths and keeps their place in the queue", async ({ page, context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      correctRejectedDeathObservation: (id: string, user: number, farm: number, observation: string, signs?: string) => Promise<void>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<Array<{ operationId: string }>>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ operationId: string; status: string; sequence: number; payload: Record<string, unknown> }>>;
    } }).offlineDb;
    const base = { schemaVersion: 1, entityType: "BATCH_EVENT", userId: 1, farmId: 2, batchId: 7, occurredAt: "2026-01-01", queuedAt: "2026-01-01" };
    await db.putOutboxOperation({ ...base, operationId: "bad", payload: { eventType: "HEALTH_DEATH", affectedCount: 2, eventDate: "2026-01-01", details: "Signs noticed: \nExtra note", sexAllocation: { maleDelta: -1, femaleDelta: -1, unclassifiedDelta: 0 } } });
    await db.putOutboxOperation({ ...base, operationId: "later", payload: { eventType: "OTHER" } });
    await db.updateOutboxOperation("bad", { status: "REJECTED", lastErrorMessage: "Describe the signs noticed" });
    let wrongOwnerRejected = false, blankRejected = false;
    try { await db.correctRejectedDeathObservation("bad", 3, 2, "UNKNOWN"); } catch { wrongOwnerRejected = true; }
    try { await db.correctRejectedDeathObservation("bad", 1, 2, "SIGNS", "  "); } catch { blankRejected = true; }
    const before = await db.listOutbox(1, 2);
    await db.correctRejectedDeathObservation("bad", 1, 2, "SIGNS", "weak and coughing");
    const after = await db.listOutbox(1, 2);
    const claimed = await db.claimOutboxOperations(1, 2, "owner", 1000, 1000);
    let changedTwice = false;
    try { await db.correctRejectedDeathObservation("bad", 1, 2, "UNKNOWN"); changedTwice = true; } catch { /* no longer rejected */ }
    return { wrongOwnerRejected, blankRejected, before, after, claimed, changedTwice };
  });
  expect(result.wrongOwnerRejected).toBe(true);
  expect(result.blankRejected).toBe(true);
  expect(result.before[0].status).toBe("REJECTED");
  expect(result.after[0]).toMatchObject({ operationId: "bad", sequence: result.before[0].sequence, status: "PENDING", payload: { eventType: "HEALTH_DEATH", affectedCount: 2, eventDate: "2026-01-01", deathObservation: "SIGNS", deathSigns: "weak and coughing", details: "Signs noticed: weak and coughing\nExtra note", sexAllocation: { maleDelta: -1, femaleDelta: -1, unclassifiedDelta: 0 } } });
  expect(result.claimed.map((item) => item.operationId)).toEqual(["bad"]);
  expect(result.changedTwice).toBe(false);
});

test("corrects legacy unknown and no-signs choices without changing unrelated issues", async ({ page, context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      correctRejectedDeathObservation: (id: string, user: number, farm: number, observation: string) => Promise<void>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ operationId: string; status: string; payload: Record<string, unknown> }>>;
    } }).offlineDb;
    const base = { schemaVersion: 1, entityType: "BATCH_EVENT", userId: 1, farmId: 2, batchId: 7, occurredAt: "2026-01-01", queuedAt: "2026-01-01" };
    for (const [id, eventType] of [["unknown", "MORTALITY"], ["none", "HEALTH_DEATH"], ["unrelated", "TRANSFER_OUT"], ["conflict", "HEALTH_DEATH"]]) {
      await db.putOutboxOperation({ ...base, operationId: id, payload: { eventType, affectedCount: 1, details: null } });
      await db.updateOutboxOperation(id, { status: id === "conflict" ? "CONFLICT" : "REJECTED", lastErrorMessage: "Record what was observed or that it is unknown" });
    }
    let unrelatedRejected = false, conflictRejected = false, wrongFarmRejected = false;
    try { await db.correctRejectedDeathObservation("unrelated", 1, 2, "UNKNOWN"); } catch { unrelatedRejected = true; }
    try { await db.correctRejectedDeathObservation("conflict", 1, 2, "UNKNOWN"); } catch { conflictRejected = true; }
    try { await db.correctRejectedDeathObservation("none", 1, 3, "UNKNOWN"); } catch { wrongFarmRejected = true; }
    await db.correctRejectedDeathObservation("unknown", 1, 2, "UNKNOWN");
    await db.correctRejectedDeathObservation("none", 1, 2, "NO_SIGNS");
    return { unrelatedRejected, conflictRejected, wrongFarmRejected, items: await db.listOutbox(1, 2) };
  });
  expect(result.unrelatedRejected && result.conflictRejected && result.wrongFarmRejected).toBe(true);
  expect(result.items.find((item) => item.operationId === "unknown")).toMatchObject({ status: "PENDING", payload: { eventType: "MORTALITY", deathObservation: "UNKNOWN", deathSigns: null, details: "Signs not observed / unknown." } });
  expect(result.items.find((item) => item.operationId === "none")).toMatchObject({ status: "PENDING", payload: { deathObservation: "NO_SIGNS", deathSigns: null, details: "No signs noticed." } });
  expect(result.items.find((item) => item.operationId === "unrelated")?.status).toBe("REJECTED");
  expect(result.items.find((item) => item.operationId === "conflict")?.status).toBe("CONFLICT");
});

test("leaves a rejected death untouched when offline storage cannot save a correction", async ({ page, context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
      correctRejectedDeathObservation: (id: string, user: number, farm: number, observation: string) => Promise<void>;
      listOutbox: (user: number, farm: number) => Promise<Array<{ status: string; payload: unknown }>>;
    } }).offlineDb;
    await db.putOutboxOperation({ operationId: "death", schemaVersion: 1, entityType: "BATCH_EVENT", userId: 1, farmId: 2, batchId: 7, occurredAt: "2026-01-01", queuedAt: "2026-01-01", payload: { eventType: "HEALTH_DEATH", details: null, affectedCount: 1 } });
    await db.updateOutboxOperation("death", { status: "REJECTED", lastErrorMessage: "Record what was observed or that it is unknown" });
    const before = await db.listOutbox(1, 2);
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "outbox") throw new DOMException("Storage full", "QuotaExceededError");
      return originalPut.apply(this, args);
    };
    let failed = false;
    try { await db.correctRejectedDeathObservation("death", 1, 2, "UNKNOWN"); } catch { failed = true; }
    finally { IDBObjectStore.prototype.put = originalPut; }
    return { failed, before, after: await db.listOutbox(1, 2) };
  });
  expect(result.failed).toBe(true);
  expect(result.after).toEqual(result.before);
});

test("duplicate enqueue preserves the original intent and rejects changed payloads for every queue state", async ({ page, context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<unknown>;
      listOutbox: (user: number, farm: number) => Promise<unknown[]>;
      updateOutboxOperation: (id: string, patch: object) => Promise<void>;
    } }).offlineDb;
    const original = { operationId: "unchanging", schemaVersion: 1, entityType: "FARM_INPUT", userId: 1, farmId: 2, batchId: 7,
      payload: { operationId: "unchanging", quantity: 1, notes: "original" }, occurredAt: "2026-11-22T00:00:00Z", queuedAt: "2026-11-22T00:01:00Z" };
    await db.putOutboxOperation(original);
    const baseline = (await db.listOutbox(1, 2))[0];
    const changed = [
      { payload: { ...original.payload, quantity: 2 } },
      { occurredAt: "2026-11-22T01:00:00Z" },
      { userId: 3 }, { farmId: 3 }, { batchId: 8 }, { entityType: "BATCH_EVENT" }, { schemaVersion: 2 },
    ];
    const rejected = [];
    for (const patch of changed) {
      try { await db.putOutboxOperation({ ...original, ...patch }); rejected.push(false); }
      catch { rejected.push(true); }
    }
    await db.putOutboxOperation({ ...original, queuedAt: "2026-11-22T02:00:00Z", payload: { notes: "original", quantity: 1, operationId: "unchanging" } });
    const afterDuplicate = (await db.listOutbox(1, 2))[0];
    const states = [];
    for (const status of ["SYNCING", "RETRY_WAIT", "AUTH_REQUIRED", "REJECTED", "CONFLICT"]) {
      await db.updateOutboxOperation(original.operationId, { status, attemptCount: 2, leaseOwner: "other-tab" });
      const before = (await db.listOutbox(1, 2))[0];
      let accepted = true;
      try { await db.putOutboxOperation(original); } catch { accepted = false; }
      states.push({ accepted, unchanged: JSON.stringify(before) === JSON.stringify((await db.listOutbox(1, 2))[0]) });
    }
    return { rejected, baseline, afterDuplicate, states };
  });
  expect(result.rejected).toEqual([true, true, true, true, true, true, true]);
  expect(result.afterDuplicate).toEqual(result.baseline);
  expect(result.states).toEqual(Array.from({ length: 5 }, () => ({ accepted: true, unchanged: true })));
});

test("a blocked storage upgrade gives recovery guidance and can retry without clearing records", async ({ page, context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await page.goto("http://offline.test/");
  // Hold a synthetic older database open to reproduce another tab blocking v5.
  await page.evaluate(async () => {
    const request = indexedDB.open("poultry-prophet-offline-v1", 4);
    await new Promise<void>((resolve, reject) => {
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("outbox", { keyPath: "operationId" });
        store.put({ operationId: "legacy-kept", userId: 1, farmId: 2, batchId: 7, sequence: 1, status: "PENDING", payload: { notes: "keep me" } });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { (window as unknown as { blocker: IDBDatabase }).blocker = request.result; resolve(); };
    });
  });
  // addScriptTag only, since navigating would close the held connection.
  const source = readFileSync(join(process.cwd(), "lib/offline-db.ts"), "utf8");
  const script = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  await page.addScriptTag({ content: `window.offlineDb = {}; (function(exports){${script}})(window.offlineDb);` });
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: { listOutbox: (u: number, f: number) => Promise<unknown[]> }; blocker: IDBDatabase });
    const first = await Promise.race([
      db.offlineDb.listOutbox(1, 2).then(() => "unexpected success", error => String(error.message)),
      new Promise<string>(resolve => setTimeout(() => resolve("hung save"), 1500)),
    ]);
    db.blocker.close();
    await new Promise(resolve => setTimeout(resolve, 100));
    const records = await db.offlineDb.listOutbox(1, 2);
    return { first, records };
  });
  expect(result.first).toMatch(/another tab/i);
  expect(result.first).toMatch(/retry/i);
  expect(result.records).toMatchObject([{ operationId: "legacy-kept", payload: { notes: "keep me" } }]);
});

test("an aborted queue commit reports unsaved and preserves earlier records", async ({ page, context }) => {
  await context.route("http://offline.test/**", route => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: { putOutboxOperation: (value: object) => Promise<unknown>; listOutbox: (u: number, f: number) => Promise<unknown[]> } }).offlineDb;
    const base = { schemaVersion: 1, entityType: "FARM_INPUT", userId: 1, farmId: 2, batchId: 7, payload: { quantity: 1 }, occurredAt: "2026-11-22T00:00:00Z", queuedAt: "2026-11-22T00:01:00Z" };
    await db.putOutboxOperation({ ...base, operationId: "already-saved" });
    const before = await db.listOutbox(1, 2);
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore["put"]>) {
      const request = original.apply(this, args);
      if (this.name === "outbox" && args[0].operationId === "cannot-save") {
        request.addEventListener("success", () => this.transaction.abort());
      }
      return request;
    };
    let saved = false;
    let error = "";
    try { await db.putOutboxOperation({ ...base, operationId: "cannot-save" }); saved = true; }
    catch (failure) { error = String(failure); }
    finally { IDBObjectStore.prototype.put = original; }
    return { before, after: await db.listOutbox(1, 2), saved, error };
  });
  expect(result.saved).toBe(false);
  expect(result.error).toMatch(/abort/i);
  expect(result.after).toEqual(result.before);
});

test("a scoped selection confirmation works before the farm-wide offline cache is loaded", async ({ context }) => {
  await context.route("http://offline.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  const page = await context.newPage();
  await loadDatabase(page);
  const result = await page.evaluate(async () => {
    const db = (window as unknown as { offlineDb: {
      putOutboxOperation: (value: object) => Promise<void>;
      claimOutboxOperations: (user: number, farm: number, owner: string, now: number, lease: number) => Promise<object[]>;
      commitAcknowledgedOfflineSnapshot: (rows: object[], owner: string, data: object, reviews: object, sessions: object, start: number, batches: number[]) => Promise<boolean>;
      listOutbox: (user: number, farm: number) => Promise<unknown[]>;
      getSyncHistory: (user: number, farm: number) => Promise<{ status: string }[]>;
      getOfflineBootstrap: (user: number, farm: number) => Promise<object | null>;
      getSelectionSessionSnapshot: (user: number, farm: number, batch: number) => Promise<{ id: number }[] | null>;
    } }).offlineDb;
    const operationId = "00000000-0000-4000-8000-000000000010";
    const at = new Date().toISOString();
    await db.putOutboxOperation({ operationId, schemaVersion: 1, userId: 1, farmId: 2, batchId: 16,
      entityType: "SELECTION_SESSION", occurredAt: at, queuedAt: at, payload: { operationId } });
    const rows = await db.claimOutboxOperations(1, 2, "owner", Date.now(), 60_000);
    const batch = { id: 16 };
    const data = { userId: 1, farmId: 2, role: "MANAGER", batches: [batch], dashboard: [{ batch }],
      products: [], tasks: [], overviews: { 16: { batch } }, vaccinationPlans: { 16: [] }, events: { 16: [] }, inputs: { 16: [] } };
    const committed = await db.commitAcknowledgedOfflineSnapshot(rows, "owner", data, { 16: {} }, { 16: [{ id: 10 }] }, Date.now(), [16]);
    return { committed, queued: (await db.listOutbox(1, 2)).length, history: (await db.getSyncHistory(1, 2))[0]?.status,
      farmCache: await db.getOfflineBootstrap(1, 2), selection: (await db.getSelectionSessionSnapshot(1, 2, 16))?.[0]?.id };
  });
  expect(result).toEqual({ committed: true, queued: 0, history: "SYNCED", farmCache: null, selection: 10 });
});
