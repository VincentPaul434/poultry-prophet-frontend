"use client";

import { useLocale } from "@/components/locale-provider";
import type { FarmInputLog } from "@/lib/types";

export function ProductSyncLabel({ status }: { status: FarmInputLog["syncStatus"] }) {
  const { t } = useLocale();
  if (status === "AUTH_REQUIRED") return <>{t("status.signInToSync")}</>;
  if (status === "CONFLICT" || status === "REJECTED") return <>{t("status.needsReview")}</>;
  return <>{t("record.pendingSync")}</>;
}
