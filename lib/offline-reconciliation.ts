import type { OfflineBootstrap, OfflineReconciliationSnapshot, Role, SelectionReviewPayload, SelectionSession, SyncOperationResult } from "./types";
import type { OutboxOperation } from "./offline-db";

type Scope = { userId: number; farmId: number; role: Role };
type Dependencies = {
  snapshot: (operations: { batchId: number; operationId: string; entityType: string; serverId: number | null }[]) => Promise<OfflineReconciliationSnapshot>;
  current: () => boolean;
  commit: (operations: OutboxOperation[], owner: string, data: OfflineBootstrap,
    reviews: Record<string, SelectionReviewPayload>, sessions: Record<string, SelectionSession[]>, startedAt: number, scopedBatchIds?: number[]) => Promise<boolean>;
};

/** Do not remove receipts until the device has stored a fresh, scoped working set. */
export async function reconcileAcknowledgedCommands(
  operations: OutboxOperation[], results: SyncOperationResult[], owner: string, scope: Scope, dependencies: Dependencies,
) {
  if (!operations.length || !dependencies.current()) throw new Error("The session changed before refreshing offline records.");
  const startedAt = Date.now();
  const descriptors = operations.map(item => ({ batchId: item.batchId, operationId: item.operationId, entityType: item.entityType, serverId: results.find(result => result.operationId === item.operationId)?.serverId ?? null }));
  const snapshot = await dependencies.snapshot(descriptors);
  const { workingSet: data, reviews, sessions } = snapshot;
  if (!dependencies.current() || data.userId !== scope.userId || data.farmId !== scope.farmId || data.role !== scope.role
      || !Array.isArray(data.batches) || !Array.isArray(data.dashboard) || !Array.isArray(data.products) || !Array.isArray(data.tasks)
      || !data.events || !data.inputs || !data.overviews || !data.vaccinationPlans) throw new Error("The refreshed offline snapshot is incomplete or belongs to another account.");
  const batchIds = [...new Set(operations.map(item => item.batchId).filter(id => id > 0))];
  const scopedBatchIds = snapshot.scopedBatchIds ?? undefined;
  if (scopedBatchIds !== undefined) {
    const scope = new Set(batchIds);
    const matchesScope = (ids: number[]) =>
      ids.length === scope.size && new Set(ids).size === scope.size && ids.every(id => scope.has(id));
    const isWithinScope = (key: string) => String(Number(key)) === key && scope.has(Number(key));
    if (!Array.isArray(scopedBatchIds) || !matchesScope(scopedBatchIds)
        || !matchesScope(data.batches.map(batch => batch.id)) || !matchesScope(data.dashboard.map(row => row.batch.id))
        || [data.events, data.inputs, data.overviews, data.vaccinationPlans, reviews, sessions]
          .some(rows => !rows || !Object.keys(rows).every(isWithinScope))) {
      throw new Error("The refreshed offline snapshot does not match the requested batch scope.");
    }
  }
  if (batchIds.some(id => !data.batches.some(batch => batch.id === id) || !data.overviews[String(id)]
      || !Array.isArray(data.events[String(id)]) || !Array.isArray(data.inputs[String(id)]) || !Array.isArray(data.vaccinationPlans[String(id)]))) {
    throw new Error("The refreshed offline snapshot does not include the affected batch.");
  }
  if (!reviews || !sessions || batchIds.some(id => !reviews[String(id)])) throw new Error("The refreshed offline reviews are incomplete.");
  for (const item of operations) {
    const result = results.find(value => value.operationId === item.operationId);
    if (!result || !["APPLIED", "ALREADY_APPLIED"].includes(result.status)) throw new Error("The command has no server acknowledgement.");
    const key = String(item.batchId);
    if (item.entityType === "BATCH_EVENT" && !data.events[key].some(event => event.operationId === item.operationId)) throw new Error("The refreshed offline snapshot does not include the event.");
    if (item.entityType === "FARM_INPUT" && !data.inputs[key].some(input => input.operationId === item.operationId)) throw new Error("The refreshed offline snapshot does not include the product use.");
    if (item.entityType === "TASK_STATUS") {
      const taskId = Number(item.payload.taskId);
      const wasDeleted = Number.isSafeInteger(taskId) && taskId > 0 && result.serverId === taskId
        && Array.isArray(snapshot.deletedTaskIds) && snapshot.deletedTaskIds.includes(taskId);
      if (!data.tasks.some(task => task.id === taskId) && !wasDeleted) throw new Error("The refreshed offline snapshot does not include the task.");
    }
    if (item.entityType === "VACCINATION_PLAN" && !data.vaccinationPlans[key].some(plan =>
      plan.id === Number(item.payload.planId) && (scopedBatchIds === undefined
        || (plan.batchId === item.batchId && plan.id === result.serverId && plan.status === "COMPLETED" && plan.completionOperationId === item.operationId)))) {
      throw new Error("The refreshed offline snapshot does not include the acknowledged vaccine dose.");
    }
    if (item.entityType === "DAILY_RECORD" && (!result.serverId || !data.overviews[key].recentRecords.some(record => record.id === result.serverId))) throw new Error("The refreshed offline snapshot does not include the measurement.");
    if ((item.entityType === "SELECTION_SESSION" || item.entityType === "SELECTION_SESSION_UPDATE")
      && (!result.serverId || !sessions[key]?.some(session => session.id === result.serverId))) throw new Error("The refreshed offline snapshot does not include the selection record.");
    if (item.entityType === "SEX_COMPOSITION" && !reviews[key]?.sexComposition) throw new Error("The refreshed offline snapshot does not include the sex count.");
  }
  if (!dependencies.current()) throw new Error("The session changed before offline records were saved.");
  if (!await dependencies.commit(operations, owner, data, reviews, sessions, startedAt, scopedBatchIds)) throw new Error("Offline records changed while refreshing; retry is required.");
  return true;
}
