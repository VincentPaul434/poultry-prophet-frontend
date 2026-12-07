"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { batchApi, financeApi, incubationApi, inputApi, inventoryApi, managerApi, operationsAnalyticsApi, taskApi, vaccinationApi } from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import { useOfflineSync } from "@/lib/offline-sync-provider";
import { shouldUseOfflineSnapshot } from "@/lib/api-client";
import { getFarmProductSnapshots, getOfflineBootstrap, listOutbox, removeDeletedTaskSnapshot, saveFarmProductSnapshots } from "@/lib/offline-db";
import { useAuth } from "@/lib/auth-context";
import { getSessionScope, getStoredUser } from "@/lib/auth-storage";
import { financeIntentTarget, prepareManagerIntent, readManagerIntent, resolveManagerIntent, type ManagerIntent, type ManagerIntentKind } from "@/lib/manager-intents";
import { newSecureUuid } from "@/lib/uuid";
import { useConfirmedWrite } from "@/hooks/use-confirmed-write";
import { offlineProductPage, projectProductHistory } from "@/lib/offline-product-history";
import { qk } from "@/lib/query-keys";
import type { AssignVaccinationProgramRequest, CancelTaskRequest, CompleteIncubationRequest, CreateBatchFromIncubationRequest, CreateFarmInputRequest, CreateFarmProductRequest, CreateFinancialTransactionRequest, CreateIncubationCycleRequest, CreateSexCompositionRequest, CreateTaskRequest, CreateVaccinationProgramRequest, FarmInputPageFilters, FinancePageFilters, HandlerTask, HandlerTaskQueueBucket, HandlerTaskQueueSummary, IncubationView, InventoryAdjustmentRequest, PageResponse, RecordVaccinationRequest, ReplaceVaccinationPlanRequest, SexComposition, StockInRequest, TaskPageFilters, TaskSummaryResponse, UpdateFarmProductRequest, UpdateStockMovementRequest, UpdateTaskStatusRequest } from "@/lib/types";

async function sendManagerIntent<T, R>(user: { userId: number; farmId?: number | null } | null, kind: ManagerIntentKind, targetId: string, payload: T, send: (payload: T, operationId: string, sessionScope: string) => Promise<R>, suppliedOperationId?: string, contextId?: string): Promise<R> {
  const sessionScope = getSessionScope();
  const current = getStoredUser();
  if (!user?.farmId || !sessionScope || current?.userId !== user.userId || current.farmId !== user.farmId) throw new Error("Your session changed. Please sign in again.");
  const scope = { userId: user.userId, farmId: user.farmId, kind, targetId, ...(contextId ? { contextId } : {}) };
  const intent = await prepareManagerIntent(scope, payload, suppliedOperationId);
  if (getSessionScope() !== sessionScope) throw new Error("Your session changed. The original request is saved for review.");
  const result = await send(intent.payload, intent.operationId, sessionScope);
  await resolveManagerIntent(scope, intent.operationId);
  return result;
}

/** The server fences a cancellation against in-flight writes before local removal. */
export function useResolveManagerIntent() {
  const { user } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (requested: ManagerIntent) => {
      const session = getSessionScope();
      const current = getStoredUser();
      if (!user?.farmId || !session || current?.userId !== user.userId || current.farmId !== user.farmId
          || requested.userId !== user.userId || requested.farmId !== user.farmId) throw new Error("Your session changed. Please sign in again.");
      const scope = { userId: user.userId, farmId: user.farmId, kind: requested.kind, targetId: requested.targetId };
      const saved = await readManagerIntent(scope);
      if (!saved || saved.operationId !== requested.operationId) throw new Error("This saved request has changed. Refresh and review it again.");
      if (getSessionScope() !== session) throw new Error("Your session changed. The original request is saved for review.");
      const result = await managerApi.resolve({ kind: saved.kind, targetId: saved.targetId, operationId: saved.operationId, payload: saved.payload }, session);
      if (result.status !== "APPLIED" && result.status !== "CANCELLED") throw new Error("The server could not confirm this request. It remains saved for review.");
      await resolveManagerIntent(scope, saved.operationId);
      return result;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.finance }); qc.invalidateQueries({ queryKey: qk.inventory }); qc.invalidateQueries({ queryKey: qk.batches.all }); qc.invalidateQueries({ queryKey: qk.operationsAnalytics() }); },
  });
}

async function applyPendingTaskOperations(userId: number, farmId: number, tasks: HandlerTask[]) {
  const operations = await listOutbox(userId, farmId);
  const latestByTask = new Map<number, { status: HandlerTask["status"]; note?: string | null; occurredAt: string }>();
  for (const operation of operations) {
    if (operation.entityType !== "TASK_STATUS" || operation.status === "CONFLICT" || operation.status === "REJECTED") continue;
    const taskId = Number(operation.payload.taskId);
    const status = operation.payload.status;
    if (!Number.isFinite(taskId) || typeof status !== "string") continue;
    latestByTask.set(taskId, {
      status: status as HandlerTask["status"],
      note: typeof operation.payload.note === "string" ? operation.payload.note : null,
      occurredAt: operation.occurredAt,
    });
  }
  if (latestByTask.size === 0) return tasks;
  return tasks.map((task) => {
    const pending = latestByTask.get(task.id);
    if (!pending) return task;
    return {
      ...task,
      status: pending.status,
      completionNote: pending.note ?? task.completionNote,
      completedAt: pending.status === "COMPLETED" ? pending.occurredAt : null,
      pendingSync: true,
    };
  });
}

