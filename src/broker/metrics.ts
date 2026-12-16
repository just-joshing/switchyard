// Counts how often the user has to step in, the measure for the "work on the factory" north star.
// Every message the user sends is recorded in interventions.jsonl, classified by when it was sent:
//   task      first message of a session
//   steer     sent while the session was working, interrupting it
//   queued    sent while it was working, to run after the turn
//   followup  sent after the session finished a turn (a correction or a new ask)
//   answer    a reply to a question, form or plan approval
//   agent-answer  a session that created this one answered its question; not the user, so not counted
//   wait      time a session spent waiting on the user (waitMs), recorded when it stops waiting
//   settled   the session finished a turn for the first time; one-shot only counts settled sessions
//   moved     the session moved to another effort (effortId); its earlier records count there too
// Tooling that improves the factory reads the file to find the efforts that needed the user most.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "./paths.ts";

export type Kind = "task" | "steer" | "queued" | "followup" | "answer" | "agent-answer" | "wait" | "settled" | "moved";

export interface Record {
  ts: string;
  sessionId: string;
  effortId: string;
  kind: Kind;
  waitMs?: number;
  text?: string;
}

export interface Tally {
  tasks: number;
  interventions: number;
  steers: number;
  followups: number;
  answers: number;
  waitMs: number;
  /** Sessions given a task that finished it without needing another message. */
  oneShot: number;
}

const FILE = join(STATE_DIR, "interventions.jsonl");

export const empty = (): Tally => ({ tasks: 0, interventions: 0, steers: 0, followups: 0, answers: 0, waitMs: 0, oneShot: 0 });

export class Metrics {
  private records: Record[] = [];

  constructor() {
    if (!existsSync(FILE)) return;
    for (const line of readFileSync(FILE, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const r: Record = JSON.parse(line);
        if (r.kind === "moved") this.move(r.sessionId, r.effortId);
        this.records.push(r);
      } catch {}
    }
  }

  add(rec: Omit<Record, "ts">): void {
    const full = { ts: new Date().toISOString(), ...rec, text: rec.text?.slice(0, 200) };
    this.records.push(full);
    appendFileSync(FILE, `${JSON.stringify(full)}\n`);
  }

  /** Session ids that already had their first message counted. */
  hasTask(sessionId: string): boolean {
    return this.has(sessionId, "task");
  }

  has(sessionId: string, kind: Kind): boolean {
    return this.records.some((r) => r.sessionId === sessionId && r.kind === kind);
  }

  /** Whether the user sent the session a message of their own after its first. Answering its questions doesn't count. */
  talkedTo(sessionId: string): boolean {
    return this.records.some((r) => r.sessionId === sessionId && (r.kind === "steer" || r.kind === "queued" || r.kind === "followup"));
  }

  /** Effort a session's records were filed under, for moving a session between efforts. */
  retag(sessionId: string, effortId: string): void {
    this.move(sessionId, effortId);
    this.add({ sessionId, effortId, kind: "moved" });
  }

  private move(sessionId: string, effortId: string): void {
    for (const r of this.records) if (r.sessionId === sessionId) r.effortId = effortId;
  }

  tallies(): { byEffort: { [id: string]: Tally }; bySession: { [id: string]: Tally } } {
    const bySession: { [id: string]: Tally } = {};
    const effortOf: { [id: string]: string } = {};
    const settled = new Set<string>();
    for (const r of this.records) {
      const t = (bySession[r.sessionId] ??= empty());
      effortOf[r.sessionId] = r.effortId;
      switch (r.kind) {
        case "task": t.tasks++; break;
        case "steer": t.steers++; t.interventions++; break;
        case "queued":
        case "followup": t.followups++; t.interventions++; break;
        case "answer": t.answers++; t.interventions++; break;
        case "wait": t.waitMs += r.waitMs ?? 0; break;
        case "settled": settled.add(r.sessionId); break;
      }
    }
    const byEffort: { [id: string]: Tally } = {};
    for (const [sid, t] of Object.entries(bySession)) {
      if (t.tasks && !t.interventions && settled.has(sid)) t.oneShot = 1;
      const e = (byEffort[effortOf[sid]] ??= empty());
      for (const k of Object.keys(e) as (keyof Tally)[]) e[k] += t[k];
    }
    return { byEffort, bySession };
  }
}
