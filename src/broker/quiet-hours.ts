// Quiet hours: when Switchyard keeps from pinging the user. Times are read as local wall-clock
// time, never as a duration from a start, so a daylight-saving change moves nothing: 08:30 is 08:30
// on both sides of it.

export interface QuietHours {
  on: boolean;
  /** Local time, "HH:MM", when they start each day. */
  start: string;
  /** Local time, "HH:MM", when they end; one earlier than `start` falls on the next day. */
  end: string;
  /** Saturday and Sunday are quiet all day. */
  weekends: boolean;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { on: true, start: "17:30", end: "08:30", weekends: true };

/** A session the user messaged this recently still reaches them with a question: they're at the computer. */
export const PRESENT_MS = 10 * 60_000;

export const isClockTime = (s: unknown): s is string => typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

const minutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** Applies the fields of `patch` that are valid, ignoring the rest. */
export function quietHoursPatch(current: QuietHours, patch: Record<string, unknown>): QuietHours {
  return {
    on: typeof patch.on === "boolean" ? patch.on : current.on,
    start: isClockTime(patch.start) ? patch.start : current.start,
    end: isClockTime(patch.end) ? patch.end : current.end,
    weekends: typeof patch.weekends === "boolean" ? patch.weekends : current.weekends,
  };
}

export function inQuietHours(q: QuietHours, at: Date): boolean {
  if (!q.on) return false;
  const day = at.getDay();
  if (q.weekends && (day === 0 || day === 6)) return true;
  const now = at.getHours() * 60 + at.getMinutes();
  const start = minutes(q.start), end = minutes(q.end);
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Whether the user sent the session a message, or answered it, within PRESENT_MS. */
export const present = (userAt: string | undefined, now: number): boolean => !!userAt && now - Date.parse(userAt) < PRESENT_MS;

/** During quiet hours, only a failure, or a question from a session the user is talking to, notifies. */
export const breaksQuiet = (kind: string, userAt: string | undefined, now: number): boolean =>
  kind === "failed" || (kind === "waiting" && present(userAt, now));

export const summaryTitle = (n: number): string => `${n} session${n === 1 ? " needs" : "s need"} you`;

/** Remembers whether it was quiet last time it looked, so callers learn when quiet hours start or end. */
export class QuietClock {
  quiet: boolean;
  private readonly settings: () => QuietHours;
  private readonly now: () => Date;

  constructor(settings: () => QuietHours, now = () => new Date()) {
    this.settings = settings;
    this.now = now;
    this.quiet = inQuietHours(settings(), now());
  }

  /** Reads the clock again; true when quiet hours just started or ended. */
  check(): boolean {
    const quiet = inQuietHours(this.settings(), this.now());
    if (quiet === this.quiet) return false;
    this.quiet = quiet;
    return true;
  }
}

/**
 * Comes round once a day, when quiet hours end by the clock (08:30 while they're off), including
 * days that are quiet all day. A broker started after that time waits for the next day.
 */
export class MorningClock {
  private day: string;
  private readonly settings: () => QuietHours;
  private readonly now: () => Date;

  constructor(settings: () => QuietHours, now = () => new Date()) {
    this.settings = settings;
    this.now = now;
    const at = now();
    this.day = this.past(at) ? at.toDateString() : "";
  }

  private past(at: Date): boolean {
    const q = this.settings();
    return at.getHours() * 60 + at.getMinutes() >= minutes(q.on ? q.end : DEFAULT_QUIET_HOURS.end);
  }

  /** True the first time it's checked on a day once that time has passed. */
  check(): boolean {
    const at = this.now();
    if (this.day === at.toDateString() || !this.past(at)) return false;
    this.day = at.toDateString();
    return true;
  }
}
