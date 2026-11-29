"use client";

// The caller's own farm profile. Backs the onboarding banner (is the farm named
// yet?) and the farm setup form on the settings page.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { farmApi } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { Farm, UpdateFarmRequest } from "@/lib/types";
import { useAuth } from "@/lib/auth-context";
import { shouldUseOfflineSnapshot } from "@/lib/api-client";
import { getFarmProfileSnapshot, saveFarmProfileSnapshot } from "@/lib/offline-db";

export function useFarm(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...qk.farm, user?.userId ?? null, user?.farmId ?? null],
    networkMode: "always",
    queryFn: async () => {
      try {
        const farm = await farmApi.current();
        if (user?.farmId != null && farm.id === user.farmId) {
          try { await saveFarmProfileSnapshot(user.userId, user.farmId, farm); } catch { /* Online reads still work when storage is unavailable. */ }
        }
        return farm;
      } catch (error) {
        if (user?.farmId != null && shouldUseOfflineSnapshot(error)) {
          try {
            const cached = await getFarmProfileSnapshot(user.userId, user.farmId);
            if (cached) return cached;
          } catch { /* Report the original request error. */ }
        }
        throw error;
      }
    },
    staleTime: 5 * 60_000,
    enabled,
  });
}

export function useUpdateFarm() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: (body: UpdateFarmRequest) => farmApi.update(body),
    onSuccess: async (updated: Farm) => {
      queryClient.setQueryData<Farm>([...qk.farm, user?.userId ?? null, user?.farmId ?? null], updated);
      if (user?.farmId != null && updated.id === user.farmId) {
        try { await saveFarmProfileSnapshot(user.userId, user.farmId, updated); } catch { /* The update was already saved on the server. */ }
      }
    },
  });
}
