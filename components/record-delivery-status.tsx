"use client";

import { CheckCheck, CircleAlert, Clock3, RefreshCw } from "lucide-react";
import { useLocale } from "@/components/locale-provider";
import type { OutboxStatus } from "@/lib/offline-db";
import { useOfflineSync } from "@/lib/offline-sync-provider";
import { useAuth } from "@/lib/auth-context";
import type { HandlerTask, SyncStatus } from "@/lib/types";

type DeliveryStatus = OutboxStatus | SyncStatus;

export function RecordDeliveryStatus({ status, confirmed = false }: { status?: DeliveryStatus; confirmed?: boolean }) {
  const { t } = useLocale();
  if (status === "ARCHIVED" || (!status && !confirmed)) return null;
  const sent = status === "SYNCED" || (!status && confirmed);
  const problem = status === "REJECTED" || status === "CONFLICT" || status === "FAILED" || status === "AUTH_REQUIRED";
  const Icon = sent ? CheckCheck : problem ? CircleAlert : status === "SYNCING" ? RefreshCw : Clock3;
  const label = sent ? t("delivery.sent") : status === "AUTH_REQUIRED" ? t("status.signInToSync")
    : problem ? t("status.needsReview") : status === "SYNCING" ? t("delivery.sending") : t("delivery.savedOnPhone");

  return <span role="status" className={`inline-flex max-w-full items-center gap-1 text-xs font-medium leading-tight ${problem ? "text-warning-ink" : "text-muted-foreground"}`}>
    <Icon aria-hidden="true" className="size-3.5 shrink-0" />{label}
  </span>;
}

export function TaskDeliveryStatus({ task }: { task: HandlerTask }) {
  const { snapshot } = useOfflineSync();
  const { user } = useAuth();
  const pending = snapshot.items.find(item => item.entityType === "TASK_STATUS"
    && item.farmId === task.farmId && item.farmId === user?.farmId && item.userId === user.userId
    && item.payload.taskId === task.id);
  return <RecordDeliveryStatus status={pending?.status ?? (task.pendingSync ? "PENDING" : undefined)}
    confirmed={task.id > 0 && task.status === "COMPLETED" && !task.pendingSync} />;
}
