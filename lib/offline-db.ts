"use client";

import type { Batch, BatchDashboardItem, BatchEvent, BatchOverview, Farm, FarmProduct, HandlerTask, OfflineBootstrap, SelectionSession, SelectionReviewPayload } from "./types";

export class OfflineStorageError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "OfflineStorageError";
  }
}

function storageFailure(error: DOMException | null, message: string) {
  return error?.name === "QuotaExceededError"
    ? new OfflineStorageError("This device has no space to save the record. Free device space and retry. Do not clear site data; queued records must be preserved.", "QUOTA_EXCEEDED")
    : new OfflineStorageError(`${message} Close other farm tabs, check device storage, and retry. Do not clear site data; queued records must be preserved.`, "STORAGE_FAILED");
}

export type OfflineEntityType = "BATCH_EVENT" | "FARM_INPUT" | "SELECTION_SESSION" | "SELECTION_SESSION_UPDATE" | "SEX_COMPOSITION" | "VACCINATION_PLAN" | "TASK_STATUS" | "VACCINATION_SCHEDULE" | "DAILY_RECORD";
export type OutboxStatus =
  | "PENDING"
  | "SYNCING"
  | "RETRY_WAIT"
  | "AUTH_REQUIRED"
  | "CONFLICT"
  | "REJECTED"
  | "ARCHIVED";

export interface OutboxOperation {
  operationId: string;
  schemaVersion: 1;
  entityType: OfflineEntityType;
  userId: number;
  farmId: number;
  batchId: number;
  payload: Record<string, unknown>;
  occurredAt: string;
  queuedAt: string;
  sequence: number;
  status: OutboxStatus;
  attemptCount: number;
  nextAttemptAt?: string;
  lastAttemptAt?: string;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  leaseOwner?: string;
  leaseUntil?: number;
  archivedAt?: string;
}

export type ActiveOutboxOperation = OutboxOperation & { status: Exclude<OutboxStatus, "ARCHIVED"> };

export type SyncHistoryStatus = "PENDING" | "SYNCED" | "FAILED";
export interface SyncHistoryEntry {
  operationId: string;
  entityType: OfflineEntityType;
  batchId: number;
  occurredAt: string;
  queuedAt: string;
  updatedAt: string;
  status: SyncHistoryStatus;
  syncedAt?: string;
  lastErrorMessage?: string;
}

interface StoredSyncHistory {
  key: string;
  entries: SyncHistoryEntry[];
}

export interface StoredBatchSnapshot {
  key: string;
  userId: number;
  farmId: number;
  batch: Batch;
  savedAt: string;
  requestedAt?: number;
}

export interface StoredFarmProductSnapshot {
  key: string;
  userId: number;
  farmId: number;
  products: FarmProduct[];
  savedAt: string;
  requestedAt?: number;
}

export interface StoredDashboardSnapshot {
  key: string;
  userId: number;
  farmId: number;
  items: BatchDashboardItem[];
  savedAt: string;
  requestedAt?: number;
}

export interface StoredBatchOverviewSnapshot {
  key: string;
  userId: number;
  farmId: number;
  batchId: number;
  overview: BatchOverview;
  savedAt: string;
  requestedAt?: number;
}

export interface StoredBatchEventSnapshot {
  key: string;
  userId: number;
  farmId: number;
  batchId: number;
  events: BatchEvent[];
  savedAt: string;
  requestedAt?: number;
}

export interface StoredSelectionSessionSnapshot {
  key: string;
  userId: number;
  farmId: number;
  batchId: number;
  sessions: SelectionSession[];
  savedAt: string;
  requestedAt?: number;
}

export interface StoredOfflineBootstrap {
  key: string;
  userId: number;
  farmId: number;
  data: OfflineBootstrap;
  savedAt: string;
  /** Request start times for independent full and task working-set reads. */
  bootstrapRequestedAt?: number;
  tasksRequestedAt?: number;
}

const DB_NAME = "poultry-prophet-offline-v1";
const DB_VERSION = 5;
const OUTBOX_STORE = "outbox";
const SNAPSHOT_STORE = "batchSnapshots";
const PRODUCT_STORE = "productSnapshots";
const DASHBOARD_STORE = "dashboardSnapshots";
const OVERVIEW_STORE = "batchOverviewSnapshots";
const EVENT_STORE = "batchEventSnapshots";
const SELECTION_SESSION_STORE = "selectionSessionSnapshots";
const META_STORE = "syncMeta";
const FIELD_STORE = "fieldBootstrapSnapshots";
const OUTBOX_CHANGED = "pp-offline-outbox-changed";
const SYNC_HISTORY_LIMIT = 40;

let dbPromise: Promise<IDBDatabase> | null = null;

function ensureBrowser() {
  if (typeof window === "undefined" || !window.indexedDB) {
    throw new OfflineStorageError("Offline storage is not available in this browser.", "UNAVAILABLE");
  }
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(storageFailure(request.error, "Offline storage request failed."));
  });
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    // IndexedDB can emit `error` for the request that caused an abort before
    // the transaction's `abort` event. Wait for the latter so callers receive
    // the actionable abort message and do not mistake a rolled-back write for
    // an ordinary request failure.
    transaction.onerror = () => undefined;
    transaction.onabort = () => reject(storageFailure(transaction.error, "Offline storage transaction was aborted."));
  });
}

function emitChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(OUTBOX_CHANGED));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(OUTBOX_CHANGED);
    channel.postMessage("changed");
    channel.close();
  }
}

export function onOfflineOutboxChanged(listener: () => void) {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(OUTBOX_CHANGED, listener);
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(OUTBOX_CHANGED);
  if (channel) channel.onmessage = listener;
  return () => { window.removeEventListener(OUTBOX_CHANGED, listener); channel?.close(); };
}

function openDatabase() {
  ensureBrowser();
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const fail = (error: Error | DOMException) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      reject(error);
    };
    const timeout = window.setTimeout(() => fail(new OfflineStorageError(
      "Offline storage did not open in time. Close other farm tabs and retry. Do not clear site data; queued records must be preserved.", "OPEN_TIMEOUT",
    )), 10_000);
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onblocked = () => fail(new OfflineStorageError(
      "Offline storage is waiting for another tab. Close other farm tabs and retry. Do not clear site data; queued records must be preserved.", "BLOCKED",
    ));
    request.onupgradeneeded = () => {
      // A timed-out/blocked request cannot be cancelled. If it later receives
      // access, abort its upgrade and let an explicit retry open the database.
      if (settled) { request.transaction?.abort(); return; }
      const db = request.result;
      const outbox = db.objectStoreNames.contains(OUTBOX_STORE)
        ? request.transaction!.objectStore(OUTBOX_STORE)
        : db.createObjectStore(OUTBOX_STORE, { keyPath: "operationId" });
      if (!outbox.indexNames.contains("byUserFarm")) outbox.createIndex("byUserFarm", ["userId", "farmId"]);
      if (!outbox.indexNames.contains("byBatchSequence")) outbox.createIndex("byBatchSequence", ["batchId", "sequence"]);
      if (!outbox.indexNames.contains("byStatus")) outbox.createIndex("byStatus", "status");
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        const snapshots = db.createObjectStore(SNAPSHOT_STORE, { keyPath: "key" });
        snapshots.createIndex("byUserFarm", ["userId", "farmId"]);
      }
      if (!db.objectStoreNames.contains(PRODUCT_STORE)) db.createObjectStore(PRODUCT_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(DASHBOARD_STORE)) db.createObjectStore(DASHBOARD_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(OVERVIEW_STORE)) db.createObjectStore(OVERVIEW_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(EVENT_STORE)) db.createObjectStore(EVENT_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(SELECTION_SESSION_STORE)) db.createObjectStore(SELECTION_SESSION_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(FIELD_STORE)) db.createObjectStore(FIELD_STORE, { keyPath: "key" });
    };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true;
      window.clearTimeout(timeout);
      request.result.onversionchange = () => { request.result.close(); dbPromise = null; };
      resolve(request.result);
    };
    request.onerror = () => fail(storageFailure(request.error, "Could not open offline storage."));
  }).catch((error) => { dbPromise = null; throw error; });
  return dbPromise;
}

