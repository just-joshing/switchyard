// A conversation's state for the list: a top-level session and the helpers working for it, summed up
// as one status line and where it is in its lifecycle. It stays live while anything it made is still
// moving or its goal isn't met yet. Once nothing is left and the user has read it, it's done: the list
// offers Close or Keep for a while, then folds it into Done.

/** What one session of a conversation has going, as the broker knows it. */
export interface Part {
  status: string;
  intent?: string;
  subagents: number;
  /** Shell commands still running that report back to the session. */
  shells: string[];
  /** Detached shell commands still running. */
  background: string[];
  watches: { name: string; status?: string }[];
  /** When each of its scheduled prompts runs next. */
  schedules: string[];
  cloud: boolean;
  /** Held by the memory queue until there's room to start it. */
  queued: boolean;
  /** Questions waiting on the user. */
  asks: number;
  /** What finished after its turn ended, which it picks up with its next message. */
  resultWaiting?: string;
  /** It leads a goal that isn't met yet, which keeps the conversation live even from a helper. */
  goal?: boolean;
}

export interface Top extends Part {
  /** The next step of each open PR it or its helpers made. */
  prs: string[];
  unread: boolean;
  kept?: boolean;
  viewedAt?: string;
  lastActiveAt: string;
  /** Its goal's steps if it leads an active goal (`goal`), else its todos. An active goal keeps it live until it's met or dropped. */
  steps?: { done: number; total: number; goal?: boolean };
}

export interface Conversation {
  line: string;
  /** Something it made is still moving (a turn, a helper, a shell, a PR, a watch, a schedule, a cloud task) or its goal isn't met yet. */
  live: boolean;
  kept?: true;
  /** Nothing is left and the user has read it: done, counted from when it was last active or looked at. */
  doneAt?: string;
}

const TURN = new Set(["running", "starting", "recovering", "waiting"]);
export const busy = (p: Part) => !p.queued && (TURN.has(p.status) || p.subagents > 0 || p.shells.length > 0);
const moving = (p: Part) => busy(p) || p.queued || !!p.goal || p.background.length > 0 || p.watches.length > 0 || p.schedules.length > 0 || p.cloud;

const join = (...parts: string[]) => parts.filter(Boolean).join(" · ");
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** "6 PM", "6:30 PM", or "Tue 6 PM" when it isn't today. */
function clock(iso: string, now: Date): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(":00", "");
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
}

const pr = (next: string) => (next === "merge" ? "approved, ready to merge" : next);

/** The thing it's waiting on that isn't a turn: the first of its shells, PRs, watches, schedules, cloud tasks and detached commands. */
function waitingOn(parts: Part[], prs: string[], now: Date): string {
  const shell = parts.flatMap((p) => p.shells)[0];
  if (shell) return `waiting on ${lower(shell)}`;
  if (prs.length) return prs.length === 1 ? `PR open, ${pr(prs[0])}` : `${prs.length} PRs open · first: ${pr(prs[0])}`;
  const watch = parts.flatMap((p) => p.watches)[0];
  if (watch) return watch.status || `watching ${lower(watch.name)}`;
  const next = parts.flatMap((p) => p.schedules).sort()[0];
  if (next) return Date.parse(next) <= now.getTime() ? "check due" : `checks again at ${clock(next, now)}`;
  if (parts.some((p) => p.cloud)) return "cloud task running";
  const command = parts.flatMap((p) => p.background)[0];
  return command ? `running ${lower(command)}` : "";
}

export function conversation(top: Top, helpers: Part[], now = new Date()): Conversation {
  const parts = [top, ...helpers];
  const live = parts.some(moving) || top.prs.length > 0 || !!top.steps?.goal;
  const steps = top.steps && top.steps.total > 1 ? `${top.steps.done} of ${top.steps.total} steps done` : "";
  const working = helpers.filter(busy).length + top.subagents;
  const helping = working ? `${plural(working, "helper")} working` : "";

  const failed = parts.some((p) => p.status === "failed");
  const asking = parts.some((p) => p.asks);
  const result = parts.some((p) => p.resultWaiting);
  let line: string;
  if (top.status === "failed") line = "failed";
  else if (asking) line = "waiting on you";
  else if (top.queued) line = "queued for memory";
  else if (TURN.has(top.status)) line = join(top.status === "starting" ? "starting" : top.status === "recovering" ? "reconnecting" : top.intent ?? "working", steps, helping);
  else if (top.resultWaiting) line = `${top.resultWaiting} finished · reply to pick it up`;
  else if (working) line = join(helping, steps);
  else if (parts.some((p) => p.queued)) line = "queued for memory";
  else if (failed) line = "a helper failed";
  else if (result) line = `${helpers.find((p) => p.resultWaiting)!.resultWaiting} finished in a helper`;
  // Only an unmet goal keeps it live, so say so rather than leave a blank line under Working.
  else if (live) line = join(waitingOn(parts, top.prs, now) || "goal still open", steps);
  else {
    const left = top.steps && top.steps.done < top.steps.total ? `${plural(top.steps.total - top.steps.done, "step")} left` : "";
    line = join(top.unread ? "finished" : "", left);
  }

  if (live || failed || asking || result) return { line, live };
  if (top.kept) return { line, live, kept: true };
  if (top.unread) return { line, live };
  return { line, live, doneAt: top.viewedAt && top.viewedAt > top.lastActiveAt ? top.viewedAt : top.lastActiveAt };
}
