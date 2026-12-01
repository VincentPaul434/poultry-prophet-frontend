"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { recordApi } from "@/lib/api";
import { shouldUseOfflineSnapshot } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { getBatchOverviewSnapshot } from "@/lib/offline-db";
import { qk } from "@/lib/query-keys";
import { useOfflineSync } from "@/lib/offline-sync-provider";
import { newSecureUuid } from "@/lib/uuid";
import { todayIso } from "@/lib/format";
import type { CreateRecordRequest } from "@/lib/types";

export function useRecords(batchId: number | string, limit = 14, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    networkMode: "always",
    queryKey: qk.batches.records(batchId, limit),
    queryFn: async () => {
      try { return await recordApi.recent(batchId, limit); }
      catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const overview = await getBatchOverviewSnapshot(user.userId, user.farmId, Number(batchId));
        if (!overview) throw error;
        return overview.recentRecords.slice(0, limit);
      }
    },
    enabled: enabled && batchId != null && batchId !== "",
  });
}

export function useCreateRecord(batchId: number | string) {
  const queryClient = useQueryClient();
  const { isManager } = useAuth();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: CreateRecordRequest) => {
      for (const value of [body.temperatureC, body.mortalityCount, body.feedIntakeG, body.waterIntakeMl]) {
        if (value != null && !Number.isFinite(value)) throw new Error("Enter valid measurement numbers.");
      }
      if (!Number.isSafeInteger(Number(batchId)) || Number(batchId) <= 0) throw new Error("Choose a valid batch.");
      // Enable only after the matching backend and reviewed receipt migration are deployed.
      // Older backends reject this operation type permanently instead of retrying it.
      if (isManager || process.env.NEXT_PUBLIC_OFFLINE_DAILY_RECORDS !== "true") {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          throw new Error(isManager ? "Connect to the internet before saving this measurement." : "Offline measurements are not enabled yet. Reconnect before saving.");
        }
        return recordApi.create(batchId, body);
      }
      const operationId = newSecureUuid();
      const queued = await enqueue({
        entityType: "DAILY_RECORD",
        batchId: Number(batchId),
        occurredAt: new Date().toISOString(),
        payload: { ...body, recordDate: body.recordDate ?? todayIso(), operationId },
      });
      return { ...queued, queued: true as const };
    },
    onSuccess: () => {
      // Daily records feed indicators and alerts; invalidate the batch list too because
      // mortality compatibility imports can change the population.
      queryClient.invalidateQueries({ queryKey: qk.batches.all });
      queryClient.invalidateQueries({ queryKey: qk.batches.detail(batchId) });
      queryClient.invalidateQueries({ queryKey: qk.alertsFarmRoot });
    },
  });
}
