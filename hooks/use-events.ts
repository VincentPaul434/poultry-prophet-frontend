"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeathCause } from "@/lib/death-cause";
import { batchEventApi } from "@/lib/api";
import { shouldUseOfflineSnapshot } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { useConfirmedWrite } from "@/hooks/use-confirmed-write";
import { useOfflineSync } from "@/lib/offline-sync-provider";
import { newSecureUuid } from "@/lib/uuid";
import { todayIso } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import type { BatchEvent, BatchEventReport, CreateBatchEventRequest, EventType } from "@/lib/types";
import { compareBatchEvents, getBatchEventSnapshot, listOutbox, saveBatchEventSnapshot } from "@/lib/offline-db";

const eventTypes: EventType[] = [
  "DEATH_UNDER_INVESTIGATION", "DEATH_SUSPECTED_PREDATION", "DEATH_CONFIRMED_PREDATION",
  "MORTALITY", "HEALTH_DEATH", "ACCIDENTAL_DEATH", "SUSPECTED_PREDATION", "CONFIRMED_PREDATION",
  "MISSING", "FOUND_RETURNED", "TRANSFER_OUT", "TRANSFER_IN", "SALE", "CULLING", "COUNT_CORRECTION",
  "HEALTH_CONCERN", "VACCINE_MEDICINE", "BEHAVIOR_OBSERVATION",
];

function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && eventTypes.includes(value as EventType);
}

function toQueuedEvent(operation: Awaited<ReturnType<typeof listOutbox>>[number], batchId: number, user: NonNullable<ReturnType<typeof useAuth>["user"]>): BatchEvent | null {
  const payload = operation.payload;
  if (operation.entityType !== "BATCH_EVENT" || operation.batchId !== batchId || !isEventType(payload.eventType)) return null;
  const eventType = payload.eventType;
  // Older queues used noon in the envelope while the payload held the recording instant.
  const occurredAt = typeof payload.occurredAt === "string" ? payload.occurredAt : operation.occurredAt;
  const envelopeTime = new Date(operation.occurredAt);
  const eventDate = typeof payload.eventDate === "string" ? payload.eventDate
    : Number.isFinite(envelopeTime.getTime()) ? todayIso(envelopeTime) : "";
  return {
    id: -operation.sequence,
    batchId,
    handlerId: user.userId,
    handlerName: user.fullName,
    eventDate,
    eventType,
    severityLabel: typeof payload.severityLabel === "string" ? payload.severityLabel : null,
    affectedCount: typeof payload.affectedCount === "number" ? payload.affectedCount : 0,
    title: typeof payload.title === "string" ? payload.title : eventType.replaceAll("_", " ").toLowerCase(),
    details: typeof payload.details === "string" ? payload.details : null,
    tags: typeof payload.tags === "string" ? payload.tags : null,
    createdAt: operation.queuedAt,
    occurredAt,
    operationId: operation.operationId,
    populationDelta: typeof payload.populationDelta === "number" ? payload.populationDelta : null,
    saleAmount: typeof (payload.saleDetails as { amount?: unknown } | undefined)?.amount === "number"
      ? (payload.saleDetails as { amount: number }).amount : null,
    saleCurrency: typeof (payload.saleDetails as { currency?: unknown } | undefined)?.currency === "string"
      ? (payload.saleDetails as { currency: string }).currency : null,
    saleBuyer: typeof (payload.saleDetails as { buyer?: unknown } | undefined)?.buyer === "string"
      ? (payload.saleDetails as { buyer: string }).buyer : null,
    saleReference: typeof (payload.saleDetails as { reference?: unknown } | undefined)?.reference === "string"
      ? (payload.saleDetails as { reference: string }).reference : null,
    syncStatus: operation.status,
  };
}

async function getQueuedEvents(batchId: number, user: NonNullable<ReturnType<typeof useAuth>["user"]>) {
  if (!user.farmId) return [];
  const operations = await listOutbox(user.userId, user.farmId);
  return operations.map((operation) => toQueuedEvent(operation, batchId, user)).filter((event): event is BatchEvent => event !== null);
}

function mergeEvents(events: BatchEvent[], queued: BatchEvent[], limit: number) {
  const operationIds = new Set(events.map((event) => event.operationId).filter((id): id is string => Boolean(id)));
  return [...events, ...queued.filter((event) => !event.operationId || !operationIds.has(event.operationId))]
    .sort(compareBatchEvents)
    .slice(0, limit);
}

