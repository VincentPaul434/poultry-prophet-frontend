"use client";

import { WifiOff } from "lucide-react";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { useAuth } from "@/lib/auth-context";
import { useLocale } from "@/components/locale-provider";

export function NetworkStatusBanner() {
  const isOnline = useNetworkStatus();
  const { display, t } = useLocale();
  const { isManager } = useAuth();

  if (isOnline) return null;

  return (
    <div
      className="mt-3 mb-4 flex items-center gap-2 rounded-xl border border-warning-border bg-warning-muted px-3 py-2 text-xs text-warning-ink"
      role="status"
      aria-live="polite"
    >
      <WifiOff className="size-4 shrink-0" aria-hidden="true" />
      <span><strong>{t("status.offlineTitle")}</strong> {isManager ? display("Reconnect to save changes.") : t("status.offlineHint")}</span>
    </div>
  );
}
