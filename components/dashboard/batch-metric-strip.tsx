import Link from "next/link";
import type { ReactNode } from "react";
import { AlertCircle, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export interface BatchMetricStripItem {
  value: ReactNode;
  label: string;
  note?: string;
  title?: string;
  ariaLabel?: string;
  warning?: boolean;
  href?: string;
}

/** A compact, role-neutral summary for a batch card. */
export function BatchMetricStrip({ items }: { items: BatchMetricStripItem[] }) {
  return (
    <div className={cn(
      "grid overflow-hidden rounded-xl border bg-card/60 divide-x",
      items.length === 2 ? "grid-cols-2" : "grid-cols-3",
    )}>
      {items.map((item) => {
        const layout = "min-w-0 px-2 py-3 text-center";
        const label = item.ariaLabel ?? item.label;
        const content = <>
          <div className="flex min-w-0 flex-wrap items-center justify-center gap-1">
            <span className={cn(
              "min-w-0 text-sm font-bold tabular-nums [overflow-wrap:anywhere] sm:text-base",
              item.value === "—" && "text-muted-foreground",
            )}>
              {item.value}
            </span>
            {item.warning && (
              <AlertCircle className="size-3.5 shrink-0 text-warning-ink" aria-hidden="true" />
            )}
          </div>
          <p className="mt-1 text-[11px] font-semibold uppercase leading-tight tracking-wide text-muted-foreground [overflow-wrap:anywhere]">
            {item.label}{item.href && <ChevronRight className="ms-0.5 inline size-3" aria-hidden="true" />}
          </p>
          {item.note && (
            <p className="mt-0.5 text-[11px] leading-tight text-muted-foreground [overflow-wrap:anywhere]">{item.note}</p>
          )}
        </>;
        return item.href ? (
          <Link key={item.label} href={item.href} title={item.title} aria-label={label}
            className={cn(layout, "block hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>
            {content}
          </Link>
        ) : (
          <div key={item.label} className={layout} role="group" title={item.title} aria-label={label}>
            {content}
          </div>
        );
      })}
    </div>
  );
}