export function useIncubationCycles(enabled = true) { return useQuery({ queryKey: qk.incubation, queryFn: incubationApi.list, enabled }); }
export function useIncubationPage(params: { view: IncubationView; page: number; size: number }, enabled = true) { return useQuery({ queryKey: qk.incubationPage(params), queryFn: () => incubationApi.page(params), enabled, placeholderData: (previous) => previous }); }
export function useIncubationSummary(enabled = true) { return useQuery({ queryKey: qk.incubationSummary, queryFn: incubationApi.summary, enabled, staleTime: 30_000 }); }
export function useCreateIncubationCycle() { const qc = useQueryClient(); return useMutation({ mutationFn: (body: CreateIncubationCycleRequest) => incubationApi.create(body), onSuccess: () => { qc.invalidateQueries({ queryKey: qk.incubationSummary }); qc.invalidateQueries({ queryKey: qk.incubation }); } }); }
export function useCompleteIncubation() { const qc = useQueryClient(); return useMutation({ mutationFn: ({ id, body }: { id: number; body: CompleteIncubationRequest }) => incubationApi.complete(id, body), onSuccess: () => { qc.invalidateQueries({ queryKey: qk.incubationSummary }); qc.invalidateQueries({ queryKey: qk.incubation }); } }); }
export function useCreateIncubationBatch() { const qc = useQueryClient(); return useMutation({ mutationFn: ({ id, body }: { id: number; body: CreateBatchFromIncubationRequest }) => incubationApi.createBatch(id, body), onSuccess: () => { qc.invalidateQueries({ queryKey: qk.batches.all }); qc.invalidateQueries({ queryKey: qk.incubationSummary }); qc.invalidateQueries({ queryKey: qk.incubation }); } }); }
export function useFarmInputs(batchId?: number, cycleId?: number, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    networkMode: "always",
    queryKey: qk.farmInputs(batchId, cycleId),
    queryFn: async () => {
      try { return await inputApi.list(batchId, cycleId); }
      catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const cached = await getOfflineBootstrap(user.userId, user.farmId);
        if (!cached) throw error;
        if (batchId != null) return cached.inputs[String(batchId)] ?? [];
        return Object.values(cached.inputs).flat();
      }
    },
    enabled,
  });
}
export function useFarmInputPage(filters: FarmInputPageFilters, enabled = true) {
  const { user } = useAuth();
  const { snapshot } = useOfflineSync();
  const scope = user?.farmId ? { userId: user.userId, farmId: user.farmId, role: user.role } : null;
  const query = useQuery({
    networkMode: "always",
    queryKey: [...qk.farmInputPage(filters as unknown as Record<string, unknown>), scope],
    enabled: enabled && scope != null,
    queryFn: async () => {
      if (!scope) throw new Error("Sign in before viewing product history.");
      const session = getSessionScope();
      try {
        const page = await inputApi.page(filters);
        if (getSessionScope() !== session) throw new Error("Your session changed. Refresh product history.");
        return { ...page, historySource: "live" as const };
      } catch (error) {
        if (!shouldUseOfflineSnapshot(error) || getSessionScope() !== session) throw error;
        let bootstrap = null;
        try { bootstrap = await getOfflineBootstrap(scope.userId, scope.farmId); } catch { /* Show only device-saved pending records if the snapshot cannot be read. */ }
        if (getSessionScope() !== session) throw new Error("Your session changed. Refresh product history.");
        return offlineProductPage(bootstrap, scope, filters);
      }
    },
  });
  const visible = query.isError && !shouldUseOfflineSnapshot(query.error) ? undefined : query.data;
  return { ...query, data: scope && visible ? projectProductHistory(visible, snapshot.items, scope, filters) : undefined };
}
export function useCreateFarmInput() {
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async (body: CreateFarmInputRequest) => {
      if (isManager) return confirm(body, ({ operationId, occurredAt }) => inputApi.create({ ...body, operationId, recordedAt: body.recordedAt ?? occurredAt }), body.operationId);
      if (!body.batchId) return inputApi.create(body);
      const operationId = body.operationId ?? newSecureUuid();
      // Freeze the occurrence time before the first send; a lost response must
      // replay the same command instead of inventing a later timestamp.
      const payload = { ...body, operationId, recordedAt: body.recordedAt ?? new Date().toISOString() };

      // Commit the handler’s immutable intent before delivery. The scoped outbox sender
      // owns network attempts and acknowledgements, including when online, so
      // terminating the page during a request cannot lose the retry command.
      await enqueue({
        entityType: "FARM_INPUT",
        batchId: body.batchId,
        occurredAt: payload.recordedAt,
        payload,
      });
      return { queued: true, operationId };
    },
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: qk.inputs });
      qc.invalidateQueries({ queryKey: qk.inventory });
      qc.invalidateQueries({ queryKey: qk.inventoryPending });
      qc.invalidateQueries({ queryKey: qk.finance });
      qc.invalidateQueries({ queryKey: qk.operationsAnalytics() });
      qc.invalidateQueries({ queryKey: qk.batches.all });
      if (variables.batchId) {
        qc.invalidateQueries({ queryKey: qk.batches.vaccinationPlan(variables.batchId) });
        qc.invalidateQueries({ queryKey: qk.batches.detail(variables.batchId) });
        qc.invalidateQueries({ queryKey: qk.batches.dashboard() });
        qc.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(variables.batchId) });
        qc.invalidateQueries({ queryKey: qk.batches.selectionReviews(variables.batchId) });
        qc.invalidateQueries({ queryKey: qk.tasks });
      }
    },
  });
}
export function useFarmProducts(includeInactive = false, enabled = true) {
  const { user } = useAuth();
  async function withStockStatus(products: import("@/lib/types").FarmProduct[], stockIsCached: boolean) {
    if (!user?.farmId) return products;
    // A queued use with a lost acknowledgement may already be included in
    // this snapshot. Keep confirmed stock intact and label unresolved uses
    // separately instead of displaying a potentially double-deducted balance.
    let hasPendingInventoryUse = true;
    try {
      const operations = await listOutbox(user.userId, user.farmId);
      hasPendingInventoryUse = operations.some((operation) => operation.entityType === "FARM_INPUT" || operation.entityType === "VACCINATION_PLAN");
    } catch { /* If storage cannot be read, the pending state is unknown. */ }
    return products.map((product) => ({ ...product, stockIsCached, hasPendingInventoryUse }));
  }
  return useQuery({
    networkMode: "always", queryKey: qk.inventoryProducts(includeInactive), queryFn: async () => {
    try {
      const startedAt = Date.now();
      const products = await inventoryApi.products(includeInactive);
      if (user?.farmId) {
        try { if ((await saveFarmProductSnapshots(user.userId, user.farmId, products, startedAt)) === false) return withStockStatus(await getFarmProductSnapshots(user.userId, user.farmId), true); } catch { /* Keep online reads available if local storage is full. */ }
      }
      return withStockStatus(products, false);
    } catch (error) {
      if (!shouldUseOfflineSnapshot(error)) throw error;
      if (user?.farmId) {
        try {
          const cached = await getFarmProductSnapshots(user.userId, user.farmId);
          if (cached.length > 0) return withStockStatus(includeInactive ? cached : cached.filter((item) => item.active), true);
        } catch { /* Preserve the API error if local storage is unavailable. */ }
      }
      throw error;
    }
  }, enabled: enabled && Boolean(user?.farmId), staleTime: 30_000 });
}
export function useInventoryMovements(params: { productId?: number; batchId?: number } = {}, enabled = true) {
  return useQuery({
    queryKey: qk.inventoryMovements(params),
    queryFn: () => inventoryApi.movements(params),
    enabled,
    staleTime: 15_000,
  });
}
export function useInventoryMovementPage(params: { page: number; size: number; productId?: number }) {
  return useQuery({
    queryKey: qk.inventoryMovements(params),
    queryFn: () => inventoryApi.movementsPage(params),
    staleTime: 15_000,
  });
}
export function useCreateFarmProduct() { const qc = useQueryClient(); const { user } = useAuth(); return useMutation({ mutationFn: (body: CreateFarmProductRequest) => sendManagerIntent(user, "PRODUCT_CREATE", "farm", body, (saved, id, session) => inventoryApi.createProduct(saved, id, session)), onSuccess: () => qc.invalidateQueries({ queryKey: qk.inventory }) }); }
export function useUpdateFarmProduct() { const qc = useQueryClient(); const { user } = useAuth(); return useMutation({ mutationFn: ({ productId, body }: { productId: number; body: UpdateFarmProductRequest }) => sendManagerIntent(user, "PRODUCT_UPDATE", String(productId), body, (saved, id, session) => inventoryApi.updateProduct(productId, saved, id, session)), onSuccess: () => qc.invalidateQueries({ queryKey: qk.inventory }) }); }
export function useSetReorderLevel() { const qc = useQueryClient(); return useMutation({ mutationFn: ({ productId, reorderLevel }: { productId: number; reorderLevel: number | null }) => inventoryApi.setReorderLevel(productId, reorderLevel), onSuccess: () => qc.invalidateQueries({ queryKey: qk.inventory }) }); }
export function useStockInProduct() { const qc = useQueryClient(); const { user } = useAuth(); return useMutation({ mutationFn: ({ productId, body }: { productId: number; body: StockInRequest }) => { const { operationId, ...payload } = body; return sendManagerIntent(user, "STOCK_IN", String(productId), payload, (saved, id, session) => inventoryApi.stockIn(productId, { ...saved, operationId: id }, session), operationId); }, onSuccess: async () => { await Promise.all([qc.invalidateQueries({ queryKey: qk.inventory }), qc.invalidateQueries({ queryKey: qk.finance })]); } }); }
export function useAdjustInventory() { const qc = useQueryClient(); const { user } = useAuth(); return useMutation({ mutationFn: ({ productId, body }: { productId: number; body: InventoryAdjustmentRequest }) => { const { operationId, ...payload } = body; return sendManagerIntent(user, "STOCK_ADJUSTMENT", String(productId), payload, (saved, id, session) => inventoryApi.adjust(productId, { ...saved, operationId: id }, session), operationId); }, onSuccess: () => qc.invalidateQueries({ queryKey: qk.inventory }) }); }
export function useUpdateStockIn() { const qc = useQueryClient(); return useMutation({ mutationFn: ({ movementId, body }: { movementId: number; body: UpdateStockMovementRequest }) => inventoryApi.updateStock(movementId, body), onSuccess: async () => { await Promise.all([qc.invalidateQueries({ queryKey: qk.inventory }), qc.invalidateQueries({ queryKey: qk.finance }), qc.invalidateQueries({ queryKey: qk.inventoryMovements() })]); } }); }
export function usePendingInventoryReview(enabled = true) { return useQuery({ queryKey: qk.inventoryPending, queryFn: inventoryApi.pendingReview, enabled, staleTime: 15_000 }); }
export function useRetryPendingInventory() { const qc = useQueryClient(); return useMutation({ mutationFn: (inputId: number) => inventoryApi.retryPending(inputId), onSuccess: () => { qc.invalidateQueries({ queryKey: qk.inventory }); qc.invalidateQueries({ queryKey: qk.inventoryPending }); qc.invalidateQueries({ queryKey: qk.inputs }); } }); }
const DEFAULT_TASK_PAGE: TaskPageFilters = {
  page: 0,
  size: 20,
  view: "OPEN",
  dueBucket: "ALL",
};