function syncHistoryKey(userId: number, farmId: number) {
  return `syncHistory:${userId}:${farmId}`;
}

function historyEntryFromOperation(item: Pick<OutboxOperation, "operationId" | "entityType" | "batchId" | "occurredAt" | "queuedAt">, status: SyncHistoryStatus, updatedAt: string, lastErrorMessage?: string): SyncHistoryEntry {
  return { operationId: item.operationId, entityType: item.entityType, batchId: item.batchId, occurredAt: item.occurredAt, queuedAt: item.queuedAt, updatedAt, status, ...(lastErrorMessage ? { lastErrorMessage } : {}) };
}

function historyStatusForOutboxStatus(status: OutboxStatus): SyncHistoryStatus {
  return ["PENDING", "SYNCING", "RETRY_WAIT"].includes(status) ? "PENDING" : "FAILED";
}

export function mergeSyncHistoryEntries(
  entries: SyncHistoryEntry[],
  updates: SyncHistoryEntry[],
  activeItems: ActiveOutboxOperation[] = [],
) {
  const merged = new Map(entries.map((entry) => [entry.operationId, entry]));
  for (const update of updates) {
    const previous = merged.get(update.operationId);
    // A history response can precede a device acknowledgement made by another tab.
    if (previous?.status === "SYNCED" && update.status !== "SYNCED"
      && Date.parse(update.updatedAt) <= Date.parse(previous.updatedAt)) continue;
    merged.set(update.operationId, {
      ...previous,
      ...update,
      queuedAt: previous?.queuedAt ?? update.queuedAt,
      occurredAt: previous?.occurredAt ?? update.occurredAt,
    });
  }
  // A remote receipt can arrive before this device finishes reconciliation.
  // Keep the active outbox status until the local acknowledgement commits.
  for (const item of activeItems) {
    const previous = merged.get(item.operationId);
    merged.set(item.operationId, historyEntryFromOperation(
      item,
      historyStatusForOutboxStatus(item.status),
      item.lastAttemptAt ?? previous?.updatedAt ?? item.queuedAt,
      item.lastErrorMessage,
    ));
  }
  return [...merged.values()]
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, SYNC_HISTORY_LIMIT);
}

export async function putOutboxOperation(operation: Omit<OutboxOperation, "sequence" | "status" | "attemptCount">) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE, META_STORE], "readwrite");
  const done = transactionDone(tx);
  try {
    const store = tx.objectStore(OUTBOX_STORE);
    const existing = await requestResult(store.get(operation.operationId)) as OutboxOperation | undefined;
    if (existing) {
      // A command UUID binds immutable intent even before the first attempt.
      // Identical duplicate saves are harmless, but must retain queue order,
      // original queuedAt, claims, attempts and any unresolved result.
      const canonicalPayload = (payload: Record<string, unknown>) => JSON.stringify(payload, (_key, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))
          : value);
      const identical = existing.schemaVersion === operation.schemaVersion
        && existing.entityType === operation.entityType
        && existing.userId === operation.userId && existing.farmId === operation.farmId
        && existing.batchId === operation.batchId && existing.occurredAt === operation.occurredAt
        && canonicalPayload(existing.payload) === canonicalPayload(operation.payload);
      await done;
      if (!identical) throw new Error("This offline record already exists with different details. Its original queued record was preserved.");
      return existing;
    }
    // A scheduled dose can only be completed once. After an offline reload its
    // cached plan can still say SCHEDULED, so block a second intent while the
    // first one is pending, uncertain, rejected, or waiting for review. This
    // read shares the write transaction: another tab cannot race the check.
    const planId = Number(operation.payload.planId);
    if (operation.entityType === "VACCINATION_PLAN" && Number.isSafeInteger(planId) && planId > 0) {
      const sameOwner = await requestResult(store.index("byUserFarm").getAll([operation.userId, operation.farmId])) as OutboxOperation[];
      const duplicate = sameOwner.some((item) => item.entityType === "VACCINATION_PLAN"
        && item.batchId === operation.batchId && Number(item.payload.planId) === planId);
      if (duplicate) {
        await done;
        throw new OfflineStorageError("This vaccination is already saved on this phone. Check its sync status or ask a manager to review it before recording again.", "VACCINATION_ALREADY_QUEUED");
      }
    }
    const meta = tx.objectStore(META_STORE);
    const current = (await requestResult(meta.get("sequence")) as { value?: number } | undefined)?.value ?? 0;
    const sequence = current + 1;
    meta.put({ key: "sequence", value: sequence });
    const record: OutboxOperation = { ...operation, sequence, status: "PENDING", attemptCount: 0 };
    store.put(record);
    const history = await requestResult(meta.get(syncHistoryKey(operation.userId, operation.farmId))) as StoredSyncHistory | undefined;
    meta.put({
      key: syncHistoryKey(operation.userId, operation.farmId),
      entries: mergeSyncHistoryEntries(history?.entries ?? [], [historyEntryFromOperation(record, "PENDING", record.queuedAt)]),
    } satisfies StoredSyncHistory);
    await done;
    emitChanged();
    return record;
  } catch (error) {
    try {
      await done;
    } catch (transactionError) {
      throw transactionError;
    }
    throw error;
  }
}

// The read and claims share one transaction, so tabs cannot claim the same head.
export async function claimOutboxOperations(userId: number, farmId: number, owner: string, now: number, leaseMs: number, retryWaiting = false) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const items = await requestResult(store.index("byUserFarm").getAll([userId, farmId])) as OutboxOperation[];
  const heads = new Map<number, OutboxOperation>();
  for (const item of items.sort((a, b) => a.sequence - b.sequence)) {
    if (item.status === "ARCHIVED") continue;
    if (!heads.has(item.batchId)) heads.set(item.batchId, item);
  }
  const selected = [...heads.values()].filter((item) => item.status === "PENDING"
    || (item.status === "RETRY_WAIT" && (retryWaiting || !item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= now))
    || (item.status === "SYNCING" && (!item.leaseUntil || item.leaseUntil <= now))).slice(0, 25);
  for (const item of selected) {
    item.status = "SYNCING";
    item.leaseOwner = owner;
    item.leaseUntil = now + leaseMs;
    item.lastAttemptAt = new Date(now).toISOString();
    store.put(item);
  }
  await transactionDone(tx);
  if (selected.length) emitChanged();
  return selected;
}

export async function updateClaimedOutboxOperation(operationId: string, owner: string, patch: Partial<OutboxOperation> | null) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE, META_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const meta = tx.objectStore(META_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  const owned = existing?.status === "SYNCING" && existing.leaseOwner === owner;
  if (owned) {
    if (patch) {
      const updated = { ...existing, ...patch };
      store.put(updated);
      const history = await requestResult(meta.get(syncHistoryKey(existing.userId, existing.farmId))) as StoredSyncHistory | undefined;
      meta.put({
        key: syncHistoryKey(existing.userId, existing.farmId),
        entries: mergeSyncHistoryEntries(history?.entries ?? [], [historyEntryFromOperation(updated, historyStatusForOutboxStatus(updated.status), new Date().toISOString(), updated.lastErrorMessage)]),
      } satisfies StoredSyncHistory);
    }
    else store.delete(operationId);
  }
  await transactionDone(tx);
  if (owned) emitChanged();
  return owned;
}

export async function renewOutboxClaims(operationIds: string[], owner: string, leaseUntil: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  for (const id of operationIds) {
    const item = await requestResult(store.get(id)) as OutboxOperation | undefined;
    if (item?.status === "SYNCING" && item.leaseOwner === owner) store.put({ ...item, leaseUntil });
  }
  await transactionDone(tx);
}

