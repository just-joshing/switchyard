import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SWITCHYARD_STATE = mkdtempSync(join(tmpdir(), "switchyard-fresh-"));
const { heavy, freshDue, FRESH_PREFIX, FRESH_RETRY_MS } = await import("../src/broker/fresh.ts");
const { apply, emptyTranscript } = await import("../src/broker/transcript.ts");
const { entries } = await import("../src/ui/chat.ts");
const { Hub } = await import("../src/broker/hub.ts");
const { ResourceMonitor } = await import("../src/broker/resources.ts");

test("a context starts fresh at 60% full, or after two compactions, but not when the system note alone fills it", () => {
  assert.equal(heavy({ current: 59_000, limit: 100_000, conversation: 40_000 }, 1), undefined);
  assert.equal(heavy({ current: 60_000, limit: 100_000, conversation: 40_000 }, 0), "it's 60% full");
  assert.equal(heavy({ current: 70_000, limit: 100_000, conversation: 10_000 }, 0), undefined, "clearing 10% wouldn't free enough to be worth it");
  assert.equal(heavy(undefined, 2), "it has been compacted 2 times");
  assert.equal(heavy(undefined, 1), undefined);
  assert.equal(heavy({ current: 30_000, limit: 100_000, conversation: 20_000 }, 0, 0.3), "it's 30% full", "a lower threshold lowers the conversation's share too");
});

test("a fresh start waits for a quiet turn boundary, and asks again only after an hour", () => {
  const quiet = { on: true, status: "idle", asking: false, incoming: false, working: false, filing: false };
  const now = 10 * FRESH_RETRY_MS;
  assert.equal(freshDue(quiet, "heavy", now), true);
  assert.equal(freshDue(quiet, undefined, now), false);
  assert.equal(freshDue({ ...quiet, on: false }, "heavy", now), false, "the setting turns it off");
  for (const busy of [{ status: "running" }, { status: "waiting" }, { asking: true }, { incoming: true }, { working: true }, { filing: true }]) {
    assert.equal(freshDue({ ...quiet, ...busy }, "heavy", now), false, JSON.stringify(busy));
  }
  assert.equal(freshDue({ ...quiet, askedAt: now - FRESH_RETRY_MS + 1 }, "heavy", now), false);
  assert.equal(freshDue({ ...quiet, askedAt: now - FRESH_RETRY_MS }, "heavy", now), true);
});

test("the transcript tracks context use and compactions, and marks where the context started fresh", () => {
  const t = emptyTranscript("idle");
  apply(t, { type: "session.usage_info", data: { currentTokens: 50, tokenLimit: 100, conversationTokens: 30 } });
  apply(t, { type: "session.usage_info", agentId: "sub", data: { currentTokens: 99, tokenLimit: 100 } });
  assert.deepEqual(t.contextUse, { current: 50, limit: 100, conversation: 30 }, "a sub-agent's window isn't the conversation's");
  apply(t, { type: "session.compaction_complete", id: "c1", data: { success: true } });
  apply(t, { type: "session.compaction_complete", id: "c2", data: { success: false } });
  assert.equal(t.compactions, 1, "a failed compaction lost nothing");

  apply(t, { type: "user.message", id: "ask", data: { content: `${FRESH_PREFIX}this conversation's context is getting heavy`, source: "system" } });
  apply(t, { type: "session.context_cleared", id: "clr", data: { messagesCleared: 12 } });
  apply(t, { type: "user.message", id: "seed", data: { content: "", transformedContent: `${FRESH_PREFIX}Switchyard cleared…`, source: "session-memory-rollover" } });
  apply(t, { type: "assistant.message", id: "a1", data: { messageId: "m1", content: "Picked up." } });
  assert.equal(t.compactions, 0);
  assert.deepEqual(t.items.map((i) => [i.kind, i.text]), [
    ["notice", "Context compacted."], ["notice", "Context compacted."],
    ["notice", "Switchyard asked for a handover, to start the context over"],
    ["notice", "Continued with a fresh context"],
    ["assistant", "Picked up."],
  ], "the seed isn't shown as something the user typed");
  assert.deepEqual(entries(t.items as any).map((e) => e.kind), ["activity", "fresh", "message"], "the chat draws the line on its own, between the runs either side");
});

function hubWith(recs: Record<string, any>, settings = { freshContext: true }) {
  const efforts = [{ id: "goal", name: "Ship it", links: ["https://github.com/o/r/pull/7"], goal: { text: "Ship the thing", doneWhen: "It's live", status: "active", steps: [{ text: "Build", done: true }, { text: "Check", done: false }] } }];
  const decisions = [{ id: "d1", effortId: "goal", at: "2026-12-16T00:00:00Z", kind: "recorded", text: "Use the old port", by: "user" }];
  const store = {
    updateSession: (id: string, patch: object) => Object.assign(recs[id], patch), settings: () => settings, efforts: () => efforts,
    effort: (id: string) => efforts.find((e) => e.id === id), sessions: () => Object.values(recs), session: (id: string) => recs[id],
    decisions: { of: (id: string) => decisions.filter((d) => d.effortId === id) },
  };
  // Only the fresh-start wiring is under test, so whatever else a turn's events touch does nothing.
  const inert = new Proxy({}, { get: () => () => undefined });
  const h = new Hub(store as any, new ResourceMonitor(() => {}), inert as any, () => {}) as any;
  for (const r of Object.values(recs)) h.entry(r);
  const sent: string[] = [], cleared: string[] = [];
  const session = { send: async (m: { prompt: string; source: string }) => { sent.push(`${m.source}: ${m.prompt}`); }, rpc: { history: { clearContext: async ({ prompt }: { prompt: string }) => { cleared.push(prompt); return { messagesCleared: 40 }; } } } };
  const live = (id: string) => {
    const l = h.live.get(id);
    l.session = session;
    l.t.status = "idle";
    return l;
  };
  return { h, live, sent, cleared };
}

