"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "./api-client";
import { offlineApi, syncApi } from "./api";
import { deliverSyncOperations } from "./sync-delivery";
import { reconcileAcknowledgedCommands } from "./offline-reconciliation";
import { qk } from "./query-keys";
import { useAuth } from "./auth-context";
import { getSessionScope, getStoredUser, isAuthRequired } from "./auth-storage";
import { newSecureUuid } from "./uuid";
import { getDeviceId } from "./device-id";
import { registerBackgroundSync } from "./background-registration";
import {
  claimOutboxOperations,
  commitAcknowledgedOfflineSnapshot,
  compareBatchEvents,
  getBatchEventSnapshot,
  getSyncHistory,
  getLastSuccessfulSync,
  getOfflineBootstrap,
  mergeSyncHistoryEntries,
  saveBatchEventSnapshot,
  saveBatchOverviewSnapshot,
  saveBatchSnapshots,
  saveDashboardSnapshot,
  saveFarmProductSnapshots,
  saveOfflineBootstrap,
  listOutbox,
  onOfflineOutboxChanged,
  putOutboxOperation,
  retryOutboxIssues,
  renewOutboxClaims,
  setLastSuccessfulSync,
  updateClaimedOutboxOperation,
  type OfflineEntityType,
  type ActiveOutboxOperation,
  type OutboxOperation,
  type OutboxStatus,
  type SyncHistoryEntry,
} from "./offline-db";
import type { BatchEvent, SyncOperationsRequest } from "./types";

export type SyncConnection = "OFFLINE" | "CHECKING" | "ONLINE" | "SERVER_UNREACHABLE" | "SYNCING" | "AUTH_REQUIRED";

export interface SyncSnapshot {
  connection: SyncConnection;
  pendingCount: number;
  issueCount: number;
  syncingCount: number;
  items: ActiveOutboxOperation[];
  history: SyncHistoryEntry[];
  lastSuccessfulSync: string | null;
  storageAvailable: boolean;
}

interface EnqueueInput {
  entityType: OfflineEntityType;
  batchId: number;
  payload: Record<string, unknown>;
  occurredAt: string;
}

interface OfflineSyncContextValue {
  snapshot: SyncSnapshot;
  enqueue: (input: EnqueueInput) => Promise<{ operationId: string }>;
  syncNow: (options?: { retryWaiting?: boolean }) => Promise<void>;
  retryIssues: () => Promise<void>;
}

const OfflineSyncContext = createContext<OfflineSyncContextValue | null>(null);
const LEASE_MS = 60_000;

function backoff(attemptCount: number) {
  const base = Math.min(120_000, 2_000 * (2 ** Math.min(attemptCount, 6)));
  return base + Math.floor(Math.random() * 1_000);
}

