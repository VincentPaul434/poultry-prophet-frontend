"use client";

import { useId, useState } from "react";
import { useLocale } from "@/components/locale-provider";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useUpdateDeathCause } from "@/hooks/use-events";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { ApiError } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { deathCauseFor, deathCauses, type DeathCause } from "@/lib/death-cause";
import type { BatchEvent } from "@/lib/types";

type EditorProps = { event: BatchEvent; readOnly: boolean; onSaved?: (event: BatchEvent) => void };

export function DeathCauseEditor({ event, readOnly, onSaved }: EditorProps) {
  const { user, isManager } = useAuth();
  const cause = deathCauseFor(event.eventType);
  if (readOnly || !cause || event.id <= 0 || (event.syncStatus && event.syncStatus !== "SYNCED") || !user || (!isManager && user.userId !== event.handlerId)) return null;
  return <EditableCause key={event.id} event={event} initialCause={cause.type} onSaved={onSaved} />;
}

function EditableCause({ event, initialCause, onSaved }: Omit<EditorProps, "readOnly"> & { initialCause: DeathCause }) {
  const { display } = useLocale();
  const id = useId();
  const online = useNetworkStatus();
  const update = useUpdateDeathCause(event.batchId, event.id);
  // Capture the displayed revision at the start of the edit. A background
  // refresh must never authorize an overwrite of someone else's newer choice.
  const [draft, setDraft] = useState<{ type: DeathCause; revision: number } | null>(null);
  const [feedback, setFeedback] = useState("");

  async function save() {
    if (!draft || !online || update.isPending) return;
    setFeedback("");
    try {
      const saved = await update.mutateAsync({ eventType: draft.type, expectedRevision: draft.revision });
      onSaved?.(saved);
      setDraft(null);
      setFeedback("Cause updated");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setDraft(null);
        setFeedback("This record changed. Check its latest cause before editing.");
      } else {
        setFeedback("Could not confirm the change. Reconnect and try again.");
      }
    }
  }

  return <div className="mt-1">
    {draft ? <div className="space-y-2 rounded-lg border bg-background p-3">
      <Label htmlFor={id}>{display("Cause of death")}</Label>
      <NativeSelect id={id} className="w-full" selectClassName="min-h-11" value={draft.type} disabled={update.isPending} onChange={(e) => {
        const selected = deathCauseFor(e.target.value);
        if (selected) setDraft({ ...draft, type: selected.type });
      }}>
        {deathCauses.map((cause) => <option key={cause.type} value={cause.type}>{display(cause.label)}</option>)}
      </NativeSelect>
      <p className="text-xs leading-normal text-muted-foreground">{display("The birds in this record have already been counted.")}</p>
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="sm" className="min-h-11" disabled={!online || update.isPending || draft.type === initialCause} onClick={() => void save()}>{display("Save changes")}</Button>
        <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={update.isPending} onClick={() => { setDraft(null); setFeedback(""); }}>{display("Cancel")}</Button>
      </div>
    </div> : <button type="button" className="min-h-11 rounded px-1 text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-2" disabled={!online} onClick={() => {
      setFeedback("");
      setDraft({ type: initialCause, revision: event.deathCauseRevision ?? 0 });
    }}>{display("Update cause")}</button>}
    {!online && <p className="text-xs text-muted-foreground">{display("Reconnect to update the cause.")}</p>}
    {feedback && <p role="status" className="py-1 text-sm">{display(feedback)}</p>}
  </div>;
}
