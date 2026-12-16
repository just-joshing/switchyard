// What a session wants from the user, read from what it said: a default an ask_user question says
// it will take if nobody answers.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Item } from "./transcript.ts";
import type { ScheduleEntry } from "./schedules.ts";

/** Part of every session's system note: when to go on without asking, and naming the next step. */
export const NEXT_STEP_NOTE = `When the next step is obvious, cheap and easy to undo (a fix on a branch, a PR, a draft, a follow-up check), take it in the same run instead of stopping to offer it. When two options are both good, build the one you'd pick, then ask about the other with ask_user, your pick marked (Recommended). Still stop and ask before anything costly or hard to undo: deleting or rewriting data, spending money, messaging or posting for the user, or anything the user's instructions say to ask about. A question about how something works isn't a go-ahead to change it, and the user's instructions win where they differ from this. End each turn with a line that starts "Next:" and names the next step and who takes it, like "Next: I merge once checks pass." or "Next: you pick a layout."`;

/**
 * The text of the turn's last reply: the assistant rows at the end of the thread, after its last
 * tool call. In autopilot that's the reply and then the task_complete summary, as two rows.
 * A turn started by a peer message or a child's report leaves no user row, so `since`, when the
 * turn started, keeps earlier turns' replies out.
 */
export function lastReply(items: Item[], since?: string): string | undefined {
  const texts: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.superseded || it.kind === "reasoning" || it.kind === "notice") continue;
    if (it.kind !== "assistant" || (since && it.ts < since)) break;
    if (it.text) texts.unshift(it.text);
  }
  return texts.length ? texts.join("\n\n") : undefined;
}

/** What Switchyard answers for the user at a question's deadline. */
export interface Fallback {
  answer: string;
  deadline: number;
}

// The line a low-stakes question ends with to name its default: `If no answer by 9:30 AM, I'll go with "Skip".`
const DEFAULT_LINE = /\bif (?:there's |there is )?no answer by ([^,]+?),\s*I(?:'ll| will) (?:go with|pick|choose|use|take|answer|do)\s*[“"]([^"”]+)[”"]/i;
const MAX_AHEAD_MS = 7 * 86_400_000;

/**
 * Reads a deadline written as a clock time ("9:30 AM", "21:00", optionally "tomorrow"), "in 2 hours",
 * or an ISO time. A clock time means its next occurrence after the question was asked.
 */
export function parseDeadline(text: string, askedAt: number): number | undefined {
  const s = text.trim().toLowerCase();
  const rel = /^in (\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)$/.exec(s);
  if (rel) return askedAt + Number(rel[1]) * (rel[2].startsWith("h") ? 3_600_000 : 60_000);
  if (/^\d{4}-\d\d-\d\dt/.test(s)) {
    const t = Date.parse(text.trim());
    return Number.isNaN(t) ? undefined : t;
  }
  const clock = /^(\d{1,2})(?::(\d\d))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s+(today|tomorrow))?$/.exec(s);
  if (!clock) return undefined;
  let h = Number(clock[1]);
  const m = Number(clock[2] ?? 0);
  const half = clock[3]?.[0];
  if (m > 59 || h > 23 || (half && (h < 1 || h > 12))) return undefined;
  if (!half && !clock[2]) return undefined;
  if (half === "p" && h < 12) h += 12;
  if (half === "a" && h === 12) h = 0;
  const at = new Date(askedAt);
  at.setHours(h, m, 0, 0);
  if (clock[4] === "tomorrow") at.setDate(at.getDate() + 1);
  else if (at.getTime() <= askedAt) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** The default a question names and when it applies, if it names a valid one. */
export function questionFallback(q: { question: string; choices?: string[]; allowFreeform?: boolean }, askedAt: number): Fallback | undefined {
  const m = DEFAULT_LINE.exec(q.question);
  if (!m) return undefined;
  const deadline = parseDeadline(m[1], askedAt);
  if (deadline === undefined || deadline <= askedAt || deadline - askedAt > MAX_AHEAD_MS) return undefined;
  const wanted = m[2].trim();
  const choice = q.choices?.find((c) => c.replace(/\s*\(recommended\)\s*$/i, "").trim().toLowerCase() === wanted.toLowerCase());
  if (choice) return { answer: choice, deadline };
  return q.allowFreeform !== false ? { answer: wanted, deadline } : undefined;
}

const clockTime = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

// The timeline marks an answer row as Switchyard's when its text carries this.
export const AUTO_MARK = "— no answer by ";

/** The answer the agent gets at the deadline, which says it's the default nobody chose. */
export function autoAnswerText(f: Fallback): string {
  return `${f.answer} ${AUTO_MARK}${clockTime(f.deadline)}, so Switchyard answered with the question's own default`;
}

/** "hourly check", "2-hourly check", "check every 30m": how a held schedule reads in a sentence. */
export function checkName(e: Pick<ScheduleEntry, "intervalMs" | "cron" | "recurring">): string {
  if (!e.recurring) return "one-off check";
  const ms = e.intervalMs;
  if (!ms) return "scheduled check";
  if (ms === 3_600_000) return "hourly check";
  if (ms === 86_400_000) return "daily check";
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}-hourly check`;
  return `check every ${Math.round(ms / 60_000)}m`;
}

/**
 * Schedules a pending question holds back. The runtime doesn't run a schedule while the turn waits
 * on the user, so each one waits for the answer, overdue once `next` has passed.
 */
export function heldSchedules(entries: ScheduleEntry[]): { name: string; next: string }[] {
  return entries.map((e) => ({ name: checkName(e), next: e.nextRunAt }));
}

export const questionsTitle = (n: number): string => `${n} question${n === 1 ? "" : "s"} waiting`;

/**
 * When each open question was first asked, kept on disk so a question the runtime asks again after
 * a broker restart keeps its original deadline instead of starting the clock over.
 */
export class AskedTimes {
  private readonly file: string;
  private times: Record<string, number>;

  constructor(file: string) {
    this.file = file;
    try { this.times = JSON.parse(readFileSync(file, "utf8")); } catch { this.times = {}; }
  }

  /** The first time this key was seen, recording `now` if it's new. */
  get(key: string, now = Date.now()): number {
    const at = this.times[key];
    if (at !== undefined) return at;
    for (const [k, t] of Object.entries(this.times)) if (now - t > MAX_AHEAD_MS) delete this.times[k];
    this.times[key] = now;
    this.save();
    return now;
  }

  forget(key: string): void {
    if (!(key in this.times)) return;
    delete this.times[key];
    this.save();
  }

  private save(): void {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.times));
    renameSync(`${this.file}.tmp`, this.file);
  }
}
