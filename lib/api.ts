// Typed service layer over the Poultry Prophet backend.
// One function per backend endpoint, grouped by resource. Every request goes
// through the shared axios instance (api-client) which injects the JWT and
// normalises errors. These are consumed by the React Query hooks in /hooks.

import { ApiError, apiClient, type SessionBoundRequestConfig } from "./api-client";
import type { DeathCause } from "./death-cause";
import type { ManagerIntentKind } from "./manager-intents";
import type { ClientAuthResponse } from "./auth-storage";
import type { BatchComparison, FarmSummaryAnalytics } from "./farm-summary-types";
import type {
  Alert,
  AlertSummary,
  Batch,
  BatchDashboardItem,
  BatchEvent,
  BatchOverview,
  BatchRetirementImpact,
  ArchiveBatchRequest,
  DeleteBatchRequest,
  Bird,
  CreateBatchEventRequest,
  CreateBatchRequest,
  CreateBatchFromIncubationRequest,
  CreateBirdRequest,
  CreateHandlerRequest,
  CreateInviteRequest,
  ChangePasswordRequest,
  CreateRangingRecordRequest,
  CreateRecordRequest,
  DailyRecord,
  Farm,
  Handler,
  Indicator,
  InviteResponse,
  LifecycleStage,
  LoginRequest,
  RangingRecord,
  RegisterRequest,
  ReportResponse,
  SelectionDecisionRequest,
  SelectionRow,
  SelectionView,
  SelectionReviewPayload,
  SelectionReviewResponse,
  CreateSelectionSessionRequest,
  SelectionSession,
  FinalizeSelectionReviewRequest,
  Threshold,
  UpdateFarmRequest,
  UpdateProfileRequest,
  UpdateThresholdRequest,
  VersionInfo,
  CompleteIncubationRequest,
  CreateFarmInputRequest,
  CreateFinancialTransactionRequest,
  CreateIncubationCycleRequest,
  CreateTaskRequest,
  FarmInputLog,
  FarmInputPageFilters,
  FinancialTransaction,
  BatchEventReport,
  FinanceTransactionType,
  FinanceAnalytics,
  FinancePageFilters,
  HandlerTask,
  HandlerTaskQueueBucket,
  HandlerTaskQueueSummary,
  PageResponse,
  TaskPageFilters,
  TaskSummaryResponse,
  IncubationCycle,
  IncubationSummary,
  IncubationView,
  UpdateTaskStatusRequest,
  CancelTaskRequest,
  TaskStatusHistory,
  GenerateTestBatchRequest,
  GenerateTestBatchResponse,
  TestLabStatus,
  SyncOperationsRequest,
  SyncOperationsResponse,
  SyncHistoryResponse,
  SexComposition,
  CreateSexCompositionRequest,
  VaccinationProgram,
  CreateVaccinationProgramRequest,
  VaccinationPlanItem,
  AssignVaccinationProgramRequest,
  ReplaceVaccinationPlanRequest,
  RecordVaccinationRequest,
  FarmProduct,
  CreateFarmProductRequest,
  UpdateFarmProductRequest,
  StockInRequest,
  InventoryAdjustmentRequest,
  UpdateStockMovementRequest,
  InventoryMovement,
} from "./types";

type Id = number | string;

// ---- Auth ----
export const authApi = {
  login: (body: LoginRequest) =>
    apiClient.post<ClientAuthResponse>("/auth/login", body).then((r) => r.data),
  register: (body: RegisterRequest) =>
    apiClient.post<ClientAuthResponse>("/auth/register", body).then((r) => r.data),
  logout: () => apiClient.post<void>("/auth/logout", {}).then((r) => r.data),
};

