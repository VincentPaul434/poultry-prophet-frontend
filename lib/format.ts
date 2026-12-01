// Small presentation helpers shared across pages.

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  // Date-only API values (YYYY-MM-DD) are parsed as UTC by JavaScript. Create
  // them as local dates instead so users west of UTC do not see the previous
  // calendar day.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? new Date(`${iso}T00:00:00`)
    : new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatScore(value: number | null | undefined, digits = 1): string {
  if (value == null || Number.isNaN(value)) return "—";
  return value.toFixed(digits);
}

// Tailwind text colour band for a 0–100 score (red → amber → green).
export function scoreColor(value: number | null | undefined): string {
  if (value == null) return "text-muted-foreground";
  if (value >= 70) return "text-success";
  if (value >= 50) return "text-warning-ink";
  return "text-destructive";
}

export function todayIso(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** Shift a calendar date without converting local midnight to a different UTC day. */
export function shiftCalendarDate(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

/** Batch age follows calendar dates in the Philippines, starting on day zero. */
export function farmBatchAgeDays(hatchDate: string, asOf = todayIso()) {
  const age = (Date.parse(asOf) - Date.parse(hatchDate)) / 86_400_000;
  return Number.isFinite(age) ? Math.max(0, Math.floor(age)) : 0;
}

export function currentBatchStage<T extends { hatchDate?: string | null; startDate: string; stageName: string }>(batch: T): T {
  const hatchDate = batch.hatchDate ?? batch.startDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hatchDate) || !Number.isFinite(Date.parse(hatchDate))) return batch;
  const age = farmBatchAgeDays(hatchDate);
  const stageName = age <= 30 ? "brooding" : age <= 120 ? "ranging" : "pre-conditioning";
  return batch.stageName === stageName ? batch : { ...batch, stageName };
}

export function isFutureDate(value: string | null | undefined): boolean {
  return !!value && value > todayIso();
}

export const QUALITY_RATINGS = [
  { value: "C", label: "C" },
  { value: "B", label: "B" },
  { value: "B_PLUS", label: "B+" },
  { value: "A", label: "A" },
  { value: "A_PLUS", label: "A+" },
  { value: "A_PLUS_PLUS", label: "A++" },
] as const;

export const HEALTH_EVENTS = [
  { value: "NONE", label: "None" },
  { value: "ROUTINE", label: "Routine" },
  { value: "MINOR", label: "Minor" },
  { value: "MODERATE", label: "Moderate" },
  { value: "MAJOR", label: "Major" },
] as const;
