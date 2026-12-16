// Notices when the instructions, skills or hooks the CLI reads change on disk, so open sessions can
// load them again. The folders are mostly symlinks that a sync job swaps, and their targets change
// in place, so this polls a fingerprint of everything reachable through them rather than watching
// for file events.
import { readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

export type SetupPart = "instructions" | "skills" | "hooks";
export type SetupRoots = Record<SetupPart, string[]>;

const POLL_MS = 10_000;
const MAX_DEPTH = 5;
const MAX_ENTRIES = 5000;

/**
 * Paths, symlink targets, sizes and modified times of everything under `roots`, following symlinks.
 * A missing root counts as empty, so one that appears later is a change.
 */
export function fingerprint(roots: string[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (path: string, depth: number) => {
    if (out.length >= MAX_ENTRIES) return;
    let link = "";
    try { link = readlinkSync(path); } catch {}
    let st;
    try { st = statSync(path); } catch { if (link) out.push(`${path}->${link} missing`); return; }
    out.push(`${path}${link ? `->${link}` : ""} ${st.size} ${st.mtimeMs}`);
    if (!st.isDirectory() || depth >= MAX_DEPTH) return;
    let real: string;
    try { real = realpathSync(path); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    let names: string[];
    try { names = readdirSync(path).filter((n) => n !== ".git" && n !== "node_modules").sort(); } catch { return; }
    for (const n of names) walk(join(path, n), depth + 1);
  };
  for (const root of roots) walk(root, 0);
  return out.join("\n");
}

/**
 * Polls each part's folders and reports the parts that changed. A change is reported only once it
 * holds still for a poll, so a sync swapping many links at once is one report, not several.
 */
export class SetupWatcher {
  private known: Partial<Record<SetupPart, string>> = {};
  private last: Partial<Record<SetupPart, string>> = {};
  private timer?: NodeJS.Timeout;
  private readonly roots: () => SetupRoots;
  private readonly onChange: (parts: SetupPart[]) => void;

  constructor(roots: () => SetupRoots, onChange: (parts: SetupPart[]) => void) {
    this.roots = roots;
    this.onChange = onChange;
  }

  start(every = POLL_MS): void {
    this.poll();
    this.timer = setInterval(() => this.poll(), every);
  }

  stop(): void { clearInterval(this.timer); }

  poll(): void {
    const changed: SetupPart[] = [];
    for (const [part, dirs] of Object.entries(this.roots()) as [SetupPart, string[]][]) {
      const now = fingerprint(dirs);
      if (this.known[part] === undefined) { this.known[part] = this.last[part] = now; continue; }
      if (now !== this.last[part]) { this.last[part] = now; continue; }
      if (now !== this.known[part]) { this.known[part] = now; changed.push(part); }
    }
    if (changed.length) this.onChange(changed);
  }
}
