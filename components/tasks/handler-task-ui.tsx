"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { CheckCircle2, ChevronRight, Loader2 } from "lucide-react";
import type { HandlerTask } from "@/lib/types";
import { TaskDeliveryStatus } from "@/components/record-delivery-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useLocale } from "@/components/locale-provider";
import { VaccinationTaskAction } from "@/components/vaccination-plan-card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export function formatTaskCompletedAt(timestamp: string) {
  return new Date(timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatTaskDeadline(task: HandlerTask, lateLabel: string, todayLabel: string, noDueLabel: string) {
  if (!task.dueAt) return noDueLabel;
  const date = new Date(task.dueAt);
  if (task.overdue && task.status !== "COMPLETED") return `${lateLabel} · ${date.toLocaleDateString([], { month: "short", day: "numeric" })}`;
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return `${todayLabel} · ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

export function HandlerTaskRow({ task, batchName, onOpen }: { task: HandlerTask; batchName: string; onOpen: (task: HandlerTask) => void }) {
  const { t } = useLocale();
  const urgent = task.priority === "URGENT" || task.priority === "HIGH";
  const deadline = task.status === "COMPLETED" && task.completedAt
    ? `${t("tasks.done")} · ${formatTaskCompletedAt(task.completedAt)}`
    : formatTaskDeadline(task, t("tasks.overdue"), t("tasks.today"), t("tasks.noDue"));
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(task);
    }
  }

  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`${t("tasks.handlerViewDetails")}: ${task.title}`}
      onClick={() => onOpen(task)}
      onKeyDown={onKeyDown}
      className={`group cursor-pointer rounded-2xl border p-3.5 outline-none transition-colors hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary ${task.overdue && task.status !== "COMPLETED" ? "border-destructive/40 bg-destructive/5" : "bg-card"}`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold leading-snug">{task.title}</h2>
            {urgent && <Badge variant="destructive">{task.priority === "URGENT" ? "Urgent" : "High priority"}</Badge>}
            <TaskDeliveryStatus task={task} />
          </div>
          <p className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{batchName}</span>
            <span aria-hidden="true">·</span>
            <span className={task.overdue && task.status !== "COMPLETED" ? "font-semibold text-destructive" : ""}>{deadline}</span>
          </p>
        </div>
        <ChevronRight className="mt-1 size-5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
      </div>
    </article>
  );
}

export function HandlerTaskDetailDialog({
  task,
  open,
  batchName,
  pending,
  onOpenChange,
  onDone,
}: {
  task: HandlerTask | null;
  open: boolean;
  batchName: string;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (task: HandlerTask, note?: string | null) => Promise<void> | void;
}) {
  const { display, t } = useLocale();
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  if (!task) return null;

  const currentTask = task;
  const completed = task.status === "COMPLETED";
  const donePending = pending || submitting || Boolean(task.pendingSync);
  const deadline = formatTaskDeadline(task, t("tasks.overdue"), t("tasks.today"), t("tasks.noDue"));

  async function handleDone() {
    if (submittingRef.current || donePending) return;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onDone(currentTask, note.trim() || null);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{task.title}</DialogTitle>
          <DialogDescription>{t(completed ? "tasks.handlerCompletedHint" : "tasks.handlerDetailHint")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="rounded-xl border bg-muted/20 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("tasks.instructions")}</p>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{task.instructions || t("tasks.handlerNoInstructions")}</p>
          </div>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-muted-foreground">{t("tasks.whichBatch")}</dt><dd className="font-medium">{batchName}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("tasks.due")}</dt><dd className="font-medium">{deadline}</dd></div>
            {completed && task.completedAt && <div><dt className="text-xs text-muted-foreground">{display("Completed")}</dt><dd className="font-medium"><time dateTime={task.completedAt}>{formatTaskCompletedAt(task.completedAt)}</time></dd></div>}
          </dl>
          {!completed && task.sourceType !== "VACCINATION_PLAN" && <div className="space-y-2"><Label htmlFor="task-completion-message">{t("tasks.completionMessage")}</Label><Textarea id="task-completion-message" value={note} onChange={(event) => setNote(event.target.value)} placeholder={t("tasks.completionMessagePlaceholder")} maxLength={2000} rows={3} /></div>}
          {completed && task.completionNote?.trim() && <div className="space-y-1 rounded-xl border bg-muted/20 p-3">
            <p className="text-xs font-semibold text-muted-foreground">{t("tasks.yourMessage")}</p>
            <p className="whitespace-pre-wrap break-words text-sm">{task.completionNote}</p>
          </div>}
          <TaskDeliveryStatus task={task} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t(completed ? "common.close" : "common.cancel")}</Button>
          {!completed && task.sourceType === "VACCINATION_PLAN" && <VaccinationTaskAction task={task} />}
          {!completed && task.sourceType !== "VACCINATION_PLAN" && <Button type="button" className="min-h-11" disabled={donePending} aria-busy={donePending} onClick={() => { void handleDone(); }}>{donePending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="size-4" aria-hidden="true" />}{t("tasks.markDone")}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