export const syncApi = {
  history: (limit = 40) => apiClient.get<SyncHistoryResponse>("/sync/v2/history", { params: { limit } }).then((r) => r.data),
  operations: async (body: SyncOperationsRequest, expectedSessionScope?: string) => {
    const config: SessionBoundRequestConfig | undefined = expectedSessionScope === undefined
      ? undefined : { _expectedSessionScope: expectedSessionScope };
    if (!body.operations.length)
      return apiClient.post<SyncOperationsResponse>("/sync/v2/operations", body, config).then((r) => r.data);
    let capability: VersionInfo["offlineCapabilities"];
    try {
      const metadata = await apiClient.get<VersionInfo>("/version", { ...config, headers: { "Cache-Control": "no-cache" } });
      capability = metadata.data?.offlineCapabilities;
    } catch (error) {
      // An older release may have no version endpoint. Auth/network failures
      // retain their existing recovery path and must never trigger a POST.
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
    }
    const blockedBatches = new Set(body.operations.filter((operation) => !(capability?.commandReceipts === true && capability.schemaReady === true
        && Array.isArray(capability.protocolVersions) && capability.protocolVersions.includes(2)
        && Array.isArray(capability.receiptEntityTypes) && capability.receiptEntityTypes.includes(operation.entityType)
        && (!(operation.entityType === "VACCINATION_SCHEDULE" && (operation.payload.action === "REPLACE"
          || (operation.payload.action === "CREATE_AND_ASSIGN" && operation.payload.replace === true)))
          || capability.vaccinationSchedulePreconditions === true)))
      .map((operation) => operation.batchId));
    if (!blockedBatches.size)
      return apiClient.post<SyncOperationsResponse>("/sync/v2/operations", body, config).then((r) => r.data);
    const held = body.operations.filter((operation) => blockedBatches.has(operation.batchId)).map((operation) => ({
      operationId: operation.operationId, status: "RETRYABLE" as const, serverId: null, serverTime: new Date().toISOString(),
      message: "Safe command syncing is not enabled on this server yet. This record stays queued until the server is ready.",
    }));
    const eligible = body.operations.filter((operation) => !blockedBatches.has(operation.batchId));
    const response = eligible.length
      ? (await apiClient.post<SyncOperationsResponse>("/sync/v2/operations", { ...body, operations: eligible }, config)).data
      : { received: 0, applied: 0, conflicts: 0, rejected: 0, retryable: 0, results: [] };
    return { ...response, received: body.operations.length, retryable: (response.retryable ?? 0) + held.length,
      results: [...response.results, ...held] };
  },
};

export const offlineApi = {
  bootstrap: () => apiClient.get<import("./types").OfflineBootstrap>("/offline/bootstrap").then((r) => r.data),
  reconcileSnapshot: (operations: { batchId: number; operationId: string; entityType: string; serverId: number | null }[], expectedSessionScope: string, scoped: boolean) =>
    apiClient.post<import("./types").OfflineReconciliationSnapshot>("/offline/reconcile-snapshot", scoped ? { operations, scoped: true } : { operations },
      { _expectedSessionScope: expectedSessionScope } as SessionBoundRequestConfig).then(r => r.data),
};

export const versionApi = {
  get: () => apiClient.get<VersionInfo>("/version").then((r) => r.data),
};

export const testLabApi = {
  status: () => apiClient.get<TestLabStatus>("/test-lab/status").then((r) => r.data),
  generate: (body: GenerateTestBatchRequest) =>
    apiClient.post<GenerateTestBatchResponse>("/test-lab/generate", body).then((r) => r.data),
};

// ---- Account (the caller's own profile/password) ----
export const accountApi = {
  // The backend returns an updated profile and fresh credentials.
  updateProfile: (body: UpdateProfileRequest) =>
    apiClient.put<ClientAuthResponse>("/account/profile", body).then((r) => r.data),
  changePassword: (body: ChangePasswordRequest) =>
    apiClient.put<void>("/account/password", body).then((r) => r.data),
};

// ---- Batches & lifecycle ----
async function requireBatchMetadataSupport() {
  try {
    const response = await apiClient.get<{ batchMetadata?: boolean }>("/batches/capabilities");
    if (response.data.batchMetadata === true) return;
  } catch (error) {
    if (error instanceof ApiError && [401, 403].includes(error.status)) throw error;
  }
  throw new ApiError("The backend needs an update or is unreachable. Please check it before saving these batch details.", 409);
}

