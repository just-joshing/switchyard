import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SWITCHYARD_STATE = mkdtempSync(join(tmpdir(), "switchyard-migrate-"));
const { apply, migrate, plan, reportFile, requestFile, runRequested } = await import("../src/broker/migrate.ts");

const at = "2026-12-10T00:00:00.000Z";
const effort = (id: string, name: string, extra = {}) => ({ id, name, dir: `/efforts/${id}`, links: [], createdAt: at, ...extra });
const goal = (status: string) => ({ goal: { text: "x", status, updatedAt: at } });
const session = (id: string, effortId: string, extra = {}) => ({ id, effortId, title: id, createdAt: at, lastActiveAt: at, ...extra });

// Shaped like the real state: areas with leads and workers, one archived, goals under an area and
// without one, met goals, a conversation already tagged, Scratch, automation runs and the main window.
const fixture = () => ({
  efforts: [
    effort("scratch", "Scratch", { scratch: true }),
    effort("automations", "Automation runs"),
    effort("switchyard-setup", "Switchyard & setup", { area: true, leadId: "area-lead" }),
    effort("nas-network", "NAS & network", { area: true, leadId: "nas-lead" }),
    effort("rip-dvd-content", "Media", { area: true, leadId: "media-lead", archivedAt: at }),
    effort("redesign", "Switchyard redesign", { under: "switchyard-setup", leadId: "redesign-lead", ...goal("active") }),
    effort("effort-leads", "Effort leads", { under: "switchyard-setup", leadId: "leads-lead", ...goal("met") }),
    effort("phone-photos", "Phone photos + NAS backups", { leadId: "photos-lead", ...goal("active") }),
    effort("questions", "Questions and checks", { leadId: "questions-lead", ...goal("met"), archivedAt: at }),
  ],
  sessions: [
    session("area-lead", "switchyard-setup"),
    session("worker", "switchyard-setup", { startedBy: "area-lead" }),
    session("old", "switchyard-setup", { closedAt: at }),
    session("nas-lead", "nas-network"),
    session("media-lead", "rip-dvd-content", { closedAt: at }),
    session("media-chat", "rip-dvd-content", { startedBy: "media-lead" }),
    session("redesign-lead", "redesign", { unread: true }),
    session("redesign-worker", "redesign", { parentId: "redesign-lead" }),
    session("leads-lead", "effort-leads", { unread: true }),
    session("leads-other", "effort-leads", { topic: "Switchyard", unread: true, lastActiveAt: "2026-12-11T00:00:00.000Z" }),
    session("photos-lead", "phone-photos"),
    session("questions-lead", "questions", { unread: true }),
    session("quick", "scratch"),
    session("run", "automations", { automation: "nightly" }),
  ],
  windows: [{ id: "main", lastSeenAt: at, aerospaceId: "64661", workspace: "T" }, { id: "addon-today", lastSeenAt: at }],
});

const topicsOf = (state: any) => Object.fromEntries(state.sessions.filter((s: any) => s.topic).map((s: any) => [s.id, s.topic]));