function taskMatchesFilters(task: HandlerTask, filters: TaskPageFilters) {
  if (filters.view === "OPEN" && !["TODO", "IN_PROGRESS", "BLOCKED"].includes(task.status)) return false;
  if (filters.view === "COMPLETED" && task.status !== "COMPLETED") return false;
  if (filters.view === "CANCELLED" && task.status !== "CANCELLED") return false;
  if (filters.batchId != null && task.batchId !== filters.batchId) return false;
  if (filters.kind === "WORK" && task.sourceType?.toUpperCase() === "VACCINATION_PLAN") return false;
  if (filters.kind === "VACCINATION" && task.sourceType?.toUpperCase() !== "VACCINATION_PLAN") return false;
  if (filters.farmWide && task.batchId != null) return false;
  if (filters.assignedHandlerId != null && task.assignedHandlerId !== filters.assignedHandlerId) return false;
  if (filters.priority && task.priority !== filters.priority) return false;
  if (filters.sourceType && task.sourceType !== filters.sourceType) return false;
  if (filters.assignmentScope && task.assignmentScope !== filters.assignmentScope) return false;
  if (filters.search && !task.title.toLowerCase().includes(filters.search.toLowerCase())) return false;
  if (task.visibleFrom && new Date(task.visibleFrom).getTime() > Date.now()) return false;
  if (filters.view === "OPEN" || filters.view === "ALL") {
    const now = Date.now();
    const tomorrow = new Date();
    tomorrow.setHours(24, 0, 0, 0);
    if (filters.dueBucket === "LATE" && !(task.dueAt && new Date(task.dueAt).getTime() < now)) return false;
    if (filters.dueBucket === "TODAY" && !(task.dueAt && new Date(task.dueAt).getTime() >= now && new Date(task.dueAt).getTime() < tomorrow.getTime())) return false;
    if (filters.dueBucket === "UPCOMING" && !(task.dueAt && new Date(task.dueAt).getTime() >= tomorrow.getTime())) return false;
    if (filters.dueBucket === "NO_DUE" && task.dueAt != null) return false;
  }
  return true;
}

