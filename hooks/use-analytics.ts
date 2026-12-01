"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { alertApi, indicatorApi } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export function useLatestIndicator(batchId: number | string, enabled = true) {
  return useQuery({
    queryKey: qk.batches.indicatorsLatest(batchId),
    queryFn: () => indicatorApi.latest(batchId),
    enabled: enabled && batchId != null && batchId !== "",
    staleTime: 15_000,
  });
}

export function useIndicators(batchId: number | string, limit = 14, enabled = true) {
  return useQuery({
    queryKey: qk.batches.indicators(batchId, limit),
    queryFn: () => indicatorApi.recent(batchId, limit),
    enabled: enabled && batchId != null && batchId !== "",
  });
}

export function useAlerts(
  batchId: number | string,
  opts: { activeOnly?: boolean; limit?: number; enabled?: boolean } = {}
) {
  const { activeOnly = false, limit = 50, enabled = true } = opts;
  return useQuery({
    queryKey: qk.batches.alerts(batchId, activeOnly, limit),
    queryFn: () => alertApi.list(batchId, activeOnly, limit),
    enabled: enabled && batchId != null && batchId !== "",
    staleTime: 15_000,
  });
}

export function useAcknowledgeAlert() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: number; note?: string }) =>
      alertApi.acknowledge(id, note),
    onSuccess: ({ batchId }) => Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.batches.dashboard() }),
      queryClient.invalidateQueries({ queryKey: qk.batches.overview(batchId) }),
      queryClient.invalidateQueries({ queryKey: qk.batches.alertsRoot(batchId) }),
      queryClient.invalidateQueries({ queryKey: qk.alerts }),
    ]),
  });
}

// ─── Farm-wide notifications centre ──────────────────────────────────────────

export function useFarmAlerts(activeOnly = true, enabled = true) {
  return useQuery({
    queryKey: qk.alertsFarm(activeOnly),
    queryFn: () => alertApi.listFarm(activeOnly, 100),
    enabled,
    staleTime: 15_000,
    // WebSocket invalidation is the fast path. Keep a slower visible-tab
    // fallback for reconnects or events emitted by older backend versions.
  });
}

export function useFarmAlertPage(params: { activeOnly: boolean; page: number; size: number; severity?: string; batchId?: number; sort?: string }, enabled = true) {
  return useQuery({ queryKey: qk.alertsFarmPage(params), queryFn: () => alertApi.pageFarm(params), enabled, placeholderData: (previous) => previous, staleTime: 15_000 });
}

export function useFarmAlertSummary(enabled = true) {
  return useQuery({ queryKey: qk.alertsFarmSummary, queryFn: () => alertApi.summary(), enabled, staleTime: 15_000 });
}
