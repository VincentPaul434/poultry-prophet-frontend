/** Behavior observations do not collect an affected-bird count. */
export function affectedCountIsUnspecified(event: { eventType: string; affectedCount: number }): boolean {
  return event.eventType === "BEHAVIOR_OBSERVATION" && event.affectedCount === 0;
}