export const batchApi = {
  list: () => apiClient.get<Batch[]>("/batches").then((r) => r.data),
  listArchived: () => apiClient.get<Batch[]>("/batches", { params: { archived: true } }).then((r) => r.data),
  dashboard: () => apiClient.get<BatchDashboardItem[]>("/batches/dashboard").then((r) => r.data),
  get: (batchId: Id) =>
    apiClient.get<Batch>(`/batches/${batchId}`).then((r) => r.data),
  create: async (body: CreateBatchRequest) => {
    if (body.derbyDate) await requireBatchMetadataSupport();
    return apiClient.post<Batch>("/batches", body).then((r) => r.data);
  },
  updateDerbyDate: async (batchId: Id, derbyDate: string | null) => {
    await requireBatchMetadataSupport();
    return apiClient.patch<Batch>(`/batches/${batchId}/derby-date`, { derbyDate }).then((r) => r.data);
  },
  overview: (batchId: Id) =>
    apiClient.get<BatchOverview>(`/batches/${batchId}/overview`).then((r) => r.data),
  retirementImpact: (batchId: Id) =>
    apiClient.get<BatchRetirementImpact>(`/batches/${batchId}/retirement-impact`).then((r) => r.data),
  archive: (batchId: Id, body: ArchiveBatchRequest = {}) =>
    apiClient.patch<Batch>(`/batches/${batchId}/archive`, body).then((r) => r.data),
  populationDiagnostics: (batchId: Id) =>
    apiClient.get<import("@/lib/types").PopulationDiagnostics>(`/batches/${batchId}/population/diagnostics`).then((r) => r.data),
  reconcilePopulation: (batchId: Id, expectedRevision: string) =>
    apiClient.patch<Batch>(`/batches/${batchId}/population/reconcile`, { expectedRevision }).then((r) => r.data),
  restore: (batchId: Id) =>
    apiClient.patch<Batch>(`/batches/${batchId}/restore`).then((r) => r.data),
  delete: (batchId: Id, body: DeleteBatchRequest) =>
    apiClient.delete<void>(`/batches/${batchId}`, { data: body }).then((r) => r.data),
  confirmHatchDate: (batchId: Id, hatchDate: string) => apiClient.patch<Batch>(`/batches/${batchId}/hatch-date`, { hatchDate }).then((r) => r.data),
  sexComposition: (batchId: Id) => apiClient.get<SexComposition | null>(`/batches/${batchId}/sex-composition`).then((r) => r.data),
  sexCompositionContext: (batchId: Id, observedOn?: string) => apiClient.get<import("@/lib/types").SexCompositionContext>(`/batches/${batchId}/sex-composition/context`, { params: observedOn ? { observedOn } : undefined }).then((r) => r.data),
  sexHistory: (batchId: Id) => apiClient.get<SexComposition[]>(`/batches/${batchId}/sex-composition/history`).then((r) => r.data),
  recordSexComposition: (batchId: Id, body: CreateSexCompositionRequest) => apiClient.post<SexComposition>(`/batches/${batchId}/sex-composition`, body).then((r) => r.data),
};

export const lifecycleApi = {
  list: () => apiClient.get<LifecycleStage[]>("/lifecycle-stages").then((r) => r.data),
};

// ---- Birds ----
export const birdApi = {
  list: (batchId: Id) =>
    apiClient.get<Bird[]>(`/batches/${batchId}/birds`).then((r) => r.data),
  band: (batchId: Id, body: CreateBirdRequest) =>
    apiClient.post<Bird>(`/batches/${batchId}/birds`, body).then((r) => r.data),
};

// ---- Daily records ----
export const recordApi = {
  recent: (batchId: Id, limit = 14) =>
    apiClient
      .get<DailyRecord[]>(`/batches/${batchId}/records`, { params: { limit } })
      .then((r) => r.data),
  create: (batchId: Id, body: CreateRecordRequest) =>
    apiClient.post<DailyRecord>(`/batches/${batchId}/records`, body).then((r) => r.data),
};

// ---- Per-bird ranging records ----
export const rangingApi = {
  list: (batchId: Id, birdId: Id) =>
    apiClient
      .get<RangingRecord[]>(`/batches/${batchId}/birds/${birdId}/ranging`)
      .then((r) => r.data),
  create: (batchId: Id, birdId: Id, body: CreateRangingRecordRequest) =>
    apiClient
      .post<RangingRecord>(`/batches/${batchId}/birds/${birdId}/ranging`, body)
      .then((r) => r.data),
};

// ---- Analytics: indicators & thresholds ----
export const indicatorApi = {
  latest: (batchId: Id) =>
    apiClient.get<Indicator>(`/legacy/batches/${batchId}/indicators/latest`).then((r) => r.data),
  recent: (batchId: Id, limit = 14) =>
    apiClient
      .get<Indicator[]>(`/legacy/batches/${batchId}/indicators`, { params: { limit } })
      .then((r) => r.data),
};

export const thresholdApi = {
  list: () => apiClient.get<Threshold[]>("/legacy/thresholds").then((r) => r.data),
  update: (id: number, body: UpdateThresholdRequest) =>
    apiClient.put<Threshold>(`/legacy/thresholds/${id}`, body).then((r) => r.data),
};

