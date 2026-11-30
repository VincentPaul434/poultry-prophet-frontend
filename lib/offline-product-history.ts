import type { OutboxOperation } from "@/lib/offline-db";
import type { FarmInputLog, FarmInputPageFilters, InputProductType, OfflineBootstrap, PageResponse, Role } from "@/lib/types";

export type ProductHistorySource = "live" | "recent" | "unavailable";
export type ProductHistoryPage = PageResponse<FarmInputLog> & {
  historySource: ProductHistorySource;
  pendingItems: FarmInputLog[];
};
type ProductHistoryBase = PageResponse<FarmInputLog> & { historySource: ProductHistorySource };
type Scope = { userId: number; farmId: number; role: Role };

function emptyPage(filters: FarmInputPageFilters): ProductHistoryBase {
  return { items: [], page: filters.page, size: filters.size, totalItems: 0, totalPages: 0, hasPrevious: filters.page > 0, hasNext: false, historySource: "unavailable" };
}

/** The field bootstrap contains recent records only, never a complete farm history. */
export function offlineProductPage(bootstrap: OfflineBootstrap | null, scope: Scope, filters: FarmInputPageFilters): ProductHistoryBase {
  if (!bootstrap || bootstrap.userId !== scope.userId || bootstrap.farmId !== scope.farmId || bootstrap.role !== scope.role
      || !bootstrap.inputs || filters.farmWide || filters.incubationCycleId != null) return emptyPage(filters);
  if (filters.batchId != null && !(String(filters.batchId) in bootstrap.inputs)) return emptyPage(filters);
  const records = filters.batchId != null ? bootstrap.inputs[String(filters.batchId)] : Object.values(bootstrap.inputs).flat();
  const filtered = records.filter(item => !filters.productType || item.productType === filters.productType)
    .sort((a, b) => (Date.parse(b.recordedAt) - Date.parse(a.recordedAt)) || b.id - a.id);
  const totalPages = Math.ceil(filtered.length / filters.size);
  const start = filters.page * filters.size;
  return { items: filtered.slice(start, start + filters.size), page: filters.page, size: filters.size,
    totalItems: filtered.length, totalPages, hasPrevious: filters.page > 0, hasNext: filters.page + 1 < totalPages, historySource: "recent" };
}

/** Keep unacknowledged device records outside server pagination and totals. */
export function projectProductHistory(base: ProductHistoryBase, operations: OutboxOperation[], scope: Scope, filters: FarmInputPageFilters): ProductHistoryPage {
  const pending = operations.filter(operation => operation.entityType === "FARM_INPUT" && operation.status !== "ARCHIVED"
    && operation.userId === scope.userId && operation.farmId === scope.farmId
    && !filters.farmWide && (filters.batchId == null || operation.batchId === filters.batchId)
    && (filters.incubationCycleId == null || operation.payload.incubationCycleId === filters.incubationCycleId)
    && (!filters.productType || operation.payload.productType === filters.productType));
  const byOperation = new Map(pending.map(operation => [operation.operationId, operation]));
  const seen = new Set<string>();
  const items = base.items.map(item => {
    const match = item.operationId ? byOperation.get(item.operationId) : undefined;
    if (!match) return item;
    seen.add(match.operationId);
    return { ...item, pendingSync: true, syncStatus: match.status };
  });
  const pendingItems = pending.filter(operation => !seen.has(operation.operationId)).map(operation => {
    const payload = operation.payload;
    const optionalString = (value: unknown) => typeof value === "string" ? value : null;
    const optionalNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
    return {
      id: -operation.sequence, farmId: operation.farmId, batchId: operation.batchId,
      incubationCycleId: optionalNumber(payload.incubationCycleId),
      recordedAt: optionalString(payload.recordedAt) ?? operation.occurredAt,
      productType: payload.productType as InputProductType,
      brandName: optionalString(payload.brandName) ?? "Product", productName: optionalString(payload.productName),
      quantity: optionalNumber(payload.quantity), unit: optionalString(payload.unit), route: optionalString(payload.route),
      purpose: optionalString(payload.purpose), notes: optionalString(payload.notes), recordedBy: operation.userId,
      operationId: operation.operationId, farmProductId: optionalNumber(payload.farmProductId),
      calculatedCost: null, inventoryStatus: null, pendingSync: true, syncStatus: operation.status,
    } satisfies FarmInputLog;
  }).sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
  return { ...base, items, pendingItems };
}