function isOpenTask(task: HandlerTask) {
  return ["TODO", "IN_PROGRESS", "BLOCKED"].includes(task.status);
}

function isVaccinationTask(task: HandlerTask) {
  return task.sourceType === "VACCINATION_PLAN";
}

function handlerQueueMatches(task: HandlerTask, bucket: HandlerTaskQueueBucket, now = new Date()) {
  if (bucket === "COMPLETED") return task.status === "COMPLETED";
  if (!isOpenTask(task)) return false;
  if (task.visibleFrom && new Date(task.visibleFrom).getTime() > now.getTime()) return false;
  if (bucket === "NOW") {
    if (isVaccinationTask(task)) return true;
    if (!task.dueAt) return true;
    const due = new Date(task.dueAt);
    const tomorrow = new Date(now);
    tomorrow.setHours(24, 0, 0, 0);
    return due.getTime() < tomorrow.getTime();
  }
  if (isVaccinationTask(task) || !task.dueAt) return false;
  const tomorrow = new Date(now);
  tomorrow.setHours(24, 0, 0, 0);
  return new Date(task.dueAt).getTime() >= tomorrow.getTime();
}

function offlineTaskPage(tasks: HandlerTask[], filters: TaskPageFilters): PageResponse<HandlerTask> {
  const values = tasks.filter((task) => taskMatchesFilters(task, filters)).sort((a, b) => {
    if (filters.view === "COMPLETED") return (new Date(b.completedAt ?? 0).getTime() - new Date(a.completedAt ?? 0).getTime()) || b.id - a.id;
    if (filters.view === "CANCELLED") return (new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()) || b.id - a.id;
    if (a.dueAt == null && b.dueAt != null) return 1;
    if (a.dueAt != null && b.dueAt == null) return -1;
    return (new Date(a.dueAt ?? 0).getTime() - new Date(b.dueAt ?? 0).getTime()) || b.id - a.id;
  });
  const start = filters.page * filters.size;
  const items = values.slice(start, start + filters.size);
  return {
    items,
    page: filters.page,
    size: filters.size,
    totalItems: values.length,
    totalPages: Math.ceil(values.length / filters.size),
    hasPrevious: filters.page > 0,
    hasNext: start + filters.size < values.length,
  };
}

function offlineTaskSummary(tasks: HandlerTask[], filters: Partial<TaskPageFilters> = {}, isManager = false): TaskSummaryResponse {
  const scoped = tasks.filter((task) => {
    if (filters.batchId != null && task.batchId !== filters.batchId) return false;
    if (filters.farmWide && task.batchId != null) return false;
    if (filters.assignedHandlerId != null && task.assignedHandlerId !== filters.assignedHandlerId) return false;
    if (filters.priority && task.priority !== filters.priority) return false;
    if (filters.sourceType && task.sourceType !== filters.sourceType) return false;
    if (filters.kind === "WORK" && isVaccinationTask(task)) return false;
    if (filters.kind === "VACCINATION" && !isVaccinationTask(task)) return false;
    if (filters.assignmentScope && task.assignmentScope !== filters.assignmentScope) return false;
    if (filters.search && !task.title.toLowerCase().includes(filters.search.toLowerCase())) return false;
    return isManager || !task.visibleFrom || new Date(task.visibleFrom).getTime() <= Date.now();
  });
  const open = scoped.filter((task) => ["TODO", "IN_PROGRESS", "BLOCKED"].includes(task.status));
  const now = Date.now();
  const tomorrow = new Date();
  tomorrow.setHours(24, 0, 0, 0);
  const late = open.filter((task) => task.dueAt && new Date(task.dueAt).getTime() < now).length;
  const today = open.filter((task) => task.dueAt && new Date(task.dueAt).getTime() >= now && new Date(task.dueAt).getTime() < tomorrow.getTime()).length;
  const upcoming = open.filter((task) => task.dueAt && new Date(task.dueAt).getTime() >= tomorrow.getTime()).length;
  const noDueDate = open.filter((task) => !task.dueAt).length;
  return { open: late + today + upcoming + noDueDate, late, today, upcoming, noDueDate, completed: scoped.filter((task) => task.status === "COMPLETED").length, cancelled: scoped.filter((task) => task.status === "CANCELLED").length };
}