// ---- Alerts ----
export const alertApi = {
  list: (batchId: Id, activeOnly = false, limit = 50) =>
    apiClient
      .get<Alert[]>(`/batches/${batchId}/alerts`, { params: { activeOnly, limit } })
      .then((r) => r.data),
  // Farm-wide feed across all batches for the notifications centre.
  listFarm: (activeOnly = true, limit = 100) =>
    apiClient
      .get<Alert[]>(`/alerts`, { params: { activeOnly, limit } })
      .then((r) => r.data),
  pageFarm: (params: { activeOnly: boolean; page: number; size: number; severity?: string; batchId?: number; sort?: string }) =>
    apiClient.get<PageResponse<Alert>>("/alerts/page", { params }).then((r) => r.data),
  summary: () => apiClient.get<AlertSummary>("/alerts/summary").then((r) => r.data),
  acknowledge: (id: number, note?: string) =>
    apiClient.post<Alert>(`/alerts/${id}/acknowledge`, { note }).then((r) => r.data),
};

// ---- Legacy selection (kept only for historical/demo compatibility) ----
export const selectionApi = {
  view: (batchId: Id) =>
    apiClient.get<SelectionView>(`/legacy/batches/${batchId}/selection`).then((r) => r.data),
  decide: (batchId: Id, birdId: Id, body: SelectionDecisionRequest) =>
    apiClient
      .post<SelectionRow>(`/legacy/batches/${batchId}/selection/birds/${birdId}`, body)
      .then((r) => r.data),
};

export const selectionReviewApi = {
  preview: (batchId: Id, params?: { periodStart?: string; periodEnd?: string; asOfDate?: string }) =>
    apiClient
      .get<SelectionReviewPayload>(`/batches/${batchId}/selection-review/preview`, { params })
      .then((r) => r.data),
  list: (batchId: Id) =>
    apiClient.get<SelectionReviewResponse[]>(`/batches/${batchId}/selection-reviews`).then((r) => r.data),
  create: (batchId: Id, body?: { periodStart?: string; periodEnd?: string; asOfDate?: string; purpose?: string; snapshotNote?: string; idempotencyKey?: string }) =>
    apiClient
      .post<SelectionReviewResponse>(`/batches/${batchId}/selection-reviews`, body ?? {})
      .then((r) => r.data),
  finalize: (batchId: Id, reviewId: number, body: FinalizeSelectionReviewRequest) =>
    apiClient
      .post<SelectionReviewResponse>(`/batches/${batchId}/selection-reviews/${reviewId}/finalize`, body)
      .then((r) => r.data),
  pdf: (batchId: Id, reviewId: number) =>
    apiClient
      .get<Blob>(`/batches/${batchId}/selection-reviews/${reviewId}/pdf`, { responseType: "blob" })
      .then((r) => r.data),
};

export const selectionSessionApi = {
  list: (batchId: Id) =>
    apiClient.get<SelectionSession[]>(`/batches/${batchId}/selection-sessions`).then((r) => r.data),
  get: (batchId: Id, sessionId: number) =>
    apiClient.get<SelectionSession>(`/batches/${batchId}/selection-sessions/${sessionId}`).then((r) => r.data),
  create: (batchId: Id, body: CreateSelectionSessionRequest) =>
    apiClient.post<SelectionSession>(`/batches/${batchId}/selection-sessions`, body).then((r) => r.data),
  update: (batchId: Id, sessionId: number, body: CreateSelectionSessionRequest) =>
    apiClient.patch<SelectionSession>(`/batches/${batchId}/selection-sessions/${sessionId}`, body).then((r) => r.data),
  finalize: (batchId: Id, sessionId: number, expectedVersion: number) =>
    apiClient.post<SelectionSession>(`/batches/${batchId}/selection-sessions/${sessionId}/finalize`, { expectedVersion }).then((r) => r.data),
  supersede: (batchId: Id, sessionId: number, body: CreateSelectionSessionRequest) =>
    apiClient.post<SelectionSession>(`/batches/${batchId}/selection-sessions/${sessionId}/supersede`, body).then((r) => r.data),
};

// ---- Reports ----
export const reportApi = {
  build: (batchId: Id, start: string, end: string) =>
    apiClient
      .get<ReportResponse>(`/legacy/batches/${batchId}/reports`, { params: { start, end } })
      .then((r) => r.data),
  // Returns a downloadable blob (PDF/CSV) from the export endpoint.
  export: (reportId: number, format: "pdf" | "csv" = "pdf") =>
    apiClient
      .post<Blob>(`/legacy/reports/${reportId}/export`, null, {
        params: { format },
        responseType: "blob",
      })
      .then((r) => r.data),
};

