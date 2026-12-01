"use client";

import { useAuth } from "@/lib/auth-context";
import { useEffect } from "react";
import { getNavigationBuildId } from "next/dist/client/navigation-build-id";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { useLocale } from "@/components/locale-provider";

function currentController(version: string) {
  const controller = navigator.serviceWorker.controller;
  if (!controller?.scriptURL) return null;
  const script = new URL(controller.scriptURL);
  return script.origin === window.location.origin && script.pathname === "/sw.js" && script.searchParams.get("version") === version ? controller : null;
}

export function ServiceWorkerRegistration() {
  const { user } = useAuth();
  const isHandler = user?.role === "HANDLER";
  const { t } = useLocale();
  const pathname = usePathname();
  useEffect(() => {
    if (!isHandler) return;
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
      currentController(version)?.postMessage({ type: "RETIRE_OLD_SHELL_CACHES", version });
    };
    window.addEventListener("focus", requestCacheRetirement);
    void navigator.serviceWorker.register(`/sw.js?version=${encodeURIComponent(version)}`, {
      scope: "/",
      updateViaCache: "none",
    }).then((registration) => {
      if (disposed || !registration) return;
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
    }).catch((error) => {
      // The browser can check the worker script on reload even when this
      // deployment already controls the page and is usable offline.
      if (!disposed && (navigator.onLine !== false || !currentController(version))) reportFailure(error);
    });
    return () => {
      disposed = true;
      window.removeEventListener("focus", requestCacheRetirement);
    };
  }, [isHandler, t]);

  useEffect(() => {
    if (!isHandler || !pathname || !/^\/batches\/[1-9]\d*(?:\/(?:data-entry|selection))?\/?$/.test(pathname) || !("serviceWorker" in navigator)) return;
    const version = getNavigationBuildId();
    if (!version) return;

    // Client navigation loads Next route data. A reload needs the full HTML
    // document for this path, with its own required assets.
    const prepareRoute = () => {
      if (navigator.onLine !== false) currentController(version)?.postMessage({ type: "PREPARE_VISITED_BATCH_ROUTE", version, path: pathname });
    };
    prepareRoute();
    navigator.serviceWorker.addEventListener("controllerchange", prepareRoute);
    window.addEventListener("online", prepareRoute);
    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", prepareRoute);
      window.removeEventListener("online", prepareRoute);
    };
  }, [isHandler, pathname]);
  return null;
}
