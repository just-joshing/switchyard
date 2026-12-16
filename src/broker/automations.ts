// Automations: sessions Switchyard starts by itself, on a schedule or when something new turns up.
// Each is a Markdown file in AUTOMATIONS_DIR: flat `key: value` frontmatter, then the prompt.
//
//   ---
//   name: Weekly cost tips
//   cron: 0 9 * * 1
//   ---
//   Look at last week's sessions and suggest ways to spend fewer tokens.
//
// Delivery is at most once: an automation's state moves on before its run starts, so a broker that
// restarts mid-start never runs it twice. A run that fails to start says so on the Automations page.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { AUTOMATIONS_DIR, HOME, STATE_DIR } from "./paths.ts";
import type { AgentMode } from "./permissions.ts";

const run = promisify(execFile);
const STATE_FILE = join(STATE_DIR, "automations.json");
const TICK_MS = 30_000;
const GITHUB_EVERY_MS = 5 * 60_000;
const SCRIPT_TIMEOUT_MS = 60_000;
const SEEN_MAX = 2000;
const RETRY_AFTER_MS = 15 * 60_000;
// A per-item run left finished this long, and never taken over by the user, leaves the session list.
const CLOSE_AFTER_MS = 60 * 60_000;
// Automation runs working at once. More wait for a slot, so a catch-up after sleep can't crowd out
// the sessions you're working in.
const MAX_ACTIVE = Number(process.env.SWITCHYARD_AUTOMATION_SLOTS ?? 2);
const KEEP_RUNS = 20;
// An automation with a run per item keeps more, so a busy day's runs all stay on the page.
const KEEP_EACH_RUNS = 50;
const BY_HAND = "it was run by hand";
const SCHEDULED = "its schedule came round";
const LIST_MAX = 50;
export const DEFAULT_EFFORT = "automations";
// Runs a day for an automation with a run per item and no `limit` of its own, so a flood of new
// items can't start sessions without end.
const EACH_DAILY_LIMIT = 30;

export type Trigger =
  | { kind: "cron"; spec: string }
  | { kind: "every"; spec: string; ms: number }
  | { kind: "watch"; folder: string }
  | { kind: "github"; query: string }
  | { kind: "run"; command: string; spec: string; ms: number }
  | { kind: "manual" };

/** Something new a trigger found. `key` says whether it's been seen; `text` is what the prompt shows. */
export interface Item { key: string; text: string; url?: string }

export interface Automation {
  id: string;
  file: string;
  name: string;
  trigger: Trigger;
  prompt: string;
  /** An effort id, or "linked" for the effort whose links include the item's URL. */
  effort?: string;
  /** A run, and a session, for each new item rather than one for all of them. */
  each?: boolean;
  /** Runs get a notes file that lasts between them. */
  notes?: boolean;
  model?: string;
  reasoning?: string;
  mode: AgentMode;
  /** Most runs it starts in a day, by local date; none means no limit. */
  limit?: number;
  /** Why the file can't be used. An automation with an error never runs. */
  error?: string;
}

export interface Run { sessionId?: string; at: string; reason: string; error?: string; /** The item a per-item run is for, first line only. */ item?: string }

interface State {
  /** The trigger this state was built for; a different one starts over from a fresh baseline. */
  key: string;
  nextRunAt?: string;
  /** Folder entries or search results already handed to a run, or there when watching began. */
  seen?: string[];
  /** New folder entries from the last look, run once they're still there on the next one. */
  settling?: string[];
  checkedAt?: string;
  paused?: boolean;
  retryAt?: string;
  /** Why the trigger couldn't be checked last time (a missing folder, a failed search). */
  problem?: string;
  /** A skipped fire, and why, so a quiet automation doesn't look broken. */
  skipped?: string;
  /** Runs started on a local date, counted toward the daily limit. */
  day?: { date: string; runs: number };
  runs: Run[];
}

