// Watches: a session's recurring status check, run as a script by the broker instead of as a
// scheduled prompt. A run that prints the same thing as last time only updates the session's status
// line; the session hears about it only when the output changes, the script fails, or the output
// matches what the watch waits for. They run on their own clock, so a question waiting on the user
// doesn't hold them back the way it holds back the runtime's /every prompts.
import { spawn } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

export interface Watch {
  id: string;
  sessionId: string;
  name: string;
  command: string;
  cwd: string;
  everyMs: number;
  /**
   * "change": wake on any change in output, and on failure. "details": the same, but a change in the
   * first line (the status line) alone doesn't wake. "failure": only on failure, or on `until`.
   */
  wake: "change" | "details" | "failure";
  /** A regular expression; once the output matches, the session wakes and the watch ends. */
  until?: string;
  createdAt: string;
  /** The last run: its output's first line (the status line), all of it, and how it exited. */
  status?: string;
  output?: string;
  exitCode?: number;
  checkedAt?: string;
  changedAt?: string;
  /** The output the session last heard about, so a change held back by the wake limit still lands later. */
  heard?: string;
  wakes?: number[];
}

export interface Run {
  output: string;
  exitCode: number;
}

export const MIN_EVERY_MS = 60_000;
const TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 4000;
const WAKES_PER_HOUR = 6;

/** Runs a check with /bin/sh in `cwd`, killing it and everything it started after a minute. */
export function runCheck(command: string, cwd: string, env: Record<string, string> = {}, timeoutMs = TIMEOUT_MS): Promise<Run> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn("/bin/sh", ["-c", command], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const add = (d: Buffer) => { if (out.length < MAX_OUTPUT * 4) out += d; };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid!, "SIGKILL"); } catch {}
    }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); resolve({ output: e.message, exitCode: 127 }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const output = clip(out.trim());
      resolve(timedOut ? { output: `${output}\n(timed out after ${Math.round(timeoutMs / 1000)}s)`.trim(), exitCode: 124 } : { output, exitCode: code ?? 128 });
    });
  });
}

const clip = (s: string) => (s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT - 1)}…` : s);
const statusLine = (r: Run) => r.output.split("\n").find((l) => l.trim())?.trim() ?? (r.exitCode ? `exited ${r.exitCode}` : "(no output)");
// Failures compare by output and exit code, so a script that keeps failing the same way wakes once.
export const fingerprint = (w: Pick<Watch, "wake">, r: Run) =>
  `${r.exitCode}\n${w.wake === "details" ? r.output.split("\n").slice(1).join("\n") : r.output}`;
const matches = (until: string | undefined, r: Run) => {
  if (!until) return false;
  try { return new RegExp(until, "m").test(r.output); } catch { return false; }
};

export type Verdict = { wake: false } | { wake: true; reason: string; done: boolean };

/** Whether a run is news for the session, given what it last heard. */
export function verdict(w: Pick<Watch, "wake" | "until" | "heard">, r: Run): Verdict {
  // A script may exit non-zero when it's done (say, 2 once a queue is empty), so `until` wins over the exit code.
  if (matches(w.until, r)) return { wake: true, reason: `the output matched ${w.until}, so the watch ended`, done: true };
  const now = fingerprint(w, r);
  if (now === w.heard) return { wake: false };
  if (r.exitCode !== 0) return { wake: true, reason: `the check failed (exit ${r.exitCode})`, done: false };
  if (w.wake !== "failure") return { wake: true, reason: "the output changed", done: false };
  return { wake: false };
}

/** Whether another wake fits in the hourly limit, given the times of earlier ones. */
export const wakeFits = (wakes: number[] = [], now = Date.now()) => wakes.filter((t) => now - t < 3_600_000).length < WAKES_PER_HOUR;

/** The message a session gets when its watch has news. */
export function watchMessage(w: Pick<Watch, "name" | "command" | "id">, r: Run, reason: string): string {
  return [
    `Switchyard watch "${w.name}" (id ${w.id}): ${reason}. Its command is \`${w.command}\`. Output now:`,
    "```",
    r.output || "(no output)",
    "```",
    "Act on it if it needs something; the watch keeps running either way.",
  ].join("\n");
}

export interface WatchHooks {
  /** The session has news. Returns false when the session is gone, which ends its watches. */
  wake: (w: Watch, message: string, failed: boolean) => Promise<boolean>;
  /** A watch's status line or list changed, for the session's summary. */
  changed: (sessionId: string) => void;
}

export class Watches {
  private readonly file: string;
  private readonly hooks: WatchHooks;
  private list: Watch[];
  private readonly running = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(file: string, hooks: WatchHooks) {
    this.file = file;
    this.hooks = hooks;
    try { this.list = JSON.parse(readFileSync(file, "utf8")); } catch { this.list = []; }
  }

