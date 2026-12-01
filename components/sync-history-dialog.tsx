"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, Clock3, Loader2, RefreshCw } from "lucide-react";
import { useLocale } from "@/components/locale-provider";
import { SyncSummary } from "@/components/sync-summary";
import { useAuth } from "@/lib/auth-context";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SyncSnapshot } from "@/lib/offline-sync-provider";
import type { SyncHistoryEntry } from "@/lib/offline-db";

const recordLabels: Record<SyncHistoryEntry["entityType"], string> = {
  BATCH_EVENT: "Event",
  DAILY_RECORD: "Daily measurement",
  FARM_INPUT: "Farm input",
  SELECTION_SESSION: "Selection record",
  SELECTION_SESSION_UPDATE: "Selection update",
  SEX_COMPOSITION: "Sex composition",
  TASK_STATUS: "Task update",
  VACCINATION_PLAN: "Vaccination plan",
  VACCINATION_SCHEDULE: "Vaccination schedule",
};

const taglishRecordLabels: Record<SyncHistoryEntry["entityType"], string> = {
  BATCH_EVENT: "Pangyayari",
  DAILY_RECORD: "Pang-araw-araw na sukat",
  FARM_INPUT: "Input sa bukid",
  SELECTION_SESSION: "Tala ng pagpili",
  SELECTION_SESSION_UPDATE: "Pagbabago sa tala ng pagpili",
  SEX_COMPOSITION: "Komposisyon ng kasarian",
  TASK_STATUS: "Pagbabago sa gawain",
  VACCINATION_PLAN: "Plano ng bakuna",
  VACCINATION_SCHEDULE: "Iskedyul ng bakuna",
};

function formatTime(value: string | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function SyncHistoryDialog({
  open,
  onOpenChange,
  snapshot,
  onSyncNow,
  onReviewIssues,
  hasArchivedCopies,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: SyncSnapshot;
  onSyncNow: () => Promise<void>;
  onReviewIssues: () => void;
  hasArchivedCopies: boolean;
}) {
  const { display: displayText, language, t } = useLocale();
  const { authRequired } = useAuth();
  const online = useNetworkStatus();
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState("");
  const taglish = language === "taglish";
  const entries = snapshot.history.slice(0, 12);
  const needsSignIn = authRequired || snapshot.connection === "AUTH_REQUIRED"
    || snapshot.items.some(item => item.status === "AUTH_REQUIRED");
  const canSync = online && snapshot.connection !== "OFFLINE" && snapshot.storageAvailable && !needsSignIn && !syncing;

  async function syncNow() {
    setSyncing(true);
    setSyncError("");
    try {
      await onSyncNow();
    } catch {
      setSyncError(taglish ? "Hindi pa naipadala. Mananatili ang tala sa device." : "Could not sync yet. The record remains saved on this device.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("sync.history")}</DialogTitle>
          <DialogDescription>{t("sync.historyDescription")}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/30 px-3 py-2.5 text-sm">
          <span className="text-muted-foreground">{taglish ? "Kasalukuyang katayuan" : "Current status"}</span>
          <SyncSummary snapshot={snapshot} onReview={onReviewIssues} />
        </div>

        {entries.length === 0 ? (
          <div className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            {t("sync.historyEmpty")}
          </div>
        ) : (
          <ul className="divide-y rounded-xl border" aria-label={t("sync.history")}>
            {entries.map((entry) => (
              <li key={entry.operationId} className="space-y-2 p-3 first:rounded-t-xl last:rounded-b-xl">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words font-semibold">{(taglish ? taglishRecordLabels : recordLabels)[entry.entityType]} <span className="font-normal text-muted-foreground">· {displayText("Batch")} {entry.batchId}</span></p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(entry.occurredAt)}</p>
                  </div>
                  {entry.status === "SYNCED" ? (
                    <Badge variant="secondary"><CheckCircle2 aria-hidden="true" />{t("sync.syncedAt")} {formatTime(entry.syncedAt)}</Badge>
                  ) : entry.status === "FAILED" ? (
                    <Badge variant="destructive"><AlertCircle aria-hidden="true" />{t("sync.failed")}</Badge>
                  ) : (
                    <Badge variant="outline"><Clock3 aria-hidden="true" />{t("sync.pending")}</Badge>
                  )}
                </div>
                {entry.status === "FAILED" && <p className="text-xs text-destructive">{entry.lastErrorMessage || t("sync.failedHint")}</p>}
                {entry.status === "PENDING" && entry.lastErrorMessage && <p className="text-xs text-muted-foreground">{displayText(entry.lastErrorMessage)}</p>}
              </li>
            ))}
          </ul>
        )}

        {syncError && <p role="alert" className="text-sm text-destructive">{syncError}</p>}
        <DialogFooter>
          {hasArchivedCopies && <Button type="button" variant="outline" className="min-h-11" onClick={onReviewIssues}>{taglish ? "Mga naka-save na kopya" : "Saved copies"}</Button>}
          <Button type="button" className="min-h-11" disabled={!canSync} onClick={() => void syncNow()}>
            {syncing ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-4" aria-hidden="true" />}
            {t("sync.tryNow")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
