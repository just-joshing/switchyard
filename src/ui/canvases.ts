type Canvas = { instanceId: string; url?: string; closed?: boolean };

/**
 * Which of a session's shown canvases you haven't seen yet, and what counts as seen afterwards.
 * A canvas stays seen while it's missing from the list, because a session's list is empty until its
 * history loads (after a broker restart, say), and coming back then isn't new. Closing one forgets
 * it, so the agent opening it again counts as new.
 */
export function freshCanvases(seen: Iterable<string>, canvases: Canvas[]): { fresh: string[]; seen: Set<string> } {
  const known = new Set(seen);
  const shown = canvases.filter((c) => c.url && !c.closed).map((c) => c.instanceId);
  const fresh = shown.filter((id) => !known.has(id));
  for (const id of shown) known.add(id);
  for (const c of canvases) if (c.closed) known.delete(c.instanceId);
  return { fresh, seen: known };
}
