import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SWITCHYARD_STATE = mkdtempSync(join(tmpdir(), "switchyard-topics-"));
const { matchTopic, topicOf, topics, topicNote } = await import("../src/broker/topics.ts");
const { filingNote } = await import("../src/broker/goals.ts");
const { Hub } = await import("../src/broker/hub.ts");
const { ResourceMonitor } = await import("../src/broker/resources.ts");

test("a topic name reuses the existing topic it matches, and makes a new one otherwise", () => {
  const recs = [
    { id: "a", topic: "Home server", lastActiveAt: "2026-12-01" },
    { id: "b", topic: "NAS", lastActiveAt: "2026-12-10" },
    { id: "c", topic: "home servers", lastActiveAt: "2026-12-05" },
    { id: "d", lastActiveAt: "2026-12-11" },
  ];
  const existing = topics(recs);
  assert.deepEqual(existing, ["NAS", "home servers"], "newest spelling of each topic, newest first");
  assert.equal(matchTopic("nas", existing), "NAS");
  assert.equal(matchTopic(" Home-Server ", existing), "home servers");
  assert.equal(matchTopic("  Money   stuff ", existing), "Money stuff");
  assert.equal(matchTopic("  ", existing), undefined);
  assert.equal(matchTopic("C#", ["C++"]), "C#", "symbols tell topics apart");
  assert.equal(matchTopic("-", ["_"]), "-");
  assert.match(topicNote(existing), /Reuse one of these .*: NAS, home servers\./);
  assert.match(topicNote([]), /no topics yet/);
});

test("a helper shows its top conversation's topic, and a loop of creators doesn't hang", () => {
  const recs: Record<string, any> = {
    top: { id: "top", topic: "NAS", lastActiveAt: "" },
    worker: { id: "worker", startedBy: "top", lastActiveAt: "" },
    sub: { id: "sub", parentId: "worker", lastActiveAt: "" },
    own: { id: "own", parentId: "top", topic: "Money", lastActiveAt: "" },
    x: { id: "x", parentId: "y", lastActiveAt: "" },
    y: { id: "y", parentId: "x", lastActiveAt: "" },
  };
  const recOf = (id: string) => recs[id];
  assert.equal(topicOf("sub", recOf), "NAS");
  assert.equal(topicOf("own", recOf), "Money");
  assert.equal(topicOf("x", recOf), undefined);
});

test("the filing note offers recently finished conversations to reopen, with their topics", () => {
  const efforts = [{ id: "scratch", name: "Scratch", scratch: true }];
  const finished = [{ id: "f1", title: "Login test failure", effort: "Scratch", topic: "Work", lastActiveAt: "2026-12-14T10:00:00Z" }];
  const note = filingNote({ id: "scratch", name: "Scratch" }, efforts, [], {}, finished);
  assert.match(note, /same task as one of the recently finished conversations .*`continueIn`: that reopens it/);
  assert.match(note, /Recently finished conversations:\n- Login test failure \(id f1\) in Scratch, topic Work, last active 2026-12-14/);
  assert.doesNotMatch(filingNote({ id: "scratch", name: "Scratch" }, efforts), /finished/);
});

function hubWith(recs: Record<string, any>) {
  const store = {
    updateSession: (id: string, patch: object) => Object.assign(recs[id], patch), settings: () => ({}), efforts: () => [], effort: () => undefined,
    sessions: () => Object.values(recs), session: (id: string) => recs[id],
  };
  const h = new Hub(store as any, new ResourceMonitor(() => {}), {} as any, () => {}) as any;
  for (const r of Object.values(recs)) h.entry(r);
  const log: string[] = [];
  h.send = async (id: string, text: string, _delivery?: string, mode?: string) => { log.push(`send ${id} (${mode}): ${text}`); recs[id].closedAt = undefined; recs[id].userAt = new Date().toISOString(); };
  h.close = async (id: string) => { log.push(`close ${id}`); recs[id].closedAt = "now"; };
  return { h, log };
}

const rec = (id: string, extra = {}) => ({ id, effortId: "scratch", title: id, createdAt: "", lastActiveAt: "", ...extra });

