import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";

// How a scheduled prompt (/every, /after) reads in a list: when it runs, then what it sends.
export type ScheduleEntry = { id: number; intervalMs?: number; cron?: string; tz?: string; at?: number; prompt: string; recurring: boolean; selfPaced?: boolean; displayPrompt?: string; nextRunAt: string };

// The /every and /after commands take a single unit, so 90 minutes is "90m", never "1h30m".
const duration = (ms: number) => {
  const units: [number, string][] = [[86_400_000, "d"], [3_600_000, "h"], [60_000, "m"], [1000, "s"]];
  const [size, unit] = units.find(([size]) => ms >= size && ms % size === 0) ?? [1000, "s"];
  return `${Math.round(ms / size)}${unit}`;
};

const scheduleWhen = (e: ScheduleEntry) => e.selfPaced ? "self-paced" : !e.recurring ? "once" : e.intervalMs ? `every ${duration(e.intervalMs)}` : e.cron ? `cron ${e.cron}` : "once";
const firstLine = (e: ScheduleEntry) => (e.displayPrompt || e.prompt).split("\n")[0].trim();

export function scheduleLabel(e: ScheduleEntry, now = new Date()): string {
  const next = new Date(e.nextRunAt);
  const sameDay = next.toDateString() === now.toDateString();
  const at = Number.isNaN(next.getTime()) ? "" : `, next ${next.toLocaleString([], sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
  const text = firstLine(e);
  return `${scheduleWhen(e)}${at}: ${text.length > 80 ? `${text.slice(0, 79)}…` : text}`;
}

/** A scheduled prompt as the session header lists it, beside the session's watches. */
export const scheduleView = (e: ScheduleEntry) => ({ id: e.id, when: scheduleWhen(e), next: e.nextRunAt, text: firstLine(e) });

// The runtime records each schedule in the session's events.jsonl, and cancels a one-off /after there once it fires.
const SCHEDULE_EVENT = '"type":"session.schedule_';
// Each run of a schedule arrives as a user message from `schedule-<id>`.
const SCHEDULE_RUN = '"source":"schedule-';

/** Ids of the schedules these history lines create and don't cancel. */
export function openScheduleIds(lines: Iterable<string>): number[] {
  const open = new Set<number>();
  for (const line of lines) {
    if (!line.includes(SCHEDULE_EVENT)) continue;
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    if (typeof e.data?.id !== "number") continue;
    if (e.type === "session.schedule_created") open.add(e.data.id);
    if (e.type === "session.schedule_cancelled") open.delete(e.data.id);
  }
  return [...open];
}

/** When each schedule in these history lines last began an interval, in ms: when it was created or last ran. */
export function lastScheduleRuns(lines: Iterable<string>): Map<number, number> {
  const runs = new Map<number, number>();
  for (const line of lines) {
    if (!line.includes(SCHEDULE_EVENT) && !line.includes(SCHEDULE_RUN)) continue;
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    const at = Date.parse(e.timestamp);
    if (Number.isNaN(at)) continue;
    if (e.type === "session.schedule_created" && typeof e.data?.id === "number") runs.set(e.data.id, at);
    const ran = e.type === "user.message" && /^schedule-(\d+)$/.exec(e.data?.source ?? "");
    if (ran) runs.set(Number(ran[1]), at);
  }
  return runs;
}

/** A session history file's schedule lines. Histories can run to tens of megabytes, so only those are kept. */
async function scheduleLines(file: string): Promise<string[]> {
  if (!existsSync(file)) return [];
  const found: string[] = [];
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) if (line.includes(SCHEDULE_EVENT) || line.includes(SCHEDULE_RUN)) found.push(line);
  return found;
}

/** Schedules still open in a session history file. */
export async function openSchedulesIn(file: string): Promise<number[]> {
  return openScheduleIds(await scheduleLines(file));
}

export async function lastScheduleRunsIn(file: string): Promise<Map<number, number>> {
  return lastScheduleRuns(await scheduleLines(file));
}

/**
 * Schedules whose run was due before `by` by the wall clock. The runtime times /every and /after
 * on a clock that stops while the Mac sleeps, so a 30-minute schedule the Mac slept through runs
 * 30 awake minutes after its last run, however long the sleep. Cron and self-paced schedules
 * aren't timed from their last run, so they're never counted.
 */
export function missedSchedules(entries: ScheduleEntry[], runs: Map<number, number>, by: number): ScheduleEntry[] {
  return entries.filter((e) => {
    if (e.selfPaced || e.cron) return false;
    if (!e.recurring) return Date.parse(e.nextRunAt) < by;
    const from = runs.get(e.id);
    return !!e.intervalMs && from !== undefined && from + e.intervalMs < by;
  });
}

/**
 * The commands that run a missed schedule as soon as they can and keep it going: a one-off /after,
 * then for a recurring schedule the /every that restarts its interval from now.
 */
export function catchUpCommands(e: ScheduleEntry): { name: "every" | "after"; input: string }[] {
  const soon = { name: "after" as const, input: `${duration(MIN_DELAY_MS)} ${e.prompt}` };
  const again = recreateCommand(e);
  return e.recurring && !("skip" in again) ? [soon, again] : [soon];
}

// The shortest and longest delay the /every and /after commands accept.
const MIN_DELAY_MS = 10_000;
const MAX_DELAY_MS = 86_400_000;

/**
 * The /every or /after command that sets the same schedule up again from now: a recurring one at
 * its interval or cron, a one-off for the time it has left (or as soon as allowed, if that's passed).
 * Says why instead when a command can't express it.
 */
export function recreateCommand(e: ScheduleEntry, now = Date.now(), localTz = Intl.DateTimeFormat().resolvedOptions().timeZone): { name: "every" | "after"; input: string } | { skip: string } {
  if (e.selfPaced) return { skip: "it's self-paced, and the model sets its next run" };
  if (e.recurring && e.intervalMs) return { name: "every", input: `${duration(e.intervalMs)} ${e.prompt}` };
  if (e.recurring && e.cron) {
    if (e.tz && e.tz !== localTz) return { skip: `its cron runs in ${e.tz}, and /every would use ${localTz}` };
    return { name: "every", input: `${e.cron} ${e.prompt}` };
  }
  if (!e.recurring) {
    const left = Math.max(MIN_DELAY_MS, Math.ceil((Date.parse(e.nextRunAt) - now) / 1000) * 1000);
    if (Number.isNaN(left)) return { skip: "its next run time can't be read" };
    if (left > MAX_DELAY_MS) return { skip: "it's more than a day away, longer than /after takes" };
    return { name: "after", input: `${duration(left)} ${e.prompt}` };
  }
  return { skip: "it has no interval or cron" };
}
