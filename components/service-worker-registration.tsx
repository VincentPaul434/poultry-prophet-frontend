"use client";

import { useEffect } from "react";
import { getNavigationBuildId } from "next/dist/client/navigation-build-id";
import { toast } from "sonner";
import { useLocale } from "@/components/locale-provider";

export function ServiceWorkerRegistration() {
  const { t } = useLocale();
  useEffect(() => {
    let failureReported = false;
    let refreshReported = false;
    let preparationReported = false;
    let disposed = false;
    const reportFailure = (error?: unknown) => {
      if (failureReported) return;
      failureReported = true;
      console.error("Poultry Prophet offline app setup failed.", error);
      toast.error(t("status.offlineSetupFailed"), {
        description: t("status.offlineSetupHint"),
      });
    };

    if (!("serviceWorker" in navigator)) {
      reportFailure(new Error("Service workers are not supported in this browser."));
      return;
    }

    // Never let a worker from an older production run mask the current local
    // development bundle. This is especially important for UI work because
    // static Next.js assets are cache-first in the offline shell.
    if (process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_ENABLE_OFFLINE !== "true") {
      void navigator.serviceWorker.getRegistrations().then(async (registrations) => {
        await Promise.all(registrations.filter((registration) => {
          const worker = registration.active ?? registration.waiting ?? registration.installing;
          if (!worker || registration.scope !== `${window.location.origin}/`) return false;
          const script = new URL(worker.scriptURL);
          return script.origin === window.location.origin && script.pathname === "/sw.js";
        }).map((registration) => registration.unregister()));
        // Unregistering affects future navigation. Existing controlled pages
        // can still be open, so their deployment caches must remain available.
        // Neither development cleanup nor updates may clear the record outbox.
      }).catch(reportFailure);
      return;
    }

    // Next initializes this with the deployment ID (when configured) or build ID
    // before hydration. Changing the script URL installs a fresh cache per build.
    const version = getNavigationBuildId();
    if (!version) {
      reportFailure(new Error("The app deployment identifier is unavailable."));
      return;
    }

    const requestCacheRetirement = () => {
      const controller = navigator.serviceWorker.controller;
      if (!controller?.scriptURL || new URL(controller.scriptURL).searchParams.get("version") !== version) return;
      controller.postMessage({ type: "RETIRE_OLD_SHELL_CACHES", version });
    };
    window.addEventListener("focus", requestCacheRetirement);
    void navigator.serviceWorker.register(`/sw.js?version=${encodeURIComponent(version)}`, {
      scope: "/",
      updateViaCache: "none",
    }).then((registration) => {
      requestCacheRetirement();
      const reportIncompletePreparation = async (worker: ServiceWorker | null) => {
        if (!worker || disposed || preparationReported || !window.caches) return;
        if (new URL(worker.scriptURL).searchParams.get("version") !== version) return;
        if (worker.state !== "installed" && worker.state !== "activated") return;
        let complete = false;
        try {
          const cache = await window.caches.open(`poultry-prophet-shell-${version}`);
          const response = await cache.match("/.offline-preparation-status");
          complete = response != null && (await response.json()).complete === true;
        } catch { /* A missing or inaccessible status is not proof of readiness. */ }
        if (disposed || preparationReported || complete) return;
        preparationReported = true;
        toast.error(t("status.offlinePagesIncomplete"), {
          id: "offline-pages-incomplete",
          description: t("status.offlinePagesIncompleteHint"),
          duration: 10_000,
        });
      };
      const reportRefreshNeeded = () => {
        if (disposed || refreshReported || navigator.serviceWorker.controller || !registration.active) return;
        refreshReported = true;
        toast.info(t("status.offlineRefreshRequired"), {
          description: t("status.offlineRefreshHint"),
          duration: 8_000,
          position: "bottom-center",
          closeButton: true,
          style: { pointerEvents: "none" },
          classNames: { closeButton: "!pointer-events-auto" },
        });
      };
      reportRefreshNeeded();
      void reportIncompletePreparation(registration.waiting ?? registration.active);
      const watchInstall = () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed" || worker.state === "activated") void reportIncompletePreparation(worker);
          if (worker.state === "activated") reportRefreshNeeded();
          if (worker.state === "redundant" && !registration.active) {
            reportFailure(new Error("The offline app shell could not be cached."));
          }
        });
      };
      watchInstall();
      registration.addEventListener("updatefound", watchInstall);
    }).catch(reportFailure);
    return () => {
      disposed = true;
      window.removeEventListener("focus", requestCacheRetirement);
    };
  }, [t]);
  return null;
}
