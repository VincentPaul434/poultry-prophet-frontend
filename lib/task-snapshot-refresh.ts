import { taskApi } from "@/lib/api";
import { getSessionScope, getStoredUser } from "@/lib/auth-storage";
import { saveOfflineTaskSnapshot } from "@/lib/offline-db";

/** Refresh only the signed-in user's saved tasks without changing queued work. */
export async function refreshOfflineTasks(userId: number, farmId: number) {
  const scope = getSessionScope();
  const user = getStoredUser();
  if (!scope || user?.userId !== userId || user.farmId !== farmId) return;
  const startedAt = Date.now();
  const tasks = await taskApi.offline();
  if (getSessionScope() !== scope) return;
  await saveOfflineTaskSnapshot(userId, farmId, tasks, startedAt);
}