const KEYS = new Set(["name", "cron", "every", "watch", "github", "run", "check", "each", "notes", "effort", "model", "reasoning", "mode", "limit"]);
const TRIGGERS = ["cron", "every", "watch", "github", "run"] as const;
const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Reads one definition. Mistakes come back as `error`, so the page can say what's wrong. */
export function parseAutomation(file: string, text: string): Automation {
  const id = basename(file).replace(/\.md$/, "");
  const base: Automation = { id, file, name: id, trigger: { kind: "manual" }, prompt: "", mode: "autopilot" };
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { ...base, error: "No frontmatter: start the file with --- and the settings, then --- and the prompt." };
  const fields: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const kv = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (!kv) return { ...base, error: `Can't read the line "${line.trim()}"; settings are key: value.` };
    const key = kv[1].toLowerCase();
    if (!KEYS.has(key)) return { ...base, error: `Unknown setting "${kv[1]}".` };
    fields[key] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  const a: Automation = {
    ...base,
    name: fields.name || id,
    prompt: m[2].trim(),
    ...(fields.effort ? { effort: fields.effort } : {}),
    ...(fields.model ? { model: fields.model } : {}),
    ...(fields.reasoning ? { reasoning: fields.reasoning } : {}),
  };
  if (!a.prompt) return { ...a, error: "The prompt (the text after the settings) is empty." };
  if (fields.mode) {
    if (!["autopilot", "interactive", "plan"].includes(fields.mode)) return { ...a, error: `mode is autopilot, interactive or plan, not "${fields.mode}".` };
    a.mode = fields.mode as AgentMode;
  }
  for (const key of ["each", "notes"] as const) {
    if (fields[key] === undefined) continue;
    if (!["true", "false"].includes(fields[key])) return { ...a, error: `${key} is true or false, not "${fields[key]}".` };
    if (fields[key] === "true") a[key] = true;
  }
  if (fields.limit !== undefined) {
    const l = fields.limit.match(/^(\d+)\s*\/\s*day$/);
    if (!l || Number(l[1]) < 1) return { ...a, error: `limit is a number of runs a day, at least 1 (like 10/day), not "${fields.limit}".` };
    a.limit = Number(l[1]);
  } else if (a.each) a.limit = EACH_DAILY_LIMIT;
  const given = TRIGGERS.filter((t) => fields[t]);
  if (given.length > 1) return { ...a, error: `Give one trigger, not ${given.join(" and ")}.` };
  const t = given[0];
  if (a.each && t !== "watch" && t !== "github" && t !== "run") return { ...a, error: `each needs a watch, github or run trigger${t ? `, not ${t}` : ""}.` };
  if (fields.check !== undefined && t !== "run") return { ...a, error: "check only goes with run." };
  if (t === "cron") {
    const err = cronError(fields.cron);
    return err ? { ...a, error: `cron: ${err}` } : { ...a, trigger: { kind: "cron", spec: fields.cron } };
  }
  if (t === "every") {
    const e = fields.every.match(/^(\d+)\s*([mhd])$/);
    const ms = e ? Number(e[1]) * UNITS[e[2]] : 0;
    if (ms < 5 * 60_000) return { ...a, error: `every is a number and m, h or d, at least 5m (like 30m, 6h or 1d), not "${fields.every}".` };
    return { ...a, trigger: { kind: "every", spec: fields.every.replace(/\s+/g, ""), ms } };
  }
  if (t === "watch") return { ...a, trigger: { kind: "watch", folder: fields.watch.replace(/^~(?=\/|$)/, HOME) } };
  if (t === "github") return { ...a, trigger: { kind: "github", query: fields.github } };
  if (t === "run") {
    const spec = fields.check?.replace(/\s+/g, "") || "5m";
    const c = spec.match(/^(\d+)([mh])$/);
    const ms = c ? Number(c[1]) * UNITS[c[2]] : 0;
    if (ms < 60_000) return { ...a, error: `check is a number and m or h, at least 1m (like 5m or 1h), not "${fields.check}".` };
    return { ...a, trigger: { kind: "run", command: fields.run.replace(/^~(?=\/|$)/, HOME), spec, ms } };
  }
  return a;
}

// ---- cron: minute hour day-of-month month day-of-week, in local time ----

