// What a busy session hasn't received yet, as the runtime reports it.

/** "next": at the agent's next step, without stopping it. "after": once the whole run has ended. */
export type Delivery = "next" | "after";

/**
 * Queued messages carry the runtime's queue id, for send now, edit and remove. A steer carries the
 * id send() returned while the agent hasn't started reading it, so it can still be withdrawn.
 */
export interface Outgoing { id?: string; messageId?: string; text: string; delivery: Delivery }

/**
 * Drops steering messages the transcript has already shown arriving. The runtime can still list a
 * steer for a moment after its user.message event, and a stale read would show it twice. Returns
 * the landed texts the runtime still lists, which are the only ones a later read could bring back.
 */
export function withoutLanded(next: Outgoing[], landed: string[]): { outbox: Outgoing[]; landed: string[] } {
  const left = [...landed];
  const still: string[] = [];
  const outbox = next.filter((o) => {
    const i = o.delivery === "next" ? left.indexOf(o.text) : -1;
    if (i < 0) return true;
    still.push(...left.splice(i, 1));
    return false;
  });
  return { outbox, landed: still };
}

/**
 * A message the broker sent, and the prompt it sent, which withdrawing a steer must quote. Steers
 * are matched by text, since the runtime lists them without ids; queued ones by the id send() returned.
 */
export interface Sent { text: string; prompt?: string; messageId?: string }

/**
 * Maps the runtime's queue snapshot to what the transcript shows, in the order the agent will get
 * them: every steer reaches it at a step before any queued message, so steers come first, each
 * group in the runtime's own order.
 */
export function fromQueue(q: { items?: { id: string; kind: string; displayText: string; messageId?: string }[]; steeringMessages?: string[]; inFlightSteeringCount?: number }, sent: Sent[] = []): Outgoing[] {
  const unused = [...sent];
  const find = (match: (s: Sent) => boolean) => {
    const i = unused.findIndex(match);
    return i < 0 ? undefined : unused.splice(i, 1)[0];
  };
  // Queued items are matched first, so a message moved from the queue into steering by "Send now"
  // is still there to match by its text.
  const queued = (q.items ?? []).filter((i) => i.kind === "message").map((i) => {
    if (i.messageId) find((s) => s.messageId === i.messageId);
    return { id: i.id, text: i.displayText, delivery: "after" as const };
  });
  // The leading in-flight steers are already part of the running turn, so they can't be withdrawn.
  const steers = (q.steeringMessages ?? []).map((text, n) => {
    const s = find((s) => s.text === text);
    const messageId = n >= (q.inFlightSteeringCount ?? 0) ? s?.messageId : undefined;
    return { ...(messageId ? { messageId } : {}), text, delivery: "next" as const };
  });
  return [...steers, ...queued];
}