export function useBatchEvents(batchId: number | string, limit = 30, enabled = true) {
  const { user } = useAuth();
  const { snapshot } = useOfflineSync();
  const query = useQuery({
    networkMode: "always",
    queryKey: qk.batches.events(batchId, limit),
    queryFn: async () => {
      try {
        const startedAt = Date.now();
        const events = await batchEventApi.recent(batchId, limit);
        if (user?.farmId) {
          try { if ((await saveBatchEventSnapshot(user.userId, user.farmId, Number(batchId), events, startedAt)) === false) return await getBatchEventSnapshot(user.userId, user.farmId, Number(batchId)) ?? events; } catch { /* Keep online reads available if local storage is full. */ }
        }
        return events;
      } catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        try {
          const cached = await getBatchEventSnapshot(user.userId, user.farmId, Number(batchId));
          const queued = await getQueuedEvents(Number(batchId), user);
          if (cached || queued.length > 0) return cached ?? [];
        } catch { /* Preserve the API error if local storage is unavailable. */ }
        throw error;
      }
    },
    enabled: enabled && batchId != null && batchId !== "",
  });
  // Queue status changes render immediately, including in other tabs. Only server
  // rows enter the query/snapshot cache; an acknowledged local row cannot linger.
  const queued = user ? snapshot.items
    .filter((item) => item.userId === user.userId && item.farmId === user.farmId)
    .map((item) => toQueuedEvent(item, Number(batchId), user))
    .filter((event): event is BatchEvent => event !== null) : [];
  return { ...query, data: query.data || queued.length > 0 ? mergeEvents(query.data ?? [], queued, limit) : undefined };
}

export function useBatchEventPage(batchId: number | string, params: Record<string, unknown>, enabled = true) {
  return useQuery({ queryKey: qk.batches.eventsPage(batchId, params), queryFn: () => batchEventApi.page(batchId, params), enabled: enabled && batchId != null && batchId !== "", placeholderData: (previous) => previous });
}

export function useBatchEventReport(batchId: number | string, params: Record<string, unknown>, enabled = true) {
  return useQuery<BatchEventReport>({ queryKey: qk.batches.eventsReport(batchId, params), queryFn: () => batchEventApi.report(batchId, params), enabled: enabled && batchId != null && batchId !== "", staleTime: 30_000 });
}

export function useCreateEvent(batchId: number | string) {
  const queryClient = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: CreateBatchEventRequest) => {
      if (isManager) return confirm([batchId, body], ({ operationId, occurredAt }) =>
        batchEventApi.create(batchId, { ...body, operationId, occurredAt: body.occurredAt ?? occurredAt }), body.operationId);
      const operationId = body.operationId ?? newSecureUuid();
      const occurredAt = body.occurredAt ?? new Date().toISOString();
      const payload = { ...body, operationId, occurredAt };
      await enqueue({
        entityType: "BATCH_EVENT",
        batchId: Number(batchId),
        occurredAt,
        payload,
      });
      return { operationId };
    },
    onSuccess: () => {
      // Mortality changes the batch list and all batch-scoped derived data, plus the
      // manager's farm-wide notification feed.
      queryClient.invalidateQueries({ queryKey: qk.batches.all });
      queryClient.invalidateQueries({ queryKey: qk.batches.detail(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.alertsFarmRoot });
      queryClient.invalidateQueries({ queryKey: qk.finance });
      queryClient.invalidateQueries({ queryKey: qk.financeAnalytics(Number(batchId)) });
      queryClient.invalidateQueries({ queryKey: qk.operationsAnalytics() });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviews(batchId) });
    },
  });
}

export function useUpdateDeathCause(batchId: number, eventId: number) {
  const client = useQueryClient();
  const confirm = useConfirmedWrite();
  const { user } = useAuth();
  return useMutation({
    networkMode: "always",
    mutationFn: (change: { eventType: DeathCause; expectedRevision: number }) =>
      confirm([batchId, eventId, change], ({ operationId }) =>
        batchEventApi.updateDeathCause(batchId, eventId, { ...change, operationId })),
    onMutate: () => Date.now(),
    onSuccess: async (saved, _change, startedAt) => {
      client.setQueriesData<BatchEvent[]>({ queryKey: qk.batches.eventsRoot(batchId) }, (events) =>
        events?.map((event) => event.id === saved.id && (event.deathCauseRevision ?? 0) <= (saved.deathCauseRevision ?? 0) ? saved : event));
      if (user?.farmId) {
        try { await saveBatchEventSnapshot(user.userId, user.farmId, batchId, [saved], startedAt); }
        catch { /* The remote edit succeeded even if this device's storage is full. */ }
      }
    },
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: qk.batches.all }),
      client.invalidateQueries({ queryKey: ["selection-review-death-events", batchId] }),
      client.invalidateQueries({ queryKey: qk.alertsFarmRoot }),
      client.invalidateQueries({ queryKey: qk.operationsAnalytics() }),
    ]),
  });
}
