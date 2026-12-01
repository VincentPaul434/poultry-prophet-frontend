"use client";

import { useLocale as useDisplayLocale } from "@/components/locale-provider";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Bell, CheckCircle2, CloudOff, Loader2, LockKeyhole, RefreshCw, Wifi } from "lucide-react";
import { toast } from "sonner";
import { useLocale } from "@/components/locale-provider";
import { useOfflineSync } from "@/lib/offline-sync-provider";
import { useAuth } from "@/lib/auth-context";
import { archiveUnavailableBatchRecord, canArchiveUnavailableBatchRecord, archiveDuplicateMeasurement, archiveRejectedTaskStatus, archiveUnverifiableSchedule, canArchiveDuplicateMeasurement, canArchiveRejectedTaskStatus, canArchiveUnverifiableSchedule, canCorrectRejectedDeathObservation, canRetryRejectedSchedulePermission, correctRejectedDeathObservation, listArchivedCopies, retryRejectedSchedulePermission, type DeathObservation, type OutboxOperation } from "@/lib/offline-db";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { SyncSummary } from "@/components/sync-summary";
import { SyncHistoryDialog } from "@/components/sync-history-dialog";

const recordLabels: Record<string, string> = {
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

function scheduleName(item: OutboxOperation) {
  const program = item.payload.program;
  return program && typeof program === "object" && "name" in program && typeof program.name === "string"
    ? program.name : "Schedule change";
}

function scheduleSteps(item: OutboxOperation): string[] {
  const program = item.payload.program;
  if (!program || typeof program !== "object" || !("items" in program) || !Array.isArray(program.items)) return [];
  return program.items.flatMap((step: unknown) => {
    if (!step || typeof step !== "object" || !("vaccineName" in step) || typeof step.vaccineName !== "string") return [];
    const age = "ageOffsetValue" in step && typeof step.ageOffsetValue === "number" ? ` · ${step.ageOffsetValue}` : "";
    const unit = "ageOffsetUnit" in step && typeof step.ageOffsetUnit === "string" ? ` ${step.ageOffsetUnit.toLowerCase()}` : "";
    return [`${step.vaccineName}${age}${unit}`];
  });
}

function measurementDetails(item: OutboxOperation, taglish: boolean): string[] {
  const fields = [
    [taglish ? "Petsa" : "Date", "recordDate", "", ""],
    [taglish ? "Temperatura" : "Temperature", "temperatureC", " °C", "temperatureQuality"],
    [taglish ? "Pakain" : "Feed", "feedIntakeG", " g", "feedQuality"],
    [taglish ? "Tubig" : "Water", "waterIntakeMl", " ml", "waterQuality"],
    [taglish ? "Pagkamatay" : "Deaths", "mortalityCount", "", ""],
    [taglish ? "Tala" : "Note", "behaviorNotes", "", ""],
  ];
  return fields.flatMap(([label, key, unit, quality]) => {
    const value = item.payload[key];
    if ((typeof value !== "number" && typeof value !== "string") || value === "") return [];
    const source = quality ? item.payload[quality] : null;
    return [`${label}: ${value}${unit}${typeof source === "string" && source ? ` (${source})` : ""}`];
  });
}

type SyncStatusProps = {
  compact?: boolean;
  iconOnly?: boolean;
  handlerHistory?: { open: boolean; onOpenChange: (open: boolean) => void };
};

export function SyncStatusIndicator({ compact = false, iconOnly = false, handlerHistory }: SyncStatusProps) {
  const { display: displayText } = useDisplayLocale();
  const { snapshot, syncNow } = useOfflineSync();
  const { user } = useAuth();
  const router = useRouter();
  const { language, t } = useLocale();
  const taglish = language === "taglish";
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [observation, setObservation] = useState<DeathObservation | "">("");
  const [signs, setSigns] = useState("");
  const [recoveryError, setRecoveryError] = useState("");
  const [savingRecovery, setSavingRecovery] = useState(false);
  const [retryError, setRetryError] = useState("");
  const [archiveConfirmId, setArchiveConfirmId] = useState<string | null>(null);
  const [archiveCache, setArchiveCache] = useState<{ scope: string | null; items: OutboxOperation[] }>({ scope: null, items: [] });
  const [managerHistoryOpen, setManagerHistoryOpen] = useState(false);
  const historyOpen = handlerHistory?.open ?? managerHistoryOpen;
  const setHistoryOpen = handlerHistory?.onOpenChange ?? setManagerHistoryOpen;
  function reviewIssues() {
    setHistoryOpen(false);
    setIssuesOpen(true);
  }
  const archiveScope = user?.farmId ? `${user.userId}:${user.farmId}` : null;
  const archivedCopies = archiveCache.scope === archiveScope ? archiveCache.items : [];
  useEffect(() => {
    let active = true;
    const load = user?.farmId ? listArchivedCopies(user.userId, user.farmId) : Promise.resolve([]);
    void load.then((items) => { if (active) setArchiveCache({ scope: archiveScope, items }); }).catch(() => undefined);
    return () => { active = false; };
  }, [user?.userId, user?.farmId, archiveScope, snapshot.items]);
  const hasIssues = snapshot.issueCount > 0;
  const issues = snapshot.items.filter((item) => item.status === "CONFLICT" || item.status === "REJECTED");
  const storageUnavailable = !snapshot.storageAvailable;
  const isBusy = snapshot.connection === "CHECKING" || snapshot.connection === "SYNCING";
  const pending = snapshot.pendingCount;
  const canAct = !storageUnavailable && ((pending > 0 && snapshot.connection !== "OFFLINE") || hasIssues || archivedCopies.length > 0 || snapshot.connection === "AUTH_REQUIRED");
  const lastSync = snapshot.lastSuccessfulSync
    ? new Date(snapshot.lastSuccessfulSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : null;

  const label = storageUnavailable
    ? t("status.offlineStorageUnavailable")
    : snapshot.connection === "AUTH_REQUIRED"
      ? (taglish ? "Mag-sign in para maipadala ang " : "Sign in to send ") + pending
      : hasIssues
      ? snapshot.issueCount + (taglish ? " kailangang ayusin" : " needs help")
      : snapshot.connection === "SYNCING"
        ? (taglish ? "Ipinapadala…" : "Sending…")
        : snapshot.connection === "CHECKING"
          ? (taglish ? "Kumokonekta…" : "Connecting…")
          : snapshot.connection === "SERVER_UNREACHABLE"
            ? pending > 0
              ? pending + (taglish ? " naka-save; walang server" : " saved; server unavailable")
              : t("status.serverUnavailable")
            : snapshot.connection === "OFFLINE"
              ? pending > 0
                ? pending + (taglish ? " naka-save sa phone" : " saved on phone") + (lastSync ? ` · ${lastSync}` : "")
                : (taglish ? "Offline" : "Offline") + (lastSync ? ` · ${lastSync}` : "")
              : pending > 0
                ? (taglish ? "I-sync " : "Sync ") + pending
                : "Online";

  const Icon = storageUnavailable || hasIssues
    ? AlertCircle
    : snapshot.connection === "OFFLINE" || snapshot.connection === "SERVER_UNREACHABLE"
      ? CloudOff
      : snapshot.connection === "AUTH_REQUIRED"
        ? LockKeyhole
        : isBusy
          ? Loader2
          : pending > 0
            ? RefreshCw
            : snapshot.connection === "ONLINE"
              ? CheckCircle2
              : Wifi;
  const color = storageUnavailable || hasIssues
    ? "text-destructive"
    : snapshot.connection === "OFFLINE" || snapshot.connection === "SERVER_UNREACHABLE" || pending > 0 || snapshot.connection === "AUTH_REQUIRED"
      ? "text-warning-ink"
      : "text-success";

  async function handleAction() {
    if (snapshot.connection === "AUTH_REQUIRED") {
      router.push("/login");
      return;
    }
    if (hasIssues || (archivedCopies.length > 0 && (pending === 0 || snapshot.connection === "OFFLINE"))) {
      setIssuesOpen(true);
      return;
    }
    await syncNow();
  }

  async function saveObservation(item: OutboxOperation) {
    if (!observation) { setRecoveryError(taglish ? "Piliin kung ano ang naobserbahan." : "Choose what was observed."); return; }
    if (observation === "SIGNS" && !signs.trim()) { setRecoveryError(taglish ? "Ilarawan ang napansing sintomas." : "Describe the signs noticed."); return; }
    if (!user?.farmId) { setRecoveryError(taglish ? "Mag-sign in para ayusin ang record na ito." : "Sign in to correct this record."); return; }
    setSavingRecovery(true);
    setRecoveryError("");
    try {
      await correctRejectedDeathObservation(item.operationId, user.userId, user.farmId, observation, signs);
    } catch {
      setRecoveryError(taglish ? "Hindi na-save ang pagbabago. Nasa device pa rin ang orihinal na record; subukan ulit." : "Could not save the correction. The original record remains on this device; try again.");
      setSavingRecovery(false);
      return;
    }
    setEditingId(null);
    setObservation("");
    setSigns("");
    setSavingRecovery(false);
    toast.success(taglish ? "Naka-save sa device ang pagbabago at ipapadala kapag nakakonekta." : "Correction saved on this device. It will send when connected.");
    void syncNow().catch(() => undefined);
  }

  async function retrySchedule(item: OutboxOperation) {
    if (!user?.farmId) return;
    setSavingRecovery(true);
    setRetryError("");
    try {
      await retryRejectedSchedulePermission(item.operationId, user.userId, user.farmId);
      toast.success(taglish ? "Ipinila muli ang schedule sa device na ito." : "Schedule queued again on this device.");
      void syncNow().catch(() => undefined);
    } catch {
      setRetryError(taglish ? "Hindi naipila muli. Nasa device pa rin ang record." : "Could not retry. The record is still on this device.");
    } finally {
      setSavingRecovery(false);
    }
  }

  async function archiveRecord(item: OutboxOperation) {
    if (!user?.farmId) return;
    setSavingRecovery(true);
    setRetryError("");
    try {
      if (canArchiveUnavailableBatchRecord(item)) await archiveUnavailableBatchRecord(item.operationId, user.userId, user.farmId);
      else if (item.entityType === "TASK_STATUS") await archiveRejectedTaskStatus(item.operationId, user.userId, user.farmId);
      else if (item.entityType === "DAILY_RECORD") await archiveDuplicateMeasurement(item.operationId, user.userId, user.farmId);
      else await archiveUnverifiableSchedule(item.operationId, user.userId, user.farmId);
      setArchiveCache({ scope: `${user.userId}:${user.farmId}`, items: await listArchivedCopies(user.userId, user.farmId) });
      setArchiveConfirmId(null);
      toast.success(taglish ? "Naka-save sa device ang kopya; hindi na ito ipapadala." : "A copy remains on this device; it will not be sent again.");
      void syncNow().catch(() => undefined);
    } catch {
      setRetryError(taglish ? "Hindi na-save ang desisyon. Nasa device pa rin ang record." : "Could not save the decision. The record remains on this device.");
    } finally {
      setSavingRecovery(false);
    }
  }

  const content = (
    <>
      <span className="relative flex size-4 items-center justify-center">
        <Icon className={cn("size-4", color, isBusy && "animate-spin")} aria-hidden="true" />
      </span>
      <span className={cn("max-w-[10rem] truncate", iconOnly ? "hidden" : compact && "hidden min-[390px]:inline max-w-[7rem]")}>{label}</span>
    </>
  );

  return (
    <>
      {handlerHistory ? <SyncSummary snapshot={snapshot} onReview={reviewIssues} /> : (
        <div className="flex items-center gap-1">
          {canAct ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleAction()}
              disabled={isBusy || (snapshot.connection === "OFFLINE" && !hasIssues && archivedCopies.length === 0)}
              className={cn(
                "min-h-11 max-w-full gap-2 rounded-full bg-background/95 text-xs shadow-[var(--shadow-interactive-lift)]",
                compact ? cn("min-w-11 justify-center px-2", !iconOnly && "min-[390px]:px-3") : "px-3"
              )}
              aria-label={label}
            >
              {content}
            </Button>
          ) : (
            <div
              className={cn(
                "flex min-h-11 max-w-full items-center gap-2 rounded-full text-xs",
                compact ? cn("min-w-11 justify-center px-2", !iconOnly && "min-[390px]:px-3") : "px-3"
              )}
              role="status"
              aria-label={label}
            >
              {content}
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="relative min-h-11 min-w-11 rounded-full"
            aria-label={t("sync.openHistory")}
            onClick={() => setHistoryOpen(true)}
          >
            <Bell className="size-4" aria-hidden="true" />
            {(pending > 0 || hasIssues) && <span className="absolute right-2 top-2 size-2 rounded-full bg-warning-ink" aria-hidden="true" />}
          </Button>
        </div>
      )}
      <SyncHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        snapshot={snapshot}
        onSyncNow={() => syncNow({ retryWaiting: true })}
        onReviewIssues={reviewIssues}
        hasArchivedCopies={archivedCopies.length > 0}
      />
      <Dialog open={issuesOpen} onOpenChange={setIssuesOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{hasIssues ? (taglish ? "Mga record na kailangang ayusin" : "Records needing attention") : (taglish ? "Mga naka-save na kopya" : "Saved copies")}</DialogTitle>
            <DialogDescription>
              {hasIssues ? (taglish ? "Naka-save pa rin ang mga record sa device na ito. Ipakita ang dahilan sa manager." : "These records remain on this device. Share the reason with your manager.") : (taglish ? "Naka-save sa device na ito ang mga kopya." : "These copies remain on this device.")}
            </DialogDescription>
          </DialogHeader>
          {hasIssues && <p className="text-sm text-muted-foreground">{taglish ? "Maaaring naghihintay din ang mga kasunod na record sa parehong batch hanggang maayos ito." : "Later records in the same batch may wait until this issue is resolved."}</p>}
          {retryError && <p role="alert" className="text-sm text-destructive">{retryError}</p>}
          <ul className="flex flex-col gap-3">
            {issues.map((item) => (
              <li key={item.operationId} className="rounded-md border p-3">
                <p className="font-medium">{item.entityType === "TASK_STATUS" && taglish ? "Pagbabago sa gawain" : (recordLabels[item.entityType] ?? "Record")} {displayText("· Batch")}{" "}{item.batchId}</p>
                {item.entityType === "TASK_STATUS" && <><p className="mt-1 text-sm">{taglish ? "Gawain" : "Task"} #{String(item.payload.taskId ?? "?")}</p>{typeof item.payload.note === "string" && item.payload.note.trim() && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{taglish ? "Mensahe" : "Message"}: {item.payload.note}</p>}</>}
                {item.entityType === "DAILY_RECORD" && measurementDetails(item, taglish).map((line, index) => <p key={index} className="mt-1 whitespace-pre-wrap break-words text-sm">{line}</p>)}
                {item.entityType === "VACCINATION_SCHEDULE" && <p className="mt-1 text-sm">{scheduleName(item)}</p>}
                {item.entityType === "VACCINATION_SCHEDULE" && scheduleSteps(item).length > 0 && <ul className="mt-1 list-inside list-disc text-sm text-muted-foreground">{scheduleSteps(item).map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}</ul>}
                <p className="mt-1 text-muted-foreground">{canArchiveUnavailableBatchRecord(item) ? (taglish ? "Hindi na magamit ng account na ito ang batch." : "This batch is no longer available to this account.") : canArchiveRejectedTaskStatus(item) ? (taglish ? "Hindi na mahanap o hindi na magamit ang gawaing ito." : "This task is no longer available.") : item.lastErrorMessage || (taglish ? "Kailangan ng review bago maipadala." : "This record needs review before it can be sent.")}</p>
                {item.entityType === "VACCINATION_SCHEDULE" && item.lastErrorMessage === "Only farm managers can sync selection sessions or vaccination schedules" && !canRetryRejectedSchedulePermission(item) && <p className="mt-2 text-sm">{taglish ? "Hindi matiyak kung nagbago na ang schedule. Mananatili ang record dito; ipasuri muna sa manager." : "This older schedule cannot be checked against the current schedule. It remains on this device; ask a manager to review it."}</p>}
                {canRetryRejectedSchedulePermission(item) && <Button type="button" variant="outline" className="mt-3 min-h-11" disabled={savingRecovery} onClick={() => void retrySchedule(item)}>{taglish ? "Subukang ipadala muli" : "Retry sending"}</Button>}
                {(canArchiveUnavailableBatchRecord(item) || canArchiveUnverifiableSchedule(item) || canArchiveRejectedTaskStatus(item) || canArchiveDuplicateMeasurement(item)) && (archiveConfirmId === item.operationId ? <div className="mt-3 space-y-2 rounded-lg bg-muted p-3 text-sm">
                  <p>{canArchiveUnavailableBatchRecord(item) ? (taglish ? "Mananatili ang kopya sa device na ito. Ititigil ang pagpapadala ng record na ito." : "Keep a copy on this device and stop sending this record.") : item.entityType === "TASK_STATUS" ? (taglish ? "Ipakita muna ang mensahe sa tagapamahala. Hindi ito maipapadala; mananatili ang kopya sa device at maaaring maipadala ang kasunod na mga tala." : "Show this message to your manager first. This update will not be sent; a copy stays on this device and later records may sync.") : item.entityType === "DAILY_RECORD" ? (taglish ? "Ipakita muna ang sukat na ito sa tagapamahala. Hindi ito maipapadala; mananatili ang kopya sa teleponong ito at maaaring maipadala ang mga kasunod na tala." : "Show this measurement to your manager first. It will not be sent; a copy stays on this phone and later records may sync.") : (taglish ? "Suriin muna sa manager ang kasalukuyang schedule. Ititigil ang pagpapadala ng request na ito, pero mananatili ang kopya sa device. Maaaring maipadala ang mga kasunod na record." : "Check the current schedule with your manager first. This request will not be sent again, but a copy stays on this device. Later records may then sync.")}</p>
                  <div className="flex flex-wrap gap-2"><Button type="button" className="min-h-11" disabled={savingRecovery} onClick={() => void archiveRecord(item)}>{taglish ? "Itigil ang pagpapadala" : "Stop sending this request"}</Button><Button type="button" variant="outline" className="min-h-11" onClick={() => setArchiveConfirmId(null)}>{taglish ? "Bumalik" : "Go back"}</Button></div>
                </div> : <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => setArchiveConfirmId(item.operationId)}>{taglish ? "Suriin ang opsyon" : "Review options"}</Button>)}
                {canCorrectRejectedDeathObservation(item) && (editingId === item.operationId ? <div className="mt-3 space-y-3">
                  <p className="text-sm">{taglish ? "Piliin ang naobserbahan. Mananatili ang bilang, petsa, at anumang note sa record." : "Choose what was observed. The count, date, and any existing notes will be kept."}</p>
                  <fieldset className="space-y-2"><legend className="font-semibold">{taglish ? "Ano ang naobserbahan?" : "What was observed?"}</legend>{([
                    ["SIGNS", taglish ? "May napansing sintomas" : "Signs noticed"],
                    ["NO_SIGNS", taglish ? "Walang napansing sintomas" : "No signs noticed"],
                    ["UNKNOWN", taglish ? "Hindi nakita / hindi alam" : "Not observed / unknown"],
                  ] as const).map(([value, text]) => <label key={value} className="flex min-h-11 items-center gap-2 rounded-lg border px-3"><input type="radio" name={`death-observation-${item.operationId}`} value={value} checked={observation === value} onChange={() => { setObservation(value); setRecoveryError(""); }} className="size-4 accent-primary" />{text}</label>)}</fieldset>
                  {observation === "SIGNS" && <label className="block space-y-1 text-sm font-semibold"><span>{taglish ? "Ilarawan ang sintomas" : "Describe the signs"}</span><Textarea aria-required="true" value={signs} onChange={(event) => setSigns(event.target.value)} rows={2} /></label>}
                  {recoveryError && <p role="alert" className="text-sm text-destructive">{recoveryError}</p>}
                  <div className="flex flex-wrap gap-2"><Button type="button" className="min-h-11" disabled={savingRecovery} onClick={() => void saveObservation(item)}>{savingRecovery ? (taglish ? "Sine-save…" : displayText("Saving…")) : (taglish ? "I-save at ipadala" : "Save and send")}</Button><Button type="button" variant="outline" className="min-h-11" disabled={savingRecovery} onClick={() => { setEditingId(null); setRecoveryError(""); }}>{taglish ? "Kanselahin" : "Cancel"}</Button></div>
                </div> : <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => { setEditingId(item.operationId); setObservation(""); setSigns(""); setRecoveryError(""); }}>{taglish ? "Idagdag ang obserbasyon" : "Add observation"}</Button>)}
              </li>
            ))}
          </ul>
          {archivedCopies.length > 0 && <details className="rounded-md border p-3 text-sm"><summary className="min-h-11 cursor-pointer font-semibold">{taglish ? "Mga kopyang hindi na ipapadala" : "Copies not being sent"} ({archivedCopies.length})</summary><ul className="divide-y">{archivedCopies.map((item) => <li key={item.operationId} className="py-2"><p className="font-medium">{item.entityType === "TASK_STATUS" ? `${taglish ? "Gawain" : "Task"} #${String(item.payload.taskId ?? "?")}` : item.entityType === "DAILY_RECORD" ? (taglish ? "Sukat" : "Measurement") : scheduleName(item)} · Batch {item.batchId}</p><p className="text-muted-foreground">{taglish ? "Naka-save sa device na ito." : "Saved on this device."}</p>{item.entityType === "TASK_STATUS" && typeof item.payload.note === "string" && item.payload.note.trim() && <p className="whitespace-pre-wrap break-words">{taglish ? "Mensahe" : "Message"}: {item.payload.note}</p>}{item.entityType === "DAILY_RECORD" && measurementDetails(item, taglish).map((line, index) => <p className="whitespace-pre-wrap break-words" key={index}>{line}</p>)}{item.entityType === "VACCINATION_SCHEDULE" && scheduleSteps(item).map((step, index) => <p className="text-muted-foreground" key={`${index}-${step}`}>{step}</p>)}</li>)}</ul></details>}
        </DialogContent>
      </Dialog>
    </>
  );
}
