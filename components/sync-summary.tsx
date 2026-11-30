"use client";

import { AlertCircle, CheckCircle2, Clock3, CloudOff, Loader2, LockKeyhole, Wifi } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/components/locale-provider";
import { Button } from "@/components/ui/button";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { useAuth } from "@/lib/auth-context";
import type { SyncSnapshot } from "@/lib/offline-sync-provider";
import { cn } from "@/lib/utils";

function deliveryStatus(snapshot: SyncSnapshot, online: boolean, fil: boolean) {
  const queued = `${snapshot.pendingCount} ${fil ? "nakapila" : "queued"}`;
  if (!online || snapshot.connection === "OFFLINE" || snapshot.connection === "SERVER_UNREACHABLE") {
    const connection = !online || snapshot.connection === "OFFLINE" ? "Offline" : fil ? "Hindi maabot ang server" : "Server unavailable";
    return { Icon: CloudOff, label: snapshot.pendingCount ? `${connection} · ${queued}` : connection, color: "text-warning-ink" };
  }
  if (snapshot.connection === "SYNCING") {
    return { Icon: Loader2, label: fil ? "Ipinapadala…" : "Sending…", color: "text-muted-foreground" };
  }
  if (snapshot.pendingCount > 0) {
    const retrying = snapshot.items.some(item => item.status === "RETRY_WAIT");
    const retry = fil ? "Kusang susubukang muli" : "Retrying automatically";
    return { Icon: Clock3, label: retrying ? `${queued} · ${retry}` : queued, color: "text-warning-ink" };
  }
  if (snapshot.connection === "CHECKING") {
    return { Icon: Loader2, label: fil ? "Kumokonekta…" : "Connecting…", color: "text-muted-foreground" };
  }
  const latest = snapshot.history[0];
  if (!snapshot.items.length && latest?.status === "SYNCED" && latest.syncedAt) {
    const stamp = new Date(latest.syncedAt).toLocaleString(fil ? "fil-PH" : "en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return { Icon: CheckCircle2, label: `${fil ? "Huling naipadala" : "Last sent"} · ${stamp}`, color: "text-success" };
  }
  return { Icon: Wifi, label: "Online", color: "text-muted-foreground" };
}

export function SyncSummary({ snapshot, onReview }: { snapshot: SyncSnapshot; onReview: () => void }) {
  const { language, t } = useLocale();
  const { authRequired } = useAuth();
  const router = useRouter();
  const online = useNetworkStatus();
  const fil = language === "taglish";
  const signIn = authRequired || snapshot.connection === "AUTH_REQUIRED" || snapshot.items.some(item => item.status === "AUTH_REQUIRED");
  const issues = snapshot.items.filter(item => item.status === "CONFLICT" || item.status === "REJECTED").length;
  const actionClass = "h-auto min-h-11 max-w-full justify-start gap-2 whitespace-normal px-2 text-left text-xs";
  const needsAction = !snapshot.storageAvailable || signIn || issues > 0;

  if (needsAction) {
    return (
      <div role="status" className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
        {!snapshot.storageAvailable && <span className="flex items-center gap-2 text-destructive">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{t("status.offlineStorageUnavailable")} {fil ? "Suriin ang imbakan at subukang muli." : "Check device storage and retry."}</span>
        </span>}
        {signIn && <Button type="button" variant="outline" className={actionClass} onClick={() => router.push("/login")}>
          <LockKeyhole aria-hidden="true" />{fil ? "Mag-sign in para maipadala ang mga tala" : "Sign in to send records"}
        </Button>}
        {issues > 0 && <Button type="button" variant="outline" className={actionClass} onClick={onReview}>
          <AlertCircle className="text-destructive" aria-hidden="true" />
          {issues} {fil ? "kailangang ayusin" : issues === 1 ? "needs help" : "need help"} · {t("sync.reviewOutbox")}
        </Button>}
      </div>
    );
  }
  const { Icon, label, color } = deliveryStatus(snapshot, online, fil);
  return <span role="status" className={cn("flex min-w-0 items-center gap-2 text-xs font-medium", color)}>
    <Icon className={cn("size-4 shrink-0", Icon === Loader2 && "motion-safe:animate-spin")} aria-hidden="true" />{label}
  </span>;
}
