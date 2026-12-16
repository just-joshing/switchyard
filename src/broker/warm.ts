/**
 * Check-backs that keep a session's prompt cache warm while its turn is over and its own background
 * work (an attached shell command or a sub-agent) still runs. Claude's cache lapses after 5 minutes
 * idle, and rebuilding it costs about 25 times what reading it does.
 */

/** How Switchyard's check-back message starts, so the thread can show it as Switchyard's. */
export const CHECK_BACK_PREFIX = "Switchyard check-back: ";

export const CHECK_BACK_EVERY_MS = Number(process.env.SWITCHYARD_CHECK_BACK_MINUTES ?? 4) * 60_000;

/** No check-back goes later than this after the wait began. */
export const CHECK_BACK_FOR_MS = 60 * 60_000;

/**
 * Whether the model's prompt cache lapses within minutes. Claude's lasts 5 minutes idle; other
 * models, GPT-6 included, keep theirs at least 30 minutes, which check-backs every few minutes
 * wouldn't pay for.
 */
export function shortCache(model: string | undefined): boolean {
  return /^claude-/i.test(model ?? "");
}

/**
 * Asks for a reply and no tool call: each call reads the whole context, so checking on the work
 * would double the cost. The runtime or Switchyard wakes the session when the work ends.
 */
export function checkBackMessage(work: string[]): string {
  const what = work.length ? work.join(", ") : "background work";
  return `${CHECK_BACK_PREFIX}this only keeps your prompt cache warm while your background work runs (${what}). You'll be notified when it finishes, so don't check on it or call any tool. End your turn with a one-line reply.`;
}

export interface CheckBackState {
  /** The Settings toggle. */
  on: boolean;
  model?: string;
  status: string;
  /** The main agent's turn is over. */
  mainDone?: boolean;
  /** Attached shell commands and sub-agents still running. */
  work: number;
  /** Something else owns the session's next turn: the user, a message on its way, a result waiting, or a close. */
  blocked: boolean;
  /** When the current wait on background work began. */
  since?: number;
  /** When the main agent's last turn ended. */
  lastTurn?: number;
}

/** When the next check-back is due, or undefined when none should go. */
export function checkBackAt(s: CheckBackState, every = CHECK_BACK_EVERY_MS, max = CHECK_BACK_FOR_MS): number | undefined {
  if (!s.on || !shortCache(s.model) || s.blocked || !s.work || s.since === undefined) return undefined;
  // Without a session.idle the runtime still counts the session as running; mainDone says the agent itself has stopped.
  if (s.status !== "running" || !s.mainDone) return undefined;
  const at = Math.max(s.lastTurn ?? s.since, s.since) + every;
  return at - s.since <= max ? at : undefined;
}
