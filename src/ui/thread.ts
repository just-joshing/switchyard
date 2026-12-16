// The broker keeps a transcript's latest rows only (MAX_ITEMS in src/broker/transcript.ts), and so
// does the page, so a session that runs for days doesn't grow the window without end.
const MAX_ITEMS = 600;

/** The sub-agents and shell commands a session whose turn is over still waits on, by name. */
export function waitingNames(s: { subagents?: { name: string; agentId?: string }[]; waitingOnShells?: string[] }): { name: string; agentId?: string }[] {
  return [...(s.subagents ?? []), ...(s.waitingOnShells ?? []).map((name) => ({ name }))];
}

/** Rows with streamed changes applied: changed rows replaced, new rows added, the oldest dropped. */
export function mergeItems<T extends { id: string }>(items: T[], changes: T[]): T[] {
  const next = items.slice();
  for (const it of changes) {
    // The row that changes is nearly always one of the last.
    let i = next.length - 1;
    while (i >= 0 && next[i].id !== it.id) i--;
    if (i >= 0) next[i] = { ...next[i], ...it };
    else next.push(it);
  }
  return next.length > MAX_ITEMS ? next.slice(next.length - MAX_ITEMS) : next;
}

/** Threads in the order they were last shown, with `key` now the latest, and any past `keep` to forget. */
export function lastShown(order: string[], key: string, keep: number): { order: string[]; forget: string[] } {
  const next = [...order.filter((k) => k !== key), key];
  return { order: next.slice(-keep), forget: next.slice(0, -keep) };
}

type Run = { kind: string; scheduled?: number; superseded?: boolean };

/**
 * Rows with each streak of back-to-back scheduled runs folded, all but its latest run, so routine
 * check reports don't push the conversation out of view. A run is a scheduled prompt and what
 * followed it, up to your next message, an answer, a peer's message or the next scheduled prompt.
 */
export function foldScheduledRuns<T extends Run>(items: T[]): (T | { fold: T[]; runs: number })[] {
  const out: (T | { fold: T[]; runs: number })[] = [];
  let streak: T[][] = [];
  const flush = () => {
    if (streak.length > 1) out.push({ fold: streak.slice(0, -1).flat(), runs: streak.length - 1 });
    out.push(...(streak[streak.length - 1] ?? []));
    streak = [];
  };
  for (const it of items) {
    const live = !it.superseded;
    if (live && it.kind === "user" && it.scheduled) { streak.push([it]); continue; }
    if (live && (it.kind === "user" || it.kind === "answer" || it.kind === "peer")) flush();
    if (streak.length) streak[streak.length - 1].push(it);
    else out.push(it);
  }
  flush();
  return out;
}
