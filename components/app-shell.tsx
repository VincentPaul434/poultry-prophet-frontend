"use client";

import { useLocale as useDisplayLocale } from "@/components/locale-provider";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, ChevronDown, ChevronUp, ClipboardList, Egg, History, LayoutDashboard, LineChart, LogOut, MoreHorizontal, Package, Plus, Settings, UserCircle2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth-context";
import { useFarmAlerts, useFarmAlertSummary } from "@/hooks/use-analytics";
import { useIncubationAttention } from "@/hooks/use-incubation-attention";
import { useTaskSummary } from "@/hooks/use-operations";
import { useFarmRealtime } from "@/hooks/use-farm-realtime";
import { useFarm } from "@/hooks/use-farm";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { useReleaseVersion } from "@/hooks/use-version";
import { getFarmDisplayName } from "@/lib/farm-display";
import { getBatchIdFromPathname, getLoggingHref, getLoggingOriginForPathname, LOGGING_ORIGINS } from "@/lib/logging-navigation";
import { cn } from "@/lib/utils";
import { useLocale } from "@/components/locale-provider";
import type { TranslationKey } from "@/lib/i18n";
import { NetworkStatusBanner } from "@/components/network-status-banner";
import { SyncStatusIndicator } from "@/components/sync-status-indicator";
import { DataRefreshControl } from "@/components/data-refresh-control";
import { SyncReadinessBanner } from "@/components/sync-readiness-banner";
import { WelcomeBackSyncBanner } from "@/components/welcome-back-sync-banner";
import { MobileAppHeader } from "@/components/mobile-app-header";
import { PoultryProphetMark } from "@/components/poultry-prophet-mark";
import { RecordBatchPicker } from "@/components/record-batch-picker";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type NavItem = { href: string; labelKey: TranslationKey; icon: typeof LayoutDashboard; managerOnly?: boolean };

const NAV: NavItem[] = [
  { href: "/dashboard", labelKey: "nav.home", icon: LayoutDashboard },
  { href: "/alerts", labelKey: "nav.alerts", icon: Bell },
  { href: "/incubation", labelKey: "nav.incubation", icon: Egg },
  { href: "/tasks", labelKey: "nav.tasks", icon: ClipboardList },
  { href: "/inputs", labelKey: "nav.products", icon: Package, managerOnly: true },
  { href: "/operations", labelKey: "nav.analytics", icon: LineChart, managerOnly: true },
];

const ALERT_SEEN_EVENT = "pp-batch-alerts-seen";