// ---- Batch events (field log) ----
export const batchEventApi = {
  updateDeathCause: (batchId: Id, eventId: Id, body: { eventType: DeathCause; expectedRevision: number; operationId: string }) =>
    apiClient.put<BatchEvent>(`/batches/${batchId}/events/${eventId}/death-cause`, body).then((r) => r.data),
  recent: (batchId: Id, limit = 30) =>
    apiClient
      .get<BatchEvent[]>(`/batches/${batchId}/events`, { params: { limit } })
      .then((r) => r.data),
  page: (batchId: Id, params: Record<string, unknown>) =>
    apiClient.get<PageResponse<BatchEvent>>(`/batches/${batchId}/events/page`, { params }).then((r) => r.data),
  report: (batchId: Id, params: Record<string, unknown>) =>
    apiClient.get<BatchEventReport>(`/batches/${batchId}/events/report`, { params }).then((r) => r.data),
  create: (batchId: Id, body: CreateBatchEventRequest) =>
    apiClient
      .post<BatchEvent>(`/batches/${batchId}/events`, body)
      .then((r) => r.data),
};

// ---- Farm profile ----
export const farmApi = {
  current: () => apiClient.get<Farm>("/farm").then((r) => r.data),
  update: (body: UpdateFarmRequest) =>
    apiClient.put<Farm>("/farm", body).then((r) => r.data),
};

// ---- Handlers & invites ----
export const handlerApi = {
  list: () => apiClient.get<Handler[]>("/handlers").then((r) => r.data),
  create: (body: CreateHandlerRequest) =>
    apiClient.post<Handler>("/handlers", body).then((r) => r.data),
};

export const inviteApi = {
  create: (body: CreateInviteRequest) =>
    apiClient.post<InviteResponse>("/invites", body).then((r) => r.data),
  // Invites awaiting acceptance for the logged-in handler (HANDLER role only).
  pending: () =>
    apiClient.get<InviteResponse[]>("/invites/pending").then((r) => r.data),
  accept: (token: string) =>
    apiClient.post<ClientAuthResponse>(`/invites/${token}/accept`).then((r) => r.data),
  decline: (token: string) =>
    apiClient.post<void>(`/invites/${token}/decline`).then((r) => r.data),
};

// ---- Incubation, inputs, tasks, finance, and descriptive analytics ----
const ACTIVE_INCUBATION_STATUSES = new Set<IncubationCycle["status"]>(["LOADED", "INCUBATING", "HATCHING"]);
let legacyIncubationEndpointsDetected = false;
let legacyIncubationListRequest: Promise<IncubationCycle[]> | null = null;

function loadLegacyIncubationList() {
  if (!legacyIncubationListRequest) {
    legacyIncubationListRequest = apiClient.get<IncubationCycle[]>("/incubation-cycles")
      .then((response) => response.data)
      .finally(() => { legacyIncubationListRequest = null; });
  }
  return legacyIncubationListRequest;
}

function canUseLegacyIncubationList(error: unknown) {
  // One-release compatibility for a frontend deployed or restarted before the
  // backend that introduced /page and /summary. On the old controller these
  // words are interpreted as the numeric /{id} path and surface as 400/500.
  return error instanceof ApiError && [400, 404, 405, 500].includes(error.status);
}

function legacyIncubationPage(cycles: IncubationCycle[], params: { view: IncubationView; page: number; size: number }): PageResponse<IncubationCycle> {
  const filtered = cycles.filter((cycle) => {
    const active = ACTIVE_INCUBATION_STATUSES.has(cycle.status);
    if (params.view === "ACTIVE") return active;
    if (params.view === "CLOSED") return !active;
    return true;
  });
  const page = Math.max(0, params.page);
  const size = Math.max(1, Math.min(params.size, 50));
  const totalItems = filtered.length;
  const totalPages = Math.ceil(totalItems / size);
  const start = page * size;
  return {
    items: filtered.slice(start, start + size),
    page,
    size,
    totalItems,
    totalPages,
    hasPrevious: page > 0,
    hasNext: page + 1 < totalPages,
  };
}

function legacyIncubationSummary(cycles: IncubationCycle[]): IncubationSummary {
  const today = new Date();
  const localToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return cycles.reduce<IncubationSummary>((summary, cycle) => {
    if (ACTIVE_INCUBATION_STATUSES.has(cycle.status)) {
      summary.active += 1;
      summary.activeEggs += cycle.eggsLoaded;
      if (cycle.expectedHatchDate && cycle.expectedHatchDate <= localToday) summary.dueForReview += 1;
    } else if (cycle.status === "COMPLETED") {
      summary.completed += 1;
    } else if (cycle.status === "CANCELLED") {
      summary.cancelled += 1;
    }
    return summary;
  }, { active: 0, completed: 0, cancelled: 0, dueForReview: 0, activeEggs: 0 });
}

