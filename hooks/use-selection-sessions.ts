"use client";

import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { selectionSessionApi } from "@/lib/api";
import { shouldUseOfflineSnapshot } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import {
  getSelectionSessionSnapshot,
  listOutbox,
  onOfflineOutboxChanged,
  saveSelectionSessionSnapshot,
  type ActiveOutboxOperation,
} from "@/lib/offline-db";
import { qk } from "@/lib/query-keys";
import type { CreateSelectionSessionRequest, SelectionSession } from "@/lib/types";

function toLocalDraft(body: CreateSelectionSessionRequest, batchId: number, farmId: number, userId: number): SelectionSession {
  const evaluatedCount = body.evaluatedCount;
  const acceptedCount = body.acceptedCount;
  const now = new Date().toISOString();
  return {
    id: -Date.now(),
    farmId,
    batchId,
    selectionDate: body.selectionDate ?? now.slice(0, 10),
    reviewerId: userId,
    evaluatedCount,
    acceptedCount,
    continueObservationCount: body.continueObservationCount,
    notAcceptedCount: body.notAcceptedCount,
    otherCount: body.otherCount,
    selectionRatePercent: evaluatedCount > 0 ? Math.round((acceptedCount / evaluatedCount) * 10000) / 100 : null,
    selectionRateNumerator: acceptedCount,
    selectionRateDenominator: evaluatedCount,
    status: "DRAFT",
    criterionCodes: body.criterionCodes,
    criteriaNotes: body.criteriaNotes ?? null,
    sessionNotes: body.sessionNotes ?? null,
    operationId: body.operationId,
    supersedesSessionId: null,
    createdAt: now,
    updatedAt: now,
    finalizedAt: null,
    selectionReviewId: body.selectionReviewId,
    sourceDataAcknowledged: body.sourceDataAcknowledged ?? false,
    offlineSyncStatus: "PENDING",
  };
}

