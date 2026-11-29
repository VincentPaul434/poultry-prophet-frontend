const isNullableCount = (value) => value == null || (Number.isInteger(value) && value >= 0);

function assertInput(input) {
  if (input.attentionBatchId != null && (!Number.isInteger(input.attentionBatchId) || input.attentionBatchId < 1)) {
    throw new Error("attentionBatchId must be a positive integer or null");
  }
  if (!isNullableCount(input.openTaskCount) || !isNullableCount(input.batchCount)) {
    throw new Error("dashboard counts must be non-negative integers or null");
  }
  if (input.attentionBatchId != null && typeof input.attentionBatchName !== "string") {
    throw new Error("attentionBatchName is required when attentionBatchId is set");
  }
  if (typeof input.hasFarm !== "boolean") {
    throw new Error("hasFarm must be boolean");
  }
}

export function getDashboardPriority(input) {
  assertInput(input);
  if (input.batchCount == null) {
    return { kind: "loading", href: "#dashboard-command", label: "Checking…" };
  }
  if (input.hasFarm && input.openTaskCount == null) {
    return { kind: "loading", href: "#dashboard-command", label: "Checking…" };
  }
  if (input.attentionBatchId != null) {
    return {
      kind: "batch",
      href: `/batches/${input.attentionBatchId}`,
      label: `Open ${input.attentionBatchName}`,
    };
  }
  if (input.openTaskCount != null && input.openTaskCount > 0) {
    return { kind: "tasks", href: "/tasks", label: "View all tasks" };
  }
  if (input.batchCount != null && input.batchCount > 0) {
    return { kind: "batches", href: "#batches", label: "Review batches" };
  }
  if (input.hasFarm) {
    return { kind: "create", href: "#create-batch", label: "Create first batch" };
  }
  return { kind: "invites", href: "#pending-invites", label: "Check pending invites" };
}

export function updateDashboardPriorityInput(state, changes) {
  const next = { ...state, ...changes };
  return { ...next, priority: getDashboardPriority(next) };
}
