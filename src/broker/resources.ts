// Memory awareness. Samples system pressure and the memory of every copilot process tree, holds
// heavy work (starting or resuming a session) until memory is back to normal, and kills process
// trees completely.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface Resources {
  /** kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical. */
  level: number;
  /**
   * kern.memorystatus_level: the share of memory the kernel can still hand out before it has to
   * compress. Memory apps are using counts as available until it's compressed, so this stays high
   * on a busy Mac and only falls once the squeeze has started.
   */
  availablePct: number;
  /** Memory in use the way Activity Monitor counts it: app memory, wired and compressed. */
  usedMB: number;
  totalMB: number;
  ok: boolean;
  /**
   * Physical footprint of switchyard's own tree: the broker, its runtime and their MCP servers.
   * Footprint is what Activity Monitor's Memory column shows; resident size counts shared pages
   * once per process and reads about twice as high.
   */
  ownMB: number;
  /** Copilot processes switchyard doesn't own, such as terminal sessions. */
  other: { count: number; mb: number };
  /** The process with the largest footprint on the Mac, whoever owns it. */
  biggest?: { name: string; pid: number; mb: number };
  queued: string[];
  sampledAt: string;
}

export interface Proc { pid: number; ppid: number; rssKB: number; tty: string; comm: string }

/** Physical footprint in KB by pid, from `footprint` output. Processes that exited are missing. */
export function parseFootprints(out: string): Map<number, number> {
  const kb: Record<string, number> = { KB: 1, MB: 1024, GB: 1024 * 1024 };
  const found = new Map<number, number>();
  for (const [, pid, n, unit] of out.matchAll(/\[(\d+)\]: \S+\s+Footprint: ([\d.]+) (KB|MB|GB)/g)) found.set(Number(pid), Number(n) * kb[unit]);
  return found;
}

/** Physical footprint in KB by pid. Empty if `footprint` couldn't run. */
export async function footprints(pids: number[]): Promise<Map<number, number>> {
  if (!pids.length) return new Map();
  const { stdout } = await run("footprint", pids.flatMap((p) => ["-p", String(p)]), { maxBuffer: 8 << 20 }).catch(() => ({ stdout: "" }));
  return parseFootprints(stdout);
}