function subscribeToSeenAlerts(listener: () => void) {
  window.addEventListener(ALERT_SEEN_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(ALERT_SEEN_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

function readSeenAlertIds(value: string) {
  try {
    const ids: unknown = JSON.parse(value || "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id): id is number => Number.isSafeInteger(id)) : []);
  } catch {
    return new Set<number>();
  }
}

function initials(name: string | undefined) {
  if (!name) return "?";
  return name
    .split(" ")
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { display: displayText } = useDisplayLocale();
  const pathname = usePathname();
  const { user, logout, authRequired } = useAuth();
  const { t } = useLocale();
  useFarmRealtime();
  const { data: activeAlerts } = useFarmAlerts(true, !!user && !authRequired);
  const { data: alertSummary } = useFarmAlertSummary(!!user && !authRequired);
  const { data: incubationAttention } = useIncubationAttention(!!user && !authRequired);
  const previousAlerts = useRef<{ farmId: number | null; ids: Set<number> } | null>(null);
  const farm = useFarm(!!user && user.farmId != null);
  const isOnline = useNetworkStatus();
  const release = useReleaseVersion(!!user);
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [handlerHistoryOpen, setHandlerHistoryOpen] = useState(false);
  const isHandler = user?.role === "HANDLER";
  const [profileOpen, setProfileOpen] = useState(false);
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const seenKey = user?.farmId == null ? null : `pp-seen-alerts:${user.userId}:${user.farmId}`;
  const seenValue = useSyncExternalStore(subscribeToSeenAlerts, () => {
    try { return seenKey ? window.localStorage.getItem(seenKey) ?? "" : ""; }
    catch { return ""; }
  }, () => "");
  const seenAlerts = readSeenAlertIds(seenValue);
  const alerts = Array.isArray(activeAlerts) ? activeAlerts : [];
  const alreadySeen = alerts.filter(alert => seenAlerts.has(alert.id)).length;
  const unread = authRequired ? 0 : Math.max(0, (alertSummary?.activeTotal ?? alerts.length) - alreadySeen) + (incubationAttention?.length ?? 0);
  const { data: workSummary } = useTaskSummary({ kind: "WORK" }, Boolean(user?.farmId && !authRequired));
  const openWork = authRequired ? 0 : workSummary?.open ?? 0;

  useEffect(() => {
    const batchId = getBatchIdFromPathname(pathname);
    if (!seenKey || authRequired || batchId == null || pathname !== `/batches/${batchId}` || !Array.isArray(activeAlerts)) return;
    const ids = readSeenAlertIds(seenValue);
    const unseenForThisBatch = activeAlerts.filter(alert => String(alert.batchId) === String(batchId) && !ids.has(alert.id));
    if (!unseenForThisBatch.length) return;
    for (const alert of unseenForThisBatch) ids.add(alert.id);
    try {
      window.localStorage.setItem(seenKey, JSON.stringify([...ids].slice(-1000)));
      window.dispatchEvent(new Event(ALERT_SEEN_EVENT));
    } catch {
      // Alert records and acknowledgement remain available where storage is restricted.
    }
  }, [activeAlerts, authRequired, pathname, seenKey, seenValue]);
  const isDashboardRoute = pathname === "/dashboard";

  useEffect(() => {
    if (!Array.isArray(activeAlerts) || user?.farmId == null) return;

    const farmId = user.farmId;
    const previous = previousAlerts.current;
    const currentIds = new Set(activeAlerts.map((alert) => alert.id));
    previousAlerts.current = { farmId, ids: currentIds };

    if (!previous || previous.farmId !== farmId || user.role !== "MANAGER") return;

    for (const alert of activeAlerts) {
      if (
        previous.ids.has(alert.id) ||
        (alert.indicatorType !== "HEALTH_DEATH" && alert.indicatorType !== "ACCIDENTAL_DEATH" && alert.indicatorType !== "MORTALITY")
      ) {
        continue;
      }

      const count = alert.deathCount ?? 0;
      const label = alert.indicatorType === "ACCIDENTAL_DEATH"
        ? `${count} accidental death${count === 1 ? "" : "s"}`
        : `${count} bird${count === 1 ? "" : "s"} died`;
      const description = [alert.batchName, alert.handlerName, alert.cause]
        .filter(Boolean)
        .join(" · ");
      const notify = alert.severity === "CRITICAL" ? toast.error : toast.warning;
      notify(description ? `${label} · ${description}` : label, { id: `alert-${alert.id}` });
    }
  }, [activeAlerts, user?.farmId, user?.role]);

  useEffect(() => {
    contentScrollRef.current?.scrollTo({
      top: 0,
      left: 0,
      behavior: "auto",
    });
  }, [pathname]);

  const farmName = getFarmDisplayName({
    farm: farm.data,
    farmId: user?.farmId,
    isError: farm.isError,
    authRequired,
    offline: !isOnline,
    offlineLabel: t("farm.offlineNotSaved"),
  });
  const frontendVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.1.0-validation";
  const frontendEnvironment = process.env.NEXT_PUBLIC_APP_ENVIRONMENT ?? "local";
  const backendEnvironment = release.data?.environment ?? frontendEnvironment;
  const compatibilityMismatch = Boolean(
    release.data?.compatibleFrontendVersion &&
      release.data.compatibleFrontendVersion !== frontendVersion
  );

  return (
    <SidebarProvider className="h-dvh min-h-0 overflow-hidden md:h-screen">
      <Sidebar data-testid="desktop-app-sidebar" className="border-0">
        <SidebarHeader className="gap-0 border-b border-sidebar-border px-4 py-5">
          <div data-testid="desktop-farm-context" className="flex min-w-0 items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-sidebar-primary text-sidebar-primary-foreground shadow-sm">
              <PoultryProphetMark className="h-6 w-5" tone="light" />
            </div>
            <div className="min-w-0 flex-1">
              <p title={farmName} className="line-clamp-2 wrap-anywhere text-base leading-tight font-semibold tracking-tight text-sidebar-foreground">
                {farmName}
              </p>
              <p className="mt-0.5 truncate text-xs font-medium text-sidebar-foreground/60">
                {user?.role === "MANAGER" ? t("role.manager") : t("role.handler")}
              </p>
            </div>
          </div>
        </SidebarHeader>

        <SidebarContent className="py-1">
          <nav data-testid="desktop-primary-navigation" aria-label={displayText("Primary navigation")} className="px-3 py-4">
            <SidebarGroup className="p-0">
              <SidebarGroupLabel className="h-7 px-3 text-xs font-semibold uppercase tracking-[0.12em] text-sidebar-foreground/55">{displayText("Navigation")}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu className="gap-1.5">
                  {NAV.filter((item) => item.managerOnly !== true || user?.role === "MANAGER").map(({ href, labelKey, icon: Icon }) => {
                    const active = pathname === href || pathname.startsWith(`${href}/`);
                    const badge = href === "/alerts" ? unread : href === "/tasks" ? openWork : 0;
                    const label = t(labelKey);

                    return (
                      <SidebarMenuItem key={href}>
                        <SidebarMenuButton
                          render={<Link href={href} aria-current={active ? "page" : undefined} />}
                          isActive={active}
                          size="lg"
                          className="min-h-11 rounded-xl px-3 text-sm font-medium text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground data-active:!bg-sidebar-primary/10 data-active:!font-semibold data-active:!text-sidebar-primary [&_svg]:size-[18px]"
                          tooltip={label}
                        >
                          <Icon aria-hidden="true" />
                          <span>{label}</span>
                        </SidebarMenuButton>
                        {badge > 0 && (
                          <SidebarMenuBadge data-testid={`${href.slice(1)}-nav-badge`} className="right-3 top-3 rounded-full bg-destructive px-1.5 text-xs font-bold text-destructive-foreground peer-data-active/menu-button:text-destructive-foreground">
                            {badge > 99 ? "99+" : badge}
                          </SidebarMenuBadge>
                        )}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </nav>
        </SidebarContent>

        <SidebarFooter className="gap-1 border-t border-sidebar-border px-3 py-4">
          <DropdownMenu open={accountMenuOpen} onOpenChange={setAccountMenuOpen}>
            <DropdownMenuTrigger
              render={<Button type="button" variant="ghost" aria-label={displayText("Open account menu")} />}
              className="flex h-auto min-h-12 w-full items-center gap-3 rounded-xl bg-sidebar-accent/70 px-3 py-2.5 text-left outline-hidden transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            >
              <Avatar className="size-9 shrink-0 ring-1 ring-sidebar-primary/30">
                <AvatarFallback className="bg-sidebar-primary/20 text-xs font-bold text-sidebar-primary">
                  {initials(user?.fullName)}
                </AvatarFallback>
              </Avatar>
              <span className="min-w-0 flex-1">
                <span title={user?.fullName} className="line-clamp-2 whitespace-normal wrap-anywhere text-sm leading-tight font-semibold text-sidebar-foreground">
                  {user?.fullName}
                </span>
                <span title={user?.email} className="block truncate text-xs text-sidebar-foreground/50">
                  {user?.email}
                </span>
              </span>
              {accountMenuOpen ? (
                <ChevronUp className="size-4 shrink-0 text-sidebar-foreground/60" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-4 shrink-0 text-sidebar-foreground/60" aria-hidden="true" />
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-56">
              <DropdownMenuItem render={<Link href="/settings" />}>
                <Settings className="size-4" aria-hidden="true" />
                {displayText("Settings")}</DropdownMenuItem>
              {isHandler && <DropdownMenuItem onClick={() => setHandlerHistoryOpen(true)}>
                <History className="size-4" aria-hidden="true" />{t("sync.history")}
              </DropdownMenuItem>}
              <DropdownMenuItem variant="destructive" onClick={() => setLogoutDialogOpen(true)}>
                <LogOut className="size-4" aria-hidden="true" />
                {displayText("Sign out")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarFooter>
      </Sidebar>

      <Dialog open={logoutDialogOpen} onOpenChange={setLogoutDialogOpen}>
        <DialogContent
          className="sm:max-w-md"
          initialFocus={() => document.getElementById("logout-cancel")}
        >
          <DialogHeader>
            <DialogTitle>{displayText("Sign out?")}</DialogTitle>
            <DialogDescription>
              {displayText("You will need to sign in again to access your farm data.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose
              render={<Button id="logout-cancel" variant="outline" />}
            >
              {displayText("Cancel")}</DialogClose>
            <Button variant="destructive" onClick={logout}>
              {displayText("Sign out")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <HandlerProfileSheet
        open={profileOpen}
        onOpenChange={setProfileOpen}
        user={user}
        onHistory={() => { setProfileOpen(false); setHandlerHistoryOpen(true); }}
        onSignOut={() => {
          setProfileOpen(false);
          setLogoutDialogOpen(true);
        }}
      />

      <SidebarInset className="flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden">
        <MobileAppHeader
          farmName={farmName}
          roleLabel={user?.role === "MANAGER" ? t("role.manager") : t("role.handler")}
          isManager={user?.role === "MANAGER"}
          fullName={user?.fullName}
          onProfileClick={() => setProfileOpen(true)}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className={cn("shrink-0 px-4 sm:px-6 lg:px-8 xl:px-10", pathname === "/tasks" ? "pt-0" : "pt-3")}>
            <NetworkStatusBanner />
            <div aria-label={displayText("Page tools")} className="mb-2 flex min-w-0 flex-wrap items-center gap-x-3">
              <div className="min-w-0">{backendEnvironment === "local" || backendEnvironment === "validation" ? <span className="inline-flex rounded-full bg-muted px-3 py-1.5 text-sm font-medium text-muted-foreground">{backendEnvironment === "local" ? "Local preview" : "Test environment"}</span> : null}</div>
              <div className="ml-auto flex min-w-0 max-w-full items-center gap-1">
                {isHandler ? (
                  <SyncStatusIndicator handlerHistory={{ open: handlerHistoryOpen, onOpenChange: setHandlerHistoryOpen }} />
                ) : (
                  <span className="hidden md:inline-flex"><SyncStatusIndicator /></span>
                )}
                <DataRefreshControl />
              </div>
            </div>
            <SyncReadinessBanner />
            <WelcomeBackSyncBanner />
            {compatibilityMismatch && (
              <div className="mt-3 mb-6 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive md:mt-0" role="alert">
                {displayText("Frontend/backend version mismatch. Frontend")}{" "}{frontendVersion}{displayText("; backend expects")}{" "}{" "}{release.data?.compatibleFrontendVersion}.
              </div>
            )}
          </div>
          <div
            ref={contentScrollRef}
            data-testid={isDashboardRoute ? "dashboard-scroll-container" : undefined}
            className={cn(
              "safe-pb min-h-0 min-w-0 flex-1 overflow-y-auto",
              isDashboardRoute
                ? "px-4 pb-4 pt-0 sm:px-6 sm:pb-6 md:p-6 lg:p-8 xl:p-10"
                : "p-4 sm:p-6 md:pb-6 lg:p-8 xl:p-10",
            )}
          >
            {children}

          </div>
        </div>
        <MobileBottomNav isManager={user?.role === "MANAGER"} unread={unread} openWork={openWork} />
      </SidebarInset>
    </SidebarProvider>
  );
}

type MobileNavItem = {
  href: string;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
};

function MobileBottomNav({ isManager, unread, openWork }: { isManager: boolean; unread: number; openWork: number }) {
  const { display: displayText } = useDisplayLocale();
  const pathname = usePathname();
  const router = useRouter();
  const { toggleSidebar } = useSidebar();
  const { t } = useLocale();
  const [recordOpen, setRecordOpen] = useState(false);
  const currentBatchId = getBatchIdFromPathname(pathname);
  const loggingOrigin = getLoggingOriginForPathname(pathname);
  const isLoggingPage = currentBatchId != null && pathname.startsWith(`/batches/${currentBatchId}/data-entry`);
  // Managers do not use the handler quick-log sheet. For handlers, fetch the
  // batch list only when the sheet is open instead of polling it globally from
  // every mounted application shell.

  function openRecord() {
    if (currentBatchId != null) {
      if (isLoggingPage) {
        const recordSection = document.getElementById("record-event") ?? document.getElementById("log-event");
        recordSection?.scrollIntoView({ behavior: "smooth", block: "start" });
        (recordSection?.querySelector("button") as HTMLButtonElement | null)?.focus({ preventScroll: true });
      } else {
        router.push(getLoggingHref(currentBatchId, LOGGING_ORIGINS.batch, true));
      }
      return;
    }
    setRecordOpen(true);
  }

  const items: MobileNavItem[] = isManager
    ? [
        { href: "/dashboard", labelKey: "nav.home", icon: LayoutDashboard },
        { href: "/alerts", labelKey: "nav.alerts", icon: Bell },
        { href: "/operations", labelKey: "nav.analytics", icon: LineChart },
      ]
    : [
        { href: "/dashboard", labelKey: "nav.home", icon: LayoutDashboard },
        { href: "/tasks", labelKey: "nav.tasks", icon: ClipboardList },
        { href: "/incubation", labelKey: "nav.incubation", icon: Egg },
        { href: "/alerts", labelKey: "nav.alerts", icon: Bell },
      ];

  return (
    <>
      <nav
        aria-label={displayText("Mobile navigation")}
        className="fixed inset-x-0 bottom-0 z-40 bg-card/95 shadow-[var(--shadow-mobile-dock)] backdrop-blur md:hidden"
      >
        <div className={cn("safe-nav-pb mx-auto grid max-w-lg items-center gap-0.5 px-1 pt-2 min-[375px]:gap-1 min-[375px]:px-2", isManager ? "grid-cols-4" : "grid-cols-5")}>
          {items.slice(0, 2).map((item) => <MobileNavLink key={item.href} item={item} pathname={pathname} unread={item.href === "/alerts" ? unread : item.href === "/tasks" ? openWork : 0} />)}

          {!isManager && (
            <Button
              type="button"
              size="lg"
              onClick={openRecord}
              className="-mt-6 flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-2xl bg-primary px-1 text-primary-foreground shadow-lg shadow-primary/25 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/60"
              aria-label={t("record.title")}
            >
              <Plus className="size-6" aria-hidden="true" />
              <span className="max-w-full truncate text-[11px] font-bold">{t("nav.record")}</span>
            </Button>
          )}

          {items.slice(2).map((item) => <MobileNavLink key={item.href} item={item} pathname={pathname} unread={item.href === "/alerts" ? unread : item.href === "/tasks" ? openWork : 0} />)}

          {isManager ? (
            <Button
              type="button"
              variant="ghost"
              onClick={toggleSidebar}
              className="flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/60"
              aria-label={displayText("Open more navigation options")}
            >
              <MoreHorizontal className="size-5" aria-hidden="true" />
              <span className="text-xs font-semibold">{t("nav.more")}</span>
            </Button>
          ) : null}
        </div>
      </nav>

      {!isManager && <RecordBatchPicker open={recordOpen} onOpenChange={setRecordOpen} origin={loggingOrigin} />}
    </>
  );
}

function HandlerProfileSheet({
  open,
  onOpenChange,
  user,
  onHistory,
  onSignOut,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: ReturnType<typeof useAuth>["user"];
  onHistory: () => void;
  onSignOut: () => void;
}) {
  const { display: displayText, t } = useLocale();
  if (!user || user.role !== "HANDLER") return null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[min(88vw,22rem)] p-0">
        <SheetHeader className="px-5 py-6 pr-12">
          <div className="flex items-center gap-3">
            <Avatar className="size-11 ring-2 ring-primary/20">
              <AvatarFallback className="bg-primary/15 font-bold text-primary">{initials(user.fullName)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <SheetTitle className="truncate">{user.fullName}</SheetTitle>
              <SheetDescription>{displayText("Handler ·")}{" "}{user.email}</SheetDescription>
            </div>
          </div>
        </SheetHeader>
        <div className="space-y-2 p-4">
          <Link
            href="/settings/account"
            onClick={() => onOpenChange(false)}
            className="flex min-h-12 items-center gap-3 rounded-xl border px-3 text-sm font-semibold transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/60"
          >
            <UserCircle2 className="size-5 text-primary" aria-hidden="true" />
            <span>{displayText("My profile")}</span>
          </Link>
          <Link
            href="/settings"
            onClick={() => onOpenChange(false)}
            className="flex min-h-12 items-center gap-3 rounded-xl border px-3 text-sm font-semibold transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/60"
          >
            <Settings className="size-5 text-primary" aria-hidden="true" />
            <span>{displayText("Settings")}</span>
          </Link>
          <Button type="button" variant="outline" className="min-h-12 w-full justify-start gap-3 rounded-xl px-3 font-semibold shadow-none" onClick={onHistory}>
            <History className="size-5 text-primary" aria-hidden="true" />{t("sync.history")}
          </Button>
          <Button type="button" variant="destructive" className="mt-4 min-h-12 w-full" onClick={onSignOut}>
            <LogOut aria-hidden="true" />
            {displayText("Sign out")}</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function MobileNavLink({ item, pathname, unread = 0 }: { item: MobileNavItem; pathname: string; unread?: number }) {
  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
  const Icon = item.icon;
  const { t } = useLocale();
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-0.5 text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/60",
        active ? "bg-primary/10 text-primary" : "hover:bg-muted hover:text-foreground"
      )}
    >
      <Icon className="size-5" aria-hidden="true" />
      <span className="max-w-full truncate text-[10px] font-semibold min-[375px]:text-[11px]">{t(item.labelKey)}</span>
      {unread > 0 && <span data-testid={`${item.href.slice(1)}-nav-badge`} className="absolute right-2 top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-xs font-bold text-white">{unread > 99 ? "99+" : unread}</span>}
    </Link>
  );
}