test("handing a new conversation to a finished one reopens it, and Start fresh closes it again and gives the task back", async () => {
  const recs: Record<string, any> = { fresh: rec("fresh"), old: rec("old", { closedAt: "2026-12-10T00:00:00Z" }) };
  const { h, log } = hubWith(recs);
  await h.fileSession("fresh", { continueIn: "old", handoff: "The login test fails again" });
  assert.equal(recs.old.routed.length, 1);
  assert.equal(recs.old.routed[0].from, "fresh");
  assert.equal(recs.old.routed[0].reopened, true);

  assert.equal(recs.fresh.fileTo, "close");

  log.length = 0;
  await h.separate("fresh");
  assert.equal(recs.fresh.fileTo, undefined, "undone before its turn ended, it isn't closed when it does end");
  assert.equal(recs.old.routed, undefined);
  assert.equal(log[0], "close old");
  assert.match(log[1], /^send fresh \(autopilot\): .*kept as its own conversation rather than added to "old"/);
  await assert.rejects(h.separate("fresh"), /wasn't added to another one/);
});

test("Keep separate leaves an open conversation open and tells it to drop the message, once the user has written to it", async () => {
  const recs: Record<string, any> = { fresh: rec("fresh"), open: rec("open"), reused: rec("reused", { closedAt: "2026-12-10T00:00:00Z" }), later: rec("later") };
  const { h, log } = hubWith(recs);
  await h.fileSession("fresh", { continueIn: "open", handoff: "The NAS copy is slow" });
  assert.equal(recs.open.routed[0].reopened, undefined);
  await h.fileSession("later", { continueIn: "reused", handoff: "Again" });
  recs.reused.userAt = new Date(Date.now() + 1000).toISOString();

  h.live.get("open").mode = "interactive";

  log.length = 0;
  await h.separate("fresh");
  await h.separate("later");
  assert.deepEqual(log.map((x) => x.split(":")[0]), ["send open (interactive)", "send fresh (autopilot)", "send reused (autopilot)", "send later (autopilot)"], "each keeps its own mode");
  assert.match(log[0], /Drop any work you started on it/);
});

test("Keep separate that fails to reach a conversation can be tried again", async () => {
  const recs: Record<string, any> = { fresh: rec("fresh"), open: rec("open") };
  const { h, log } = hubWith(recs);
  await h.fileSession("fresh", { continueIn: "open", handoff: "The NAS copy is slow" });
  const send = h.send;
  h.send = async () => { throw new Error("it's open in a terminal"); };
  await assert.rejects(h.separate("fresh"), /open in a terminal/);
  assert.equal(recs.open.routed.length, 1);
  h.send = send;
  log.length = 0;
  await h.separate("fresh");
  assert.equal(recs.open.routed, undefined);
  assert.equal(log.length, 2);
});

test("set_topic tags a top conversation with the matching topic; a helper can't set its own", () => {
  const recs: Record<string, any> = { a: rec("a", { topic: "NAS", lastActiveAt: "2026-12-01" }), b: rec("b"), w: rec("w", { startedBy: "b" }) };
  const { h } = hubWith(recs);
  assert.equal(h.setTopic("b", "nas"), "NAS");
  assert.equal(recs.b.topic, "NAS");
  assert.equal(h.summary(h.live.get("w")).topic, "NAS");
  assert.throws(() => h.setTopic("w", "Money"), /top conversation's topic/);
  assert.equal(h.setTopic("b", ""), undefined);
  assert.equal(recs.b.topic, undefined);
  // A helper whose conversation closed stands at the top of the list, so it takes its own topic.
  recs.b.closedAt = "now";
  assert.equal(h.setTopic("w", "Money"), "Money");
});

test("a conversation tagged with an area's topic hears the area's area-wide decisions, wherever it's filed", async () => {
  const efforts = [
    { id: "scratch", name: "Scratch", scratch: true },
    { id: "nas-network", name: "NAS & network", area: true, topic: "NAS & network" },
    { id: "pics", name: "Organize Pics", area: true },
  ];
  const recs: Record<string, any> = {
    old: rec("old", { topic: "NAS & network" }), fresh: rec("fresh"), helper: rec("helper", { parentId: "fresh" }),
    inArea: rec("inArea", { effortId: "nas-network", topic: "NAS & network" }),
  };
  const decisions = [
    { id: "shared", effortId: "nas-network", at: "2026-12-01", kind: "recorded", text: "Never force-push to main", by: "user", areaWide: true },
    { id: "thread", effortId: "nas-network", at: "2026-12-02", kind: "recorded", text: "Thread only", by: "user", sessionId: "x" },
    { id: "pics", effortId: "pics", at: "2026-12-03", kind: "recorded", text: "No topic yet", by: "user", areaWide: true },
  ];
  const store = {
    updateSession: (id: string, patch: object) => Object.assign(recs[id], patch), efforts: () => efforts, effort: () => undefined,
    session: (id: string) => recs[id], sessions: () => Object.values(recs), decisions: { of: (id: string) => decisions.filter((d) => d.effortId === id) },
  };
  const h = new Hub(store as any, new ResourceMonitor(() => {}), {} as any, () => {}) as any;
  for (const r of Object.values(recs)) h.entry(r);

  const tagged = await h.topicTool().handler({ topic: "nas & Network" }, { sessionId: "fresh" });
  assert.match(tagged, /^Tagged "NAS & network", the existing topic that matches\.\n\nDecisions for every conversation tagged "NAS & network", oldest first:\n- 2026-12-01: Never force-push to main\nFollow these/);
  assert.doesNotMatch(tagged, /Thread only|No topic yet/);
  assert.match(h.topicDecisions(["helper"], "scratch"), /Never force-push to main/, "a helper hears its top conversation's");
  assert.match(h.topicDecisions([undefined, "old"], "scratch"), /Never force-push to main/, "a session not in the store yet goes by its creator");
  assert.equal(h.topicDecisions(["inArea"], "nas-network"), undefined, "inside the area its effort note has them already");
  assert.equal(await h.topicTool().handler({ topic: "Money" }, { sessionId: "fresh" }), 'Tagged "Money".');
});

test("decisions from two areas on one topic come oldest first across both", async () => {
  const { topicWide } = await import("../src/broker/goals.ts");
  const efforts = [{ id: "a", area: true, topic: "NAS" }, { id: "b", area: true, topic: "nas" }];
  const of = (id: string) => (id === "a" ? [{ at: "2026-12-03", areaWide: true, text: "a new" }] : [{ at: "2026-12-01", areaWide: true, text: "b old" }, { at: "2026-12-05", areaWide: true, text: "b newest" }]) as any;
  assert.deepEqual(topicWide("NAS", efforts, of).map((d) => d.text), ["b old", "a new", "b newest"]);
});
