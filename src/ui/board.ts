// The effort home groups its issues, PRs and sessions by who has to act: Needs you, Working, Open, Done.
export type Lane = "needs" | "working" | "open" | "done";
export const LANES: [Lane, string][] = [["needs", "Needs you"], ["working", "Working"], ["open", "Open"], ["done", "Done"]];

type Link = { done?: boolean; error?: string; next?: string };
type SessionState = { status: string; pending: number; resultWaiting?: string; quiet?: boolean; unread?: boolean; live?: boolean; prWatch?: { state: string } };

// Next steps (from nextStep in src/broker/github.ts) that someone on your side has to take.
const YOURS = ["fix failing checks", "address review", "resolve conflicts", "update branch", "merge", "draft: mark ready when done"];
const RUNNING = ["checks running", "draft, checks running"];

/** A linked issue or PR's lane; `merging` is the state of a Merge when ready session for it, if any. */
export function linkLane(l: Link, merging?: SessionState): Lane {
  if (l.done) return "done";
  if (merging && sessionLane(merging) === "needs") return "needs";
  // An idle merge session is still at work while Copilot's PR watcher waits to wake it.
  if (merging && (sessionLane(merging) === "working" || watchingPr(merging))) return "working";
  if (l.error) return "open";
  if (YOURS.includes(l.next ?? "") || l.next?.startsWith("approved;")) return "needs";
  if (RUNNING.includes(l.next ?? "")) return "working";
  return "open";
}

/** A session's lane: idle but still loaded counts as open, parked as done. */
export function sessionLane(s: SessionState): Lane {
  if (s.pending || s.status === "waiting" || s.status === "failed" || (s.resultWaiting && !s.quiet)) return "needs";
  if (s.status === "running" || s.status === "starting") return "working";
  if (s.unread || s.live) return "open";
  return "done";
}

/** Copilot's PR watcher on a Merge when ready session (PrWatch in src/broker/github.ts), worded as the PR row shows it. */
export function watchLabel(w?: { state: string; goal?: string; blockedReason?: string }): string | undefined {
  switch (w?.state) {
    case "observing": return "watching";
    case "actionPending": return "acting";
    case "blocked": return `blocked${w.blockedReason ? `: ${w.blockedReason.replace(/\.$/, "")}` : ""}`;
    case "complete": return w.goal === "merge" ? "merged" : "green";
    default: return undefined;
  }
}

/** Copilot's PR watcher is still running on a merge session, which may sit idle meanwhile. */
export function watchingPr(s?: { prWatch?: { state: string } }): boolean {
  return s?.prWatch?.state === "observing" || s?.prWatch?.state === "actionPending";
}