const FIELDS: [min: number, max: number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function cronSets(spec: string): Set<number>[] | string {
  const parts = spec.trim().split(/\s+/);
  if (parts.length !== 5) return "five fields: minute hour day-of-month month day-of-week";
  const sets: Set<number>[] = [];
  for (const [i, part] of parts.entries()) {
    const [lo, hi] = FIELDS[i];
    const set = new Set<number>();
    for (const item of part.split(",")) {
      const m = item.match(/^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
      if (!m) return `can't read "${item}"`;
      const from = m[1] === "*" ? lo : Number(m[2]);
      const to = m[1] === "*" ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : from;
      const step = m[4] ? Number(m[4]) : 1;
      if (from < lo || to > hi || from > to || step < 1) return `"${item}" is outside ${lo}-${hi}`;
      for (let v = from; v <= to; v += step) set.add(i === 4 && v === 7 ? 0 : v);
    }
    sets.push(set);
  }
  return sets;
}

function cronError(spec: string): string | undefined {
  const s = cronSets(spec);
  if (typeof s === "string") return s;
  try { nextCron(spec, new Date()); } catch (e: any) { return e.message; }
}

/** The first minute after `after` that the cron expression names. */
export function nextCron(spec: string, after: Date): Date {
  const sets = cronSets(spec);
  if (typeof sets === "string") throw new Error(sets);
  const [mins, hours, doms, months, dows] = sets;
  // As in cron, when both day fields are restricted a day matching either one counts.
  const anyDom = doms.size === 31, anyDow = dows.size === 7;
  const dayOk = (d: Date) => anyDom && anyDow ? true : anyDom ? dows.has(d.getDay()) : anyDow ? doms.has(d.getDate()) : doms.has(d.getDate()) || dows.has(d.getDay());
  const t = new Date(after);
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  const limit = after.getTime() + 5 * 366 * 86_400_000;
  while (t.getTime() <= limit) {
    if (!months.has(t.getMonth() + 1)) { t.setMonth(t.getMonth() + 1, 1); t.setHours(0, 0, 0, 0); continue; }
    if (!dayOk(t)) { t.setDate(t.getDate() + 1); t.setHours(0, 0, 0, 0); continue; }
    if (!hours.has(t.getHours())) { t.setHours(t.getHours() + 1, 0, 0, 0); continue; }
    if (!mins.has(t.getMinutes())) { t.setMinutes(t.getMinutes() + 1, 0, 0); continue; }
    return t;
  }
  throw new Error(`"${spec}" never comes round`);
}

// ---- what the scheduler needs from the rest of the broker ----

export interface RunStatus {
  status: string;
  pending: number;
  closedAt?: string;
  /** Messages sent but not delivered yet. */
  outbox?: unknown[];
  /** PID of a terminal copilot that has the session open. */
  elsewhere?: number;
  /** When the session last finished a turn or was last sent something, in ms. */
  idleSince?: number;
  /** Background commands still running after the turn ended. */
  background?: unknown[];
  /** Shell commands still running that report back to the session. */
  shellsRunning?: number;
  subagentsRunning?: number;
  /** A background result is waiting for the next message. */
  resultWaiting?: string;
}

export interface Deps {
  start(a: Automation, effortId: string, prompt: string, name: string): Promise<string>;
  status(sessionId: string): RunStatus | undefined;
  close(sessionId: string): Promise<void>;
  /** Whether the user sent the session a message of their own or reopened it by hand, which makes it theirs; answers to its questions don't. */
  touched(sessionId: string): boolean;
  /** The effort a run lives in, made if it's the default one and missing; undefined if it doesn't exist. */
  effort(id: string): string | undefined;
  /** The open effort whose links include this URL. */
  linkedEffort(url: string): string | undefined;
  list(folder: string): string[];
  search(query: string): Promise<string[]>;
  /** Runs a `run:` command line and gives back what it printed. */
  script(command: string, env: Record<string, string>): Promise<string>;
  changed(): void;
  now(): Date;
}

const triggerKey = (t: Trigger) => t.kind === "cron" || t.kind === "every" ? `${t.kind}:${t.spec}` : t.kind === "watch" ? `watch:${t.folder}` : t.kind === "github" ? `github:${t.query}` : t.kind === "run" ? `run:${t.command}` : "manual";
// Busy: a run that hasn't finished, waiting on the user included. Working: one using the model
// right now. A session's status is "waiting" (and pending > 0) while it waits on the user.
const active = (s?: RunStatus) => !!s && !s.closedAt && (s.status === "running" || s.status === "starting" || s.status === "waiting" || s.pending > 0);
// Asking: stopped on a question to the user with nothing else going on.
const asking = (s?: RunStatus) => !!s && !s.closedAt && s.status === "waiting" && s.pending > 0 && !s.outbox?.length && !s.elsewhere && !s.background?.length && !s.shellsRunning && !s.subagentsRunning && !s.resultWaiting;
const working = (s?: RunStatus) => !!s && !s.closedAt && !s.pending && (s.status === "running" || s.status === "starting");
// A failed run stays in the list so its red light gets seen.
const finished = (s?: RunStatus) => !!s && !s.closedAt && (s.status === "idle" || s.status === "parked") && !s.pending && !s.outbox?.length && !s.elsewhere && !s.background?.length && !s.resultWaiting;
const bullet = (text: string) => `- ${text.replace(/\n/g, "\n  ")}`;
const list = (items: string[]) => [...items.slice(0, LIST_MAX).map(bullet), ...(items.length > LIST_MAX ? [`- …and ${items.length - LIST_MAX} more`] : [])].join("\n");
const shown = (i: Item) => i.url && i.url !== i.text ? `${i.text}\n${i.url}` : i.text;
const firstLine = (text: string, max = 80) => {
  const line = text.trim().split("\n")[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function describeTrigger(t: Trigger): string {
  switch (t.kind) {
    case "cron": return `cron ${t.spec}`;
    case "every": return `every ${t.spec}`;
    case "watch": return `new in ${t.folder.replace(HOME, "~")}`;
    case "github": return `new results for ${t.query}`;
    case "run": return `new items from ${t.command.replace(HOME, "~")}, every ${t.spec}`;
    case "manual": return "only when you run it";
  }
}

/** What a `run:` command printed, as items, or why it can't be read. */
export function parseItems(stdout: string): Item[] | string {
  let out: unknown;
  try { out = JSON.parse(stdout); } catch { return "it didn't print JSON"; }
  if (!Array.isArray(out)) return "it printed JSON that isn't an array";
  const items: Item[] = [];
  for (const el of out) {
    if (typeof el === "string" && el) { items.push({ key: el, text: el }); continue; }
    const o = el as Record<string, unknown>;
    const ok = o && typeof o === "object" && typeof o.key === "string" && o.key
      && (o.text === undefined || typeof o.text === "string") && (o.url === undefined || typeof o.url === "string");
    if (!ok) return `${JSON.stringify(el)?.slice(0, 60)} isn't a string or { "key", "text", "url" }`;
    items.push({ key: o.key as string, text: (o.text as string | undefined) || (o.key as string), ...(o.url ? { url: o.url as string } : {}) });
  }
  return items;
}

/** A URL as effort links compare it: no query, fragment or trailing slash, and a PR's tabs count as the PR. */
export function normalizeUrl(url: string): string {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return url.trim(); }
  const path = u.pathname.replace(/\/+$/, "").replace(/^(\/[^/]+\/[^/]+\/pull\/\d+)\/.*$/, "$1");
  return `${u.protocol}//${u.host}${path}`;
}

/** The first effort whose links include `url`. */
export function linkedEffortIn(efforts: { id: string; links: string[] }[], url: string): string | undefined {
  const want = normalizeUrl(url);
  return efforts.find((e) => e.links.some((l) => normalizeUrl(l) === want))?.id;
}

export class Automations {
  private defs: Automation[] = [];
  private state: Record<string, State> = {};
  /** Runs being started, per automation, so a slow start (waiting for memory) isn't started twice. */
  private starting = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private readonly deps: Deps;
  readonly dir: string;
  private readonly file: string;
  /** Per-automation folders that scripts and notes keep state in. */
  private readonly own: string;

  constructor(deps: Deps, dir = AUTOMATIONS_DIR, file = STATE_FILE) {
    this.deps = deps;
    this.dir = dir;
    this.file = file;
    this.own = join(dirname(file), "automations");
    try { this.state = JSON.parse(readFileSync(file, "utf8")); } catch {}
  }

  start(): void {
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void { clearInterval(this.timer); }

  /** What the Automations page shows. */
  view() {
    return this.defs.map((a) => {
      const s = this.state[a.id];
      const last = s?.runs[0];
      const blocking = this.busy(a) ? last?.sessionId : a.trigger.kind === "cron" ? this.holder(a) : undefined;
      const today = s ? runsToday(s, this.deps.now()) : 0;
      return {
        id: a.id, name: a.name, file: a.file, ...(blocking && !this.blocked(a) ? { goesAhead: true } : {}), trigger: describeTrigger(a.trigger) + (a.each ? ", a run for each" : "") + (a.limit !== undefined ? `, at most ${a.limit} a day` : ""), kind: a.trigger.kind, prompt: a.prompt, error: a.error,
        effort: a.effort && a.effort !== "linked" ? a.effort : DEFAULT_EFFORT, paused: !!s?.paused, nextRunAt: s?.nextRunAt, checkedAt: s?.checkedAt, problem: s?.problem,
        skipped: s?.skipped, retryAt: s?.retryAt, starting: this.starting.has(a.id), blocking, runs: s?.runs ?? [], limit: a.limit,
        limitReached: a.limit !== undefined && today >= a.limit ? `Daily limit reached (${today} run${today === 1 ? "" : "s"}); resumes tomorrow` : undefined,
      };
    });
  }

  async runNow(id: string): Promise<void> {
    const a = this.defs.find((d) => d.id === id);
    if (!a) throw new Error(`no automation ${id}`);
    if (a.error) throw new Error(a.error);
    if ((!a.each && this.starting.has(id)) || this.busy(a) || this.blocked(a)) throw new Error(`${a.name} is already running`);
    this.enqueue(a, BY_HAND, a.prompt, () => {});
  }

  setPaused(id: string, paused: boolean): void {
    const a = this.defs.find((d) => d.id === id);
    if (!a) throw new Error(`no automation ${id}`);
    const s = this.stateFor(a);
    s.paused = paused;
    // A schedule picks up from now, rather than running for the time it was paused.
    if (!paused && (a.trigger.kind === "cron" || a.trigger.kind === "every")) s.nextRunAt = this.next(a.trigger, this.deps.now()).toISOString();
    this.save();
  }

  /** Reads the definitions again and starts whatever is due. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      this.defs = this.load();
      for (const a of this.defs) if (!a.error) await this.check(a).catch((e) => console.error(`switchyard: automation ${a.id}`, e));
      for (const a of this.defs) if (a.each) await this.closeFinished(a);
      this.save();
    } finally { this.ticking = false; }
  }

  private load(): Automation[] {
    let names: string[];
    try { names = readdirSync(this.dir).filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort(); } catch { return []; }
    return names.flatMap((n) => {
      const file = join(this.dir, n);
      try { return [parseAutomation(file, readFileSync(file, "utf8"))]; } catch (e: any) {
        // A link whose layer file is gone isn't an automation any more.
        return existsSync(file) ? [{ ...parseAutomation(file, ""), error: `Can't read it: ${e.message}` }] : [];
      }
    });
  }

  private stateFor(a: Automation): State {
    const key = triggerKey(a.trigger);
    const old = this.state[a.id];
    if (old?.key === key) return old;
    const now = this.deps.now();
    // A new or changed trigger starts from a baseline: a schedule's next time, or what's there now.
    const fresh: State = { key, runs: old?.runs ?? [], ...(old?.paused ? { paused: true } : {}) };
    if (a.trigger.kind === "cron" || a.trigger.kind === "every") fresh.nextRunAt = this.next(a.trigger, now).toISOString();
    this.state[a.id] = fresh;
    return fresh;
  }

  private next(t: Trigger, from: Date): Date {
    return t.kind === "every" ? new Date(from.getTime() + t.ms) : nextCron((t as { spec: string }).spec, from);
  }

  private ownDir(a: Automation): string {
    const dir = join(this.own, a.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** An automation with one run at a time whose last run hasn't finished, waiting on the user included. */
  private busy(a: Automation): boolean {
    if (a.each) return false;
    const last = this.state[a.id]?.runs[0];
    return !!last?.sessionId && active(this.deps.status(last.sessionId));
  }

  /**
   * Whether an earlier run holds up the schedule's next start. A cron fire goes ahead past runs that are
   * only asking the user something, and they stay open with their questions. Any other unfinished run
   * still holds it, including an older one answered after a later run started.
   */
  private blocked(a: Automation): boolean {
    if (a.trigger.kind !== "cron") return this.busy(a);
    return !!this.holder(a);
  }

  /** The earlier run, if any, that's unfinished and doing more than asking the user something. */
  private holder(a: Automation): string | undefined {
    return (this.state[a.id]?.runs ?? []).find((r) => {
      const st = r.sessionId ? this.deps.status(r.sessionId) : undefined;
      return active(st) && !asking(st);
    })?.sessionId;
  }

  /**
   * Closes per-item runs that finished an hour ago and that the user never wrote to or reopened
   * (answering a run's question doesn't count), so a day of them doesn't pile up in the sidebar. They stay on
   * the Automations page and in the finder.
   */
  private async closeFinished(a: Automation): Promise<void> {
    const now = this.deps.now().getTime();
    for (const r of this.state[a.id]?.runs ?? []) {
      if (!r.sessionId) continue;
      const s = this.deps.status(r.sessionId);
      if (!finished(s) || s!.idleSince === undefined || now - s!.idleSince < CLOSE_AFTER_MS || this.deps.touched(r.sessionId)) continue;
      await this.deps.close(r.sessionId).catch((e) => console.error(`switchyard: couldn't close ${a.id}'s run ${r.sessionId}`, e));
    }
  }

  /** Slots left for new runs. Only runs using the model take one, so runs waiting on the user don't hold up the rest. */
  private slotsFree(): number {
    let n = 0;
    for (const c of this.starting.values()) n += c;
    for (const s of Object.values(this.state)) for (const r of s.runs) if (r.sessionId && working(this.deps.status(r.sessionId))) n++;
    return Math.max(0, MAX_ACTIVE - n);
  }

  private async check(a: Automation): Promise<void> {
    const s = this.stateFor(a);
    const now = this.deps.now();
    if (s.paused || (!a.each && this.starting.has(a.id))) return;
    if (s.retryAt && now < new Date(s.retryAt)) return;
    const t = a.trigger;

    if (t.kind === "cron" || t.kind === "every") {
      if (!s.nextRunAt || now < new Date(s.nextRunAt)) return;
      if (!this.slotsFree()) return;
      // Never before the time just used, so a clock set back can't bring round a fire already spent.
      const from = new Date(Math.max(now.getTime(), new Date(s.nextRunAt).getTime()));
      s.nextRunAt = this.next(t, from).toISOString();
      if (this.blocked(a)) { s.skipped = `Skipped ${now.toLocaleString()}: the last run was still going.`; return; }
      if (!this.runsLeft(a, s, now)) { s.skipped = `Skipped ${now.toLocaleString()}: the daily limit was reached.`; return; }
      s.skipped = undefined;
      this.enqueue(a, SCHEDULED, a.prompt, () => {});
      return;
    }
    if (t.kind === "manual") return;

    const items = await this.look(a, s, now);
    if (!items?.length) return;
    const see = (keys: string[]) => {
      const set = new Set(keys);
      s.seen = [...keys, ...s.seen!.filter((k) => !set.has(k))];
      // Results leave a search and come back (a reopened issue), so what was seen is kept, newest first.
      if (t.kind !== "watch") s.seen = s.seen.slice(0, SEEN_MAX);
    };
    const unsee = (keys: string[]) => { s.seen = s.seen?.filter((k) => !keys.includes(k)); };
    const where = t.kind === "watch" ? `in ${t.folder}` : t.kind === "github" ? `for ${t.query}` : "from its check";

    // Over the limit, new items stay unseen, so tomorrow's first check runs them.
    if (!a.each) {
      if (this.busy(a) || !this.slotsFree() || !this.runsLeft(a, s, now)) return;
      const keys = items.map((i) => i.key);
      see(keys);
      const heading = t.kind === "watch" ? `New in ${t.folder}` : t.kind === "github" ? `New results for the GitHub search \`${t.query}\`` : `New from \`${t.command}\``;
      this.enqueue(a, `${items.length} new ${where}`, `${a.prompt}\n\n${heading}:\n${list(items.map(shown))}`, () => unsee(keys));
      return;
    }

    // Items for the same URL (two events on one PR, say) share a run, so they don't race each other.
    const groups = new Map<string, Item[]>();
    for (const item of items) {
      const k = item.url ? normalizeUrl(item.url) : `key:${item.key}`;
      groups.set(k, [...(groups.get(k) ?? []), item]);
    }
    // Items with no free slot stay unseen, so the next check tries them.
    for (const group of [...groups.values()].slice(0, Math.min(this.slotsFree(), this.runsLeft(a, s, now)))) {
      const keys = group.map((i) => i.key);
      see(keys);
      const item = group.length === 1 ? group[0] : { key: keys[0], text: `${group.length} new for ${group[0].url}`, url: group[0].url };
      const body = group.length === 1 ? shown(item) : `${item.text}:\n${list(group.map((i) => i.text))}`;
      this.enqueue(a, `something new turned up ${where}`, `${a.prompt}\n\nThis run is for:\n${body}`, () => unsee(keys), item);
    }
  }

  /** New items for a watching trigger, or nothing when it isn't due, can't look, or is taking its baseline. */
  private async look(a: Automation, s: State, now: Date): Promise<Item[] | undefined> {
    const t = a.trigger;
    if (t.kind === "watch") {
      let names: string[];
      try { names = this.deps.list(t.folder); } catch (e: any) { s.problem = `Can't read ${t.folder}: ${e.code ?? e.message}`; return; }
      s.problem = undefined;
      s.checkedAt = now.toISOString();
      if (!s.seen) { s.seen = names; return; }
      // Something removed and put back counts as new again.
      const there = new Set(names);
      s.seen = s.seen.filter((n) => there.has(n));
      const seen = new Set(s.seen);
      const fresh = names.filter((n) => !seen.has(n));
      // Something still being copied in would be half there, so a new entry waits one look.
      const settled = fresh.filter((n) => s.settling?.includes(n));
      s.settling = fresh;
      return settled.map((n) => ({ key: n, text: n }));
    }

    if (t.kind === "github") {
      if (s.checkedAt && now.getTime() - new Date(s.checkedAt).getTime() < GITHUB_EVERY_MS) return;
      let found: string[];
      try { found = await this.deps.search(t.query); } catch (e: any) { s.problem = `GitHub search failed: ${String(e.stderr || e.message).trim().split("\n")[0]}`; return; }
      s.problem = undefined;
      s.checkedAt = now.toISOString();
      if (!s.seen) { s.seen = found; return; }
      const seen = new Set(s.seen);
      // Only URLs: titles are anyone's text, and this prompt runs in autopilot.
      return found.filter((url) => !seen.has(url)).map((url) => ({ key: url, text: url, url }));
    }

    if (t.kind === "run") {
      if (s.checkedAt && now.getTime() - new Date(s.checkedAt).getTime() < t.ms) return;
      // A failing command is tried again at the next check, not every tick.
      s.checkedAt = now.toISOString();
      let out: string;
      try {
        out = await this.deps.script(t.command, { SWITCHYARD: "1", SWITCHYARD_AUTOMATION: a.id, SWITCHYARD_AUTOMATION_STATE: this.ownDir(a) });
      } catch (e: any) {
        const why = e.timedOut ? `it took more than ${SCRIPT_TIMEOUT_MS / 1000} s` : String(e.stderr || "").trim().split("\n")[0] || e.message;
        s.problem = `Its check failed: ${why}`;
        return;
      }
      const parsed = parseItems(out);
      if (typeof parsed === "string") { s.problem = `Its check printed something unexpected: ${parsed}.`; return; }
      s.problem = undefined;
      const items = [...new Map(parsed.map((i) => [i.key, i])).values()];
      if (!s.seen) { s.seen = items.map((i) => i.key).slice(0, SEEN_MAX); return; }
      const seen = new Set(s.seen);
      return items.filter((i) => !seen.has(i.key));
    }
  }

  /** Starts a run after any already starting, one at a time. `undo` puts the trigger back if it can't start. */
  private enqueue(a: Automation, reason: string, prompt: string, undoTrigger: () => void, item?: Item): void {
    // The run counts toward today's limit from now, so one check can't start more than are left.
    const counted = this.count(this.stateFor(a), this.deps.now(), 1);
    const undo = () => {
      undoTrigger();
      if (counted.date === dateOf(this.deps.now())) this.count(this.stateFor(a), this.deps.now(), -1);
    };
    this.starting.set(a.id, (this.starting.get(a.id) ?? 0) + 1);
    const started = () => {
      const left = (this.starting.get(a.id) ?? 1) - 1;
      if (left) this.starting.set(a.id, left); else this.starting.delete(a.id);
    };
    this.save();
    this.queue = this.queue.then(async () => {
      const s = this.stateFor(a);
      const at0 = this.deps.now();
      // Waiting for memory can take a while; a run paused or deleted meanwhile doesn't start.
      // A run asking a question can be answered while this one waits its turn.
      if (!this.defs.some((d) => d.id === a.id && !d.error) || (s.paused && reason !== BY_HAND) || (reason === SCHEDULED && a.trigger.kind === "cron" && this.blocked(a))) {
        if (reason === SCHEDULED && !s.paused) s.skipped = `Skipped ${at0.toLocaleString()}: the last run was still going.`;
        undo();
        started();
        return this.save();
      }
      const at = this.deps.now();
      const notes = a.notes ? `\n\nKeep notes between runs of this automation in ${join(this.ownDir(a), "notes.md")}: read it first, and update it before you finish.` : "";
      const footer = `\n\n---\nSwitchyard's automation "${a.name}" (${a.file}) started this session because ${reason}.${reason !== BY_HAND ? " Nobody is watching it live, so finish with what you did and anything that needs the user." : ""}`;
      const run: Run = { at: at.toISOString(), reason, ...(item ? { item: firstLine(item.text) } : {}) };
      try {
        const want = a.effort === "linked" ? (item?.url && this.deps.linkedEffort(item.url)) || DEFAULT_EFFORT : a.effort ?? DEFAULT_EFFORT;
        const effortId = this.deps.effort(want);
        if (!effortId) throw new Error(`there's no effort "${want}"`);
        const prev = s.runs[0]?.sessionId;
        const name = item ? firstLine(item.text) : `${a.name} · ${at.toLocaleDateString([], { month: "short", day: "numeric" })}`;
        run.sessionId = await this.deps.start(a, effortId, prompt + notes + footer, name);
        s.retryAt = undefined;
        // The newest run takes the previous one's place in the sidebar; it stays on the Automations page.
        // Runs for separate items each keep their own place.
        const was = !a.each && prev && this.deps.status(prev);
        if (prev && was && !was.closedAt && !active(was) && was.status !== "failed") await this.deps.close(prev).catch(() => {});
        // An older run passed while it asked something gives up its place once it's done too, unless the user took it over.
        if (!a.each) for (const r of s.runs.slice(1)) {
          const st = r.sessionId && this.deps.status(r.sessionId);
          if (st && finished(st) && !this.deps.touched(r.sessionId!)) await this.deps.close(r.sessionId!).catch(() => {});
        }
      } catch (e: any) {
        run.error = String(e?.message ?? e);
        s.retryAt = new Date(this.deps.now().getTime() + RETRY_AFTER_MS).toISOString();
        undo();
      } finally {
        // A run that hasn't finished stays past the limit, so a schedule still sees it.
        const keep = a.each ? KEEP_EACH_RUNS : KEEP_RUNS;
        // A run past the limit that still has something going stays, so it can be closed once it's done.
        s.runs = [run, ...s.runs].filter((r, i) => {
          const st = i < keep || !r.sessionId ? undefined : this.deps.status(r.sessionId);
          return i < keep || active(st) || (!!st && !st.closedAt && st.status !== "failed" && !finished(st));
        });
        started();
        this.save();
      }
    });
  }

  /** How many more runs the automation may start today; Infinity without a limit. */
  private runsLeft(a: Automation, s: State, now: Date): number {
    return a.limit === undefined ? Infinity : Math.max(0, a.limit - runsToday(s, now));
  }

  private count(s: State, now: Date, by: number): { date: string; runs: number } {
    s.day = { date: dateOf(now), runs: Math.max(0, runsToday(s, now) + by) };
    return s.day;
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
    this.deps.changed();
  }
}

/** A local date as YYYY-MM-DD, so the daily limit starts again at local midnight. */
const dateOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const runsToday = (s: State, now: Date) => (s.day?.date === dateOf(now) ? s.day.runs : 0);

/** Top-level entries in a folder, hidden ones left out. */
export function listFolder(folder: string): string[] {
  if (!statSync(folder).isDirectory()) throw Object.assign(new Error("not a folder"), { code: "ENOTDIR" });
  return readdirSync(folder).filter((n) => !n.startsWith(".")).sort();
}

/** URLs of issues and PRs matching a GitHub search, newest first, up to 100. */
export async function searchGitHub(query: string): Promise<string[]> {
  const { stdout } = await run("gh", ["api", "-X", "GET", "search/issues", "-f", `q=${query}`, "-f", "sort=created", "-f", "order=desc", "-f", "per_page=100", "--jq", ".items[].html_url"], { timeout: 60_000, maxBuffer: 4 << 20 });
  return stdout.split("\n").filter(Boolean);
}

/**
 * Runs a `run:` command line with sh in the home folder and gives back its stdout. It fails with
 * `stderr` on a non-zero exit, and with `timedOut` after a minute, when everything it started is stopped.
 */
export function runScript(command: string, env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd: HOME, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { if (stdout.length < 4 << 20) stdout += d; });
    child.stderr.on("data", (d) => { if (stderr.length < 64 << 10) stderr += d; });
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch {}
      reject(Object.assign(new Error("timed out"), { stderr, timedOut: true }));
    }, SCRIPT_TIMEOUT_MS);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(Object.assign(new Error(`exited with ${code ?? "a signal"}`), { stderr }));
    });
  });
}