const rec = (id: string, extra = {}) => ({ id, effortId: "goal", title: id, createdAt: "", lastActiveAt: "", ...extra });

test("a heavy idle conversation hands over and starts fresh as the same session, seeded with what Switchyard keeps", async () => {
  const recs: Record<string, any> = { lead: rec("lead", { topic: "Switchyard" }), worker: rec("worker", { title: "Build step 3", startedBy: "lead" }) };
  const { h, live, sent, cleared } = hubWith(recs);
  const l = live("lead");
  h.live.get("worker").t.status = "running";
  l.scheduleEntries = [{ id: 1, intervalMs: 900_000, prompt: "check the PR", recurring: true, nextRunAt: new Date().toISOString() }];
  await assert.rejects(Promise.resolve(h.freshTool().handler({ handover: "x" }, { sessionId: "lead" })).then((r: any) => { if (r?.resultType === "failure") throw new Error(r.textResultForLlm); }), /hasn't asked/, "it can't clear its context unasked");

  l.t.contextUse = { current: 90_000, limit: 136_000, conversation: 70_000 };
  h.startFresh(l);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^system: Switchyard fresh context: .*\(it's 66% full\).*Call fresh_context now/);
  h.startFresh(l);
  assert.equal(sent.length, 1, "asked once an hour at most");

  h.onEvent(l, { type: "user.message", data: { content: sent[0].slice("system: ".length), source: "system" } });
  h.onEvent(l, { type: "assistant.turn_start", data: {} });
  assert.equal(l.reportTurn, false, "the handover turn isn't news for whoever started it");
  const result = await h.freshTool().handler({ handover: "Was wiring step 3; next, check it live." }, { sessionId: "lead" });
  assert.match(result, /^Cleared 40 messages/);
  const seed = cleared[0];
  assert.match(seed, /^Switchyard fresh context: .*same session \(id lead\)/);
  assert.match(seed, /Topic: Switchyard/);
  assert.match(seed, /Goal: Ship the thing\nDone when: It's live\nSteps:\n- \[x\] Build\n- \[ \] Check\nDecisions, oldest first:\n- 2026-12-16: Use the old port/);
  assert.match(seed, /Made here:\n- pr: https:\/\/github\.com\/o\/r\/pull\/7/);
  assert.match(seed, /Helpers working for you .*:\n- \[Build step 3\]\(http:\/\/127\.0\.0\.1:\d+\/s\/worker\) \(worker\): running/);
  assert.match(seed, /Your scheduled prompts:\n- .*check the PR/);
  assert.match(seed, /Your handover from before the clear:\n\nWas wiring step 3; next, check it live\./);

  h.onEvent(l, { type: "session.idle", data: { mode: "autopilot" } });
  assert.equal(l.freshing, true, "an autopilot idle between turns isn't the end of the request");
  h.onEvent(l, { type: "assistant.turn_start", data: {} });
  assert.equal(l.reportTurn, false, "nor is the seed's turn news");
  h.onEvent(l, { type: "session.idle", data: { mode: "autopilot" } });
  h.onEvent(l, { type: "session.autopilot_stopped", data: {} });
  assert.equal(l.freshing, false, "the request's end ends the fresh start");
  assert.equal(l.reportTurn, false);
});

test("a message that lands during the handover turn cancels the fresh start, and that turn reports as usual", async () => {
  const recs: Record<string, any> = { lead: rec("lead"), worker: rec("worker", { startedBy: "lead" }) };
  const { h, live, cleared } = hubWith(recs);
  const w = live("worker");
  w.t.compactions = 2;
  h.startFresh(w);
  h.onEvent(w, { type: "user.message", data: { content: `${FRESH_PREFIX}this conversation's context is getting heavy`, source: "system" } });
  h.onEvent(w, { type: "assistant.turn_start", data: {} });
  assert.equal(w.reportTurn, false);
  h.onEvent(w, { type: "user.message", data: { content: "Also run the tests" } });
  assert.equal(w.freshing, false);
  assert.equal(w.reportTurn, true, "its lead hears how this turn ends");
  const r = await h.freshTool().handler({ handover: "x" }, { sessionId: "worker" });
  assert.match(r.textResultForLlm, /hasn't asked/, "the context isn't cleared out from under the message");
  assert.equal(cleared.length, 0);
});

test("a fresh start waits while a question is open, and the setting turns it off", () => {
  const recs: Record<string, any> = { a: rec("a"), b: rec("b") };
  const on = hubWith(recs);
  const a = on.live("a");
  a.t.compactions = 2;
  a.pending.set("q", { kind: "ask", question: "Which?" });
  on.h.startFresh(a);
  assert.equal(on.sent.length, 0);

  const off = hubWith({ b: rec("b") }, { freshContext: false });
  const b = off.live("b");
  b.t.compactions = 2;
  off.h.startFresh(b);
  assert.equal(off.sent.length, 0);
});
