// Starting a conversation over with a fresh context once its context window gets heavy. Each
// compaction summarizes away detail, so a conversation that runs for days drifts. Its goal,
// decisions, helpers, schedules, watches and what it made all live in Switchyard, so at a turn
// boundary Switchyard asks the agent for a short handover and clears its context in place
// (history.clearContext), seeding the new window with that state. The session keeps its id, so its
// row, links, lead, helpers and schedules all carry on untouched.

/** How Switchyard's request for a handover starts, so the thread can show it as Switchyard's. */
export const FRESH_PREFIX = "Switchyard fresh context: ";

/**
 * The share of the context window in use at a turn boundary that starts a fresh context. The
 * runtime starts compacting in the background at 80%, and one long turn can add a fifth of the
 * window, so 60% leaves room to finish the next turn before a compaction loses anything.
 */
export const FRESH_AT = Number(process.env.SWITCHYARD_FRESH_AT ?? 0.6);

/**
 * The conversation itself has to fill at least this share of the window too, so clearing it frees
 * real room. Without it, a session whose system note and tools alone pass FRESH_AT would start
 * over at every turn. Halved along with a threshold set below 50%.
 */
export const FRESH_FREES = 0.25;

/** Compactions since the window last started fresh that start a fresh one whatever its size. */
export const FRESH_AFTER_COMPACTIONS = 2;

/** How long to leave a session that didn't hand over when asked before asking again. */
export const FRESH_RETRY_MS = 3_600_000;

/** The latest context window use the runtime reported (session.usage_info), in tokens. */
export interface ContextUse {
  current: number;
  limit: number;
  /** Tokens in the conversation's own messages, leaving out the system note and tool definitions. */
  conversation?: number;
}

/** Why the context should start fresh, or nothing while it's light enough. */
export function heavy(use: ContextUse | undefined, compactions: number, at = FRESH_AT): string | undefined {
  if (compactions >= FRESH_AFTER_COMPACTIONS) return `it has been compacted ${compactions} times`;
  if (!use?.limit) return undefined;
  const share = use.current / use.limit;
  const own = (use.conversation ?? use.current) / use.limit;
  if (share < at || own < Math.min(FRESH_FREES, at / 2)) return undefined;
  return `it's ${Math.round(share * 100)}% full`;
}

/** What a session's state allows: a fresh context starts only between turns with nothing waiting on the user or about to arrive. */
export interface FreshState {
  on: boolean;
  status: string;
  /** Questions, forms, plans or permission requests open. */
  asking: boolean;
  /** Messages sent but not delivered, or a turn about to start. */
  incoming: boolean;
  /** Sub-agents or attached shells still running. */
  working: boolean;
  /** A move or close it filed for itself, which happens when its turn ends. */
  filing: boolean;
  /** When Switchyard last asked it for a handover. */
  askedAt?: number;
}

export function freshDue(s: FreshState, reason: string | undefined, now = Date.now()): boolean {
  if (!s.on || !reason || s.status !== "idle" || s.asking || s.incoming || s.working || s.filing) return false;
  return s.askedAt === undefined || now - s.askedAt >= FRESH_RETRY_MS;
}

export function freshRequest(reason: string): string {
  return `${FRESH_PREFIX}this conversation's context is getting heavy (${reason}), so Switchyard will start it over with a fresh context window. Nothing else changes: it stays the same conversation, with the same helpers, schedules and watches. Call fresh_context now with a handover: what you were doing, what's next, and anything you know that isn't recorded elsewhere. Switchyard passes on the goal, steps, decisions, what was made, helpers, schedules and watches itself. Do nothing else in this turn.`;
}

export interface SeedParts {
  sessionId: string;
  historyFile: string;
  topic?: string;
  /** The goal and decisions, as goals.ts' goalState writes them. */
  goal?: string;
  made: { kind: string; title?: string; url: string }[];
  /** Each one's name as a markdown link to it. */
  helpers: { id: string; status: string; link: string }[];
  schedules: string[];
  watches: { name: string; command: string; everyMin: number }[];
  handover: string;
}

/** The first message of the fresh window: who it is, what Switchyard knows, and the agent's own handover. */
export function freshSeed(p: SeedParts): string {
  const list = (title: string, lines: string[]) => (lines.length ? [`${title}:`, ...lines.map((x) => `- ${x}`)].join("\n") : "");
  return [
    `${FRESH_PREFIX}Switchyard cleared this conversation's context because it was getting heavy, and this is the start of the new window. You're the same session (id ${p.sessionId}): your system note, helpers, schedules and watches carry on as before, and your todos are still in the session database. The earlier messages are gone from your context but not from the user's view; if you need a detail from them, search ${p.historyFile}.`,
    p.topic ? `Topic: ${p.topic}` : "",
    p.goal ?? "",
    list("Made here", p.made.map((m) => `${m.kind}: ${m.title ? `${m.title} ` : ""}${m.url}`)),
    list("Helpers working for you (each reports back to you when it ends a turn)", p.helpers.map((h) => `${h.link} (${h.id}): ${h.status}`)),
    list("Your scheduled prompts", p.schedules),
    list("Your watches", p.watches.map((w) => `${w.name}, every ${w.everyMin}m: ${w.command}`)),
    `Your handover from before the clear:\n\n${p.handover.trim()}`,
    "You were between turns when this happened, so don't start new work now: end this turn with one short line, and carry on from the handover when the next message arrives.",
  ].filter(Boolean).join("\n\n");
}
