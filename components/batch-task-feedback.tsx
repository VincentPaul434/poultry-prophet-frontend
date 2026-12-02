"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useLocale } from "@/components/locale-provider";
import { useTaskPage } from "@/hooks/use-operations";
import { useHandlers } from "@/hooks/use-reference";
import { formatDate } from "@/lib/format";

export function BatchTaskFeedback({ batchId }: { batchId: number }) {
  const { display } = useLocale();
  const tasks = useTaskPage({ batchId, page: 0, size: 3, view: "COMPLETED", dueBucket: "ALL", kind: "WORK" });
  const { data: handlers } = useHandlers();
  const href = `/tasks?batch=${batchId}&view=COMPLETED&kind=WORK`;
  const pageItems = tasks.data?.items;
  const invalidPage = tasks.data != null && !Array.isArray(pageItems);
  const items = (pageItems ?? []).filter((task) => task.batchId === batchId && task.status === "COMPLETED");

  return <section aria-label={display("Task feedback")} className="min-w-0 rounded-3xl border bg-card px-4 py-3 sm:px-5">
    <div className="flex flex-wrap items-center justify-between gap-x-3">
      <h2 className="font-bold">{display("Task feedback")}</h2>
      <Link href={href} className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary">{display("View tasks")}<ChevronRight className="size-4" aria-hidden /></Link>
    </div>
    {tasks.isLoading ? <p className="py-2 text-sm text-muted-foreground">{display("Loading tasks…")}</p>
      : tasks.isError || invalidPage ? <p role="alert" className="py-2 text-sm">{display("Could not load tasks.")}</p>
      : !items.length ? <p className="py-2 text-sm text-muted-foreground">{display("No completed tasks yet.")}</p>
      : <ul className="divide-y">{items.map((task) => {
        const author = handlers?.find((handler) => handler.id === task.completedBy)?.fullName;
        return <li key={task.id}><Link href={`${href}&taskId=${task.id}`} className="block space-y-1 rounded-lg py-3 focus-visible:outline-primary">
          <p className="break-words text-sm font-semibold">{task.title}</p>
          {task.completionNote?.trim() && <p className="line-clamp-2 break-words text-sm">{task.completionNote}</p>}
          <p className="break-words text-xs text-muted-foreground">{[display("Completed"), author, task.completedAt && formatDate(task.completedAt)].filter(Boolean).join(" · ")}</p>
        </Link></li>;
      })}</ul>}
  </section>;
}
