"use client";

import { useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { useOfflineSync } from "@/lib/offline-sync-provider";
import { correctRejectedEventDate, rejectedEventDateBounds, type OutboxOperation } from "@/lib/offline-db";
import { todayIso } from "@/lib/format";
import { newSecureUuid } from "@/lib/uuid";
import { useLocale } from "@/components/locale-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function RejectedEventAlerts() {
  const { user } = useAuth();
  const { snapshot, syncNow } = useOfflineSync();
  const { display } = useLocale();
  const [editing, setEditing] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const issues = snapshot.items.filter(item => item.userId === user?.userId && item.farmId === user?.farmId && rejectedEventDateBounds(item));

  async function resolve(item: OutboxOperation) {
    if (!user?.farmId) return;
    setSaving(true);
    setError("");
    try {
      await correctRejectedEventDate(item.operationId, user.userId, user.farmId, date, todayIso(), newSecureUuid());
      setEditing(null);
      void syncNow().catch(() => { /* The corrected record remains queued for retry. */ });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : display("Could not update this record. Try again."));
    } finally {
      setSaving(false);
    }
  }

  if (!issues.length) return null;
  return <section aria-labelledby="saved-event-issues" className="space-y-3 rounded-xl border border-warning-border bg-card p-4">
    <div><h2 id="saved-event-issues" className="font-semibold">{display("Events needing attention on this device")}</h2><p className="mt-1 text-sm text-muted-foreground">{display("These events have not synced. Correct them on the device where they were saved so later batch records can be sent.")}</p></div>
    <ul className="space-y-3">{issues.map(item => {
      const bounds = rejectedEventDateBounds(item)!;
      return <li key={item.operationId} className="rounded-lg border p-3 text-sm">
        <p className="font-semibold break-words">{typeof item.payload.title === "string" ? item.payload.title : display("Event")} · {display("Batch")} {item.batchId}</p>
        <p className="mt-1 text-muted-foreground">{display("Recorded event date:")} {String(item.payload.eventDate ?? "—")}</p>
        {typeof item.payload.details === "string" && item.payload.details && <p className="mt-1 whitespace-pre-wrap break-words">{item.payload.details}</p>}
        {typeof item.payload.tags === "string" && item.payload.tags && <p className="mt-1 break-words text-muted-foreground">{item.payload.tags}</p>}
        <p className="mt-1 text-warning-ink">{display("The event date must be on or after the batch hatch date and cannot be in the future:")} {bounds.min}.</p>
        {editing === item.operationId ? <form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); void resolve(item); }}>
          <p>{display("Enter the actual date of this event. If the batch hatch date is wrong, check it with the manager first.")}</p>
          <label className="grid gap-1 font-medium">{display("Actual event date")}<Input required type="date" min={bounds.min} max={todayIso()} value={date} onChange={event => { setDate(event.target.value); setError(""); }} /></label>
          <p className="text-muted-foreground">{display("The original stays on this device as a saved copy. The corrected event will be sent before later batch records.")}</p>
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2"><Button type="submit" disabled={saving} className="min-h-11">{display("Save correction and send")}</Button><Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={() => { setEditing(null); setError(""); }}>{display("Cancel")}</Button></div>
        </form> : <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => { setEditing(item.operationId); setDate(""); setError(""); }}>{display("Resolve date issue")}</Button>}
      </li>;
    })}</ul>
  </section>;
}
