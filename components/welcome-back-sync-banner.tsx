"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, X } from "lucide-react";
import { useLocale } from "@/components/locale-provider";
import { useOfflineSync } from "@/lib/offline-sync-provider";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";

function latestSyncedAt(values: Array<{ syncedAt?: string }>) {
  return values
    .map((entry) => entry.syncedAt)
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null;
}

const SESSION_STARTED_AT = Date.now();

function readSeenSync(storageKey: string | null) {
  if (!storageKey || typeof window === "undefined") return null;
  try { return window.localStorage.getItem(storageKey); } catch { return null; }
}

export function WelcomeBackSyncBanner() {
  const { snapshot } = useOfflineSync();
  const { user, authRequired } = useAuth();
  const { t, language } = useLocale();
  const [dismissed, setDismissed] = useState<{ scope: string | null; value: string | null }>({ scope: null, value: null });
  const scope = user?.farmId ? `${user.userId}:${user.farmId}` : null;
  const storageKey = scope ? `pp-welcome-sync-seen:${scope}` : null;
  const storedLastSeenSync = readSeenSync(storageKey);
  const lastSeenSync = dismissed.scope === scope ? dismissed.value : storedLastSeenSync;

  const syncedWhileAway = useMemo(() => {
    const sessionStarted = SESSION_STARTED_AT;
    const baseline = lastSeenSync ? Date.parse(lastSeenSync) : Number.POSITIVE_INFINITY;
    return snapshot.history.filter((entry) => {
      if (entry.status !== "SYNCED" || !entry.syncedAt) return false;
      const syncedAt = Date.parse(entry.syncedAt);
      return Number.isFinite(syncedAt) && syncedAt < sessionStarted && syncedAt > baseline && Date.parse(entry.queuedAt) < sessionStarted;
    });
  }, [lastSeenSync, snapshot.history]);

  // A first visit has no previous session marker. Establish one from existing
  // history so old records do not produce a misleading welcome message.
  useEffect(() => {
    if (!storageKey || storedLastSeenSync !== null || snapshot.history.length === 0) return;
    const latest = latestSyncedAt(snapshot.history.filter((entry) => entry.status === "SYNCED"));
    if (!latest) return;
    try {
      window.localStorage.setItem(storageKey, latest);
    } catch { /* The banner is optional when storage is unavailable. */ }
  }, [snapshot.history, storageKey, storedLastSeenSync]);

  // Older confirmations cannot describe the outcome of records still on this device.
  if (authRequired || snapshot.connection !== "ONLINE" || !snapshot.storageAvailable
    || snapshot.items.length > 0 || !storageKey || syncedWhileAway.length === 0) return null;

  const latest = latestSyncedAt(syncedWhileAway);
  const message = syncedWhileAway.length === 1
    ? t("sync.welcomeBackSingle")
    : t("sync.welcomeBackMultiple").replace("{count}", String(syncedWhileAway.length));

  function dismiss() {
    if (!storageKey || !latest) return;
    try { window.localStorage.setItem(storageKey, latest); } catch { /* Keep the banner visible for this session. */ }
    setDismissed({ scope, value: latest });
  }

  return (
    <div className="mb-3 flex items-start gap-3 rounded-xl border border-success-border bg-success-muted px-3 py-2.5 text-sm text-success" role="status" aria-live="polite">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1"><strong>{t("sync.welcomeBack")}.</strong> {message}</p>
      <Button type="button" variant="ghost" size="icon-sm" className="-mr-1 -mt-1 min-h-11 min-w-11 shrink-0 text-success hover:bg-success/10 hover:text-success" aria-label={language === "taglish" ? t("sync.dismissWelcome") : t("sync.dismissWelcome")} onClick={dismiss}>
        <X className="size-4" aria-hidden="true" />
      </Button>
    </div>
  );
}