export async function listOutbox(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readonly");
  const all = await requestResult(tx.objectStore(OUTBOX_STORE).getAll()) as OutboxOperation[];
  await transactionDone(tx);
  return all.filter((item): item is ActiveOutboxOperation => item.userId === userId && item.farmId === farmId && item.status !== "ARCHIVED")
    .sort((a, b) => a.sequence - b.sequence);
}

export async function listArchivedSchedules(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readonly");
  const all = await requestResult(tx.objectStore(OUTBOX_STORE).index("byUserFarm").getAll([userId, farmId])) as OutboxOperation[];
  await transactionDone(tx);
  return all.filter((item) => item.status === "ARCHIVED" && item.entityType === "VACCINATION_SCHEDULE")
    .sort((a, b) => b.sequence - a.sequence);
}

export async function listArchivedCopies(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readonly");
  const all = await requestResult(tx.objectStore(OUTBOX_STORE).index("byUserFarm").getAll([userId, farmId])) as OutboxOperation[];
  await transactionDone(tx);
  return all.filter((item) => item.status === "ARCHIVED" && (item.entityType === "VACCINATION_SCHEDULE" || item.entityType === "TASK_STATUS" || item.entityType === "DAILY_RECORD" || item.entityType === "BATCH_EVENT"))
    .sort((a, b) => b.sequence - a.sequence);
}

export async function getQueuedPopulationDelta(userId: number, farmId: number, batchId: number) {
  const operations = await listOutbox(userId, farmId);
  const signs: Record<string, number> = {
    MORTALITY: -1,
    DEATH_UNDER_INVESTIGATION: -1,
    DEATH_SUSPECTED_PREDATION: -1,
    DEATH_CONFIRMED_PREDATION: -1,
    HEALTH_DEATH: -1,
    ACCIDENTAL_DEATH: -1,
    SUSPECTED_PREDATION: -1,
    CONFIRMED_PREDATION: -1,
    MISSING: -1,
    FOUND_RETURNED: 1,
    TRANSFER_OUT: -1,
    TRANSFER_IN: 1,
    SALE: -1,
    CULLING: -1,
  };
  return operations
    .filter((operation) => operation.batchId === batchId
      && operation.entityType === "BATCH_EVENT"
      && operation.status !== "CONFLICT"
      && operation.status !== "REJECTED")
    .reduce((total, operation) => {
      const eventType = operation.payload.eventType;
      if (eventType === "COUNT_CORRECTION") {
        const correction = operation.payload.populationDelta;
        return total + (typeof correction === "number" ? correction : 0);
      }
      const sign = typeof eventType === "string" ? signs[eventType] : undefined;
      const count = operation.payload.affectedCount;
      return total + (sign && typeof count === "number" ? sign * count : 0);
    }, 0);
}

export async function getQueuedInventoryDelta(userId: number, farmId: number, farmProductId: number) {
  const operations = await listOutbox(userId, farmId);
  return operations
    .filter((operation) => operation.entityType === "FARM_INPUT"
      && operation.status !== "CONFLICT"
      && operation.status !== "REJECTED"
      && Number(operation.payload.farmProductId) === farmProductId)
    .reduce((total, operation) => {
      const quantity = Number(operation.payload.quantity);
      return Number.isFinite(quantity) ? total - quantity : total;
    }, 0);
}

export async function retryOutboxIssues(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const items = await requestResult(store.index("byUserFarm").getAll([userId, farmId])) as OutboxOperation[];
  // A conflict or rejection is a manager-review state, not an automatic retry.
  // Only an expired authentication state is safe to retry without changing data.
  const issues = items.filter((item) => item.status === "AUTH_REQUIRED");
  for (const item of issues) store.put({ ...item,
    status: "PENDING",
    attemptCount: 0,
    nextAttemptAt: undefined,
    lastErrorCode: undefined,
    lastErrorMessage: undefined,
  });
  await transactionDone(tx);
  if (issues.length) emitChanged();
  return issues.length;
}

/** Old servers rejected handler schedules before processing them. Only that
 * specific rejection is safe to put back in the queue without editing it. */
export function canRetryRejectedSchedulePermission(item: OutboxOperation) {
  const action = item.payload.action;
  const replacing = action === "REPLACE" || (action === "CREATE_AND_ASSIGN" && item.payload.replace === true);
  return item.status === "REJECTED"
    && item.entityType === "VACCINATION_SCHEDULE"
    && item.lastErrorMessage === "Only farm managers can sync selection sessions or vaccination schedules"
    && (action === "ASSIGN" || action === "REPLACE" || action === "CREATE_AND_ASSIGN")
    && (!replacing || Array.isArray(item.payload.expectedPlan));
}

export async function retryRejectedSchedulePermission(operationId: string, userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  if (!existing || existing.userId !== userId || existing.farmId !== farmId || !canRetryRejectedSchedulePermission(existing)) {
    await transactionDone(tx);
    throw new Error("This schedule is no longer available to retry.");
  }
  store.put({ ...existing, status: "PENDING", attemptCount: 0, nextAttemptAt: undefined,
    lastAttemptAt: undefined, lastErrorCode: undefined, lastErrorMessage: undefined,
    leaseOwner: undefined, leaseUntil: undefined });
  await transactionDone(tx);
  emitChanged();
}

/** A user can explicitly stop sending only a schedule whose outcome needs review.
 * The original intent remains on this device rather than being deleted. */
export function canArchiveUnverifiableSchedule(item: OutboxOperation) {
  if (item.entityType !== "VACCINATION_SCHEDULE") return false;
  const replacing = item.payload.action === "REPLACE"
    || (item.payload.action === "CREATE_AND_ASSIGN" && item.payload.replace === true);
  const oldPermissionError = item.status === "REJECTED" && replacing && !Array.isArray(item.payload.expectedPlan)
    && item.lastErrorMessage === "Only farm managers can sync selection sessions or vaccination schedules";
  const checkedConflict = item.status === "CONFLICT" && (item.lastErrorMessage === "This older offline schedule cannot be checked against the current schedule. Ask a manager to review it."
    || item.lastErrorMessage === "The vaccination schedule changed after this record was saved. Ask a manager to review it.");
  return oldPermissionError || checkedConflict;
}

export async function archiveUnverifiableSchedule(operationId: string, userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  if (!existing || existing.userId !== userId || existing.farmId !== farmId || !canArchiveUnverifiableSchedule(existing)) {
    await transactionDone(tx);
    throw new Error("This schedule is no longer available to archive.");
  }
  store.put({ ...existing, status: "ARCHIVED", archivedAt: new Date().toISOString(), leaseOwner: undefined, leaseUntil: undefined });
  await transactionDone(tx);
  emitChanged();
}

/** A farm-scoped rejection may mean the batch was deleted or is no longer accessible. */
export function canArchiveUnavailableBatchRecord(item: OutboxOperation) {
  return item.status === "REJECTED" && Number.isSafeInteger(item.batchId) && item.batchId > 0
    && item.lastErrorMessage === `Batch ${item.batchId} not found`;
}

export async function archiveUnavailableBatchRecord(operationId: string, userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  if (!existing || existing.userId !== userId || existing.farmId !== farmId || !canArchiveUnavailableBatchRecord(existing)) {
    await transactionDone(tx);
    throw new Error("This record is no longer available to archive.");
  }
  store.put({ ...existing, status: "ARCHIVED", archivedAt: new Date().toISOString(), leaseOwner: undefined, leaseUntil: undefined });
  await transactionDone(tx);
  emitChanged();
}

