// Where the finder's hits open, and how the Automations screen describes each automation. Kept free
// of the page, so the tests can load it.
import { topOf, type Session } from "./list.ts";
import type { Automation, AutomationRun } from "./state.ts";

/** A hit from GET /api/search (broker/made.ts Hit). */
export interface Hit {
  kind: "conversation" | "pr" | "issue" | "doc" | "page" | "choices" | "file";
  title: string; url?: string; sessionId: string; instanceId?: string;
  conversation: { id: string; title: string; closed: boolean }; at?: string;
}

export const HIT_KIND: Record<Hit["kind"], string> = { conversation: "Conversation", pr: "PR", issue: "Issue", doc: "Doc", page: "Page", choices: "Board", file: "File" };

/**
 * Where a hit opens. A conversation opens in /next, and a Page or board opens beside the chat of the
 * session that made it. A file opens the conversation it came from, since a browser can't open a
 * path on the Mac. Anything else opens at its own address in a new tab.
 */
export function hitTarget(h: Hit): { path: string } | { url: string } {
  const at = (id: string) => `/next/s/${encodeURIComponent(id)}`;
  if (h.kind === "conversation") return { path: at(h.sessionId) };
  if (h.instanceId) return { path: `${at(h.sessionId)}?canvas=${encodeURIComponent(h.instanceId)}` };
  if (h.kind === "file" || !h.url) return { path: at(h.conversation.id) };
  return { url: h.url };
}

/** The line under a hit: the conversation it belongs to, unless it's that conversation, and whether that's closed. */
export function hitLine(h: Hit): string {
  const own = h.kind === "conversation" && h.conversation.id === h.sessionId;
  return [own ? "" : `in ${h.conversation.title}`, h.conversation.closed ? "closed" : ""].filter(Boolean).join(" · ");
}

/** What the finder offers before anything's typed: open conversations, most recently active first. */
export function recentHits(sessions: Session[], limit = 8): Hit[] {
  const tops = topOf(sessions);
  return sessions
    .filter((s) => !s.closedAt && tops.get(s.id) === s.id)
    .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
    .slice(0, limit)
    .map((s) => ({ kind: "conversation", title: s.title, sessionId: s.id, conversation: { id: s.id, title: s.title, closed: false }, at: s.lastActiveAt }));
}

const BUSY = ["running", "starting", "recovering", "waiting"];

/**
 * Whether the automation's latest run still holds it up. The broker sends its automations again when
 * one of them changes, not when a run's session finishes, so that session's own state decides.
 */
export function runHolds(a: Automation, sessions: Record<string, Session>): boolean {
  const s = a.blocking ? sessions[a.blocking] : undefined;
  return !!s && !s.closedAt && (BUSY.includes(s.status) || !!s.questions?.length);
}

/** How a run is doing, as the mark beside it shows: one that couldn't start counts as failed. */
export type RunMark = "none" | "failed" | "needs" | "working" | "done";
export function runMark(run: AutomationRun | undefined, sessions: Record<string, Session>): RunMark {
  if (!run) return "none";
  if (run.error) return "failed";
  const s = sessions[run.sessionId ?? ""];
  if (!s) return "done";
  if (s.questions?.length) return "needs";
  if (s.status === "failed") return "failed";
  return BUSY.includes(s.status) ? "working" : "done";
}

/** The automation's state in a few words: a problem first, then whether it's paused, running or waiting on you, then when it next runs. */
export function automationState(a: Automation, sessions: Record<string, Session>, when: (iso: string) => string): string {
  if (a.error) return a.error;
  if (a.problem) return a.problem;
  if (a.paused) return "Paused";
  if (a.starting) return "Starting a run…";
  if (runHolds(a, sessions)) {
    if (!sessions[a.blocking!].questions?.length) return "Running";
    if (!a.goesAhead) return "Its last run needs you; no new run starts until it's done";
    if (a.limitReached) return `Its last run needs you · ${a.limitReached}`;
    return `Its last run needs you; the next still starts${a.nextRunAt ? ` ${when(a.nextRunAt)}` : ""}`;
  }
  if (a.retryAt) return `Couldn't start; tries again after ${when(a.retryAt)}`;
  if (a.limitReached) return a.limitReached;
  if (a.nextRunAt) return `Next ${when(a.nextRunAt)}`;
  if (a.kind === "watch" || a.kind === "github" || a.kind === "run") return a.checkedAt ? `Watching · checked ${when(a.checkedAt)}` : "Watching";
  return "";
}
