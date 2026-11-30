"use client";

import { withAuthLock } from "./api-client";
import { getSessionScope, isAuthRequired, isRefreshUncertain } from "./auth-storage";
import { setBackgroundSession } from "./offline-db";

type SyncRegistration = ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };
const TAG = "poultry-prophet-outbox-v1";

/** Best-effort registration never discards a record if the browser cannot run it. */
export async function registerBackgroundSync(scope: string | null) {
  if (!scope || typeof navigator === "undefined" || !navigator.serviceWorker || !navigator.locks?.request) return false;
  try {
    const registration = await Promise.race([
      navigator.serviceWorker.ready as Promise<SyncRegistration>,
      new Promise<null>(resolve => setTimeout(() => resolve(null), 2000)),
    ]);
    if (!registration?.sync) return false;
    const value: unknown = JSON.parse(scope);
    if (!Array.isArray(value) || value.length !== 3 || typeof value[0] !== "string"
        || !Number.isSafeInteger(value[1]) || !Number.isSafeInteger(value[2])) return false;
    const enabled = await withAuthLock(async () => {
      if (getSessionScope() !== scope || isAuthRequired() || isRefreshUncertain()) return false;
      await setBackgroundSession({ sessionId: value[0], userId: value[1], farmId: value[2] });
      return true;
    });
    if (!enabled) return false;
    await registration.sync.register(TAG);
    return true;
  } catch {
    return false;
  }
}