/** Keep the handler's message readable when a removed or inaccessible task cannot sync. */
export function canArchiveRejectedTaskStatus(item: OutboxOperation) {
  return item.entityType === "TASK_STATUS" && item.status === "REJECTED"
    && typeof item.payload.taskId === "number" && Number.isSafeInteger(item.payload.taskId) && item.payload.taskId > 0
    && item.lastErrorMessage === `Task ${item.payload.taskId} not found`;
}

export async function archiveRejectedTaskStatus(operationId: string, userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  if (!existing || existing.userId !== userId || existing.farmId !== farmId || !canArchiveRejectedTaskStatus(existing)) {
    await transactionDone(tx);
    throw new Error("This task update is no longer available to archive.");
  }
  store.put({ ...existing, status: "ARCHIVED", archivedAt: new Date().toISOString(), leaseOwner: undefined, leaseUntil: undefined });
  await transactionDone(tx);
  emitChanged();
}

/** Only an explicitly rejected duplicate date may be kept as a local review copy. */
export function canArchiveDuplicateMeasurement(item: OutboxOperation) {
  return item.entityType === "DAILY_RECORD" && item.status === "CONFLICT"
    && item.lastErrorMessage === "A measurement already exists for this batch and date; review the queued record.";
}

export async function archiveDuplicateMeasurement(operationId: string, userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  if (!existing || existing.userId !== userId || existing.farmId !== farmId || !canArchiveDuplicateMeasurement(existing)) {
    await transactionDone(tx);
    throw new Error("This measurement is no longer available to keep for review.");
  }
  store.put({ ...existing, status: "ARCHIVED", archivedAt: new Date().toISOString(), leaseOwner: undefined, leaseUntil: undefined });
  await transactionDone(tx);
  emitChanged();
}

export type DeathObservation = "SIGNS" | "NO_SIGNS" | "UNKNOWN";

/** Only a server-rejected event with a specific date error can be corrected here. */
export function rejectedEventDateBounds(item: OutboxOperation) {
  if (item.entityType !== "BATCH_EVENT" || item.status !== "REJECTED") return null;
  const match = /^Date must be between (\d{4}-\d{2}-\d{2}) and (\d{4}-\d{2}-\d{2})$/.exec(item.lastErrorMessage ?? "");
  return match ? { min: match[1], rejectedThrough: match[2] } : null;
}

/** Preserve the rejected command and insert a newly identified correction at its queue position. */
export async function correctRejectedEventDate(operationId: string, userId: number, farmId: number, date: string, latestDate: string, replacementId: string) {
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!validDate(date) || !validDate(latestDate)) throw new Error("Choose a valid event date.");
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(replacementId) || replacementId === operationId) throw new Error("Could not create a new record identity.");
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  const replacement = await requestResult(store.get(replacementId)) as OutboxOperation | undefined;
  const bounds = existing ? rejectedEventDateBounds(existing) : null;
  if (!existing || replacement || existing.userId !== userId || existing.farmId !== farmId || !bounds || date < bounds.min || date > latestDate) {
    await transactionDone(tx);
    throw new Error("Choose a date within the batch's valid range, then try again.");
  }
  store.put({ ...existing, status: "ARCHIVED", archivedAt: new Date().toISOString(), leaseOwner: undefined, leaseUntil: undefined });
  store.put({ ...existing, operationId: replacementId, payload: { ...existing.payload, operationId: replacementId, eventDate: date },
    status: "PENDING", attemptCount: 0, nextAttemptAt: undefined, lastAttemptAt: undefined,
    lastErrorCode: undefined, lastErrorMessage: undefined, leaseOwner: undefined, leaseUntil: undefined, archivedAt: undefined });
  await transactionDone(tx);
  emitChanged();
}

/** Only an unstructured legacy death rejected for missing observation is editable here. */
export function canCorrectRejectedDeathObservation(item: OutboxOperation) {
  return item.status === "REJECTED"
    && item.entityType === "BATCH_EVENT"
    && (item.payload.eventType === "HEALTH_DEATH" || item.payload.eventType === "MORTALITY")
    && item.payload.deathObservation == null
    && (item.lastErrorMessage === "Record what was observed or that it is unknown"
      || item.lastErrorMessage === "Describe the signs noticed");
}

/** Correct one rejected record without changing its identity or place in the batch queue. */
export async function correctRejectedDeathObservation(operationId: string, userId: number, farmId: number, observation: DeathObservation, signs = "") {
  const cleanSigns = signs.trim();
  if (observation !== "SIGNS" && observation !== "NO_SIGNS" && observation !== "UNKNOWN") throw new Error("Choose what was observed.");
  if (observation === "SIGNS" && !cleanSigns) throw new Error("Describe the signs noticed.");

  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  if (!existing || existing.userId !== userId || existing.farmId !== farmId || !canCorrectRejectedDeathObservation(existing)) {
    await transactionDone(tx);
    throw new Error("This record is no longer available to correct. Refresh and try again.");
  }
  const oldDetails = typeof existing.payload.details === "string" ? existing.payload.details : "";
  const notes = oldDetails.replace(/^[^\S\r\n]*signs[^\S\r\n]+noticed[^\S\r\n]*:[^\S\r\n]*(?:\r\n|\r|\n|$)/i, "").trim();
  const summary = observation === "SIGNS" ? `Signs noticed: ${cleanSigns}`
    : observation === "NO_SIGNS" ? "No signs noticed." : "Signs not observed / unknown.";
  store.put({ ...existing,
    payload: { ...existing.payload, deathObservation: observation, deathSigns: observation === "SIGNS" ? cleanSigns : null,
      details: [summary, notes].filter(Boolean).join("\n") },
    status: "PENDING", attemptCount: 0, nextAttemptAt: undefined, lastAttemptAt: undefined,
    lastErrorCode: undefined, lastErrorMessage: undefined, leaseOwner: undefined, leaseUntil: undefined,
  });
  await transactionDone(tx);
  emitChanged();
}

async function snapshotWriteAllowed(tx: IDBTransaction, userId: number, farmId: number, requestStartedAt?: number) {
  if (requestStartedAt === undefined) return true;
  const fence = await requestResult(tx.objectStore(META_STORE).get(`snapshotFence:${userId}:${farmId}`)) as { value?: number } | undefined;
  return typeof fence?.value !== "number" || fence.value < requestStartedAt;
}

/** Compare requests per cache key; old worker rows have only a save time. */
function snapshotIsNewerOrEqual(row: { requestedAt?: number; savedAt?: string } | undefined, requestStartedAt?: number) {
  if (!row || requestStartedAt === undefined) return false;
  const lastRequest = Number.isFinite(row.requestedAt) ? row.requestedAt! : Date.parse(row.savedAt ?? "");
  return Number.isFinite(lastRequest) && lastRequest >= requestStartedAt;
}

