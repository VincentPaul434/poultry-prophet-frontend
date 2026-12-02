// Confirmed deaths comprise a different group from missing birds or other losses.
export const deathCauses = [
  { type: "DEATH_UNDER_INVESTIGATION", label: "Under investigation", title: "Found dead — cause under investigation" },
  { type: "DEATH_SUSPECTED_PREDATION", label: "Suspected predation", title: "Found dead — suspected predation" },
  { type: "DEATH_CONFIRMED_PREDATION", label: "Confirmed predation", title: "Found dead — confirmed predation" },
  { type: "HEALTH_DEATH", label: "Health-related death", title: "Health-related death" },
  { type: "ACCIDENTAL_DEATH", label: "Accidental death", title: "Accidental death" },
] as const;

export type DeathCause = typeof deathCauses[number]["type"];

export function deathCauseFor(type: string) {
  return deathCauses.find((cause) => cause.type === type);
}

/** Translate the application's standard labels, preserving custom event titles. */
export function displayEventTitle(event: { eventType: string; title: string }, display: (text: string) => string) {
  const cause = deathCauseFor(event.eventType);
  return cause && event.title === cause.title ? display(cause.title) : event.title;
}