function applyQueuedOperations(
  base: SelectionSession[],
  operations: ActiveOutboxOperation[],
  batchId: number,
  userId: number,
) {
  const sessions = new Map(base.map((session) => [session.id, session]));
  const serverOperationIds = new Set(base.map((session) => session.operationId).filter((id): id is string => Boolean(id)));

  for (const operation of operations) {
    if (operation.batchId !== batchId) continue;
    const payload = operation.payload;
    if (operation.entityType === "SELECTION_SESSION") {
      if (serverOperationIds.has(operation.operationId)) continue;
      const evaluatedCount = typeof payload.evaluatedCount === "number" ? payload.evaluatedCount : 1;
      const acceptedCount = typeof payload.acceptedCount === "number" ? payload.acceptedCount : 0;
      const selectionDate = typeof payload.selectionDate === "string" ? payload.selectionDate : operation.occurredAt.slice(0, 10);
      const local: SelectionSession = {
        id: -operation.sequence,
        farmId: operation.farmId,
        batchId,
        selectionDate,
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
        createdAt: operation.queuedAt,
        updatedAt: operation.queuedAt,
        finalizedAt: null,
        selectionReviewId: typeof payload.selectionReviewId === "number" ? payload.selectionReviewId : null,
        sourceDataAcknowledged: payload.sourceDataAcknowledged === true,
        offlineSyncStatus: operation.status,
      };
      sessions.set(local.id, local);
      continue;
    }

    if (operation.entityType !== "SELECTION_SESSION_UPDATE") continue;
    const sessionId = typeof payload.sessionId === "number" ? payload.sessionId : null;
    const existing = sessionId == null ? undefined : sessions.get(sessionId);
    if (!existing || existing.status !== "DRAFT") continue;
    const evaluatedCount = typeof payload.evaluatedCount === "number" ? payload.evaluatedCount : existing.evaluatedCount;
    const acceptedCount = typeof payload.acceptedCount === "number" ? payload.acceptedCount : existing.acceptedCount;
    sessions.set(sessionId!, {
      ...existing,
      selectionDate: typeof payload.selectionDate === "string" ? payload.selectionDate : existing.selectionDate,
      evaluatedCount,
      acceptedCount,
      continueObservationCount: typeof payload.continueObservationCount === "number" ? payload.continueObservationCount : existing.continueObservationCount,
      notAcceptedCount: typeof payload.notAcceptedCount === "number" ? payload.notAcceptedCount : existing.notAcceptedCount,
      otherCount: typeof payload.otherCount === "number" ? payload.otherCount : existing.otherCount,
      selectionRatePercent: evaluatedCount > 0 ? Math.round((acceptedCount / evaluatedCount) * 1000) / 10 : null,
      selectionRateNumerator: acceptedCount,
      selectionRateDenominator: evaluatedCount,
      criterionCodes: Array.isArray(payload.criterionCodes) ? payload.criterionCodes.filter((item): item is string => typeof item === "string") : existing.criterionCodes,
      criteriaNotes: typeof payload.criteriaNotes === "string" ? payload.criteriaNotes : null,
      sessionNotes: typeof payload.sessionNotes === "string" ? payload.sessionNotes : null,
      // The server's primitive boolean defaults omitted legacy fields to false.
      sourceDataAcknowledged: payload.sourceDataAcknowledged === true,
      updatedAt: operation.queuedAt,
      offlineSyncStatus: operation.status,
    });
  }

  return [...sessions.values()]
    .sort((a, b) => b.selectionDate.localeCompare(a.selectionDate) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
}

async function getQueuedSelectionSessions(batchId: number, userId: number, farmId: number) {
  const operations = await listOutbox(userId, farmId);
  return operations.filter((operation) =>
    operation.batchId === batchId
    && (operation.entityType === "SELECTION_SESSION" || operation.entityType === "SELECTION_SESSION_UPDATE"));
}

export function useSelectionSessions(batchId: number | string, enabled = true) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  useEffect(() => onOfflineOutboxChanged(() => {
    void queryClient.invalidateQueries({ queryKey: qk.batches.selectionSessions(batchId) });
  }), [batchId, queryClient]);
  return useQuery<SelectionSession[]>({
    networkMode: "always",
    queryKey: qk.batches.selectionSessions(batchId),
    queryFn: async () => {
      const numericBatchId = Number(batchId);
      try {
        const startedAt = Date.now();
        const remote = await selectionSessionApi.list(batchId);
        if (user?.farmId) {
          let current = remote;
          try { if ((await saveSelectionSessionSnapshot(user.userId, user.farmId, numericBatchId, remote, startedAt)) === false) current = await getSelectionSessionSnapshot(user.userId, user.farmId, numericBatchId) ?? remote; } catch { /* Keep the online read if local storage is full. */ }
          try {
            const queued = await getQueuedSelectionSessions(numericBatchId, user.userId, user.farmId);
            return applyQueuedOperations(current, queued, numericBatchId, user.userId);
          } catch { /* The server history remains available if local storage cannot be read. */ }
        }
        return remote;
      } catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        try {
          const [cached, queued] = await Promise.all([
            getSelectionSessionSnapshot(user.userId, user.farmId, numericBatchId),
            getQueuedSelectionSessions(numericBatchId, user.userId, user.farmId),
          ]);
          if (cached !== null || queued.length > 0) {
            return applyQueuedOperations(cached ?? [], queued, numericBatchId, user.userId);
          }
        } catch { /* Preserve the API error if local storage is unavailable. */ }
        throw error;
      }
    },
    enabled: enabled && batchId != null && batchId !== "",
    staleTime: 30_000,
  });
}

export function useCreateSelectionSession(batchId: number | string) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: (body: CreateSelectionSessionRequest) => selectionSessionApi.create(batchId, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionSessions(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviewPreviewRoot(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviews(batchId) });
    },
  });
}

export function useUpdateSelectionSession(batchId: number | string) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ sessionId, body }: { sessionId: number; body: CreateSelectionSessionRequest }) => {
      if (sessionId < 0) throw new Error("This earlier draft is still being confirmed. Refresh before editing it.");
      if (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion! < 0) {
        throw new Error("Refresh the selection draft to obtain its current revision before saving an edit.");
      }
      return selectionSessionApi.update(batchId, sessionId, body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionSessions(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviewPreviewRoot(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviews(batchId) });
    },
  });
}

export function useFinalizeSelectionSession(batchId: number | string) {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: ({ sessionId, expectedVersion }: { sessionId: number; expectedVersion: number }) => selectionSessionApi.finalize(batchId, sessionId, expectedVersion),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionSessions(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviewPreviewRoot(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.batches.selectionReviews(batchId) });
    },
  });
}