export async function saveOfflineBootstrap(userId: number, farmId: number, data: OfflineBootstrap, requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([FIELD_STORE, META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const current = await requestResult(tx.objectStore(FIELD_STORE).get(`${userId}:${farmId}`)) as StoredOfflineBootstrap | undefined;
  const fullRequestedAt = current?.bootstrapRequestedAt ?? (current?.savedAt ? Date.parse(current.savedAt) : 0);
  const tasksRequestedAt = current?.tasksRequestedAt ?? (current?.savedAt ? Date.parse(current.savedAt) : 0);
  if (requestStartedAt !== undefined && fullRequestedAt >= requestStartedAt) { await transactionDone(tx); return false; }
  // A newer task-only update must survive an older full response, without
  // discarding the response's independently updated batches/products.
  const preserveTasks = requestStartedAt !== undefined && current && tasksRequestedAt >= requestStartedAt;
  const savedAt = new Date().toISOString();
  const requestedAt = requestStartedAt ?? Date.now();
  tx.objectStore(FIELD_STORE).put({
    key: `${userId}:${farmId}`,
    userId,
    farmId,
    data: preserveTasks ? { ...data, tasks: current.data.tasks } : data,
    savedAt,
    bootstrapRequestedAt: requestedAt,
    tasksRequestedAt: preserveTasks ? tasksRequestedAt : requestedAt,
  } satisfies StoredOfflineBootstrap);
  await transactionDone(tx);
  return true;
}

/** Replace only the task working set; queued offline commands are stored separately. */
export async function saveOfflineTaskSnapshot(userId: number, farmId: number, tasks: HandlerTask[], requestStartedAt: number) {
  const db = await openDatabase();
  const tx = db.transaction([FIELD_STORE, META_STORE], "readwrite");
  const store = tx.objectStore(FIELD_STORE);
  const current = await requestResult(store.get(`${userId}:${farmId}`)) as StoredOfflineBootstrap | undefined;
  const lastTaskRequest = current?.tasksRequestedAt ?? (current?.savedAt ? Date.parse(current.savedAt) : 0);
  if (!current || !await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)
      || lastTaskRequest >= requestStartedAt) {
    await transactionDone(tx);
    return false;
  }
  const savedAt = new Date().toISOString();
  store.put({ ...current, data: { ...current.data, tasks }, savedAt,
    bootstrapRequestedAt: current.bootstrapRequestedAt ?? Date.parse(current.savedAt), tasksRequestedAt: requestStartedAt });
  await transactionDone(tx);
  return true;
}

export async function getOfflineBootstrap(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([FIELD_STORE], "readonly");
  const result = await requestResult(tx.objectStore(FIELD_STORE).get(`${userId}:${farmId}`)) as StoredOfflineBootstrap | undefined;
  await transactionDone(tx);
  return result?.data ?? null;
}

function mergeBatchRows<T>(previous: T[], refreshed: T[], batchId: (row: T) => number) {
  const combined = new Map(previous.map(row => [batchId(row), row]));
  for (const row of refreshed) combined.set(batchId(row), row);
  return [...combined.values()];
}

/** Persist a freshly fetched working set and remove its claimed commands together. */
export async function commitAcknowledgedOfflineSnapshot(
  operations: OutboxOperation[], owner: string, data: OfflineBootstrap,
  reviews: Record<string, SelectionReviewPayload>, sessions: Record<string, SelectionSession[]>,
  requestStartedAt: number, scopedBatchIds?: number[],
) {
  const first = operations[0];
  if (!first || !owner || !Number.isFinite(requestStartedAt) || data?.userId !== first.userId || data?.farmId !== first.farmId
    || !["MANAGER", "HANDLER"].includes(data.role) || operations.some(item => item.userId !== first.userId || item.farmId !== first.farmId)
    || !Array.isArray(data.batches) || !Array.isArray(data.dashboard) || !Array.isArray(data.products) || !Array.isArray(data.tasks)
    || !data.overviews || !data.events || !data.inputs || !data.vaccinationPlans) {
    throw new OfflineStorageError("The refreshed working set is incomplete or belongs to another account.", "INVALID_SNAPSHOT");
  }
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE, META_STORE, FIELD_STORE, SNAPSHOT_STORE, PRODUCT_STORE, DASHBOARD_STORE, OVERVIEW_STORE, EVENT_STORE, SELECTION_SESSION_STORE], "readwrite");
  const done = transactionDone(tx);
  const outbox = tx.objectStore(OUTBOX_STORE);
  const [claimed, batchRows, productRow, dashboardRow, overviewRows, eventRows, fieldRow, metaRows, sessionRows] = await Promise.all([
    Promise.all(operations.map(item => requestResult(outbox.get(item.operationId)) as Promise<OutboxOperation | undefined>)),
    requestResult(tx.objectStore(SNAPSHOT_STORE).getAll()) as Promise<StoredBatchSnapshot[]>,
    requestResult(tx.objectStore(PRODUCT_STORE).get(`${first.userId}:${first.farmId}`)) as Promise<StoredFarmProductSnapshot | undefined>,
    requestResult(tx.objectStore(DASHBOARD_STORE).get(`${first.userId}:${first.farmId}`)) as Promise<StoredDashboardSnapshot | undefined>,
    requestResult(tx.objectStore(OVERVIEW_STORE).getAll()) as Promise<StoredBatchOverviewSnapshot[]>,
    requestResult(tx.objectStore(EVENT_STORE).getAll()) as Promise<StoredBatchEventSnapshot[]>,
    requestResult(tx.objectStore(FIELD_STORE).get(`${first.userId}:${first.farmId}`)) as Promise<StoredOfflineBootstrap | undefined>,
    requestResult(tx.objectStore(META_STORE).getAll()) as Promise<Array<{ key: string; savedAt?: string; entries?: SyncHistoryEntry[] }>>,
    requestResult(tx.objectStore(SELECTION_SESSION_STORE).getAll()) as Promise<StoredSelectionSessionSnapshot[]>,
  ]);
  // Cache reads that started before the acknowledgement can finish during its network request.
  // Only newer requests for data this transaction actually replaces can supersede it.
  const touched = scopedBatchIds === undefined ? null : new Set(scopedBatchIds);
  const includesBatch = (id: number) => !touched || touched.has(id);
  const changedAfterStart = (row: { requestedAt?: number; savedAt?: string } | undefined) =>
    snapshotIsNewerOrEqual(row, requestStartedAt);
  const fieldRequest = fieldRow && Math.max(fieldRow.bootstrapRequestedAt ?? Date.parse(fieldRow.savedAt),
    fieldRow.tasksRequestedAt ?? Date.parse(fieldRow.savedAt));
  const sameScope = (row: { userId: number; farmId: number }) => row.userId === first.userId && row.farmId === first.farmId;
  const reviewPrefix = `review:${first.userId}:${first.farmId}:`;
  if (claimed.some(item => !item || item.status !== "SYNCING" || item.leaseOwner !== owner)
    || (fieldRequest !== undefined && fieldRequest >= requestStartedAt)
    || [...batchRows.filter(row => sameScope(row) && includesBatch(row.batch.id)),
      ...overviewRows.filter(row => sameScope(row) && includesBatch(row.batchId)),
      ...eventRows.filter(row => sameScope(row) && includesBatch(row.batchId)),
      ...sessionRows.filter(row => sameScope(row) && sessions[String(row.batchId)] !== undefined),
      ...metaRows.filter(row => row.key.startsWith(reviewPrefix) && includesBatch(Number(row.key.slice(reviewPrefix.length).split(":")[0]))),
      productRow, dashboardRow].some(changedAfterStart)) {
    await done;
    return false;
  }
  const previous = scopedBatchIds !== undefined ? fieldRow?.data : undefined;
  // A manager can confirm earlier records without storing a new farm-wide offline cache.
  const managerWithoutFarmCache = scopedBatchIds !== undefined && !previous && data.role === "MANAGER";
  if (scopedBatchIds !== undefined && !managerWithoutFarmCache && previous?.role !== data.role) {
    await done;
    return false;
  }
  const dashboard = previous
    ? mergeBatchRows(dashboardRow?.items ?? previous.dashboard, data.dashboard, row => row.batch.id)
    : data.dashboard;
  const workingSet = previous ? {
    ...data,
    batches: mergeBatchRows(previous.batches, data.batches, batch => batch.id),
    dashboard,
    vaccinationPlans: { ...previous.vaccinationPlans, ...data.vaccinationPlans },
    overviews: { ...previous.overviews, ...data.overviews },
    events: { ...previous.events, ...data.events },
    inputs: { ...previous.inputs, ...data.inputs },
  } : data;
  const savedAt = new Date().toISOString();
  const farmKey = `${first.userId}:${first.farmId}`;
  const scope = { userId: first.userId, farmId: first.farmId, savedAt };
  if (!managerWithoutFarmCache) {
    tx.objectStore(FIELD_STORE).put({ key: farmKey, ...scope, data: workingSet });
    tx.objectStore(DASHBOARD_STORE).put({ key: farmKey, ...scope, items: dashboard });
  }
  tx.objectStore(PRODUCT_STORE).put({ key: farmKey, ...scope, products: data.products });
  for (const batch of data.batches) tx.objectStore(SNAPSHOT_STORE).put({ key: `${farmKey}:${batch.id}`, ...scope, batch });
  for (const [batchId, overview] of Object.entries(data.overviews)) {
    tx.objectStore(OVERVIEW_STORE).put({ key: `${farmKey}:${batchId}`, ...scope, batchId: Number(batchId), overview });
  }
  for (const [batchId, events] of Object.entries(data.events)) {
    const old = managerWithoutFarmCache ? undefined : eventRows.find(row => sameScope(row) && row.batchId === Number(batchId));
    const merged = new Map((old?.events ?? []).map(event => [event.id, event]));
    for (const event of events) merged.set(event.id, event);
    const values = [...merged.values()].sort(compareBatchEvents).slice(0, 200);
    tx.objectStore(EVENT_STORE).put({ key: `${farmKey}:${batchId}`, ...scope, batchId: Number(batchId), events: values });
  }
  // A changed batch can invalidate any previously cached custom-period report.
  for (const row of metaRows) {
    if (operations.some(item => item.batchId > 0 && row.key.startsWith(`${reviewPrefix}${item.batchId}:${data.role}:`))) tx.objectStore(META_STORE).delete(row.key);
  }
  for (const [batchId, payload] of Object.entries(reviews)) {
    tx.objectStore(META_STORE).put({ key: `review:${farmKey}:${batchId}:${data.role}:[null,null,null]`, payload, savedAt });
  }
  for (const [batchId, values] of Object.entries(sessions)) {
    tx.objectStore(SELECTION_SESSION_STORE).put({ key: `${farmKey}:${batchId}`, ...scope, batchId: Number(batchId), sessions: values });
  }
  for (const item of operations) outbox.delete(item.operationId);
  const syncHistory = metaRows.find((row) => row.key === syncHistoryKey(first.userId, first.farmId))?.entries ?? [];
  tx.objectStore(META_STORE).put({
    key: syncHistoryKey(first.userId, first.farmId),
    entries: mergeSyncHistoryEntries(syncHistory, operations.map((item) => ({
      ...historyEntryFromOperation(item, "SYNCED", savedAt),
      syncedAt: savedAt,
    }))),
  } satisfies StoredSyncHistory);
  tx.objectStore(META_STORE).put({ key: `lastSuccessfulSync:${farmKey}`, value: savedAt });
  tx.objectStore(META_STORE).put({ key: `snapshotFence:${farmKey}`, value: Date.now() });
  await done;
  emitChanged();
  return true;
}