/** MB in use from `vm_stat` output, counted as Activity Monitor's "Memory Used" does. */
export function usedFromVmStat(out: string): number {
  const page = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 16384);
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)\\.`, "m").exec(out)?.[1] ?? 0);
  const app = pages("Anonymous pages") - pages("Pages purgeable");
  return Math.round(((app + pages("Pages wired down") + pages("Pages occupied by compressor")) * page) / 1048576);
}

export async function processTable(): Promise<Proc[]> {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,rss=,tty=,comm="], { maxBuffer: 8 << 20 });
  return stdout.trim().split("\n").map((line) => {
    const [pid, ppid, rss, tty, ...comm] = line.trim().split(/\s+/);
    return { pid: Number(pid), ppid: Number(ppid), rssKB: Number(rss), tty, comm: comm.join(" ") };
  });
}

export function descendants(table: Proc[], root: number, skip: Set<number> = new Set()): number[] {
  const kids = new Map<number, number[]>();
  for (const p of table) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p.pid]);
  const out: number[] = [];
  const stack = [...(kids.get(root) ?? [])];
  while (stack.length) {
    const pid = stack.pop()!;
    if (skip.has(pid)) continue;
    out.push(pid);
    stack.push(...(kids.get(pid) ?? []));
  }
  return out;
}

/** SIGTERM a process and everything under it, then SIGKILL whatever is left after `graceMs`. */
export async function killTree(root: number, graceMs = 3000): Promise<void> {
  await killAll([root, ...descendants(await processTable(), root)], graceMs);
}

/** SIGTERM each process, then SIGKILL whatever is left after `graceMs`. */
export async function killAll(pids: number[], graceMs = 3000): Promise<void> {
  for (const pid of pids) try { process.kill(pid, "SIGTERM"); } catch {}
  const until = Date.now() + graceMs;
  while (Date.now() < until && pids.some(alive)) await new Promise((r) => setTimeout(r, 100));
  for (const pid of pids) if (alive(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
}

/** Processes outside this one's tree that are Switchyard's own all the same: the runtime host. */
export const ownRoots = new Set<number>();

/** This process, the ones in ownRoots, and everything under them. */
export function ownTree(table: Proc[]): number[] {
  return [...new Set([process.pid, ...ownRoots].flatMap((root) => [root, ...descendants(table, root)]))];
}

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** A name a person recognises, from the executable's path. */
export function processName(comm: string): string {
  // Every Edge tab, app window and extension runs in a helper named for its process type, and only
  // Edge's own Task Manager can say which page a renderer belongs to.
  if (/Edge Helper \((\w+ )?Renderer\)/.test(comm)) return "Edge tab or window";
  const app = /\/([^/]+)\.app\/Contents\/MacOS\//.exec(comm)?.[1];
  return app ?? comm.split("/").pop()!;
}

const isCopilot = (p: Proc) => /(^|\/)copilot$/.test(p.comm.split(" ")[0]);

/** How long a held start waits before the session that asked for it hears why. */
export const LONG_WAIT_MS = 30 * 60_000;

/** A start held until memory allows it. */
export interface Hold {
  label: string;
  /** The session it starts, once that has an id. */
  sessionId?: string;
  /** When it was held, and memory then. */
  since: number;
  level: number;
  availablePct: number;
  /** Called once, if it's still held after LONG_WAIT_MS. */
  onLongWait?: () => void;
  told?: boolean;
}

/** What a session's summary says while it waits for memory to start. */
export const queuedView = (h: Hold) => ({ reason: "memory" as const, since: new Date(h.since).toISOString(), level: h.level, availablePct: h.availablePct });

export class ResourceMonitor {
  current: Resources = { level: 1, availablePct: 100, usedMB: 0, totalMB: 0, ok: true, ownMB: 0, other: { count: 0, mb: 0 }, queued: [], sampledAt: "" };
  private holds: (Hold & { resolve: () => void })[] = [];
  /** Good readings in a row since the last held start went. */
  private clean = 0;
  private timer?: NodeJS.Timeout;

  private readonly onChange: (r: Resources) => void;
  private readonly minFreePct: number;
  private readonly enabled: () => boolean;

  constructor(onChange: (r: Resources) => void, minFreePct = 30, enabled = () => true) {
    this.onChange = onChange;
    this.minFreePct = minFreePct;
    this.enabled = enabled;
  }

  start(intervalMs = 5000): void {
    const tick = () => this.sample().catch((e) => {
      console.error("resource sample failed", e);
      // A reading that can't be taken mustn't hold starts forever, so it counts as a good one.
      this.gate(true);
    }).finally(() => {
      this.timer = setTimeout(tick, intervalMs);
    });
    tick();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Whether a start asked for now would be held. */
  wouldHold(): boolean {
    return this.enabled() && (!this.current.ok || this.holds.length > 0);
  }

  heldFor(sessionId: string): Hold | undefined {
    return this.holds.find((h) => h.sessionId === sessionId);
  }

  /**
   * Resolves when memory allows heavy work, in the order it was asked for. Aborting `signal` takes
   * the work out of the queue and rejects.
   */
  async admit(label: string, opts: { sessionId?: string; signal?: AbortSignal; onLongWait?: () => void } = {}): Promise<void> {
    const { signal } = opts;
    signal?.throwIfAborted();
    if (!this.wouldHold()) return;
    await new Promise<void>((resolve, reject) => {
      const { level, availablePct } = this.current;
      const hold = { label, sessionId: opts.sessionId, onLongWait: opts.onLongWait, since: Date.now(), level, availablePct, resolve: () => { signal?.removeEventListener("abort", leave); resolve(); } };
      const leave = () => {
        this.holds = this.holds.filter((h) => h !== hold);
        console.log(`switchyard: ${label} left the memory queue`);
        this.publish();
        reject(signal!.reason);
      };
      signal?.addEventListener("abort", leave, { once: true });
      this.holds.push(hold);
      console.log(`switchyard: holding ${label} for memory: pressure level ${level}, ${availablePct}% available (it needs normal and ${this.minFreePct}%+)`);
      this.publish();
    });
  }

  /**
   * Takes one memory reading. A held start goes after two good readings in a row, so one dip after
   * a process exits doesn't count, and the next waits for two more so each start shows what it
   * costs first. Turning the gate off lets every held start go at once.
   */
  gate(ok: boolean, now = Date.now()): void {
    if (!this.enabled()) {
      while (this.holds.length) this.release(this.holds[0], now, "the memory gate is off");
      return;
    }
    this.clean = ok ? this.clean + 1 : 0;
    for (const h of this.holds) {
      if (h.told || now - h.since < LONG_WAIT_MS) continue;
      h.told = true;
      console.log(`switchyard: ${h.label} has waited ${Math.round((now - h.since) / 60_000)} min for memory`);
      h.onLongWait?.();
    }
    if (this.clean >= 2 && this.holds.length) {
      this.clean = 0;
      this.release(this.holds[0], now, "memory is back");
    }
  }

  private release(h: Hold & { resolve: () => void }, now: number, why: string): void {
    this.holds = this.holds.filter((x) => x !== h);
    console.log(`switchyard: ${why}: ${h.label} goes after ${Math.round((now - h.since) / 1000)}s in the memory queue`);
    h.resolve();
    this.publish();
  }

  private async sample(): Promise<void> {
    const [{ stdout: level }, { stdout: available }, { stdout: total }, { stdout: vmStat }, table] = await Promise.all([
      run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]),
      run("sysctl", ["-n", "kern.memorystatus_level"]),
      run("sysctl", ["-n", "hw.memsize"]),
      run("vm_stat"),
      processTable(),
    ]);
    const mine = ownTree(table);
    const byPid = new Map(table.map((p) => [p.pid, p]));
    const others = table.filter((p) => isCopilot(p) && !mine.includes(p.pid) && !isCopilot(byPid.get(p.ppid) ?? p));
    const otherTrees = others.map((p) => [p.pid, ...descendants(table, p.pid)]);
    // Footprint is only read for a few processes; the largest by resident size are the candidates.
    const heavy = [...table].sort((a, b) => b.rssKB - a.rssKB).slice(0, 5).map((p) => p.pid);
    const foot = await footprints([...new Set([...mine, ...otherTrees.flat(), ...heavy])]);
    const top = heavy.map((pid) => ({ pid, kb: foot.get(pid) ?? byPid.get(pid)!.rssKB })).sort((a, b) => b.kb - a.kb)[0];
    // A process that exited since `ps` counts as nothing; if `footprint` itself failed, resident size
    // stands in.
    const kbOf = (pids: number[]) => pids.reduce((n, pid) => n + (foot.get(pid) ?? (foot.size ? 0 : byPid.get(pid)?.rssKB ?? 0)), 0);

    const lvl = Number(level.trim());
    const pct = Number(available.trim());
    this.current = {
      level: lvl, availablePct: pct, ok: lvl === 1 && pct >= this.minFreePct,
      usedMB: usedFromVmStat(vmStat), totalMB: Math.round(Number(total.trim()) / 1048576),
      ownMB: Math.round(kbOf(mine) / 1024),
      other: { count: others.length, mb: Math.round(kbOf(otherTrees.flat()) / 1024) },
      biggest: top && { name: processName(byPid.get(top.pid)!.comm), pid: top.pid, mb: Math.round(top.kb / 1024) },
      queued: this.holds.map((h) => h.label),
      sampledAt: new Date().toISOString(),
    };
    this.gate(this.current.ok);
    this.publish();
  }

  private publish(): void {
    this.current = { ...this.current, queued: this.holds.map((h) => h.label) };
    this.onChange(this.current);
  }
}

/**
 * The wrappers the Copilot CLI starts detached shell commands in, from `ps -axo pid=,command=`
 * output. Those commands are meant to outlive the runtime that started them.
 */
export function parseDetachedShells(out: string): Set<number> {
  return new Set([...out.matchAll(/^\s*(\d+)\s+sh -c __copilot_pid_path=/gm)].map((m) => Number(m[1])));
}

export async function detachedShells(): Promise<Set<number>> {
  const { stdout } = await run("ps", ["-axo", "pid=,command="], { maxBuffer: 16 << 20 }).catch(() => ({ stdout: "" }));
  return parseDetachedShells(stdout);
}

/** The detached shell commands running under `root`. */
export async function detachedUnder(root: number): Promise<number[]> {
  const [table, detached] = await Promise.all([processTable().catch(() => []), detachedShells()]);
  return descendants(table, root).filter((pid) => detached.has(pid));
}
