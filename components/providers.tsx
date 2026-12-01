"use client";

import { useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/lib/auth-context";
import { makeQueryClient } from "@/lib/query-client";
import { LocaleProvider } from "@/components/locale-provider";
import { OfflineSyncProvider } from "@/lib/offline-sync-provider";
import { ServiceWorkerRegistration } from "@/components/service-worker-registration";
import { TooltipProvider } from "@/components/ui/tooltip";

export function Providers({ children }: { children: ReactNode }) {
  // useState ensures one QueryClient per browser session (survives re-renders,
  // not shared across requests on the server).
  const [queryClient] = useState(makeQueryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} themes={["light", "dark"]}>
        <LocaleProvider>
          <AuthProvider>
            <TooltipProvider><OfflineSyncProvider>{children}</OfflineSyncProvider></TooltipProvider>
            <ServiceWorkerRegistration />
          </AuthProvider>
        </LocaleProvider>
        <Toaster
          richColors
          position="top-right"
          mobileOffset={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 88px)", top: "16px", left: "16px", right: "16px" }}
        />
      </ThemeProvider>
      {process.env.NODE_ENV === "development" && (
        <div className="hidden md:block">
          <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-left" />
        </div>
      )}
    </QueryClientProvider>
  );
}