export async function removeDeletedTaskSnapshot(userId: number, farmId: number, taskId: number) {
  const db = await openDatabase();
  const tx = db.transaction([FIELD_STORE], "readwrite");
  const store = tx.objectStore(FIELD_STORE);
  const snapshot = await requestResult(store.get(`${userId}:${farmId}`)) as StoredOfflineBootstrap | undefined;
  if (snapshot) {
    const savedAt = new Date().toISOString();
    store.put({ ...snapshot, data: { ...snapshot.data, tasks: snapshot.data.tasks.filter((task) => task.id !== taskId) }, savedAt,
      bootstrapRequestedAt: snapshot.bootstrapRequestedAt ?? Date.parse(snapshot.savedAt), tasksRequestedAt: Date.now() });
  }
  await transactionDone(tx);
}

export async function updateOutboxOperation(operationId: string, patch: Partial<OutboxOperation>) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  const store = tx.objectStore(OUTBOX_STORE);
  const existing = await requestResult(store.get(operationId)) as OutboxOperation | undefined;
  if (existing) store.put({ ...existing, ...patch });
  await transactionDone(tx);
  emitChanged();
}

export async function deleteOutboxOperation(operationId: string) {
  const db = await openDatabase();
  const tx = db.transaction([OUTBOX_STORE], "readwrite");
  tx.objectStore(OUTBOX_STORE).delete(operationId);
  await transactionDone(tx);
  emitChanged();
}