function offlineHandlerQueuePage(tasks: HandlerTask[], bucket: HandlerTaskQueueBucket, page: number, size: number): PageResponse<HandlerTask> {
  const values = tasks.filter((task) => handlerQueueMatches(task, bucket)).sort((a, b) => {
    if (bucket === "COMPLETED") return (new Date(b.completedAt ?? 0).getTime() - new Date(a.completedAt ?? 0).getTime()) || b.id - a.id;
    if (a.dueAt == null && b.dueAt != null) return 1;
    if (a.dueAt != null && b.dueAt == null) return -1;
    return (new Date(a.dueAt ?? 0).getTime() - new Date(b.dueAt ?? 0).getTime()) || b.id - a.id;
  });
  const start = page * size;
  return { items: values.slice(start, start + size), page, size, totalItems: values.length,
    totalPages: Math.ceil(values.length / size), hasPrevious: page > 0, hasNext: start + size < values.length };
}

function offlineHandlerQueueSummary(tasks: HandlerTask[]): HandlerTaskQueueSummary {
  return {
    now: tasks.filter((task) => handlerQueueMatches(task, "NOW")).length,
    upcoming: tasks.filter((task) => handlerQueueMatches(task, "UPCOMING")).length,
    completed: tasks.filter((task) => task.status === "COMPLETED").length,
    vaccinationReminders: tasks.filter((task) => isVaccinationTask(task) && handlerQueueMatches(task, "NOW")).length,
  };
}

/**
 * The handler queue was added after the original task API. A 400/404 here is
 * therefore usually a mixed-release deployment, not a bad task record. Keep
 * the fallback narrow so permission and validation errors are still shown.
 */
function isTaskQueueContractMismatch(error: unknown) {
  return error instanceof ApiError && (error.status === 404 || error.status === 400);
}

export function useTaskPage(filters: TaskPageFilters = DEFAULT_TASK_PAGE, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    networkMode: "always",
    queryKey: qk.taskPage(filters as unknown as Record<string, unknown>),
    enabled,
    queryFn: async () => {
      try {
        return await taskApi.list(filters);
      } catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const cached = await getOfflineBootstrap(user.userId, user.farmId);
        if (!cached) throw error;
        return offlineTaskPage(await applyPendingTaskOperations(user.userId, user.farmId, cached.tasks), filters);
      }
    },
    placeholderData: (previous) => previous,
  });
}

export function useTaskPageInfinite(filters: TaskPageFilters = DEFAULT_TASK_PAGE, enabled = true) {
  const { user } = useAuth();
  return useInfiniteQuery({
    networkMode: "always",
    queryKey: qk.taskPageInfinite(filters as unknown as Record<string, unknown>),
    initialPageParam: 0,
    enabled,
    queryFn: async ({ pageParam }) => {
      const pageFilters = { ...filters, page: pageParam };
      try {
        return await taskApi.list(pageFilters);
      } catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const cached = await getOfflineBootstrap(user.userId, user.farmId);
        if (!cached) throw error;
        return offlineTaskPage(await applyPendingTaskOperations(user.userId, user.farmId, cached.tasks), pageFilters);
      }
    },
    getNextPageParam: (lastPage) => lastPage.hasNext ? lastPage.page + 1 : undefined,
  });
}

export function useTaskQueue(bucket: HandlerTaskQueueBucket, enabled = true) {
  const { user } = useAuth();
  const size = 10;
  return useInfiniteQuery({
    networkMode: "always",
    queryKey: qk.handlerTaskQueue(bucket, size),
    initialPageParam: 0,
    enabled,
    queryFn: async ({ pageParam }) => {
      try {
        return await taskApi.handlerQueue(bucket, pageParam, size);
      } catch (error) {
        if (isTaskQueueContractMismatch(error)) {
          const legacyTasks = await taskApi.mine();
          return offlineHandlerQueuePage(legacyTasks, bucket, pageParam, size);
        }
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const cached = await getOfflineBootstrap(user.userId, user.farmId);
        if (!cached) throw error;
        return offlineHandlerQueuePage(await applyPendingTaskOperations(user.userId, user.farmId, cached.tasks), bucket, pageParam, size);
      }
    },
    getNextPageParam: (lastPage) => lastPage.hasNext ? lastPage.page + 1 : undefined,
  });
}

export function useHandlerTaskQueueSummary(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    networkMode: "always",
    queryKey: qk.handlerTaskQueueSummary,
    enabled,
    queryFn: async () => {
      try {
        return await taskApi.handlerQueueSummary();
      } catch (error) {
        if (isTaskQueueContractMismatch(error)) {
          return offlineHandlerQueueSummary(await taskApi.mine());
        }
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const cached = await getOfflineBootstrap(user.userId, user.farmId);
        if (!cached) throw error;
        return offlineHandlerQueueSummary(await applyPendingTaskOperations(user.userId, user.farmId, cached.tasks));
      }
    },
  });
}

export function useTaskSummary(filters: Partial<Omit<TaskPageFilters, "page" | "size" | "view" | "dueBucket">> = {}, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    networkMode: "always",
    queryKey: qk.taskSummary(filters as Record<string, unknown>),
    enabled,
    queryFn: async () => {
      try {
        return await taskApi.summary(filters);
      } catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const cached = await getOfflineBootstrap(user.userId, user.farmId);
        if (!cached) throw error;
        return offlineTaskSummary(await applyPendingTaskOperations(user.userId, user.farmId, cached.tasks), filters, user.role === "MANAGER");
      }
    },
  });
}