export const incubationApi = {
  list: () => apiClient.get<IncubationCycle[]>("/incubation-cycles").then((r) => r.data),
  page: async (params: { view: IncubationView; page: number; size: number }) => {
    if (legacyIncubationEndpointsDetected) {
      return legacyIncubationPage(await loadLegacyIncubationList(), params);
    }
    try {
      return await apiClient.get<PageResponse<IncubationCycle>>("/incubation-cycles/page", { params }).then((r) => r.data);
    } catch (error) {
      if (!canUseLegacyIncubationList(error)) throw error;
      legacyIncubationEndpointsDetected = true;
      return legacyIncubationPage(await loadLegacyIncubationList(), params);
    }
  },
  summary: async () => {
    if (legacyIncubationEndpointsDetected) {
      return legacyIncubationSummary(await loadLegacyIncubationList());
    }
    try {
      return await apiClient.get<IncubationSummary>("/incubation-cycles/summary").then((r) => r.data);
    } catch (error) {
      if (!canUseLegacyIncubationList(error)) throw error;
      legacyIncubationEndpointsDetected = true;
      return legacyIncubationSummary(await loadLegacyIncubationList());
    }
  },
  create: (body: CreateIncubationCycleRequest) => apiClient.post<IncubationCycle>("/incubation-cycles", body).then((r) => r.data),
  complete: (id: number, body: CompleteIncubationRequest) => apiClient.post<IncubationCycle>(`/incubation-cycles/${id}/complete`, body).then((r) => r.data),
  createBatch: async (id: number, body: CreateBatchFromIncubationRequest) => {
    if (body.bloodline !== undefined || body.derbyDate) await requireBatchMetadataSupport();
    return apiClient.post<Batch>(`/incubation-cycles/${id}/create-batch`, body).then((r) => r.data);
  },
};
export const inputApi = {
  list: (batchId?: number, incubationCycleId?: number) => apiClient.get<FarmInputLog[]>("/inputs", { params: { batchId, incubationCycleId } }).then((r) => r.data),
  page: (filters: FarmInputPageFilters) => apiClient.get<PageResponse<FarmInputLog>>("/inputs/page", { params: filters }).then((r) => r.data),
  create: (body: CreateFarmInputRequest) => apiClient.post<FarmInputLog>("/inputs", body).then((r) => r.data),
};
export const managerApi = {
  resolve: (body: { kind: ManagerIntentKind; targetId: string; operationId: string; payload: unknown }, expectedSessionScope: string) =>
    apiClient.post<{ status: "APPLIED" | "CANCELLED" }>("/manager-operations/resolve", body, { _expectedSessionScope: expectedSessionScope } as SessionBoundRequestConfig).then((r) => r.data),
};
export const inventoryApi = {
  products: (includeInactive = false) => apiClient.get<FarmProduct[]>("/inventory/products", { params: { includeInactive } }).then((r) => r.data),
  demoCostImpact: (params: { batchId: number; start: string; end: string; cutoff?: string }) => apiClient.get<{ mayIncludeDemoStock: boolean }>("/inventory/demo-cost-impact", { params }).then((r) => r.data),
  createProduct: (body: CreateFarmProductRequest, operationId?: string, expectedSessionScope?: string) => apiClient.post<FarmProduct>("/inventory/products", body, { ...(operationId ? { headers: { "Idempotency-Key": operationId } } : {}), ...(expectedSessionScope ? { _expectedSessionScope: expectedSessionScope } : {}) } as SessionBoundRequestConfig).then((r) => r.data),
  updateProduct: (productId: number, body: UpdateFarmProductRequest, operationId?: string, expectedSessionScope?: string) => apiClient.patch<FarmProduct>(`/inventory/products/${productId}`, body, { ...(operationId ? { headers: { "Idempotency-Key": operationId } } : {}), ...(expectedSessionScope ? { _expectedSessionScope: expectedSessionScope } : {}) } as SessionBoundRequestConfig).then((r) => r.data),
  setReorderLevel: (productId: number, reorderLevel: number | null) => apiClient.patch<FarmProduct>(`/inventory/products/${productId}/reorder-level`, { reorderLevel }).then((r) => r.data),
  stockIn: (productId: number, body: StockInRequest, expectedSessionScope?: string) => apiClient.post<InventoryMovement>(`/inventory/products/${productId}/stock-ins`, body, expectedSessionScope ? { _expectedSessionScope: expectedSessionScope } as SessionBoundRequestConfig : undefined).then((r) => r.data),
  adjust: (productId: number, body: InventoryAdjustmentRequest, expectedSessionScope?: string) => apiClient.post<InventoryMovement>(`/inventory/products/${productId}/adjustments`, body, expectedSessionScope ? { _expectedSessionScope: expectedSessionScope } as SessionBoundRequestConfig : undefined).then((r) => r.data),
  updateStock: (movementId: number, body: UpdateStockMovementRequest) => apiClient.patch<InventoryMovement>(`/inventory/movements/${movementId}`, body).then((r) => r.data),
  movements: (params: { productId?: number; batchId?: number } = {}) => apiClient.get<InventoryMovement[]>("/inventory/movements", { params }).then((r) => r.data),
  movementsPage: (params: { page: number; size: number; productId?: number; batchId?: number }) => apiClient.get<PageResponse<InventoryMovement>>("/inventory/movements/page", { params }).then((r) => r.data),
  pendingReview: () => apiClient.get<FarmInputLog[]>("/inventory/pending-review").then((r) => r.data),
  retryPending: (inputId: number) => apiClient.post<FarmInputLog>(`/inventory/pending-review/${inputId}/apply`).then((r) => r.data),
};
export const taskApi = {
  offline: () => apiClient.get<HandlerTask[]>("/tasks/offline").then((r) => r.data),
  list: (filters: TaskPageFilters) => apiClient.get<PageResponse<HandlerTask>>("/tasks", { params: taskParams(filters) }).then((r) => r.data),
  // Compatibility read for one release while older deployments catch up with
  // the dedicated handler-queue endpoints. Both the old API (array) and the
  // new paged API shape are normalized for the queue hooks.
  mine: () => apiClient.get<HandlerTask[] | PageResponse<HandlerTask>>("/tasks", { params: { mine: true, page: 0, size: 100 } }).then((r) => Array.isArray(r.data) ? r.data : r.data.items),
  summary: (filters: Partial<Omit<TaskPageFilters, "page" | "size" | "view" | "dueBucket">> = {}) =>
    apiClient.get<TaskSummaryResponse>("/tasks/summary", { params: taskParams(filters) }).then((r) => r.data),
  handlerQueue: (bucket: HandlerTaskQueueBucket, page = 0, size = 10) =>
    apiClient.get<PageResponse<HandlerTask>>("/tasks/handler-queue", { params: { bucket, page, size } }).then((r) => r.data),
  handlerQueueSummary: () => apiClient.get<HandlerTaskQueueSummary>("/tasks/handler-queue/summary").then((r) => r.data),
  create: (body: CreateTaskRequest) => apiClient.post<HandlerTask>("/tasks", body).then((r) => r.data),
  delete: (id: number) => apiClient.delete<void>(`/tasks/${id}`).then((r) => r.data),
  updateStatus: (id: number, body: UpdateTaskStatusRequest) => apiClient.post<HandlerTask>(`/tasks/${id}/status`, body).then((r) => r.data),
  close: (id: number, body: CancelTaskRequest) => apiClient.post<HandlerTask>(`/tasks/${id}/close`, body).then((r) => r.data),
  history: (id: number) => apiClient.get<TaskStatusHistory[]>(`/tasks/${id}/history`).then((r) => r.data),
};