export async function saveBatchSnapshots(userId: number, farmId: number, batches: Batch[], requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([SNAPSHOT_STORE, META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const store = tx.objectStore(SNAPSHOT_STORE);
  const previous = await Promise.all(batches.map((batch) => requestResult(store.get(`${userId}:${farmId}:${batch.id}`)) as Promise<StoredBatchSnapshot | undefined>));
  const savedAt = new Date().toISOString();
  let allAccepted = true;
  for (const [index, batch] of batches.entries()) {
    if (snapshotIsNewerOrEqual(previous[index], requestStartedAt)) { allAccepted = false; continue; }
    store.put({ key: `${userId}:${farmId}:${batch.id}`, userId, farmId, batch, savedAt, requestedAt: requestStartedAt } satisfies StoredBatchSnapshot);
  }
  await transactionDone(tx);
  return allAccepted;
}

export async function getBatchSnapshot(userId: number, farmId: number, batchId: number) {
  const db = await openDatabase();
  const tx = db.transaction([SNAPSHOT_STORE], "readonly");
  const result = await requestResult(tx.objectStore(SNAPSHOT_STORE).get(`${userId}:${farmId}:${batchId}`)) as StoredBatchSnapshot | undefined;
  await transactionDone(tx);
  return result?.batch ?? null;
}

export async function getBatchSnapshots(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([SNAPSHOT_STORE], "readonly");
  const all = await requestResult(tx.objectStore(SNAPSHOT_STORE).getAll()) as StoredBatchSnapshot[];
  await transactionDone(tx);
  return all.filter((item) => item.userId === userId && item.farmId === farmId).map((item) => item.batch);
}

export async function saveFarmProductSnapshots(userId: number, farmId: number, products: FarmProduct[], requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([PRODUCT_STORE, META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const store = tx.objectStore(PRODUCT_STORE);
  const existing = await requestResult(store.get(`${userId}:${farmId}`)) as StoredFarmProductSnapshot | undefined;
  if (snapshotIsNewerOrEqual(existing, requestStartedAt)) { await transactionDone(tx); return false; }
  store.put({ key: `${userId}:${farmId}`, userId, farmId, products, savedAt: new Date().toISOString(), requestedAt: requestStartedAt } satisfies StoredFarmProductSnapshot);
  await transactionDone(tx);
  return true;
}

export async function getFarmProductSnapshots(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([PRODUCT_STORE], "readonly");
  const result = await requestResult(tx.objectStore(PRODUCT_STORE).get(`${userId}:${farmId}`)) as StoredFarmProductSnapshot | undefined;
  await transactionDone(tx);
  return result?.products ?? [];
}

export async function saveDashboardSnapshot(userId: number, farmId: number, items: BatchDashboardItem[], requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([DASHBOARD_STORE, META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const store = tx.objectStore(DASHBOARD_STORE);
  const existing = await requestResult(store.get(`${userId}:${farmId}`)) as StoredDashboardSnapshot | undefined;
  if (snapshotIsNewerOrEqual(existing, requestStartedAt)) { await transactionDone(tx); return false; }
  store.put({
    key: `${userId}:${farmId}`,
    userId,
    farmId,
    items,
    savedAt: new Date().toISOString(),
    requestedAt: requestStartedAt,
  } satisfies StoredDashboardSnapshot);
  await transactionDone(tx);
  return true;
}

export async function getDashboardSnapshot(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([DASHBOARD_STORE], "readonly");
  const result = await requestResult(tx.objectStore(DASHBOARD_STORE).get(`${userId}:${farmId}`)) as StoredDashboardSnapshot | undefined;
  await transactionDone(tx);
  return result?.items ?? null;
}

export async function saveBatchOverviewSnapshot(userId: number, farmId: number, overview: BatchOverview, requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([OVERVIEW_STORE, META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const store = tx.objectStore(OVERVIEW_STORE);
  const existing = await requestResult(store.get(`${userId}:${farmId}:${overview.batch.id}`)) as StoredBatchOverviewSnapshot | undefined;
  if (snapshotIsNewerOrEqual(existing, requestStartedAt)) { await transactionDone(tx); return false; }
  store.put({
    key: `${userId}:${farmId}:${overview.batch.id}`,
    userId,
    farmId,
    batchId: overview.batch.id,
    overview,
    savedAt: new Date().toISOString(),
    requestedAt: requestStartedAt,
  } satisfies StoredBatchOverviewSnapshot);
  await transactionDone(tx);
  return true;
}

export async function getBatchOverviewSnapshot(userId: number, farmId: number, batchId: number) {
  const db = await openDatabase();
  const tx = db.transaction([OVERVIEW_STORE], "readonly");
  const result = await requestResult(tx.objectStore(OVERVIEW_STORE).get(`${userId}:${farmId}:${batchId}`)) as StoredBatchOverviewSnapshot | undefined;
  await transactionDone(tx);
  return result?.overview ?? null;
}

function reviewSnapshotKey(userId: number, farmId: number, batchId: number,
  params: { periodStart?: string; periodEnd?: string; asOfDate?: string } | undefined, role: string) {
  return `review:${userId}:${farmId}:${batchId}:${role}:${JSON.stringify([params?.periodStart ?? null, params?.periodEnd ?? null, params?.asOfDate ?? null])}`;
}

export async function saveSelectionReviewSnapshot(userId: number, farmId: number, batchId: number,
  payload: SelectionReviewPayload, params: { periodStart?: string; periodEnd?: string; asOfDate?: string } | undefined, role: string, requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const store = tx.objectStore(META_STORE);
  const key = reviewSnapshotKey(userId, farmId, batchId, params, role);
  const existing = await requestResult(store.get(key)) as { requestedAt?: number; savedAt?: string } | undefined;
  if (snapshotIsNewerOrEqual(existing, requestStartedAt)) { await transactionDone(tx); return false; }
  store.put({ key, payload, savedAt: new Date().toISOString(), requestedAt: requestStartedAt });
  await transactionDone(tx);
  return true;
}

export async function getSelectionReviewSnapshot(userId: number, farmId: number, batchId: number,
  params: { periodStart?: string; periodEnd?: string; asOfDate?: string } | undefined, role: string) {
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readonly");
  const result = await requestResult(tx.objectStore(META_STORE).get(reviewSnapshotKey(userId, farmId, batchId, params, role))) as { payload: SelectionReviewPayload } | undefined;
  await transactionDone(tx);
  return result?.payload ?? null;
}

export function batchEventTime(event: BatchEvent) {
  return event.occurredAt ?? event.createdAt;
}

export function compareBatchEvents(a: BatchEvent, b: BatchEvent) {
  const left = batchEventTime(a);
  const right = batchEventTime(b);
  return b.eventDate.localeCompare(a.eventDate)
    || Date.parse(right) - Date.parse(left)
    // Date.parse handles offsets but truncates the database's fractional seconds to milliseconds.
    || Number(right?.match(/\.\d+/)?.[0] ?? 0) - Number(left?.match(/\.\d+/)?.[0] ?? 0)
    || b.id - a.id;
}

export async function saveBatchEventSnapshot(userId: number, farmId: number, batchId: number, events: BatchEvent[], requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([EVENT_STORE, META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const store = tx.objectStore(EVENT_STORE);
  const key = `${userId}:${farmId}:${batchId}`;
  const existing = await requestResult(store.get(key)) as StoredBatchEventSnapshot | undefined;
  if (snapshotIsNewerOrEqual(existing, requestStartedAt)) { await transactionDone(tx); return false; }
  const merged = new Map<number, BatchEvent>();
  for (const event of [...(existing?.events ?? []), ...events]) {
    const cached = merged.get(event.id);
    if ((event.deathCauseRevision ?? 0) >= (cached?.deathCauseRevision ?? 0)) merged.set(event.id, event);
  }
  const combined = [...merged.values()]
    .sort(compareBatchEvents)
    .slice(0, 200);
  store.put({
    key,
    userId,
    farmId,
    batchId,
    events: combined,
    savedAt: new Date().toISOString(),
    requestedAt: requestStartedAt,
  } satisfies StoredBatchEventSnapshot);
  await transactionDone(tx);
  return true;
}

export async function getBatchEventSnapshot(userId: number, farmId: number, batchId: number) {
  const db = await openDatabase();
  const tx = db.transaction([EVENT_STORE], "readonly");
  const result = await requestResult(tx.objectStore(EVENT_STORE).get(`${userId}:${farmId}:${batchId}`)) as StoredBatchEventSnapshot | undefined;
  await transactionDone(tx);
  return result?.events ?? null;
}

export async function saveSelectionSessionSnapshot(userId: number, farmId: number, batchId: number, sessions: SelectionSession[], requestStartedAt?: number) {
  const db = await openDatabase();
  const tx = db.transaction([SELECTION_SESSION_STORE, META_STORE], "readwrite");
  if (!await snapshotWriteAllowed(tx, userId, farmId, requestStartedAt)) { await transactionDone(tx); return false; }
  const store = tx.objectStore(SELECTION_SESSION_STORE);
  const existing = await requestResult(store.get(`${userId}:${farmId}:${batchId}`)) as StoredSelectionSessionSnapshot | undefined;
  if (snapshotIsNewerOrEqual(existing, requestStartedAt)) { await transactionDone(tx); return false; }
  store.put({
    key: `${userId}:${farmId}:${batchId}`,
    userId,
    farmId,
    batchId,
    sessions,
    savedAt: new Date().toISOString(),
    requestedAt: requestStartedAt,
  } satisfies StoredSelectionSessionSnapshot);
  await transactionDone(tx);
  return true;
}

export async function getSelectionSessionSnapshot(userId: number, farmId: number, batchId: number) {
  const db = await openDatabase();
  const tx = db.transaction([SELECTION_SESSION_STORE], "readonly");
  const result = await requestResult(tx.objectStore(SELECTION_SESSION_STORE).get(`${userId}:${farmId}:${batchId}`)) as StoredSelectionSessionSnapshot | undefined;
  await transactionDone(tx);
  return result?.sessions ?? null;
}

export async function upsertSelectionSessionSnapshot(userId: number, farmId: number, batchId: number, session: SelectionSession) {
  const db = await openDatabase();
  const tx = db.transaction([SELECTION_SESSION_STORE], "readwrite");
  const store = tx.objectStore(SELECTION_SESSION_STORE);
  const key = `${userId}:${farmId}:${batchId}`;
  const existing = await requestResult(store.get(key)) as StoredSelectionSessionSnapshot | undefined;
  const sessions = new Map((existing?.sessions ?? []).map((item) => [item.id, item]));
  sessions.set(session.id, session);
  store.put({
    key,
    userId,
    farmId,
    batchId,
    sessions: [...sessions.values()].sort((a, b) => b.selectionDate.localeCompare(a.selectionDate) || b.createdAt.localeCompare(a.createdAt)).slice(0, 100),
    savedAt: new Date().toISOString(),
  } satisfies StoredSelectionSessionSnapshot);
  await transactionDone(tx);
}

export async function commitSyncedSelectionSession(operation: OutboxOperation, serverId: number, serverTime: string) {
  if (operation.entityType !== "SELECTION_SESSION" && operation.entityType !== "SELECTION_SESSION_UPDATE") return;
  const userId = operation.userId;
  const farmId = operation.farmId;
  const batchId = operation.batchId;
  const payload = operation.payload;
  const sessions = await getSelectionSessionSnapshot(userId, farmId, batchId) ?? [];

  if (operation.entityType === "SELECTION_SESSION") {
    const evaluatedCount = typeof payload.evaluatedCount === "number" ? payload.evaluatedCount : 1;
    const acceptedCount = typeof payload.acceptedCount === "number" ? payload.acceptedCount : 0;
    const session: SelectionSession = {
      id: serverId,
      farmId,
      batchId,
      selectionDate: typeof payload.selectionDate === "string" ? payload.selectionDate : operation.occurredAt.slice(0, 10),
      reviewerId: userId,
      evaluatedCount,
      acceptedCount,
      continueObservationCount: typeof payload.continueObservationCount === "number" ? payload.continueObservationCount : 0,
      notAcceptedCount: typeof payload.notAcceptedCount === "number" ? payload.notAcceptedCount : 0,
      otherCount: typeof payload.otherCount === "number" ? payload.otherCount : 0,
      selectionRatePercent: evaluatedCount > 0 ? Math.round((acceptedCount / evaluatedCount) * 10000) / 100 : null,
      selectionRateNumerator: acceptedCount,
      selectionRateDenominator: evaluatedCount,
      status: "DRAFT",
      criterionCodes: Array.isArray(payload.criterionCodes) ? payload.criterionCodes.filter((item): item is string => typeof item === "string") : [],
      criteriaNotes: typeof payload.criteriaNotes === "string" ? payload.criteriaNotes : null,
      sessionNotes: typeof payload.sessionNotes === "string" ? payload.sessionNotes : null,
      operationId: operation.operationId,
      supersedesSessionId: null,
      createdAt: serverTime,
      updatedAt: serverTime,
      finalizedAt: null,
      selectionReviewId: typeof payload.selectionReviewId === "number" ? payload.selectionReviewId : null,
      sourceDataAcknowledged: payload.sourceDataAcknowledged === true,
    };
    await upsertSelectionSessionSnapshot(userId, farmId, batchId, session);
    return;
  }

  const sessionId = typeof payload.sessionId === "number" ? payload.sessionId : serverId;
  const existing = sessions.find((session) => session.id === sessionId);
  if (!existing) return;
  const evaluatedCount = typeof payload.evaluatedCount === "number" ? payload.evaluatedCount : existing.evaluatedCount;
  const acceptedCount = typeof payload.acceptedCount === "number" ? payload.acceptedCount : existing.acceptedCount;
  const updated: SelectionSession = {
    ...existing,
    selectionDate: typeof payload.selectionDate === "string" ? payload.selectionDate : existing.selectionDate,
    evaluatedCount,
    acceptedCount,
    continueObservationCount: typeof payload.continueObservationCount === "number" ? payload.continueObservationCount : existing.continueObservationCount,
    notAcceptedCount: typeof payload.notAcceptedCount === "number" ? payload.notAcceptedCount : existing.notAcceptedCount,
    otherCount: typeof payload.otherCount === "number" ? payload.otherCount : existing.otherCount,
    selectionRatePercent: evaluatedCount > 0 ? Math.round((acceptedCount / evaluatedCount) * 10000) / 100 : null,
    selectionRateNumerator: acceptedCount,
    selectionRateDenominator: evaluatedCount,
    criterionCodes: Array.isArray(payload.criterionCodes) ? payload.criterionCodes.filter((item): item is string => typeof item === "string") : existing.criterionCodes,
    criteriaNotes: typeof payload.criteriaNotes === "string" ? payload.criteriaNotes : null,
    sessionNotes: typeof payload.sessionNotes === "string" ? payload.sessionNotes : null,
    // Match the backend DTO: an omitted legacy boolean is interpreted as false.
    sourceDataAcknowledged: payload.sourceDataAcknowledged === true,
    updatedAt: serverTime,
  };
  await upsertSelectionSessionSnapshot(userId, farmId, batchId, updated);
}

export async function saveFarmProfileSnapshot(userId: number, farmId: number, farm: Farm) {
  if (farm.id !== farmId) throw new Error("Farm profile does not match the signed-in farm");
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readwrite");
  tx.objectStore(META_STORE).put({ key: `farmProfile:${userId}:${farmId}`, value: farm });
  await transactionDone(tx);
}

export async function getFarmProfileSnapshot(userId: number, farmId: number): Promise<Farm | null> {
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readonly");
  const result = await requestResult(tx.objectStore(META_STORE).get(`farmProfile:${userId}:${farmId}`)) as { value?: Farm } | undefined;
  await transactionDone(tx);
  return result?.value?.id === farmId ? result.value : null;
}

export async function setLastSuccessfulSync(userId: number, farmId: number, value: string) {
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readwrite");
  tx.objectStore(META_STORE).put({ key: `lastSuccessfulSync:${userId}:${farmId}`, value });
  await transactionDone(tx);
}

/** The marker contains no credentials. Callers must hold the shared auth lock. */
export type BackgroundSession = { sessionId: string; userId: number; farmId: number };
export async function setBackgroundSession(value: BackgroundSession | null) {
  if (value && (!value.sessionId || !Number.isSafeInteger(value.userId) || value.userId <= 0 || !Number.isSafeInteger(value.farmId) || value.farmId <= 0)) {
    throw new Error("Invalid background session scope.");
  }
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readwrite");
  const store = tx.objectStore(META_STORE);
  if (value) store.put({ key: "backgroundSession", value });
  else store.delete("backgroundSession");
  await transactionDone(tx);
}

export async function getBackgroundSession(): Promise<BackgroundSession | null> {
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readonly");
  const result = await requestResult(tx.objectStore(META_STORE).get("backgroundSession")) as { value?: BackgroundSession } | undefined;
  await transactionDone(tx);
  return result?.value ?? null;
}

export async function getLastSuccessfulSync(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readonly");
  // Legacy unscoped timestamps have no reliable owner, so leave them untouched.
  const result = await requestResult(tx.objectStore(META_STORE).get(`lastSuccessfulSync:${userId}:${farmId}`)) as { value?: string } | undefined;
  await transactionDone(tx);
  return result?.value ?? null;
}

export async function getSyncHistory(userId: number, farmId: number) {
  const db = await openDatabase();
  const tx = db.transaction([META_STORE], "readonly");
  const result = await requestResult(tx.objectStore(META_STORE).get(syncHistoryKey(userId, farmId))) as StoredSyncHistory | undefined;
  await transactionDone(tx);
  return result?.entries ?? [];
}

// Remove cached copies after confirmed server deletion. Pending outbox entries are
// deliberately retained so deletion never silently discards unsynchronized work.
export async function removeDeletedBatchSnapshots(userId: number, farmId: number, batchId: number) {
  const db = await openDatabase();
  const stores = [SNAPSHOT_STORE, OVERVIEW_STORE, EVENT_STORE, SELECTION_SESSION_STORE, DASHBOARD_STORE, FIELD_STORE, META_STORE];
  const tx = db.transaction(stores, "readwrite");
  const key = `${userId}:${farmId}:${batchId}`;
  for (const store of [SNAPSHOT_STORE, OVERVIEW_STORE, EVENT_STORE, SELECTION_SESSION_STORE]) tx.objectStore(store).delete(key);
  const dashboard = tx.objectStore(DASHBOARD_STORE);
  const request = dashboard.get(`${userId}:${farmId}`);
  request.onsuccess = () => {
    const snapshot = request.result as StoredDashboardSnapshot | undefined;
    if (snapshot) dashboard.put({ ...snapshot, items: snapshot.items.filter(item => item.batch.id !== batchId) });
  };
  const reviews = tx.objectStore(META_STORE);
  const cursor = reviews.openCursor();
  cursor.onsuccess = () => {
    const item = cursor.result;
    if (!item) return;
    if (String(item.key).startsWith(`review:${userId}:${farmId}:${batchId}:`)) item.delete();
    item.continue();
  };
  tx.objectStore(FIELD_STORE).delete(`${userId}:${farmId}`);
  await transactionDone(tx);
}
