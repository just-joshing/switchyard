// `switchyard migrate`: the one-time move from efforts, areas and goals to conversations tagged with
// topics. It never runs on its own. What it changes in state.json:
//   - each area gets a topic (Effort.topic): an existing topic that fits its name, else its name;
//   - every open top-level conversation in an area, or in a goal or other effort under one, gets that
//     topic, and one in an effort with no area gets a topic that fits the effort's name, if any does;
//   - an open top-level conversation in a met or dropped goal is marked read, so it folds into Done;
//   - the main window's record becomes the list window's, keeping its workspace.
// A conversation that already has a topic keeps it, and a helper shows its top conversation's.
// Scratch and Automation runs are left alone. decisions.jsonl isn't rewritten: an area's area-wide
// decisions reach every conversation tagged with its topic through Effort.topic (see topicWide).
// Each change is recorded with its value before, in a backup folder next to copies of both files,
// and state.json says which folder, so --reverse puts back only what the migration changed.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { topOf } from "../ui/list.ts";
import { LIST } from "../ui/links.ts";
import { Decisions, isArea, tracksGoals } from "./goals.ts";
import type { Effort, SessionRecord, StateFile } from "./store.ts";
import { fitTopic, topics } from "./topics.ts";

// The list window's name before topics.
const MAIN = "main";

export interface Change { on: "efforts" | "sessions" | "windows"; id: string; field: string; before?: unknown; after?: unknown }

export interface Plan { changes: Change[]; report: string[] }