async function serverReachable() {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch("/api/backend/health", {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

function pendingStatuses(status: OutboxStatus[]) {
  return status.includes("PENDING") || status.includes("RETRY_WAIT") || status.includes("SYNCING");
}

export function OfflineSyncProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, isLoading, authRequired } = useAuth();
  const queryClient = useQueryClient();
  const runRef = useRef<Promise<void> | null>(null);
  const retryTimer = useRef<number | null>(null);
  const bootstrapAtRef = useRef(0);
  const scopeRef = useRef<string | null>(null);
  const syncRef = useRef<() => Promise<void>>(async () => undefined);
  const currentScope = isAuthenticated && user?.farmId ? `${user.userId}:${user.farmId}` : null;
  useLayoutEffect(() => { scopeRef.current = currentScope; bootstrapAtRef.current = 0; }, [currentScope]);
  const [snapshot, setSnapshot] = useState<SyncSnapshot>({
    connection: "CHECKING",
    pendingCount: 0,
    issueCount: 0,
    syncingCount: 0,
    items: [],
    history: [],
    lastSuccessfulSync: null,
    storageAvailable: true,
  });

  const refreshRevision = useRef(0);
  const publishedOutbox = useRef<{ session: string | null; items: ActiveOutboxOperation[] } | null>(null);
  const remoteHistory = useRef<{ session: string; entries: SyncHistoryEntry[] } | null>(null);
  const historyRequest = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    const revision = ++refreshRevision.current;
    if (!user?.farmId) {
      setSnapshot((current) => ({ ...current, connection: isAuthenticated ? "AUTH_REQUIRED" : "OFFLINE", items: [], history: [], lastSuccessfulSync: null, pendingCount: 0, issueCount: 0, syncingCount: 0 }));
      return [] as OutboxOperation[];
    }
    try {
      const { userId, farmId } = user;
      const scope = `${userId}:${farmId}`;
      const session = getSessionScope();
      const isCurrent = () => scopeRef.current === scope && getSessionScope() === session;
      const [items, lastSuccessfulSync, history] = await Promise.all([
        listOutbox(userId, farmId),
        getLastSuccessfulSync(userId, farmId),
        getSyncHistory(userId, farmId),
      ]);
      if (!isCurrent()) return [];
      if (refreshRevision.current !== revision) return items;

      // Both foreground sync and the service worker commit the saved event and
      // remove its queued copy together. Show the saved copy before publishing the empty queue.
      const prior = publishedOutbox.current?.session === session ? publishedOutbox.current.items : [];
      const activeIds = new Set(items.map(item => item.operationId));
      const syncedIds = new Set(history.filter(entry => entry.status === "SYNCED").map(entry => entry.operationId));
      const acknowledgedEvents = prior.filter(item => item.entityType === "BATCH_EVENT"
        && !activeIds.has(item.operationId) && syncedIds.has(item.operationId));
      const acknowledgedIds = new Set(acknowledgedEvents.map(item => item.operationId));
      const updatedBatches = await Promise.all([...new Set(acknowledgedEvents.map(item => item.batchId))].map(async batchId => [
        batchId, await getBatchEventSnapshot(userId, farmId!, batchId),
      ] as const));
      if (!isCurrent()) return [];
      if (refreshRevision.current !== revision) return items;
      for (const [batchId, saved] of updatedBatches) {
        if (!saved) continue;
        const confirmed = saved.filter(event => event.operationId && acknowledgedIds.has(event.operationId));
        for (const [key, existing] of queryClient.getQueriesData<BatchEvent[]>({ queryKey: qk.batches.eventsRoot(batchId) })) {
          const { limit = 200 } = key.at(-1) as { limit?: number };
          const events = new Map((existing ?? saved).map(event => [event.id, event]));
          for (const event of confirmed) events.set(event.id, event);
          queryClient.setQueryData(key, [...events.values()].sort(compareBatchEvents).slice(0, limit));
        }
      }
      publishedOutbox.current = { session, items };
      const pending = items.filter((item) => pendingStatuses([item.status])).length;
      const issues = items.filter((item) => ["CONFLICT", "REJECTED", "AUTH_REQUIRED"].includes(item.status)).length;
      const syncing = items.filter((item) => item.status === "SYNCING").length;
      const cachedHistory = remoteHistory.current?.session === session ? remoteHistory.current.entries : [];
      const mergedHistory = mergeSyncHistoryEntries(history, cachedHistory, items);
      setSnapshot((current) => ({ ...current, items, history: mergedHistory, pendingCount: pending, issueCount: issues, syncingCount: syncing, lastSuccessfulSync, storageAvailable: true }));

      // Server history can be slow after reconnect. Local confirmation is
      // already durable and the on-screen queue need not wait for that request.
      if (user.role === "HANDLER" && session && navigator.onLine && !isAuthRequired() && historyRequest.current !== session) {
        historyRequest.current = session;
        void syncApi.history().then(({ entries }) => {
          if (!isCurrent() || isAuthRequired()) return;
          const updates = entries.map(({ syncedAt, lastErrorMessage, ...entry }) => ({
            ...entry,
            ...(syncedAt ? { syncedAt } : {}),
            ...(lastErrorMessage ? { lastErrorMessage } : {}),
          }));
          remoteHistory.current = { session, entries: updates };
          setSnapshot((current) => ({ ...current, history: mergeSyncHistoryEntries(current.history, updates, current.items) }));
        }).catch(() => undefined).finally(() => {
          if (historyRequest.current === session) historyRequest.current = null;
        });
      }
      return items;
    } catch {
      if (refreshRevision.current === revision && scopeRef.current === currentScope) {
        setSnapshot((current) => ({ ...current, storageAvailable: false }));
      }
      return [] as OutboxOperation[];
    }
  }, [currentScope, isAuthenticated, queryClient, user]);

  const hydrateOfflineBootstrap = useCallback(async () => {
    if (!user?.farmId || !isAuthenticated) return false;
    try {
      const farmId = user.farmId;
      const session = getSessionScope();
      if (!session) return false;
      const startedAt = Date.now();
      const data = await offlineApi.bootstrap();
      if (scopeRef.current !== `${user.userId}:${farmId}` || getSessionScope() !== session) return false;
      if ((await saveOfflineBootstrap(user.userId, farmId, data, startedAt)) === false) return false;
      if (scopeRef.current !== `${user.userId}:${farmId}` || getSessionScope() !== session) return false;
      const saved = await Promise.all([
        saveBatchSnapshots(user.userId, farmId, data.batches, startedAt),
        saveDashboardSnapshot(user.userId, farmId, data.dashboard, startedAt),
        saveFarmProductSnapshots(user.userId, farmId, data.products, startedAt),
        ...(data.events ? Object.entries(data.events).map(([batchId, events]) =>
          saveBatchEventSnapshot(user.userId, farmId, Number(batchId), events, startedAt)) : []),
        ...(data.overviews ? Object.entries(data.overviews).map(([, overview]) =>
          saveBatchOverviewSnapshot(user.userId, farmId, overview, startedAt)) : []),
      ]);
      return saved.every(result => result !== false) && scopeRef.current === `${user.userId}:${farmId}` && getSessionScope() === session;
    } catch (error) {
      // A bootstrap failure must not discard the previous working set. The
      // outbox can still replay independently when the server is reachable.
      if (error instanceof ApiError && error.status === 401) {
        setSnapshot((current) => ({ ...current, connection: "AUTH_REQUIRED" }));
      }
      return false;
    }
  }, [isAuthenticated, user]);

  const syncNow = useCallback(async ({ retryWaiting = false } = {}) => {
    if (runRef.current) return runRef.current;
    const run = (async () => {
      if (isLoading) return;
      if (!isAuthenticated || !user?.farmId) {
        await refresh();
        return;
      }
      if (authRequired || isAuthRequired()) {
        await refresh();
        setSnapshot((current) => ({ ...current, connection: "AUTH_REQUIRED", syncingCount: 0 }));
        return;
      }
      const scope = `${user.userId}:${user.farmId}`;
      const sessionScope = getSessionScope();
      const storedUser = getStoredUser();
      if (!sessionScope || storedUser?.userId !== user.userId || storedUser.farmId !== user.farmId) return;
      const queued = await refresh();
      if (scopeRef.current !== scope || getSessionScope() !== sessionScope) return;
      const hasQueued = queued.some(item => pendingStatuses([item.status]));
      // Only earlier records use the manager’s queue after the switch to online saves.
      if (user.role === "MANAGER" && !hasQueued) {
        setSnapshot((current) => ({ ...current, connection: navigator.onLine ? "ONLINE" : "OFFLINE" }));
        return;
      }
      setSnapshot((current) => ({ ...current, connection: "CHECKING" }));
      const reachable = await serverReachable();
      if (scopeRef.current !== scope || getSessionScope() !== sessionScope) return;
      if (!reachable) {
        setSnapshot((current) => ({ ...current, connection: navigator.onLine ? "SERVER_UNREACHABLE" : "OFFLINE" }));
        await refresh();
        return;
      }
      // A full farm download can time out. It must never delay queued records.
      if (!hasQueued && Date.now() - bootstrapAtRef.current > 5 * 60_000) {
        if (await hydrateOfflineBootstrap()) bootstrapAtRef.current = Date.now();
      }

      if (isAuthRequired()) {
        await refresh();
        setSnapshot((current) => ({ ...current, connection: "AUTH_REQUIRED", syncingCount: 0 }));
        return;
      }

      let failureConnection: SyncConnection | null = null;
      while (scopeRef.current === scope && !isAuthRequired()) {
        const owner = newSecureUuid();
        const selected = await claimOutboxOperations(user.userId, user.farmId, owner, Date.now(), LEASE_MS, retryWaiting);
        // Skip the timer once for a manual request. A new failure gets its normal delay.
        retryWaiting = false;
        if (selected.length === 0) break;
        setSnapshot((current) => ({ ...current, connection: "SYNCING", syncingCount: selected.length }));
        const renewal = window.setInterval(() => {
          void renewOutboxClaims(selected.map((item) => item.operationId), owner, Date.now() + LEASE_MS).catch(() => undefined);
        }, LEASE_MS / 3);

        try {
        const body: SyncOperationsRequest = {
          deviceId: await getDeviceId(),
          operations: selected.map((item) => ({
            operationId: item.operationId,
            schemaVersion: item.schemaVersion,
            entityType: item.entityType,
            batchId: item.batchId,
            occurredAt: item.occurredAt,
            payload: item.payload,
          })),
        };
          if (scopeRef.current !== scope) break;
          const response = { results: await deliverSyncOperations(body, request => syncApi.operations(request, sessionScope),
            () => scopeRef.current === scope && getSessionScope() === sessionScope && !isAuthRequired()) };
          let acknowledged = false;
          const candidates = selected.filter(item => {
            const result = response.results.find(value => value.operationId === item.operationId);
            if (!result || !["APPLIED", "ALREADY_APPLIED"].includes(result.status)) return false;
            return !["DAILY_RECORD", "SELECTION_SESSION", "SELECTION_SESSION_UPDATE"].includes(item.entityType)
              || (result.serverId != null && Number.isSafeInteger(result.serverId) && result.serverId > 0);
          });
          let reconciled = false;
          if (candidates.length) {
            try {
              const cached = await getOfflineBootstrap(user.userId, user.farmId);
              const scoped = cached?.role === user.role || (!cached && user.role === "MANAGER");
              await reconcileAcknowledgedCommands(candidates, response.results, owner,
                { userId: user.userId, farmId: user.farmId, role: user.role }, {
                  snapshot: operations => offlineApi.reconcileSnapshot(operations, sessionScope, scoped),
                  current: () => scopeRef.current === scope && getSessionScope() === sessionScope && !isAuthRequired(),
                  commit: commitAcknowledgedOfflineSnapshot,
                });
              reconciled = true;
            } catch {
              // The server may already have applied the command. Keep its stable
              // ID until its role-scoped working set is durably saved.
              await Promise.all(candidates.map(item => updateClaimedOutboxOperation(item.operationId, owner, {
                status: "RETRY_WAIT", attemptCount: item.attemptCount + 1,
                nextAttemptAt: new Date(Date.now() + backoff(item.attemptCount)).toISOString(),
                lastErrorCode: "SNAPSHOT_PENDING", lastErrorMessage: "The record was acknowledged, but the offline data still needs to refresh.",
                leaseOwner: undefined, leaseUntil: undefined,
              })));
            }
          }
          for (const item of selected) {
            const result = response.results.find((candidate) => candidate.operationId === item.operationId);
            if (!result) {
              await updateClaimedOutboxOperation(item.operationId, owner, { status: "RETRY_WAIT", attemptCount: item.attemptCount + 1, nextAttemptAt: new Date(Date.now() + backoff(item.attemptCount)).toISOString(), lastErrorCode: "MISSING_RESULT", lastErrorMessage: "The server did not acknowledge this record; it will retry automatically.", leaseOwner: undefined, leaseUntil: undefined });
              continue;
            }
            if (["DAILY_RECORD", "SELECTION_SESSION", "SELECTION_SESSION_UPDATE"].includes(item.entityType) && (result.status === "APPLIED" || result.status === "ALREADY_APPLIED")
              && (result.serverId == null || !Number.isSafeInteger(result.serverId) || result.serverId <= 0)) {
              await updateClaimedOutboxOperation(item.operationId, owner, { status: "RETRY_WAIT", attemptCount: item.attemptCount + 1, nextAttemptAt: new Date(Date.now() + backoff(item.attemptCount)).toISOString(), lastErrorCode: "MISSING_RECORD_ID", lastErrorMessage: "The server acknowledgement was incomplete; this measurement will retry.", leaseOwner: undefined, leaseUntil: undefined });
              continue;
            }
            if (result.status === "APPLIED" || result.status === "ALREADY_APPLIED") {
              if (!reconciled || !candidates.some(value => value.operationId === item.operationId)) continue;
              acknowledged = true;
              queryClient.invalidateQueries({ queryKey: qk.batches.all });
              queryClient.invalidateQueries({ queryKey: qk.inputs });
              queryClient.invalidateQueries({ queryKey: qk.alertsFarmRoot });
              queryClient.invalidateQueries({ queryKey: qk.alertsFarmSummary });
              if (item.entityType === "DAILY_RECORD") {
                queryClient.invalidateQueries({ queryKey: qk.batches.detail(item.batchId) });
              }
              if (item.entityType === "SEX_COMPOSITION") {
                queryClient.invalidateQueries({ queryKey: qk.batches.sexComposition(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.detail(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviews(item.batchId) });
              }
              if (item.entityType === "FARM_INPUT" || item.entityType === "VACCINATION_PLAN") {
                queryClient.invalidateQueries({ queryKey: qk.inventory });
                queryClient.invalidateQueries({ queryKey: qk.inventoryPending });
                queryClient.invalidateQueries({ queryKey: qk.finance });
                queryClient.invalidateQueries({ queryKey: qk.operationsAnalytics() });
                queryClient.invalidateQueries({ queryKey: qk.batches.detail(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.dashboard() });
                queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviews(item.batchId) });
              }
              if (item.entityType === "BATCH_EVENT") {
                queryClient.invalidateQueries({ queryKey: qk.finance });
                queryClient.invalidateQueries({ queryKey: qk.financeAnalytics(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.operationsAnalytics() });
                queryClient.invalidateQueries({ queryKey: qk.batches.detail(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.events(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(item.batchId) });
                queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviews(item.batchId) });
              }
              queryClient.invalidateQueries({ queryKey: qk.tasks });
              queryClient.invalidateQueries({ queryKey: qk.vaccinationPrograms });
            } else if (result.status === "AUTH_REQUIRED") {
              await updateClaimedOutboxOperation(item.operationId, owner, { status: "AUTH_REQUIRED", lastErrorMessage: result.message ?? "Sign in to sync this record.", leaseOwner: undefined, leaseUntil: undefined });
            } else if (result.status === "CONFLICT") {
              await updateClaimedOutboxOperation(item.operationId, owner, { status: "CONFLICT", lastErrorCode: result.status, lastErrorMessage: result.message ?? "Review this record before syncing.", leaseOwner: undefined, leaseUntil: undefined });
            } else if (result.status === "REJECTED") {
              await updateClaimedOutboxOperation(item.operationId, owner, { status: "REJECTED", lastErrorCode: result.status, lastErrorMessage: result.message ?? "This record needs review.", leaseOwner: undefined, leaseUntil: undefined });
            } else {
              await updateClaimedOutboxOperation(item.operationId, owner, { status: "RETRY_WAIT", attemptCount: item.attemptCount + 1, nextAttemptAt: new Date(Date.now() + backoff(item.attemptCount)).toISOString(), lastErrorCode: result.status, lastErrorMessage: result.message ?? "The server will be tried again.", leaseOwner: undefined, leaseUntil: undefined });
            }
          }
          if (acknowledged) await setLastSuccessfulSync(user.userId, user.farmId, new Date().toISOString());
          await refresh();
        } catch (error) {
          const isAuth = error instanceof ApiError && error.status === 401;
          failureConnection = isAuth ? "AUTH_REQUIRED" : "SERVER_UNREACHABLE";
          await Promise.all(selected.map((item) => updateClaimedOutboxOperation(item.operationId, owner, {
            status: isAuth ? "AUTH_REQUIRED" : "RETRY_WAIT",
            attemptCount: item.attemptCount + 1,
            nextAttemptAt: isAuth ? undefined : new Date(Date.now() + backoff(item.attemptCount)).toISOString(),
            lastErrorCode: isAuth ? "401" : "NETWORK",
            lastErrorMessage: isAuth ? "Sign in again to sync this record." : "Server not reachable; it will retry automatically.",
            leaseOwner: undefined,
            leaseUntil: undefined,
          })));
          setSnapshot((current) => ({ ...current, connection: isAuth ? "AUTH_REQUIRED" : "SERVER_UNREACHABLE" }));
          await refresh();
          break;
        } finally {
          window.clearInterval(renewal);
        }
      }
      if (scopeRef.current !== scope) return;
      const finalItems = await refresh();
      setSnapshot((current) => ({ ...current, connection: isAuthRequired() || finalItems.some((item) => item.status === "AUTH_REQUIRED") ? "AUTH_REQUIRED" : failureConnection ?? (navigator.onLine ? "ONLINE" : "OFFLINE"), syncingCount: 0 }));
    })();
    runRef.current = run;
    try { await run; } finally {
      runRef.current = null;
      if (scopeRef.current !== currentScope && scopeRef.current) window.setTimeout(() => { void syncRef.current(); }, 0);
    }
  }, [authRequired, currentScope, hydrateOfflineBootstrap, isAuthenticated, isLoading, queryClient, refresh, user]);
  useLayoutEffect(() => { syncRef.current = syncNow; }, [syncNow]);

  // Reauthentication only releases records for the active user and farm.
  useEffect(() => {
    if (isLoading || authRequired || isAuthRequired() || !currentScope || !user?.farmId) return;
    let active = true;
    void retryOutboxIssues(user.userId, user.farmId).then(() => {
      if (active) void syncNow({ retryWaiting: user.role === "MANAGER" });
    }).catch(() => { if (active) void refresh(); });
    return () => { active = false; };
  // The scope transition, rather than a refresh of the user object, is the trigger.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authRequired, currentScope, isLoading, user]);

  useEffect(() => {
    if (authRequired || !currentScope || !navigator.onLine || !snapshot.items.length) return;
    const heads = new Map<number, OutboxOperation>();
    for (const item of snapshot.items) if (!heads.has(item.batchId)) heads.set(item.batchId, item);
    const times = [...heads.values()].flatMap((item) => {
      if (item.status === "PENDING") return [Date.now()];
      if (item.status === "RETRY_WAIT") return [Date.parse(item.nextAttemptAt ?? "") || Date.now()];
      if (item.status === "SYNCING") return [item.leaseUntil ?? Date.now()];
      return [];
    });
    if (!times.length) return;
    const minimumDelay = snapshot.connection === "SERVER_UNREACHABLE" ? 30_000 : 250;
    const timer = window.setTimeout(() => { void syncNow(); }, Math.max(minimumDelay, Math.min(...times) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [authRequired, currentScope, snapshot.connection, snapshot.items, syncNow]);

  const scheduleSync = useCallback((delay = 250) => {
    if (retryTimer.current) window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => { void syncNow(); }, delay);
  }, [syncNow]);

  const retryIssues = useCallback(async () => {
    if (!user?.farmId || !isAuthenticated || authRequired || isAuthRequired()) return;
    await retryOutboxIssues(user.userId, user.farmId);
    await refresh();
    await syncNow();
  }, [authRequired, isAuthenticated, refresh, syncNow, user]);

  const enqueue = useCallback(async ({ entityType, batchId, payload, occurredAt }: EnqueueInput) => {
    if (!user?.farmId || !isAuthenticated) throw new Error("Sign in before saving a farm record.");
    if (user.role === "MANAGER") throw new Error("Manager records require server confirmation.");
    const operationId = typeof payload.operationId === "string" ? payload.operationId : newSecureUuid();
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(operationId)) {
      throw new Error("This record has an invalid operation ID and was not saved. Please try again.");
    }
    await putOutboxOperation({
      operationId,
      schemaVersion: 1,
      entityType,
      userId: user.userId,
      farmId: user.farmId,
      batchId,
      payload: entityType === "DAILY_RECORD"
        ? { ...payload, operationId, ownerUserId: user.userId, ownerFarmId: user.farmId }
        : { ...payload, operationId },
      occurredAt,
      queuedAt: new Date().toISOString(),
    });
    await registerBackgroundSync(getSessionScope());
    await refresh();
    scheduleSync();
    return { operationId };
  }, [isAuthenticated, refresh, scheduleSync, user]);

  useEffect(() => {
    if (isLoading) return;
    const initialise = window.setTimeout(() => { void refresh(); void syncNow({ retryWaiting: user?.role === "MANAGER" }); }, 0);
    const onOnline = () => scheduleSync(100);
    const onFocus = () => scheduleSync(100);
    const onVisibility = () => { if (document.visibilityState === "visible") scheduleSync(100); };
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    const stopListening = onOfflineOutboxChanged(() => { void refresh(); });
    return () => {
      window.clearTimeout(initialise);
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      stopListening();
    };
  }, [isLoading, refresh, scheduleSync, syncNow, user?.role]);

  const value = useMemo(() => ({ snapshot, enqueue, syncNow, retryIssues }), [enqueue, retryIssues, snapshot, syncNow]);
  return <OfflineSyncContext.Provider value={value}>{children}</OfflineSyncContext.Provider>;
}

export function useOfflineSync() {
  const context = useContext(OfflineSyncContext);
  if (!context) throw new Error("useOfflineSync must be used inside OfflineSyncProvider");
  return context;
}