export function useTaskHistory(taskId?: number, enabled = true) {
  return useQuery({
    queryKey: qk.taskHistory(taskId),
    queryFn: () => taskApi.history(taskId as number),
    enabled: enabled && taskId != null,
  });
}

/** Compatibility wrapper for compact consumers that only need the first page. */
export function useTasks(mine = false) {
  void mine;
  const page = useTaskPage({ ...DEFAULT_TASK_PAGE, size: 20 });
  return { ...page, data: page.data?.items };
}

export function useCreateTask() { const qc = useQueryClient(); return useMutation({ mutationFn: (body: CreateTaskRequest) => taskApi.create(body), onSuccess: () => { qc.invalidateQueries({ queryKey: qk.tasks }); qc.invalidateQueries({ queryKey: qk.batches.dashboard() }); } }); }
export function useDeleteTask() {
  const qc = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    networkMode: "always",
    mutationFn: (id: number) => {
      if (typeof navigator !== "undefined" && !navigator.onLine) throw new Error("OFFLINE_TASK_DELETE");
      return taskApi.delete(id);
    },
    onSuccess: async (_data, id) => {
      if (user?.farmId != null) {
        try { await removeDeletedTaskSnapshot(user.userId, user.farmId, id); } catch { /* Server removal succeeded; leave any outbox intact. */ }
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: qk.tasks }),
        qc.invalidateQueries({ queryKey: qk.batches.dashboard() }),
      ]);
    },
  });
}
export function useCloseTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: CancelTaskRequest }) => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        throw new Error("Connect to the internet before closing an administrative task.");
      }
      return taskApi.close(id, body);
    },
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: qk.tasks });
      qc.invalidateQueries({ queryKey: qk.taskPage({}) });
      qc.invalidateQueries({ queryKey: qk.taskSummary({}) });
      qc.invalidateQueries({ queryKey: qk.batches.dashboard() });
      qc.invalidateQueries({ queryKey: qk.handlerTaskQueueSummary });
      qc.invalidateQueries({ queryKey: qk.taskHistory(variables.id) });
    },
  });
}
export function useUpdateTaskStatus() {
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ id, body, batchId }: { id: number; body: UpdateTaskStatusRequest; batchId?: number | null }) => {
      if (isManager) return confirm([id, body], ({ operationId, occurredAt }) => taskApi.updateStatus(id, { ...body, operationId, occurredAt: body.occurredAt ?? occurredAt }), body.operationId);
      const operationId = body.operationId ?? newSecureUuid();
      const payload = { ...body, operationId, occurredAt: body.occurredAt ?? new Date().toISOString() };
      await enqueue({ entityType: "TASK_STATUS", batchId: batchId ?? 0, occurredAt: payload.occurredAt, payload: { ...payload, taskId: id } });
      return { queued: true as const, operationId };
    },
    onSuccess: (data, variables) => {
      if ("queued" in data && data.queued) {
        qc.setQueriesData<PageResponse<HandlerTask>>({ queryKey: qk.tasks }, (current) => {
          if (!current || !Array.isArray(current.items)) return current;
          return {
            ...current,
            items: current.items.map((task) => task.id === variables.id
              ? { ...task, status: variables.body.status, completionNote: variables.body.note ?? task.completionNote,
                  completedAt: variables.body.status === "COMPLETED" ? new Date().toISOString() : null, pendingSync: true }
              : task),
          };
        });
      }
      qc.invalidateQueries({ queryKey: qk.tasks });
      qc.invalidateQueries({ queryKey: qk.batches.dashboard() });
      qc.invalidateQueries({ queryKey: qk.handlerTaskQueueSummary });
      return qc.invalidateQueries({ queryKey: ["handler-tasks", "queue"] });
    },
  });
}
export function useSexComposition(batchId: number, enabled = true) { return useQuery({ queryKey: qk.batches.sexComposition(batchId), queryFn: () => batchApi.sexComposition(batchId), enabled, staleTime: 30_000 }); }
export function useSexCompositionContext(batchId: number, observedOn?: string, enabled = true) {
  return useQuery({
    queryKey: qk.batches.sexCompositionContext(batchId, observedOn),
    queryFn: () => batchApi.sexCompositionContext(batchId, observedOn),
    enabled,
    staleTime: 5_000,
  });
}
export function useRecordSexComposition() {
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ batchId, body }: { batchId: number; body: CreateSexCompositionRequest }) => {
      if (isManager) return confirm([batchId, body], ({ operationId }) => batchApi.recordSexComposition(batchId, { ...body, operationId }), body.operationId);
      const operationId = body.operationId ?? newSecureUuid();
      const payload = { ...body, operationId };

      const optimistic: SexComposition = {
        id: -Date.now(),
        farmId: 0,
        batchId,
        observedOn: body.observedOn,
        populationAsOfObservation: body.maleCount + body.femaleCount + body.unclassifiedCount,
        maleCount: body.maleCount,
        femaleCount: body.femaleCount,
        unclassifiedCount: body.unclassifiedCount,
        recordedBy: 0,
        revisionReason: body.revisionReason ?? null,
        notes: body.notes ?? null,
        operationId,
        supersedesRecordId: null,
        status: "CURRENT",
        createdAt: new Date().toISOString(),
        pendingSync: true,
      };
      await enqueue({
        entityType: "SEX_COMPOSITION",
        batchId,
        occurredAt: new Date().toISOString(),
        payload,
      });
      return { queued: true as const, operationId, composition: optimistic };
    },
    onSuccess: (data, variables) => {
      const queued = "queued" in data && data.queued === true;
      const composition = queued ? data.composition : data;
      qc.setQueryData(qk.batches.sexComposition(variables.batchId), composition);
      // Refetching before delivery can replace the handler's new counts with the previous server value.
      if (!queued) qc.invalidateQueries({ queryKey: qk.batches.detail(variables.batchId) });
    },
  });
}
export function useVaccinationPrograms(enabled = true) { return useQuery({ queryKey: qk.vaccinationPrograms, queryFn: vaccinationApi.programs, enabled, staleTime: 60_000 }); }
export function useVaccinationPlan(batchId: number, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    networkMode: "always",
    queryKey: qk.batches.vaccinationPlan(batchId),
    queryFn: async () => {
      try { return await vaccinationApi.plan(batchId); }
      catch (error) {
        if (!shouldUseOfflineSnapshot(error) || !user?.farmId) throw error;
        const cached = await getOfflineBootstrap(user.userId, user.farmId);
        if (!cached) throw error;
        return cached.vaccinationPlans[String(batchId)] ?? [];
      }
    },
    enabled,
    staleTime: 15_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
}
async function postVaccinationSchedule(batchId: number, schedule: Record<string, unknown>, operationId: string, occurredAt: string) {
  const scope = getSessionScope();
  if (!scope) throw new ApiError("Sign in before saving a vaccination schedule.", 401);
  await vaccinationApi.saveSchedule(batchId, { ...schedule, operationId }, occurredAt, scope);
  return { queued: false as const, operationId };
}

