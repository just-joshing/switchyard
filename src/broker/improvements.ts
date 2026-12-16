// Reports from runs that changed Switchyard or its setup on their own, such as a nightly
// self-improvement run: what each change was, why it was made, where it landed and how to undo
// it. The new UI shows unread reports as one row under Finished. One JSON file per report.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export interface Link { label: string; url: string }
export interface Improvement {
  what: string;
  why: string;
  links: Link[];
  /** The GitHub commit or PR to revert to undo it. */
  undo?: string;
  /** The session started to undo it, once someone asked. */
  undoSession?: string;
}
export interface Report { id: string; at: string; run?: string; items: Improvement[]; readAt?: string }

// Read reports go after this long; unread ones stay until someone reads them.
const KEEP_MS = 30 * 24 * 3600_000;
const UNDOABLE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(commit\/[0-9a-f]{7,40}|pull\/\d+)$/;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** A report from a POST body, or what's wrong with it. A run with nothing to report doesn't post one. */
export function parseReport(body: any, now: Date): Report | string {
  if (!Array.isArray(body?.items) || !body.items.length) return "items lists at least one change; a run that changed nothing doesn't report";
  if (body.items.length > 50) return "a report holds at most 50 changes";
  const items: Improvement[] = [];
  for (const [i, raw] of body.items.entries()) {
    const what = text(raw?.what, 200), why = text(raw?.why, 2000);
    if (!what || !why) return `change ${i + 1} needs a what and a why`;
    if (raw.links !== undefined && !Array.isArray(raw.links)) return `change ${i + 1}'s links is a list of {label, url}`;
    const links: Link[] = [];
    for (const l of raw.links ?? []) {
      const url = text(l?.url, 500);
      if (!/^https?:\/\//.test(url)) return `change ${i + 1} has a link that isn't an http(s) URL`;
      links.push({ label: text(l?.label, 40) || "Link", url });
    }
    const undo = raw.undo === undefined ? undefined : text(raw.undo, 500);
    if (undo !== undefined && !UNDOABLE.test(undo)) return `change ${i + 1}'s undo is a GitHub commit or pull request URL`;
    items.push({ what, why, links, ...(undo && { undo }) });
  }
  return { id: `${now.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`, at: now.toISOString(), run: text(body.run, 100) || undefined, items };
}

/** What the session that undoes a change is asked to do. */
export function undoPrompt(report: Report, item: Improvement): string {
  return [
    `Undo a change ${report.run ? `"${report.run}"` : "an unattended run"} made on its own, from Switchyard's "Switchyard got better" row.`,
    `The change: ${item.what}`,
    `Why it was made: ${item.why}`,
    `Revert ${item.undo}: in a worktree, revert that commit, or the pull request's merge, on top of the repository's default branch, run its tests, and land the revert the way that repository takes changes. Then put it into use the way the repository says (a deploy, a sync), and say in one line that it's undone, with the revert's link.`,
    "If later changes built on this one and the revert doesn't apply cleanly, stop and ask before changing anything.",
  ].join("\n\n");
}

export class Improvements {
  private reports?: Map<string, Report>;
  private readonly dir: string;
  private readonly onChange: (reports: Report[]) => void;

  constructor(dir: string, onChange: (reports: Report[]) => void) {
    this.dir = dir;
    this.onChange = onChange;
  }

  /** Every kept report, newest first. */
  list(now = Date.now()): Report[] {
    if (!this.reports) {
      this.reports = new Map();
      let names: string[] = [];
      try { names = readdirSync(this.dir).filter((n) => n.endsWith(".json")); } catch {}
      for (const name of names) {
        try {
          const r = JSON.parse(readFileSync(join(this.dir, name), "utf8")) as Report;
          if (r.readAt && now - Date.parse(r.readAt) > KEEP_MS) rmSync(join(this.dir, name), { force: true });
          else this.reports.set(r.id, r);
        } catch {}
      }
    }
    return [...this.reports.values()].sort((a, b) => b.at.localeCompare(a.at));
  }

  get(id: string): Report | undefined {
    this.list();
    return this.reports!.get(id);
  }

  add(report: Report): void {
    this.list();
    this.save(report);
  }

  markRead(id: string, now = new Date()): boolean {
    const r = this.get(id);
    if (!r) return false;
    if (!r.readAt) this.save({ ...r, readAt: now.toISOString() });
    return true;
  }

  setUndoSession(id: string, index: number, sessionId: string): void {
    const r = this.get(id)!;
    this.save({ ...r, items: r.items.map((item, i) => (i === index ? { ...item, undoSession: sessionId } : item)) });
  }

  private save(report: Report): void {
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, `${report.id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(report, null, 2));
    renameSync(`${file}.tmp`, file);
    this.reports!.set(report.id, report);
    this.onChange(this.list());
  }
}
