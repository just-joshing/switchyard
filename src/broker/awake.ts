// Keeps the Mac from idle-sleeping while sessions work, by holding `caffeinate -i`. The display
// may still sleep, and lid-close or a forced sleep still win. It lets go GRACE_MS after the last
// work stops, so a short gap between turns doesn't let the Mac drop off, and never holds while
// nothing runs.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";

export const GRACE_MS = 5 * 60_000;

type Work = { status: string; subagentsRunning: number; background?: string[] };

/** Whether any session is doing something: a turn, a sub-agent, or a shell command left running. */
export function working(sessions: Work[]): boolean {
  return sessions.some((s) => s.status === "running" || s.status === "starting" || s.subagentsRunning > 0 || !!s.background?.length);
}

// `-w` ends caffeinate with the broker, even one that crashes before it can stop it.
const caffeinate = (): ChildProcess => spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });

/**
 * Keeps the Mac awake for `ms` from a process of its own, so it outlives the broker. A broker that
 * restarts drops its caffeinate, and a Mac already past its idle-sleep time sleeps within seconds,
 * before the next broker holds its own.
 */
export function bridgeRestart(ms = 120_000): void {
  const child = spawn("/usr/bin/caffeinate", ["-i", "-t", String(Math.round(ms / 1000))], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

export class KeepAwake {
  private child?: ChildProcess;
  private releaseTimer?: NodeJS.Timeout;
  private checkTimer?: NodeJS.Timeout;
  private readonly busy: () => boolean;
  private readonly enabled: () => boolean;
  private readonly start: () => ChildProcess;

  constructor(busy: () => boolean, enabled: () => boolean, start = caffeinate) {
    this.busy = busy;
    this.enabled = enabled;
    this.start = start;
  }

  get holding(): boolean {
    return !!this.child;
  }

  /** Looks again within a second; call it whenever work may have started or stopped. */
  update(): void {
    this.checkTimer ??= setTimeout(() => {
      this.checkTimer = undefined;
      this.check();
    }, 1000);
  }

  check(): void {
    if (!this.enabled()) return this.release();
    if (!this.busy()) {
      if (this.child && !this.releaseTimer) this.releaseTimer = setTimeout(() => this.release(), GRACE_MS);
      return;
    }
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    if (this.child) return;
    const child = this.start();
    child.on("error", (e) => console.error(`switchyard: couldn't keep the Mac awake: ${e.message}`));
    // One that ends by itself is started again at the next check that finds work.
    child.on("exit", () => { if (this.child === child) this.child = undefined; });
    this.child = child;
  }

  release(): void {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.child?.kill();
    this.child = undefined;
  }

  stop(): void {
    clearTimeout(this.checkTimer);
    this.release();
  }
}

/**
 * How long since the user last touched the keyboard, mouse or trackpad, in ms; undefined if it
 * can't be read. The Mac wakes on its own every few minutes for maintenance with no one there,
 * which this tells apart from the user coming back.
 */
export async function userIdleMs(): Promise<number | undefined> {
  const { stdout } = await promisify(execFile)("/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-d", "4", "-r", "-k", "HIDIdleTime"]).catch(() => ({ stdout: "" }));
  const ns = /"HIDIdleTime" = (\d+)/.exec(stdout)?.[1];
  return ns === undefined ? undefined : Number(ns) / 1e6;
}