function taskParams(filters: Partial<TaskPageFilters>) {
  const params: Record<string, unknown> = {};
  if (filters.page != null) params.page = filters.page;
  if (filters.size != null) params.size = filters.size;
  if (filters.view && filters.view !== "ALL") params.view = filters.view;
  if (filters.dueBucket && filters.dueBucket !== "ALL") params.dueBucket = filters.dueBucket;
  if (filters.kind && filters.kind !== "ALL") params.kind = filters.kind;
  if (filters.batchId != null) params.batchId = filters.batchId;
  if (filters.farmWide != null) params.farmWide = filters.farmWide;
  if (filters.assignedHandlerId != null) params.assignedHandlerId = filters.assignedHandlerId;
  if (filters.priority) params.priority = filters.priority;
  if (filters.sourceType) params.sourceType = filters.sourceType;
  if (filters.assignmentScope) params.assignmentScope = filters.assignmentScope;
  if (filters.search?.trim()) params.search = filters.search.trim();
  return params;
}
export const vaccinationApi = {
  // The command endpoint applies the schedule and its plan changes atomically.
  saveSchedule: async (batchId: number, payload: Record<string, unknown> & { operationId: string }, occurredAt: string, scope: string) => {
    const { results } = await syncApi.operations({ deviceId: "manager-online", operations: [{
      operationId: payload.operationId, schemaVersion: 1, entityType: "VACCINATION_SCHEDULE", batchId, occurredAt, payload,
    }] }, scope);
    const result = results.find(item => item.operationId === payload.operationId);
    if (result?.status === "APPLIED" || result?.status === "ALREADY_APPLIED") return;
    const status = result?.status === "CONFLICT" ? 409 : result?.status === "REJECTED" ? 400 : result?.status === "AUTH_REQUIRED" ? 401 : 503;
    const message = status === 503 ? "The server could not confirm the vaccination schedule. Try saving again." : result?.message;
    throw new ApiError(message ?? "Could not save the vaccination schedule.", status);
  },
  programs: () => apiClient.get<VaccinationProgram[]>("/vaccination-programs").then((r) => r.data),
  createProgram: (body: CreateVaccinationProgramRequest) => apiClient.post<VaccinationProgram>("/vaccination-programs", body).then((r) => r.data),
  plan: (batchId: number) => apiClient.get<VaccinationPlanItem[]>(`/batches/${batchId}/vaccination-plan`).then((r) => r.data),
  assign: (batchId: number, body: AssignVaccinationProgramRequest) => apiClient.post<VaccinationPlanItem[]>(`/batches/${batchId}/vaccination-plan`, body).then((r) => r.data),
  replace: (batchId: number, body: ReplaceVaccinationPlanRequest) => apiClient.put<VaccinationPlanItem[]>(`/batches/${batchId}/vaccination-plan`, body).then((r) => r.data),
  record: (id: number, body: RecordVaccinationRequest) => apiClient.post<VaccinationPlanItem>(`/vaccination-plan-items/${id}/record`, body).then((r) => r.data),
  skip: (id: number, reason: string) => apiClient.post<VaccinationPlanItem>(`/vaccination-plan-items/${id}/skip`, { reason }).then((r) => r.data),
};
export const financeApi = {
  list: () => apiClient.get<FinancialTransaction[]>("/financial-transactions").then((r) => r.data),
  page: (filters: FinancePageFilters) => apiClient.get<PageResponse<FinancialTransaction>>("/financial-transactions/page", { params: filters }).then((r) => r.data),
  create: (body: CreateFinancialTransactionRequest, operationId?: string, expectedSessionScope?: string) => apiClient.post<FinancialTransaction>("/financial-transactions", body, { ...(operationId ? { headers: { "Idempotency-Key": operationId } } : {}), ...(expectedSessionScope ? { _expectedSessionScope: expectedSessionScope } : {}) } as SessionBoundRequestConfig).then((r) => r.data),
  correct: (id: number, body: { transactionDate: string; category: string; amount: number; reason: string; expectedUpdatedAt: string; operationId: string }, expectedSessionScope?: string) => apiClient.post<FinancialTransaction>(`/financial-transactions/${id}/corrections`, body, expectedSessionScope ? { _expectedSessionScope: expectedSessionScope } as SessionBoundRequestConfig : undefined).then((r) => r.data),
  analytics: (batchId?: number, start?: string, end?: string, type?: FinanceTransactionType, farmWide?: boolean, category?: string, sourceType?: string, status?: "POSTED" | "VOIDED") => apiClient.get<FinanceAnalytics>("/financial-transactions/analytics", { params: { batchId, start, end, type, farmWide, category, sourceType, status } }).then((r) => r.data),
};
export const operationsAnalyticsApi = {
  get: (params: { scope?: "FARM" | "BATCH"; batchId?: number; start?: string; end?: string; origin?: "REAL" | "SYNTHETIC" | "ALL"; testRunId?: string } = {}) => apiClient.get<FarmSummaryAnalytics>("/analytics/operations/v2", { params }).then((r) => r.data),
  compare: (params: { batchIds: number[]; windowDays: number; origin?: "REAL" | "SYNTHETIC" | "ALL" }) => apiClient.get<BatchComparison>("/analytics/batches/compare", { params: { batchIds: params.batchIds.join(","), windowDays: params.windowDays, origin: params.origin ?? "REAL" } }).then((r) => r.data),
};