/** Its name in the list, as Hub.title gives it: a lead goes by its effort's. */
function title(s: SessionRecord, e: Effort | undefined): string {
  const name = (e?.leadId === s.id && !e.archivedAt ? e.name : s.display ?? s.title ?? "(untitled)").split("\n")[0];
  return `${name.length > 70 ? `${name.slice(0, 69)}…` : name} (${s.id.slice(0, 8)})`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the migration would change in `state`, and the report that says so. `areaWide` counts each effort's area-wide decisions. */
export function plan(state: StateFile, areaWide: (effortId: string) => number = () => 0): Plan {
  if (state.topicsMigration) return { changes: [], report: [`Already migrated on ${state.topicsMigration.at}; nothing to do. --reverse undoes it.`] };
  const changes: Change[] = [];
  const report: string[] = [];
  const efforts = new Map(state.efforts.map((e) => [e.id, e]));
  const existing = topics(state.sessions);

  const areaTopic = new Map<string, string>();
  for (const e of state.efforts.filter(isArea)) {
    const topic = e.topic ?? fitTopic(e.name, existing) ?? e.name;
    areaTopic.set(e.id, topic);
    if (!e.topic) changes.push({ on: "efforts", id: e.id, field: "topic", after: topic });
  }
  const pool = [...new Set([...areaTopic.values(), ...existing])];
  const topicFor = (e: Effort | undefined) => !e || !tracksGoals(e) ? undefined
    : areaTopic.get(e.id) ?? areaTopic.get(e.under ?? "") ?? fitTopic(e.name, pool);

  report.push("Topics:");
  for (const e of state.efforts.filter(isArea)) {
    const t = areaTopic.get(e.id)!;
    const shared = areaWide(e.id);
    const decisions = !shared ? "" : `; its ${plural(shared, "area-wide decision")} ${shared === 1 ? "reaches" : "reach"} every conversation tagged "${t}"`;
    report.push(`  area "${e.name}"${e.archivedAt ? " (archived)" : ""} → "${t}"${t === e.name ? "" : " (an existing topic)"}${decisions}`);
  }
  for (const e of state.efforts.filter((x) => !isArea(x) && tracksGoals(x) && !x.under && x.goal)) {
    const t = topicFor(e);
    report.push(`  goal "${e.name}" (no area, ${e.goal!.status}) → ${t ? `"${t}", which fits its name` : "no topic; nothing fits its name"}`);
  }

  const tops = topOf(state.sessions);
  const convs = state.sessions.filter((s) => !s.closedAt && tops.get(s.id) === s.id);
  const tagged = new Map<string, string[]>();
  const kept: string[] = [], read: string[] = [], untagged: string[] = [];
  for (const s of convs) {
    const e = efforts.get(s.effortId);
    const t = topicFor(e);
    const where = !e ? "" : isArea(e) ? "" : e.goal ? ` in goal "${e.name}"` : ` in "${e.name}"`;
    if (s.topic) kept.push(`${title(s, e)}: "${s.topic}"`);
    else if (t) {
      changes.push({ on: "sessions", id: s.id, field: "topic", after: t });
      tagged.set(t, [...(tagged.get(t) ?? []), `${title(s, e)}${where}${e?.leadId === s.id ? ", its lead" : ""}`]);
    } else if (e && tracksGoals(e)) untagged.push(`${title(s, e)}${where}`);
    if (s.unread && (e?.goal?.status === "met" || e?.goal?.status === "dropped")) {
      changes.push({ on: "sessions", id: s.id, field: "unread", before: true });
      read.push(`${title(s, e)} (goal "${e.name}", ${e.goal.status})`);
    }
  }
  const list = (head: string, items: string[]) => items.length ? [head, ...items.map((x) => `    - ${x}`)] : [];
  report.push(`Conversations tagged: ${[...tagged.values()].flat().length}`);
  for (const [t, items] of tagged) report.push(...list(`  "${t}" (${items.length}):`, items));
  report.push(...list(`  Keep the topic they have (${kept.length}):`, kept));
  report.push(...list(`  Stay untagged; nothing fits (${untagged.length}):`, untagged));
  report.push(...list(`Marked read, so they fold into Done once nothing they made is moving (${read.length}):`, read));

  const main = state.windows.find((w) => w.id === MAIN);
  if (main && !state.windows.some((w) => w.id === LIST)) {
    changes.push({ on: "windows", id: MAIN, field: "id", before: MAIN, after: LIST });
    report.push(`Window "${MAIN}" becomes "${LIST}", the list window${main.workspace ? `, on workspace ${main.workspace}` : ""}.`);
  } else if (main) report.push(`Window "${MAIN}" stays as it is: there's already a "${LIST}" window.`);

  const loose = (id: string) => convs.filter((s) => s.effortId === id).length;
  const bins = state.efforts.filter((e) => !tracksGoals(e)).map((e) => `${e.name} (${plural(loose(e.id), "open conversation")})`);
  if (bins.length) report.push(`Left as they are, untagged, in the list window: ${bins.join(", ")}.`);
  report.push("Nothing else changes: efforts, goals, leads, helpers, closed conversations and decisions.jsonl stay as they are.");
  return { changes, report: [`Moving to topics: ${plural(changes.length, "change")}.`, ...report] };
}

/**
 * Makes each change, or undoes it with `back`, where the record still holds the value it's changed
 * from. Returns the ones it skipped because the record has gone or changed since.
 */
export function apply(state: StateFile, changes: Change[], back = false): Change[] {
  const skipped: Change[] = [];
  for (const c of back ? [...changes].reverse() : changes) {
    const [from, to] = back ? [c.after, c.before] : [c.before, c.after];
    const recs = state[c.on] as unknown as Record<string, unknown>[];
    const rec = recs.find((r) => r.id === (c.field === "id" ? from : c.id));
    if (!rec || rec[c.field] !== from || (c.field === "id" && recs.some((r) => r.id === to))) { skipped.push(c); continue; }
    if (to === undefined) delete rec[c.field];
    else rec[c.field] = to;
  }
  return skipped;
}

function writeAtomic(file: string, text: string): void {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

/** Runs the migration on the state folder `dir`, or undoes it with `reverse`, and returns what it did or, with `dryRun`, would do. */
export function migrate(dir: string, opts: { dryRun?: boolean; reverse?: boolean; now?: Date } = {}): string {
  const file = join(dir, "state.json");
  if (!existsSync(file)) throw new Error(`no state.json in ${dir}`);
  const state: StateFile = JSON.parse(readFileSync(file, "utf8"));
  const at = (opts.now ?? new Date()).toISOString();
  const dry = opts.dryRun ? "Dry run: nothing was written.\n" : "";

  let changes: Change[], report: string[];
  if (opts.reverse) {
    const done = state.topicsMigration;
    if (!done) return `${dry}Nothing to reverse: state.json records no migration.`;
    changes = JSON.parse(readFileSync(join(dir, done.backup, "changes.json"), "utf8"));
    const skipped = apply(state, changes, true);
    delete state.topicsMigration;
    report = [`Reversing the migration of ${done.at}: ${plural(changes.length - skipped.length, "change")} undone.`,
      ...skipped.map((c) => `  left as it is, since it changed after the migration: ${c.on} ${c.id} ${c.field}`)];
  } else {
    const decisions = new Decisions(join(dir, "decisions.jsonl"));
    ({ changes, report } = plan(state, (id) => decisions.of(id).filter((d) => d.areaWide).length));
    if (!changes.length) return `${dry}${report.join("\n")}`;
    apply(state, changes);
  }
  if (opts.dryRun) return `${dry}${report.join("\n")}`;

  const backup = join("migrations", `${opts.reverse ? "reverse-" : ""}topics-${at.replace(/[:.]/g, "-")}`);
  mkdirSync(join(dir, backup), { recursive: true });
  copyFileSync(file, join(dir, backup, "state.json"));
  if (existsSync(join(dir, "decisions.jsonl"))) copyFileSync(join(dir, "decisions.jsonl"), join(dir, backup, "decisions.jsonl"));
  if (!opts.reverse) {
    writeFileSync(join(dir, backup, "changes.json"), JSON.stringify(changes, null, 2));
    state.topicsMigration = { at, backup };
  }
  writeAtomic(file, JSON.stringify(state, null, 2));
  return [...report, `Backed up state.json and decisions.jsonl to ${join(dir, backup)}.`].join("\n");
}

// A running broker saves its own copy of state.json, so `switchyard migrate` asks it to restart and
// the next broker runs the migration before it loads the state.
export const requestFile = (dir: string) => join(dir, "migrate-request.json");
export const reportFile = (dir: string) => join(dir, "migrate-report.txt");

/** Runs a migration `switchyard migrate` asked for, if it asked, and leaves its report for the command to print. */
export function runRequested(dir: string): void {
  if (!existsSync(requestFile(dir))) return;
  let text: string;
  try {
    const { reverse } = JSON.parse(readFileSync(requestFile(dir), "utf8"));
    text = migrate(dir, { reverse: !!reverse });
  } catch (e: any) {
    text = `The migration failed, and state.json is as it was: ${e?.message ?? e}`;
  }
  rmSync(requestFile(dir), { force: true });
  writeAtomic(reportFile(dir), text);
  console.log(`switchyard: ${text.split("\n")[0]}`);
}