test("areas become topics, and each open top-level conversation gets its area's or a topic that fits its goal", () => {
  const state: any = fixture();
  const { changes, report } = plan(state, (id) => (id === "switchyard-setup" ? 5 : 0));
  apply(state, changes);

  assert.deepEqual(Object.fromEntries(state.efforts.filter((e: any) => e.topic).map((e: any) => [e.id, e.topic])), {
    "switchyard-setup": "Switchyard", "nas-network": "NAS & network", "rip-dvd-content": "Media",
  }, "an area reuses an existing topic that fits its name, else it's named after itself");
  assert.deepEqual(topicsOf(state), {
    "area-lead": "Switchyard", "nas-lead": "NAS & network", "media-chat": "Media",
    "redesign-lead": "Switchyard", "leads-lead": "Switchyard", "leads-other": "Switchyard", "photos-lead": "NAS & network",
  }, "helpers, closed conversations, Scratch, automation runs and a goal nothing fits stay untagged");
  assert.deepEqual(state.sessions.filter((s: any) => s.unread).map((s: any) => s.id), ["redesign-lead"], "met goals' conversations are read; an active goal's stays unread");
  assert.deepEqual(state.windows.map((w: any) => w.id), ["all", "addon-today"]);
  assert.equal(state.windows[0].workspace, "T");

  const text = report.join("\n");
  assert.match(text, /area "Switchyard & setup" → "Switchyard" \(an existing topic\); its 5 area-wide decisions reach every conversation tagged "Switchyard"/);
  assert.match(text, /goal "Phone photos \+ NAS backups" \(no area, active\) → "NAS & network", which fits its name/);
  assert.match(text, /goal "Questions and checks" \(no area, met\) → no topic/);
  assert.match(text, /Left as they are, untagged, in the list window: Scratch \(1 open conversation\), Automation runs \(1 open conversation\)/);
});

test("a dry run writes nothing; a real run backs up first, a second does nothing, and --reverse undoes only what it changed", () => {
  const dir = mkdtempSync(join(tmpdir(), "switchyard-migrate-run-"));
  const original = JSON.stringify(fixture(), null, 2);
  const decisions = `${JSON.stringify({ id: "d1", effortId: "switchyard-setup", at, kind: "recorded", text: "x", by: "user", areaWide: true })}\n`;
  writeFileSync(join(dir, "state.json"), original);
  writeFileSync(join(dir, "decisions.jsonl"), decisions);

  assert.match(migrate(dir, { dryRun: true }), /^Dry run: nothing was written\.\nMoving to topics: 13 changes\.\nTopics:/);
  assert.equal(readFileSync(join(dir, "state.json"), "utf8"), original);
  assert.deepEqual(readdirSync(dir).sort(), ["decisions.jsonl", "state.json"]);

  runRequested(dir);
  assert.deepEqual(readdirSync(dir).sort(), ["decisions.jsonl", "state.json"], "a broker starting with no request leaves the state alone");
  assert.match(migrate(dir, { now: new Date(at) }), /its 1 area-wide decision reaches/);
  const backup = join(dir, "migrations", "topics-2026-12-10T00-00-00-000Z");
  assert.equal(readFileSync(join(backup, "state.json"), "utf8"), original);
  assert.equal(readFileSync(join(backup, "decisions.jsonl"), "utf8"), decisions);
  const migrated = readFileSync(join(dir, "state.json"), "utf8");
  assert.deepEqual(JSON.parse(migrated).topicsMigration, { at, backup: "migrations/topics-2026-12-10T00-00-00-000Z" });

  assert.match(migrate(dir), /^Already migrated on 2026-12-10/);
  assert.equal(readFileSync(join(dir, "state.json"), "utf8"), migrated, "a second run changes nothing");

  // Retagged after the migration, so --reverse leaves it.
  const later = JSON.parse(migrated);
  later.sessions.find((s: any) => s.id === "nas-lead").topic = "Home network";
  writeFileSync(join(dir, "state.json"), JSON.stringify(later, null, 2));
  writeFileSync(requestFile(dir), JSON.stringify({ reverse: true }));
  runRequested(dir);
  assert.match(readFileSync(reportFile(dir), "utf8"), /left as it is, since it changed after the migration: sessions nas-lead topic/);
  assert.ok(!readdirSync(dir).includes("migrate-request.json"), "the request is used up, so the next start doesn't run it again");
  const back = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  const expected = JSON.parse(original);
  expected.sessions.find((s: any) => s.id === "nas-lead").topic = "Home network";
  assert.deepEqual(back, expected);
  assert.equal(readFileSync(join(dir, "decisions.jsonl"), "utf8"), decisions);
  assert.match(migrate(dir, { reverse: true }), /Nothing to reverse/);
});