  start(tickMs = 15_000): void {
    this.timer ??= setInterval(() => this.tick(), tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  of(sessionId: string): Watch[] {
    return this.list.filter((w) => w.sessionId === sessionId);
  }

  /** Starts a watch and runs it once, so the caller sees the first output and the baseline is set. */
  async add(input: { sessionId: string; name: string; command: string; cwd: string; everyMs: number; wake?: Watch["wake"]; until?: string }): Promise<{ watch: Watch; run: Run }> {
    if (!input.command.trim()) throw new Error("a watch needs a command");
    if (input.until) new RegExp(input.until);
    const w: Watch = {
      id: randomUUID().slice(0, 8), sessionId: input.sessionId, name: input.name.trim() || input.command.slice(0, 40),
      command: input.command, cwd: input.cwd, everyMs: Math.max(MIN_EVERY_MS, input.everyMs), wake: input.wake ?? "change",
      ...(input.until ? { until: input.until } : {}), createdAt: new Date().toISOString(),
    };
    const run = await runCheck(w.command, w.cwd, this.env(w));
    if (matches(w.until, run)) throw new Error(`the first run already matches ${w.until}, so there's nothing to watch:\n${run.output}`);
    if (run.exitCode !== 0) throw new Error(`the first run failed (exit ${run.exitCode}), so the watch wasn't started:\n${run.output}`);
    this.record(w, run);
    w.heard = fingerprint(w, run);
    this.list.push(w);
    this.save();
    this.hooks.changed(w.sessionId);
    return { watch: w, run };
  }

  remove(sessionId: string, id: string): boolean {
    const before = this.list.length;
    this.list = this.list.filter((w) => !(w.sessionId === sessionId && w.id === id));
    if (this.list.length === before) return false;
    this.save();
    this.hooks.changed(sessionId);
    return true;
  }

  removeSession(sessionId: string): void {
    if (!this.of(sessionId).length) return;
    this.list = this.list.filter((w) => w.sessionId !== sessionId);
    this.save();
    this.hooks.changed(sessionId);
  }

  /** Runs every watch that's due, a few at a time. */
  async tick(now = Date.now()): Promise<void> {
    const due = this.list.filter((w) => !this.running.has(w.id) && now - Date.parse(w.checkedAt ?? w.createdAt) >= w.everyMs).slice(0, 4);
    await Promise.all(due.map((w) => this.check(w)));
  }

  private async check(w: Watch): Promise<void> {
    this.running.add(w.id);
    try {
      const run = await runCheck(w.command, w.cwd, this.env(w));
      if (!this.list.includes(w)) return;
      const before = w.status;
      this.record(w, run);
      const v = verdict(w, run);
      // A watch that only wakes on failure forgets a failure once the check passes, so the next one is news.
      if (!v.wake && w.wake === "failure" && run.exitCode === 0) w.heard = fingerprint(w, run);
      if (v.wake && (v.done || wakeFits(w.wakes))) {
        w.heard = fingerprint(w, run);
        w.wakes = [...(w.wakes ?? []).filter((t) => Date.now() - t < 3_600_000), Date.now()];
        if (v.done) this.list = this.list.filter((x) => x !== w);
        const alive = await this.hooks.wake(w, watchMessage(w, run, v.reason), run.exitCode !== 0).catch((e) => {
          console.error(`switchyard: watch ${w.name} couldn't wake its session: ${e.message}`);
          return true;
        });
        if (!alive) this.list = this.list.filter((x) => x.sessionId !== w.sessionId);
      }
      this.save();
      if (w.status !== before || v.wake) this.hooks.changed(w.sessionId);
    } finally {
      this.running.delete(w.id);
    }
  }

  private record(w: Watch, run: Run): void {
    const now = new Date().toISOString();
    if (run.output !== w.output || run.exitCode !== w.exitCode) w.changedAt = now;
    w.status = statusLine(run);
    w.output = run.output;
    w.exitCode = run.exitCode;
    w.checkedAt = now;
  }

  private env(w: Watch): Record<string, string> {
    return { SWITCHYARD: "1", SWITCHYARD_WATCH: w.id, SWITCHYARD_SESSION: w.sessionId };
  }

  private save(): void {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }
}

/** What a session's summary shows of each watch: its status line, updated in place. */
export function watchView(w: Watch) {
  return { id: w.id, name: w.name, status: w.status, failed: !!w.exitCode, everyMs: w.everyMs, checkedAt: w.checkedAt, changedAt: w.changedAt, until: w.until };
}

/** "30s", "5m", "1h", "90m" as milliseconds. */
export function parseEvery(text: string | number): number | undefined {
  if (typeof text === "number") return text > 0 ? text : undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr|hours?|minutes?|seconds?)\s*$/i.exec(text);
  if (!m) return undefined;
  const unit = m[2][0].toLowerCase();
  return Number(m[1]) * (unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : 1000);
}