function invalidateVaccinationSchedule(qc: ReturnType<typeof useQueryClient>, batchId: number) {
  qc.invalidateQueries({ queryKey: qk.batches.vaccinationPlan(batchId) });
  qc.invalidateQueries({ queryKey: qk.batches.detail(batchId) });
  qc.invalidateQueries({ queryKey: qk.batches.dashboard() });
  qc.invalidateQueries({ queryKey: qk.tasks });
}

export function useCreateVaccinationProgram() {
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async (input: CreateVaccinationProgramRequest | { body: CreateVaccinationProgramRequest; batchId: number; replace: boolean; expectedPlan?: Array<Pick<import("@/lib/types").VaccinationPlanItem, "id" | "status">> }) => {
      const body = "body" in input ? input.body : input;
      const scheduleContext = "body" in input ? input : null;
      if (!scheduleContext) return vaccinationApi.createProgram(body);
      if (scheduleContext.replace && !Array.isArray(scheduleContext.expectedPlan)) throw new Error("Open the current vaccination schedule before changing it.");
      const schedule = { action: "CREATE_AND_ASSIGN", replace: scheduleContext.replace, program: body,
        ...(scheduleContext.replace ? { expectedPlan: scheduleContext.expectedPlan } : {}) };
      if (isManager) return confirm([scheduleContext.batchId, schedule], ({ operationId, occurredAt }) =>
        postVaccinationSchedule(scheduleContext.batchId, schedule, operationId, occurredAt));
      const operationId = newSecureUuid();
      await enqueue({ entityType: "VACCINATION_SCHEDULE", batchId: scheduleContext.batchId, occurredAt: new Date().toISOString(), payload: { ...schedule, operationId } });
      return { queued: true as const, operationId };
    },
    onSuccess: (result, input) => {
      if ("body" in input && "queued" in result && !result.queued) invalidateVaccinationSchedule(qc, input.batchId);
      return qc.invalidateQueries({ queryKey: qk.vaccinationPrograms });
    },
  });
}
export function useAssignVaccinationProgram() {
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ batchId, body }: { batchId: number; body: AssignVaccinationProgramRequest }) => {
      const schedule = { action: "ASSIGN", programId: body.programId };
      if (isManager) return confirm([batchId, schedule], ({ operationId, occurredAt }) =>
        postVaccinationSchedule(batchId, schedule, operationId, occurredAt));
      const operationId = newSecureUuid();
      await enqueue({ entityType: "VACCINATION_SCHEDULE", batchId, occurredAt: new Date().toISOString(), payload: { ...schedule, operationId } });
      return { queued: true as const, operationId };
    },
    onSuccess: (_data, variables) => {
      invalidateVaccinationSchedule(qc, variables.batchId);
    },
  });
}
export function useReplaceVaccinationProgram() {
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ batchId, body, expectedPlan }: { batchId: number; body: ReplaceVaccinationPlanRequest; expectedPlan: Array<Pick<import("@/lib/types").VaccinationPlanItem, "id" | "status">> }) => {
      if (!Array.isArray(expectedPlan)) throw new Error("Open the current vaccination schedule before changing it.");
      const schedule = { action: "REPLACE", programId: body.programId, expectedPlan };
      if (isManager) return confirm([batchId, schedule], ({ operationId, occurredAt }) =>
        postVaccinationSchedule(batchId, schedule, operationId, occurredAt));
      const operationId = newSecureUuid();
      await enqueue({ entityType: "VACCINATION_SCHEDULE", batchId, occurredAt: new Date().toISOString(), payload: { ...schedule, operationId } });
      return { queued: true as const, operationId };
    },
    onSuccess: (_data, variables) => {
      invalidateVaccinationSchedule(qc, variables.batchId);
    },
  });
}
export function useRecordVaccination() {
  const qc = useQueryClient();
  const { isManager } = useAuth();
  const confirm = useConfirmedWrite();
  const { enqueue } = useOfflineSync();
  return useMutation({
    networkMode: "always",
    mutationFn: async ({ plan, body }: { plan: import("@/lib/types").VaccinationPlanItem; body: RecordVaccinationRequest }) => {
      if (isManager) return confirm([plan.id, body], ({ operationId, occurredAt }) => vaccinationApi.record(plan.id, { ...body, operationId, recordedAt: body.recordedAt ?? occurredAt }), body.operationId);
      const operationId = body.operationId ?? newSecureUuid();
      const payload = { ...body, operationId, recordedAt: body.recordedAt ?? new Date().toISOString() };
      await enqueue({ entityType: "VACCINATION_PLAN", batchId: plan.batchId, occurredAt: payload.recordedAt, payload: { ...payload, planId: plan.id } });
      return { queued: true as const, operationId, recordedAt: payload.recordedAt };
    },
    onSuccess: (data, variables) => {
      if ("queued" in data && data.queued) {
        const completedAt = data.recordedAt;
        qc.setQueryData<import("@/lib/types").VaccinationPlanItem[]>(
          qk.batches.vaccinationPlan(variables.plan.batchId),
          (current) => current?.map((item) => item.id === variables.plan.id
            ? { ...item, status: "COMPLETED", displayState: "COMPLETED", completedAt, completionOperationId: data.operationId }
            : item) ?? current,
        );
      }
      qc.invalidateQueries({ queryKey: qk.batches.vaccinationPlan(variables.plan.batchId) });
      qc.invalidateQueries({ queryKey: qk.batches.detail(variables.plan.batchId) });
      qc.invalidateQueries({ queryKey: qk.batches.dashboard() });
      qc.invalidateQueries({ queryKey: qk.tasks });
      qc.invalidateQueries({ queryKey: qk.inputs });
      qc.invalidateQueries({ queryKey: qk.inventory });
      qc.invalidateQueries({ queryKey: qk.inventoryPending });
      qc.invalidateQueries({ queryKey: qk.finance });
      qc.invalidateQueries({ queryKey: qk.operationsAnalytics() });
      qc.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(variables.plan.batchId) });
      qc.invalidateQueries({ queryKey: qk.batches.selectionReviews(variables.plan.batchId) });
    },
  });
}
export function useSkipVaccination() { const qc = useQueryClient(); return useMutation({ mutationFn: ({ id, reason }: { id: number; batchId: number; reason: string }) => vaccinationApi.skip(id, reason), onSuccess: (_data, variables) => { qc.invalidateQueries({ queryKey: qk.batches.vaccinationPlan(variables.batchId) }); qc.invalidateQueries({ queryKey: qk.batches.dashboard() }); qc.invalidateQueries({ queryKey: qk.tasks }); qc.invalidateQueries({ queryKey: qk.taskSummary({}) }); } }); }
export function useFinanceTransactionPage(filters: FinancePageFilters, enabled = true) { return useQuery({ queryKey: qk.financePage(filters as unknown as Record<string, unknown>), queryFn: () => financeApi.page(filters), enabled, placeholderData: (previous) => previous }); }
export function useFinanceTransactions(enabled = true) { return useFinanceTransactionPage({ page: 0, size: 20 }, enabled); }
export function useCorrectFinanceExpense() {
  const qc = useQueryClient();
  const { user } = useAuth();
  return useMutation({ mutationFn: ({ id, body, batchId }: { id: number; batchId?: number; body: { transactionDate: string; category: string; amount: number; reason: string; expectedUpdatedAt: string; operationId?: string } }) => {
    const { operationId, ...payload } = body;
    return sendManagerIntent(user, "FINANCE_CORRECTION", String(id), payload,
      (saved, key, session) => financeApi.correct(id, { ...saved, operationId: key }, session), operationId, batchId == null ? undefined : String(batchId));
  },
    onSuccess: (item) => { qc.invalidateQueries({ queryKey: qk.finance }); qc.invalidateQueries({ queryKey: qk.operationsAnalytics() }); if (item.batchId != null) { qc.invalidateQueries({ queryKey: qk.batches.detail(item.batchId) }); qc.invalidateQueries({ queryKey: qk.batches.dashboard() }); qc.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(item.batchId) }); } } });
}
export function useCreateFinanceTransaction() {
  const qc = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: (body: CreateFinancialTransactionRequest) => sendManagerIntent(user, "FINANCE_CREATE", financeIntentTarget(body), body, (saved, id, session) => financeApi.create(saved, id, session)),
    onSuccess: (_data, body) => {
      qc.invalidateQueries({ queryKey: qk.finance });
      qc.invalidateQueries({ queryKey: qk.operationsAnalytics() });
      if (body.batchId != null) {
        // Reports and overview costs share this batch, including dated preview queries.
        qc.invalidateQueries({ queryKey: qk.batches.detail(body.batchId) });
        qc.invalidateQueries({ queryKey: qk.batches.dashboard() });
        qc.invalidateQueries({ queryKey: qk.batches.selectionReviewPreview(body.batchId) });
      }
    },
  });
}
export function useOperationsAnalytics(params: { scope?: "FARM" | "BATCH"; batchId?: number; start?: string; end?: string; origin?: "REAL" | "SYNTHETIC" | "ALL"; testRunId?: string } = {}, enabled = true) { return useQuery({ queryKey: qk.operationsAnalytics(params), queryFn: () => operationsAnalyticsApi.get(params), enabled, staleTime: 30_000 }); }
export function useBatchComparison(params: { batchIds: number[]; windowDays: number; origin?: "REAL" | "SYNTHETIC" | "ALL" }, enabled = true) { return useQuery({ queryKey: qk.batchComparison(params), queryFn: () => operationsAnalyticsApi.compare(params), enabled: enabled && params.batchIds.length >= 2, staleTime: 30_000 }); }
export function useFinanceAnalytics(batchId?: number, start?: string, end?: string, enabled = true, type?: import("@/lib/types").FinanceTransactionType, farmWide = false, category?: string, sourceType?: string, status?: "POSTED" | "VOIDED") { return useQuery({ queryKey: qk.financeAnalytics(batchId, start, end, type, farmWide, category, sourceType, status), queryFn: () => financeApi.analytics(batchId, start, end, type, farmWide, category, sourceType, status), enabled, staleTime: 30_000 }); }
