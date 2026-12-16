// The broker keeps a transcript's latest rows only (MAX_ITEMS in src/broker/transcript.ts), and so
// does the page, so a session that runs for days doesn't grow the window without end.
const MAX_ITEMS = 600;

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
