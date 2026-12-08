// TypeScript mirror of the Poultry Prophet backend DTOs (com.poultryprophet.*).
// Keep these in sync with the Spring Boot records they correspond to.

// ---- Enums ----
export type Role = "MANAGER" | "HANDLER";
export type BatchStatus = "ACTIVE" | "CLOSED" | "ARCHIVED";
export type Severity = "INFO" | "WARNING" | "CRITICAL";
export type SyncStatus = "PENDING" | "SYNCED" | "FAILED";
export type ObservationQuality = "UNKNOWN" | "MEASURED" | "ESTIMATED" | "UNAVAILABLE";
export type QualityRating = "C" | "B" | "B_PLUS" | "A" | "A_PLUS" | "A_PLUS_PLUS";
export type HealthEventSeverity = "NONE" | "ROUTINE" | "MINOR" | "MODERATE" | "MAJOR";
export type SelectionOutcome = "ADVANCE" | "REJECT";

// ---- Auth ----
export interface AuthResponse {
  token: string;
  userId: number;
  email: string;
  fullName: string;
  role: Role;
  farmId: number | null;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  fullName: string;
}

export interface UpdateProfileRequest {
  fullName: string;
  email: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

// ---- Farm profile ----
export interface Farm {
  id: number;
  name: string | null;
  location: string | null;
  description: string | null;
}

export interface UpdateFarmRequest {
  name: string;
  location?: string | null;
  description?: string | null;
}

// ---- Batches & lifecycle ----
export interface Batch {
  id: number;
  farmId: number;
  name: string;
  initialPopulation: number;
  currentPopulation: number;
  populationStatus: "VALID" | "RECONCILIATION_REQUIRED";
  populationWarning: string | null;
  startDate: string; // Legacy compatibility date
  hatchDate: string | null; // ISO date; source of age, lifecycle, and vaccine dates
  farmEntryDate: string | null; // ISO date; when the flock entered the farm
  derbyDate?: string | null; // ISO date; absent on older backend versions
  bloodline: string | null;
  source: string | null;
  hatchDateConfirmedAt: string | null;
  hatchDateConfirmedByUserId: number | null;
  stageId: number;
  stageName: string;
  stageAuto: boolean;
  status: BatchStatus;
  handlerUserIds: number[];
  createdAt: string; // ISO instant
  archivedAt: string | null;
  archivedByUserId: number | null;
  archiveReason: string | null;
  preArchiveStatus: BatchStatus | null;
}

export interface PopulationDiagnostics {
  asOfDate: string;
  status: "VALID" | "STORED_MISMATCH" | "INVALID_LEDGER" | "UNAVAILABLE";
  initialPopulation: number;
  storedPopulation: number;
  calculatedPopulation: number | null;
  ledgerValid: boolean;
  canRepairStoredCount: boolean;
  issueCode: string | null;
  reason: string | null;
  firstInvalidEventId: number | null;
  firstInvalidEventDate: string | null;
  sourceEventCount: number;
  revision: string;
}

export interface BatchRetirementImpact {
  batchId: number;
  batchName: string;
  status: BatchStatus;
  canArchive: boolean;
  canDelete: boolean;
  openTaskCount: number;
  activeAlertCount: number;
  recordCounts: Record<string, number>;
  deleteBlockers: string[];
}

export interface ArchiveBatchRequest {
  reason?: string | null;
}

export interface DeleteBatchRequest {
  confirmationName: string;
  reason?: string | null;
}

/** Farm-scoped dashboard projection. Keep this separate from Batch so the
 * card can show processed facts without making one request per batch. */
export interface BatchDashboardSummary {
  healthRelatedDeaths: number;
  accidentalDeaths: number;
  totalDeaths: number;
  otherPopulationChanges: number;
  recordedHealthEvents: number;
  activeAlertCount: number;
  highestActiveAlertSeverity: Severity | null;
  lastEventDate: string | null;
  mortalityRatePercent: number | null;
  finance: BatchFinanceSnapshot | null;
  /** Role-scoped open task counts for this batch. Optional for old backends. */
  tasks?: BatchTaskSnapshot;
}

export interface BatchTaskSnapshot {
  open: number;
  overdue: number;
}

export interface BatchFinanceSnapshot {
  /** Null when costs span currencies and must not be summed. */
  recordedBatchCost: number | null;
  hasCostRecords: boolean;
  productCostComplete: boolean;
  unvaluedUsageCount: number;
  /** Null when the card must direct the manager to the currency-separated report. */
  currency: string | null;
  asOfDate: string;
}

export interface BatchDashboardItem {
  batch: Batch;
  summary: BatchDashboardSummary;
}

export interface CreateBatchRequest {
  name: string;
  initialPopulation: number;
  startDate?: string | null; // Legacy compatibility field
  hatchDate: string; // ISO date
  farmEntryDate: string; // ISO date
  bloodline: string;
  derbyDate?: string | null;
  source?: string | null;
  handlerUserIds?: number[];
}

export interface SexComposition {
  id: number;
  farmId: number;
  batchId: number;
  observedOn: string;
  populationAsOfObservation: number;
  maleCount: number;
  femaleCount: number;
  unclassifiedCount: number;
  recordedBy: number;
  revisionReason: string | null;
  notes: string | null;
  operationId: string;
  supersedesRecordId: number | null;
  status: "CURRENT" | "SUPERSEDED";
  createdAt: string;
  baselineEventId?: number | null;
  projectedAsOf?: string | null;
  projectionStatus?: "VALID" | "NO_BASELINE" | "MISSING_ALLOCATION" | "NEGATIVE_CATEGORY" | string | null;
  projectionMessage?: string | null;
  recordedPopulationAsOfObservation?: number | null;
  recordedMaleCount?: number | null;
  recordedFemaleCount?: number | null;
  recordedUnclassifiedCount?: number | null;
  projectedPopulation?: number | null;
  projectedMaleCount?: number | null;
  projectedFemaleCount?: number | null;
  projectedUnclassifiedCount?: number | null;
  /** Client-only marker for a record waiting for offline synchronization. */
  pendingSync?: boolean;
}
export interface CreateSexCompositionRequest { observedOn: string; maleCount: number; femaleCount: number; unclassifiedCount: number; revisionReason?: string | null; notes?: string | null; operationId?: string; expectedCurrentRecordId?: number | null; }
export interface SexCompositionContext { observedOn: string; expectedPopulation: number | null; populationStatus: string; populationMessage: string | null; currentRecordId: number | null; }
export interface VaccinationProgramItem { id: number; sequenceNumber: number; vaccineName: string; farmProductId: number | null; ageOffsetValue: number; ageOffsetUnit: "DAY" | "WEEK"; normalizedOffsetDays: number; reminderLeadDays: number; route: string | null; doseGuidance: string | null; instructions: string | null; }
export interface VaccinationProgram { id: number; farmId: number; seriesId: string; name: string; description: string | null; versionNumber: number; defaultForNewBatches: boolean; createdAt: string; items: VaccinationProgramItem[]; }
export interface CreateVaccinationProgramRequest { name: string; description?: string | null; defaultForNewBatches?: boolean; seriesId?: string; supersedesProgramId?: number | null; items: Array<{ vaccineName: string; farmProductId?: number | null; ageOffsetValue: number; ageOffsetUnit: "DAY" | "WEEK"; reminderLeadDays?: number; route?: string | null; doseGuidance?: string | null; instructions?: string | null; }>; }
export interface VaccinationPlanItem { id: number; batchId: number; programId: number; vaccineName: string; farmProductId: number | null; hatchDate: string; ageDay: number; stageName: string; dueDate: string; remindOn: string; status: "SCHEDULED" | "COMPLETED" | "SKIPPED" | "CANCELLED"; displayState: "SCHEDULED" | "UPCOMING" | "DUE_TODAY" | "OVERDUE" | "COMPLETED" | "SKIPPED" | "CANCELLED"; taskId: number | null; completedInputLogId: number | null; completedBy: number | null; completedAt: string | null; completionOperationId: string | null; skippedReason: string | null; }
export interface AssignVaccinationProgramRequest { programId: number; }
export interface ReplaceVaccinationPlanRequest { programId: number; }
export interface RecordVaccinationRequest { recordedAt?: string | null; quantity?: number | null; unit?: string | null; notes?: string | null; operationId?: string; }

export interface LifecycleStage {
  id: number;
  name: string;
  orderIndex: number;
}

// ---- Birds ----
export interface Bird {
  id: number;
  batchId: number;
  bandNumber: string;
  notes: string | null;
  createdAt: string;
}

export interface CreateBirdRequest {
  bandNumber: string;
  notes?: string | null;
}

// ---- Daily records ----
export interface DailyRecord {
  id: number;
  batchId: number;
  handlerId: number;
  handlerName: string;
  recordDate: string; // ISO date
  temperatureC: number | null;
  mortalityCount: number;
  feedIntakeG: number | null;
  waterIntakeMl: number | null;
  temperatureQuality: ObservationQuality;
  feedQuality: ObservationQuality;
  waterQuality: ObservationQuality;
  behaviorNotes: string | null;
  syncStatus: SyncStatus;
  createdAt: string; // ISO instant — when first created
}

export interface CreateRecordRequest {
  recordDate?: string | null;
  temperatureC?: number | null;
  mortalityCount?: number | null;
  feedIntakeG?: number | null;
  waterIntakeMl?: number | null;
  behaviorNotes?: string | null;
  temperatureQuality?: ObservationQuality;
  feedQuality?: ObservationQuality;
  waterQuality?: ObservationQuality;
}

// ---- Stakeholder feedback workflows ----
export type IncubationStatus = "LOADED" | "INCUBATING" | "HATCHING" | "COMPLETED" | "CANCELLED";
export type IncubationView = "ACTIVE" | "CLOSED" | "ALL";
export interface IncubationCycle {
  id: number;
  farmId: number;
  cycleName: string;
  incubatorCode: string;
  eggSource: string | null;
  bloodline: string | null;
  loadedDate: string;
  eggsLoaded: number;
  expectedHatchDate: string | null;
  actualHatchDate: string | null;
  hatchedCount: number | null;
  unhatchedCount: number | null;
  removedDamagedCount: number | null;
  status: IncubationStatus;
  notes: string | null;
  createdBatchId: number | null;
  createdAt: string;
  hatchRatePercent: number | null;
  durationDays: number | null;
}
export interface IncubationSummary {
  active: number;
  completed: number;
  cancelled: number;
  dueForReview: number;
  activeEggs: number;
}
export interface CreateIncubationCycleRequest {
  cycleName: string;
  incubatorCode: string;
  eggSource?: string | null;
  bloodline?: string | null;
  loadedDate: string;
  eggsLoaded: number;
  expectedHatchDate?: string | null;
  notes?: string | null;
}
export interface CompleteIncubationRequest {
  actualHatchDate: string;
  hatchedCount: number;
  unhatchedCount: number;
  removedDamagedCount: number;
  notes?: string | null;
}
export interface CreateBatchFromIncubationRequest {
  farmEntryDate: string;
  bloodline?: string;
  derbyDate?: string | null;
}

export type InputProductType = "FEED" | "VITAMIN" | "MEDICINE" | "VACCINE" | "OTHER";
export interface FarmInputLog {
  id: number;
  farmId: number;
  batchId: number | null;
  incubationCycleId: number | null;
  recordedAt: string;
  productType: InputProductType;
  brandName: string;
  productName: string | null;
  quantity: number | null;
  unit: string | null;
  route: string | null;
  purpose: string | null;
  notes: string | null;
  recordedBy: number;
  operationId?: string | null;
  farmProductId?: number | null;
  inventoryMovementId?: number | null;
  unitCostSnapshot?: number | null;
  calculatedCost?: number | null;
  costStatus?: "VALUED" | "UNVALUED" | "FREE" | null;
  inventoryStatus?: "DEDUCTED" | "PENDING_STOCK_REVIEW" | "UNTRACKED" | "NOT_APPLICABLE" | "LEGACY" | null;
  affectedBirdCount?: number | null;
  pendingSync?: boolean;
  syncStatus?: "PENDING" | "SYNCING" | "RETRY_WAIT" | "AUTH_REQUIRED" | "CONFLICT" | "REJECTED" | "ARCHIVED";
}
export interface FarmInputPageFilters {
  page: number;
  size: number;
  batchId?: number;
  incubationCycleId?: number;
  farmWide?: boolean;
  productType?: InputProductType;
}
export interface CreateFarmInputRequest {
  batchId?: number | null;
  incubationCycleId?: number | null;
  recordedAt?: string | null;
  productType: InputProductType;
  brandName: string;
  productName?: string | null;
  quantity?: number | null;
  unit?: string | null;
  route?: string | null;
  purpose?: string | null;
  notes?: string | null;
  operationId?: string;
  farmProductId?: number | null;
  affectedBirdCount?: number | null;
}

export type InventoryProductType = InputProductType;
export interface FarmProduct {
  id: number;
  farmId: number;
  productType: InventoryProductType;
  brandName: string;
  productName: string | null;
  packageDescription: string | null;
  stockUnit: string;
  stockOnHand: string | number;
  reorderLevel: string | number | null;
  averageUnitCost: string | number | null;
  inventoryValue: string | number | null;
  currency: string;
  valuationStatus: "VALUED" | "UNVALUED" | "FREE" | null;
  lowStock: boolean;
  allowFractionalQuantity: boolean;
  active: boolean;
  demoStockHistory?: boolean;
  hasStockAdded?: boolean;
  /** Client-only indicators: confirmed stock may not reflect local pending use. */
  stockIsCached?: boolean;
  hasPendingInventoryUse?: boolean;
}
export interface CreateFarmProductRequest {
  productType: InventoryProductType;
  brandName: string;
  productName?: string | null;
  packageDescription?: string | null;
  stockUnit: string;
  openingQuantity?: number;
  openingUnitCost?: number | null;
  reorderLevel?: number | null;
  allowFractionalQuantity?: boolean;
}
export interface UpdateFarmProductRequest {
  productType: InventoryProductType;
  brandName: string;
  productName?: string | null;
  packageDescription?: string | null;
  stockUnit: string;
  reorderLevel?: number | null;
  allowFractionalQuantity: boolean;
}
export interface StockInRequest {
  quantity: number;
  stockDate?: string | null;
  purchaseUnitCost?: number | null;
  batchId?: number | null;
  supplier?: string | null;
  /** @deprecated Compatibility for older deployed clients. */
  recordExpense?: boolean;
  freeOfCharge?: boolean;
  notes?: string | null;
  operationId?: string;
  /** @deprecated Compatibility for older deployed clients. */
  totalCost?: number | null;
}
export interface UpdateStockMovementRequest {
  quantity: number;
  stockDate?: string | null;
  purchaseUnitCost?: number | null;
  freeOfCharge?: boolean;
  supplier?: string | null;
  notes?: string | null;
}
export interface InventoryAdjustmentRequest {
  quantityDelta: number;
  reason: string;
  correctedUnitCost?: number;
  expectedStockOnHand?: number;
  expectedUnitCost?: number | null;
  occurredOn?: string | null;
  operationId?: string;
}
export interface InventoryMovement {
  id: number;
  farmProductId: number;
  movementType: string;
  quantityDelta: string | number;
  balanceAfter: string | number;
  unitCostSnapshot: string | number | null;
  inventoryValueDelta: string | number | null;
  costStatus: "VALUED" | "UNVALUED" | "FREE" | null;
  costedAt: string | null;
  occurredAt: string;
  batchId: number | null;
  farmInputLogId: number | null;
  financialTransactionId: number | null;
  reversesMovementId: number | null;
  reason: string | null;
  recordedBy: number;
  operationId: string | null;
  calculatedTotal?: string | number | null;
  averageUnitCostAfter?: string | number | null;
  inventoryValueAfter?: string | number | null;
}

export type TaskPriority = "LOW" | "NORMAL" | "HIGH" | "URGENT";
export type TaskStatus = "TODO" | "IN_PROGRESS" | "BLOCKED" | "COMPLETED" | "CANCELLED";
export type TaskAssignmentMode = "SPECIFIC_HANDLER" | "ALL_HANDLERS";
export type TaskView = "OPEN" | "COMPLETED" | "CANCELLED" | "ALL";
export type TaskDueBucket = "ALL" | "LATE" | "TODAY" | "UPCOMING" | "NO_DUE";
export type TaskKind = "ALL" | "WORK" | "VACCINATION";
export type HandlerTaskQueueBucket = "NOW" | "UPCOMING" | "COMPLETED";
export interface PageResponse<T> {
  items: T[];
  page: number;
  size: number;
  totalItems: number;
  totalPages: number;
  hasPrevious: boolean;
  hasNext: boolean;
}
export interface HandlerTask {
  id: number;
  farmId: number;
  batchId: number | null;
  incubationCycleId: number | null;
  title: string;
  instructions: string | null;
  assignedHandlerId: number | null;
  assignedManagerId: number;
  dueAt: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  overdue: boolean;
  completionNote: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  assignmentScope: "HANDLER" | "BATCH_TEAM" | "FARM_TEAM";
  visibleFrom: string | null;
  sourceType: string | null;
  sourceId: number | null;
  completedBy: number | null;
  pendingSync?: boolean;
}
export interface TaskStatusHistory {
  id: number;
  taskId: number;
  status: TaskStatus;
  previousStatus: TaskStatus | null;
  changedBy: number;
  note: string | null;
  occurredAt: string | null;
  changedAt: string;
}
export interface TaskPageFilters {
  page: number;
  size: number;
  view: TaskView;
  dueBucket: TaskDueBucket;
  kind?: TaskKind;
  batchId?: number;
  farmWide?: boolean;
  assignedHandlerId?: number;
  priority?: TaskPriority;
  sourceType?: string;
  assignmentScope?: string;
  search?: string;
}
export interface TaskSummaryResponse {
  open: number;
  late: number;
  today: number;
  upcoming: number;
  noDueDate: number;
  completed: number;
  cancelled: number;
}
export interface HandlerTaskQueueSummary {
  now: number;
  upcoming: number;
  completed: number;
  vaccinationReminders: number;
}
export interface CreateTaskRequest {
  title: string;
  instructions?: string | null;
  batchId?: number | null;
  incubationCycleId?: number | null;
  assignedHandlerId?: number | null;
  dueAt?: string | null;
  priority?: TaskPriority;
  assignmentMode?: TaskAssignmentMode;
}
export interface UpdateTaskStatusRequest { status: TaskStatus; note?: string | null; operationId?: string; occurredAt?: string | null; }
export interface CancelTaskRequest { reasonCode: string; reason?: string | null; operationId?: string; occurredAt?: string | null; }

export type FinanceTransactionType = "INCOME" | "EXPENSE";
export interface FinancialTransaction {
  id: number;
  farmId: number;
  batchId: number | null;
  incubationCycleId: number | null;
  transactionDate: string;
  type: FinanceTransactionType;
  category: string;
  amount: string;
  currency: string;
  counterparty: string | null;
  description: string | null;
  sourceType: string | null;
  sourceEventId: number | null;
  sourceOperationId: string | null;
  status: "POSTED" | "VOIDED";
  enteredBy: number;
  voidReason: string | null;
  createdAt: string;
  updatedAt?: string;
  correctionOfId?: number | null;
}
export interface FinancePageFilters {
  page: number;
  size: number;
  start?: string;
  end?: string;
  batchId?: number;
  farmWide?: boolean;
  type?: FinanceTransactionType;
  category?: string;
  sourceType?: string;
  status?: "POSTED" | "VOIDED";
}
export interface CreateFinancialTransactionRequest {
  batchId?: number | null;
  incubationCycleId?: number | null;
  transactionDate: string;
  type: FinanceTransactionType;
  category: string;
  amount: number;
  currency?: string;
  counterparty?: string | null;
  description?: string | null;
}
export interface OperationsAnalytics {
  startDate: string;
  endDate: string;
  incubation: { totalCycles: number; completedCycles: number; eggsLoaded: number; hatched: number; unhatched: number; removedOrDamaged: number; hatchRatePercent: number | null; averageDurationDays: number | null };
  tasks: { totalTasks: number; openTasks: number; completedTasks: number; overdueTasks: number; completionRatePercent: number };
  inputs: { totalLogs: number; byProductType: Record<string, number>; byBrand: Record<string, number> };
  finance: { currency: string | null; income: string | null; expense: string | null; net: string | null; transactionCount: number; byCurrency: Array<{ currency: string; income: string; expense: string; net: string }> };
}

export interface FinanceAnalytics {
  scope: "BATCH" | "FARM";
  batchId: number | null;
  batchName: string | null;
  startDate: string;
  endDate: string;
  currency: string | null;
  totals: FinanceCurrencyReport["totals"] | null;
  byCurrency?: FinanceCurrencyReport[];
  series: FinanceCurrencyReport["series"];
  categoryTotals: FinanceCurrencyReport["categoryTotals"];
  limitations: { farmWideCostsExcluded: boolean; message: string };
}

export interface FinanceCurrencyReport {
  currency: string;
  demoTransactionCount?: number;
  demoExpenseAmount?: string | number;
  demoIncomeAmount?: string | number;
  totals: {
    recordedIncome: string;
    saleIncome: string;
    otherIncome: string;
    saleTransactionCount: number;
    recordedExpense: string;
    recordedNetCashFlow: string;
    productsConsumedCost: string | null;
    totalRecordedBatchCost: string | null;
    recordedContribution: string | null;
    productCostComplete: boolean;
    postedTransactionCount: number;
    voidedTransactionCount: number;
  };
  series: Array<{
    periodStart: string;
    periodEnd: string;
    label: string;
    income: string;
    expense: string;
    netChange: string;
    cumulativeNetCashFlow: string;
  }>;
  categoryTotals: Array<{ category: string; amount: string }>;
}

// ---- Per-bird ranging records ----
export interface RangingRecord {
  id: number;
  birdId: number;
  recordDate: string;
  weightG: number;
  healthEvent: HealthEventSeverity | null;
  temperamentNotes: string | null;
  qualityRating: QualityRating;
}

export interface CreateRangingRecordRequest {
  recordDate?: string | null;
  weightG: number;
  healthEvent?: HealthEventSeverity | null;
  temperamentNotes?: string | null;
  qualityRating: QualityRating;
}

// ---- Analytics: indicators & thresholds ----
export interface Indicator {
  id: number;
  batchId: number;
  recordId: number;
  recordDate: string;
  bhi: number | null;
  bsi: number | null;
  wfr: number | null;
  readinessScore: number | null;
  temperatureC: number | null;
  mortalityCount: number | null;
  feedIntakeG: number | null;
  waterIntakeMl: number | null;
  temperatureScore: number | null;
  mortalityScore: number | null;
  feedScore: number | null;
  waterScore: number | null;
  temperatureContribution: number | null;
  mortalityContribution: number | null;
  feedContribution: number | null;
  waterContribution: number | null;
  temperatureQuality: ObservationQuality;
  feedQuality: ObservationQuality;
  waterQuality: ObservationQuality;
  formulaVersion: string;
  sufficientData: boolean;
  missingDataWarning: string | null;
  metrics: Record<string, MetricExplanation>;
  factors: FactorContribution[];
  computedAt: string;
}

export interface MetricExplanation {
  value: number | null;
  unit: string;
  configuredMin: number | null;
  configuredMax: number | null;
  status:
    | "INSUFFICIENT_DATA"
    | "NOT_APPLICABLE"
    | "NO_CONFIGURED_RANGE"
    | "WITHIN_CONFIGURED_RANGE"
    | "OUTSIDE_CONFIGURED_RANGE";
}

export interface FactorContribution {
  key: string;
  label: string;
  rawValue: number | null;
  unit: string;
  score: number | null;
  contribution: number | null;
}

export interface Threshold {
  id: number;
  farmId: number | null;
  indicator: string;
  minValue: number;
  maxValue: number;
}

export interface UpdateThresholdRequest {
  minValue: number;
  maxValue: number;
}

// ---- Alerts ----
export interface Alert {
  id: number;
  batchId: number;
  sourceEventId: number | null;
  indicatorId: number | null;
  indicatorType: string;
  batchName: string | null;
  handlerName: string | null;
  deathCount: number | null;
  cause: string | null;
  occurrenceDate: string | null;
  severity: Severity;
  message: string;
  acknowledged: boolean;
  acknowledgedByUserId: number | null;
  acknowledgedAt: string | null;
  acknowledgmentNote: string | null;
  createdAt: string;
}

export interface AlertSummary {
  activeTotal: number;
  critical: number;
  warning: number;
  info: number;
}

// Pushed over STOMP /topic/farms/{farmId}/alerts
export interface AlertEvent {
  alertId: number;
  farmId: number;
  batchId: number;
  sourceEventId: number | null;
  severity: Severity;
  indicatorType: string;
  summary: string;
  batchName: string | null;
  handlerName: string | null;
  deathCount: number | null;
  cause: string | null;
  occurrenceDate: string | null;
  occurredAt: string;
}

// ---- Selection (month-5 ranked view + decisions) ----
export interface SelectionDecision {
  outcome: SelectionOutcome;
  overridden: boolean;
  reason: string | null;
  decidedAt: string;
}

export interface SelectionRow {
  rank: number;
  birdId: number;
  bandNumber: string;
  broodingHealthIndex: number;
  growthScore: number;
  healthHistoryScore: number;
  behaviouralScore: number;
  crs: number;
  recommendedAdvance: boolean;
  decision: SelectionDecision | null;
}

export interface SelectionView {
  batchId: number;
  cutLineCrs: number;
  rows: SelectionRow[];
}

export interface SelectionDecisionRequest {
  advance: boolean;
  reason?: string | null;
}

// ---- Batch Selection Review Report (descriptive, manager-reviewed) ----
export type SelectionReviewStatus = "DRAFT" | "FINALIZED";
export type ManagerReviewStatus =
  | "NOT_REVIEWED"
  | "FOR_IN_PERSON_ASSESSMENT"
  | "CONTINUE_OBSERVATION"
  | "REVIEW_COMPLETED";

export interface SelectionReviewPayload {
  reportTitle: string;
  disclaimer: string;
  payloadVersion: string;
  periodStart: string;
  periodEnd: string;
  asOfDate: string;
  batch: SelectionReviewBatchOverview;
  population: SelectionReviewPopulation;
  healthEvents: SelectionReviewHealthEvent[];
  productUse: SelectionReviewProductUse[];
  incubation: SelectionReviewIncubation | null;
  finance: SelectionReviewFinance | null;
  dataAvailability: SelectionReviewDataAvailability[];
  selectionSummary: SelectionReviewSelectionSummary | null;
  sexComposition: SelectionReviewSexComposition | null;
  reviewInstructions: SelectionReviewInstructions;
}

export interface SelectionReviewBatchOverview {
  batchId: number;
  batchName: string;
  bloodline: string | null;
  source: string | null;
  initialPopulation: number;
  currentPopulation: number;
  currentPopulationDisplay: string;
  ageDays: number;
  stageName: string;
  startDate: string;
  lastRecordedEventDate: string | null;
}

export interface SelectionReviewPopulation {
  initialPopulation: number;
  currentPopulation: number;
  calculatedPopulationFromEvents: number;
  reconciliationRequired: boolean;
  reconciliationMessage: string | null;
  healthRelatedDeaths: number;
  healthRelatedLossPercentage: number | null;
  totalDeaths: number;
  accidentalDeaths: number;
  predation: number;
  missing: number;
  returned: number;
  transfersOut: number;
  transfersIn: number;
  sales: number;
  culling: number;
  countCorrections: number;
  legacyMortalityRecords: number;
  sourceEventCount: number;
  categoryCounts: Record<string, number>;
}

export interface SelectionReviewHealthEvent {
  sourceEventId: number;
  eventDate: string;
  occurredAt?: string | null;
  eventType: string;
  title: string;
  severity: string | null;
  affectedCount: number;
  details: string | null;
  tags: string | null;
  recordedBy: number;
}

export interface SelectionReviewProductUse {
  sourceId: number;
  recordedAt: string;
  productType: string;
  brandName: string;
  productName: string | null;
  quantity: number | null;
  unit: string | null;
  unitCost: number | null;
  calculatedCost: number | null;
  costStatus: "VALUED" | "UNVALUED" | "FREE" | null;
  purpose: string | null;
  notes: string | null;
  recordedBy: number;
}

export interface SelectionReviewIncubation {
  cycleId: number;
  cycleName: string;
  incubatorCode: string;
  loadedDate: string;
  eggsLoaded: number;
  expectedHatchDate: string | null;
  actualHatchDate: string | null;
  hatchedCount: number | null;
  unhatchedCount: number | null;
  removedDamagedCount: number | null;
  hatchRate: number | null;
  limitation: string;
}

export interface SelectionReviewCurrencyTotal {
  currency: string;
  recordedIncome: number;
  saleIncome: number;
  otherIncome: number;
  saleTransactionCount: number;
  recordedExpense: number;
  recordedNetCashFlow: number;
  productsConsumedCost: number | null;
  totalRecordedBatchCost: number | null;
  recordedContribution: number | null;
  postedTransactionCount: number;
  recordsMayBeIncomplete: boolean;
}

export interface SelectionReviewFinance {
  startDate: string;
  endDate: string;
  currencyTotals?: SelectionReviewCurrencyTotal[] | null;
  recordedIncome: number | null;
  saleIncome: number | null;
  otherIncome: number | null;
  saleTransactionCount: number;
  recordedExpense: number | null;
  recordedNetCashFlow: number | null;
  productsConsumedCost: number | null;
  totalRecordedBatchCost: number | null;
  recordedContribution: number | null;
  postedTransactionCount: number;
  recordsMayBeIncomplete: boolean;
  unvaluedUsageCount?: number;
  limitation: string;
}

export interface SelectionReviewDataAvailability {
  section: string;
  status: "AVAILABLE" | "PARTIAL" | "NO_RECORDS" | "NOT_APPLICABLE";
  recordCount: number;
  latestDate: string | null;
  message: string;
}

export interface SelectionReviewSelectionSummary {
  sessionId: number;
  selectionDate: string;
  status: "DRAFT" | "FINALIZED" | "SUPERSEDED";
  evaluatedCount: number;
  acceptedCount: number;
  continueObservationCount: number;
  notAcceptedCount: number;
  otherCount: number;
  selectionRatePercent: number | null;
  criterionCodes: string[];
  reviewerId: number;
  criteriaNotes: string | null;
  notes: string | null;
}

export interface SelectionReviewSexComposition {
  recordId: number;
  observedOn: string;
  populationAsOfObservation: number;
  maleCount: number;
  femaleCount: number;
  unclassifiedCount: number;
  recordedBy: number;
  revisionReason: string | null;
  notes: string | null;
}

export type SelectionSessionStatus = "DRAFT" | "FINALIZED" | "SUPERSEDED";

export interface CreateSelectionSessionRequest {
  selectionDate?: string;
  evaluatedCount: number;
  acceptedCount: number;
  continueObservationCount: number;
  notAcceptedCount: number;
  otherCount: number;
  criterionCodes: string[];
  criteriaNotes?: string | null;
  sessionNotes?: string | null;
  operationId: string;
  selectionReviewId: number;
  sourceDataAcknowledged?: boolean;
  expectedVersion?: number;
}

export interface SelectionSession {
  id: number;
  farmId: number;
  batchId: number;
  selectionDate: string;
  reviewerId: number;
  evaluatedCount: number;
  acceptedCount: number;
  continueObservationCount: number;
  notAcceptedCount: number;
  otherCount: number;
  selectionRatePercent: number | null;
  selectionRateNumerator: number;
  selectionRateDenominator: number;
  status: SelectionSessionStatus;
  criterionCodes: string[];
  criteriaNotes: string | null;
  sessionNotes: string | null;
  operationId: string | null;
  supersedesSessionId: number | null;
  createdAt: string;
  updatedAt: string;
  finalizedAt: string | null;
  selectionReviewId: number | null;
  sourceDataAcknowledged: boolean;
  version?: number;
  offlineSyncStatus?: "PENDING" | "SYNCING" | "RETRY_WAIT" | "AUTH_REQUIRED" | "CONFLICT" | "REJECTED";
}

export interface SelectionReviewInstructions {
  status: ManagerReviewStatus;
  managerNotes: string | null;
  nextReviewDate: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

export interface SelectionReviewResponse {
  id: number;
  farmId: number;
  batchId: number;
  batchName: string;
  periodStart: string;
  periodEnd: string;
  asOfDate: string;
  status: SelectionReviewStatus;
  reviewStatus: ManagerReviewStatus;
  managerNotes: string | null;
  nextReviewDate: string | null;
  versionNumber: number;
  purpose: string | null;
  snapshotNote: string | null;
  payloadVersion: string;
  payload: SelectionReviewPayload;
  generatedBy: number;
  generatedAt: string;
  sourceCutoffAt: string | null;
  newerDataAvailable: boolean;
  reviewedBy: number | null;
  reviewedAt: string | null;
}

export interface FinalizeSelectionReviewRequest {
  reviewStatus: ManagerReviewStatus;
  managerNotes?: string | null;
  nextReviewDate?: string | null;
}

// ---- Dashboard overview ----
export interface BatchOverview {
  batch: Batch;
  latestIndicator: Indicator | null;
  recentRecords: DailyRecord[];
  activeAlerts: Alert[];
}

// ---- Reports ----
export interface ReportPayload {
  batchId: number;
  batchName: string;
  periodStart: string;
  periodEnd: string;
  avgBhi: number | null;
  avgWfr: number | null;
  totalMortality: number;
  readinessScore: number | null;
  trend: Indicator[];
  significantAlerts: Alert[];
}

export interface ReportResponse {
  reportId: number;
  payload: ReportPayload;
}

// ---- Batch events (field log) ----
export type EventType =
  | "MORTALITY"
  | "DEATH_UNDER_INVESTIGATION"
  | "DEATH_SUSPECTED_PREDATION"
  | "DEATH_CONFIRMED_PREDATION"
  | "HEALTH_DEATH"
  | "ACCIDENTAL_DEATH"
  | "SUSPECTED_PREDATION"
  | "CONFIRMED_PREDATION"
  | "MISSING"
  | "FOUND_RETURNED"
  | "TRANSFER_OUT"
  | "TRANSFER_IN"
  | "SALE"
  | "CULLING"
  | "COUNT_CORRECTION"
  | "HEALTH_CONCERN"
  | "VACCINE_MEDICINE"
  | "BEHAVIOR_OBSERVATION";

export interface BatchEvent {
  id: number;
  batchId: number;
  handlerId: number;
  handlerName: string;
  eventDate: string; // ISO date
  eventType: EventType;
  deathCauseRevision?: number;
  severityLabel: string | null;
  concernLevel?: "LOW" | "MEDIUM" | "HIGH" | "UNRATED";
  affectedCount: number;
  title: string;
  details: string | null;
  tags: string | null; // comma-separated
  createdAt: string; // Server creation time, or queue time on a pending row
  occurredAt?: string | null; // Handler's recording instant, when available
  operationId?: string | null;
  populationDelta?: number | null;
  populationAfter?: number | null;
  remainingPopulation?: number | null;
  salePurpose?: "BREEDING" | "OTHER" | "NOT_SPECIFIED" | null;
  syncStatus?: "SYNCED" | "PENDING" | "SYNCING" | "RETRY_WAIT" | "AUTH_REQUIRED" | "CONFLICT" | "REJECTED";
  maleDelta?: number | null;
  femaleDelta?: number | null;
  unclassifiedDelta?: number | null;
  saleAmount?: number | string | null;
  saleCurrency?: string | null;
  saleBuyer?: string | null;
  saleReference?: string | null;
}

export interface BatchEventReport {
  totalRecords: number;
  deathRecords: number;
  birdsLost: number;
  missingBirds?: number;
  healthConcerns: number;
  populationMovements: number;
  vaccineMedicineRecords: number;
  overTime: Array<{ date: string; count: number }>;
  categoryDistribution: Record<string, number>;
  concernDistribution: Record<string, number>;
}

export interface CreateBatchEventRequest {
  eventDate?: string | null;
  eventType: EventType;
  title: string;
  severityLabel?: string | null;
  affectedCount?: number;
  operationId?: string;
  populationDelta?: number | null;
  sexAllocation?: {
    maleDelta: number;
    femaleDelta: number;
    unclassifiedDelta: number;
  } | null;
  details?: string | null;
  deathObservation?: "SIGNS" | "NO_SIGNS" | "UNKNOWN";
  deathSigns?: string | null;
  tags?: string | null;
  occurredAt?: string | null;
  saleDetails?: { amount?: number | null; currency?: string | null; buyer?: string | null; reference?: string | null } | null;
}

export type SyncEntityType = "BATCH_EVENT" | "FARM_INPUT" | "SELECTION_SESSION" | "SELECTION_SESSION_UPDATE" | "SEX_COMPOSITION" | "VACCINATION_PLAN" | "TASK_STATUS" | "VACCINATION_SCHEDULE" | "DAILY_RECORD";
export type SyncResultStatus = "APPLIED" | "ALREADY_APPLIED" | "CONFLICT" | "REJECTED" | "RETRYABLE" | "AUTH_REQUIRED";
export interface SyncOperationRequest {
  operationId: string;
  schemaVersion: number;
  entityType: SyncEntityType;
  batchId: number;
  occurredAt: string;
  payload: Record<string, unknown>;
}
export interface SyncOperationsRequest {
  deviceId: string;
  operations: SyncOperationRequest[];
}
export interface SyncOperationResult {
  operationId: string;
  status: SyncResultStatus;
  serverId: number | null;
  serverTime: string;
  message: string | null;
}
export interface SyncOperationsResponse {
  received: number;
  applied: number;
  conflicts: number;
  rejected: number;
  retryable: number;
  results: SyncOperationResult[];
}

export type ServerSyncHistoryStatus = "PENDING" | "SYNCED" | "FAILED";
export interface ServerSyncHistoryEntry {
  operationId: string;
  entityType: SyncEntityType;
  batchId: number;
  occurredAt: string;
  queuedAt: string;
  updatedAt: string;
  status: ServerSyncHistoryStatus;
  syncedAt?: string | null;
  lastErrorMessage?: string | null;
  serverId?: number | null;
}
export interface SyncHistoryResponse {
  entries: ServerSyncHistoryEntry[];
}

export interface OfflineBootstrap {
  farmId: number;
  userId: number;
  role: string;
  generatedAt: string;
  batches: Batch[];
  dashboard: BatchDashboardItem[];
  products: FarmProduct[];
  tasks: HandlerTask[];
  vaccinationPlans: Record<string, VaccinationPlanItem[]>;
  overviews: Record<string, BatchOverview>;
  events: Record<string, BatchEvent[]>;
  inputs: Record<string, FarmInputLog[]>;
}

export interface OfflineReconciliationSnapshot {
  workingSet: OfflineBootstrap;
  reviews: Record<string, SelectionReviewPayload>;
  sessions: Record<string, SelectionSession[]>;
  deletedTaskIds?: number[];
  scopedBatchIds?: number[] | null;
}

export interface VersionInfo {
  application: string;
  version: string;
  commitSha: string;
  buildTime: string;
  environment: string;
  compatibleFrontendVersion: string;
  offlineCapabilities?: {
    protocolVersions: number[];
    commandReceipts: boolean;
    schemaReady: boolean;
    receiptEntityTypes: string[];
    vaccinationSchedulePreconditions?: boolean;
  };
}

// ---- Local Test Lab (server-guarded; never available on a remote database) ----
export type TestLabProfile = "REALISTIC" | "DAILY_COVERAGE" | "ANALYTICS_PACK";

export interface TestLabStatus {
  enabled: boolean;
  environment: string;
  message: string;
}

export interface GenerateTestBatchRequest {
  sourceBatchId: number;
  profile: TestLabProfile;
  seed?: number;
  confirmation: "CREATE_TEST_COPY";
}

export interface GenerateTestBatchResponse {
  classification: "SYNTHETIC_VALIDATION";
  sourceBatchId: number;
  batchId: number;
  batchName: string;
  profile: TestLabProfile;
  seed: number;
  startDate: string;
  endDate: string;
  initialPopulation: number;
  finalPopulation: number;
  eventCount: number;
  observationCount: number;
  inputCount: number;
  financeCount: number;
  completedTaskCount: number;
  reportCount: number;
}

// ---- Handlers & invites ----
export interface Handler {
  id: number;
  email: string;
  fullName: string;
}

export interface CreateHandlerRequest {
  email: string;
  password: string;
  fullName: string;
}

export interface CreateInviteRequest {
  email: string;
  expiresInDays: number;
}

export interface InviteResponse {
  token: string;
  email: string;
  farmId: number;
  expiresAt: string;
}
