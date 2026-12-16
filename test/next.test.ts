import { test } from "node:test";
import assert from "node:assert/strict";

const at = "2026-12-16T10:00:00.000Z";
const session = (id: string, more: object = {}) => ({ id, title: id, status: "idle" as const, createdAt: at, lastActiveAt: at, ...more });

test("a search hit opens its conversation, a Page beside the chat that made it, a file's conversation, or a PR at its own address", async () => {
  const { hitLine, hitTarget } = await import("../src/next/places.ts");
  const conv = { id: "top", title: "NAS move", closed: false };
  const hit = (kind: any, more: object = {}) => ({ kind, title: "t", sessionId: "worker", conversation: conv, ...more });

  assert.deepEqual(hitTarget(hit("conversation", { sessionId: "top" })), { path: "/next/s/top" });
  assert.deepEqual(hitTarget(hit("page", { instanceId: "plan 1", url: "http://127.0.0.1:7340/ui/page.html?id=plan" })), { path: "/next/s/worker?canvas=plan%201" });
  assert.deepEqual(hitTarget(hit("file", { url: "/Users/me/notes.md" })), { path: "/next/s/top" });
  assert.deepEqual(hitTarget(hit("pr", { url: "https://github.com/o/r/pull/1" })), { url: "https://github.com/o/r/pull/1" });

  assert.equal(hitLine(hit("conversation", { sessionId: "top" })), "");
  assert.equal(hitLine(hit("conversation")), "in NAS move");
  assert.equal(hitLine(hit("pr", { conversation: { ...conv, closed: true } })), "in NAS move · closed");
  assert.equal(hitLine(hit("conversation", { sessionId: "top", conversation: { ...conv, closed: true } })), "closed");
});

test("with nothing typed, search offers open top-level conversations, newest first", async () => {
  const { recentHits } = await import("../src/next/places.ts");
  const hits = recentHits([
    session("old", { lastActiveAt: "2026-12-15T10:00:00.000Z" }),
    session("new", { lastActiveAt: "2026-12-16T12:00:00.000Z" }),
    session("helper", { parentId: "new", lastActiveAt: "2026-12-16T13:00:00.000Z" }),
    session("closed", { closedAt: at, lastActiveAt: "2026-12-16T14:00:00.000Z" }),
  ] as any);
  assert.deepEqual(hits.map((h) => h.sessionId), ["new", "old"]);
});

test("an automation's mark and state say whether its last run failed, needs you or is running, else when it runs next", async () => {
  const { automationState, runMark } = await import("../src/next/places.ts");
  const sessions: Record<string, any> = {
    asking: session("asking", { questions: [{ requestId: "q", kind: "ask", text: "?", ts: at }] }),
    busy: session("busy", { status: "running" }),
    done: session("done"),
  };
  const run = (more: object) => ({ at, reason: "cron", ...more });
  assert.equal(runMark(undefined, sessions), "none");
  assert.equal(runMark(run({ error: "no memory" }), sessions), "failed");
  assert.equal(runMark(run({ sessionId: "asking" }), sessions), "needs");
  assert.equal(runMark(run({ sessionId: "busy" }), sessions), "working");
  assert.equal(runMark(run({ sessionId: "done" }), sessions), "done");

  const when = (iso: string) => `at ${iso.slice(11, 16)}`;
  const a = (more: object) => ({ id: "a", name: "A", file: "/a.md", trigger: "cron", kind: "cron", prompt: "", effort: "automations", paused: false, starting: false, runs: [], ...more });
  assert.equal(automationState(a({ error: "bad trigger", paused: true }), sessions, when), "bad trigger");
  assert.equal(automationState(a({ paused: true, nextRunAt: at }), sessions, when), "Paused");
  assert.equal(automationState(a({ blocking: "busy" }), sessions, when), "Running");
  assert.equal(automationState(a({ blocking: "done", nextRunAt: at }), sessions, when), "Next at 10:00");
  assert.equal(automationState(a({ blocking: "gone" }), sessions, when), "");
  assert.equal(automationState(a({ blocking: "asking" }), sessions, when), "Its last run needs you; no new run starts until it's done");
  assert.equal(automationState(a({ blocking: "asking", goesAhead: true, nextRunAt: at }), sessions, when), "Its last run needs you; the next still starts at 10:00");
  assert.equal(automationState(a({ nextRunAt: at }), sessions, when), "Next at 10:00");
  assert.equal(automationState(a({ kind: "watch", checkedAt: at }), sessions, when), "Watching · checked at 10:00");
});

test("pasted pictures are numbered, and a picture named like one already there gets a number of its own", async () => {
  const { named } = await import("../src/next/pictures.ts");
  const pic = (name: string, mimeType = "image/png") => ({ name, mimeType, data: "" });
  assert.deepEqual(named([pic("pasted-1.png")], [pic("image.png", "image/jpeg"), pic("image.png")], true).map((p) => p.name), ["pasted-2.jpg", "pasted-3.png"]);
  assert.deepEqual(named([pic("shot.png"), pic("shot-2.png")], [pic("shot.png"), pic("notes")], false).map((p) => p.name), ["shot-3.png", "notes"]);
  // A pasted name taken by a dropped file of the same name moves on rather than doubling up.
  assert.deepEqual(named([pic("pasted-1.png")], [pic("pasted-1.png")], false).map((p) => p.name), ["pasted-1-2.png"]);
});

test("a picture's marker goes in at the cursor with a space either side, and comes out with the space before it", async () => {
  const { insertAt, withoutMarker } = await import("../src/next/pictures.ts");
  assert.deepEqual(insertAt("see this", 3, 3, "[image: a.png]"), { text: "see [image: a.png] this", caret: 18 });
  assert.deepEqual(insertAt("", 0, 0, "[image: a.png]"), { text: "[image: a.png]", caret: 14 });
  // A paste replaces the selection and leaves a space after, so typing doesn't run into it.
  assert.deepEqual(insertAt("look at THIS now", 8, 12, "[image: a.png]", true), { text: "look at [image: a.png] now", caret: 22 });
  assert.deepEqual(insertAt("look", 4, 4, "[image: a.png]", true), { text: "look [image: a.png] ", caret: 20 });
  assert.equal(withoutMarker("look [image: a.png] here", { name: "a.png", mimeType: "image/png", data: "" }), "look here");
});

test("pictures from a message taken back are renamed, markers too, when the box already has one by that name", async () => {
  const { rejoin } = await import("../src/next/pictures.ts");
  const pic = (name: string) => ({ name, mimeType: "image/png", data: "" });
  const back = rejoin([pic("pasted-1.png")], [pic("pasted-1.png"), pic("other.png")], "look at [image: pasted-1.png] and [image: other.png]");
  assert.deepEqual(back.pictures.map((p) => p.name), ["pasted-1-2.png", "other.png"]);
  assert.equal(back.text, "look at [image: pasted-1-2.png] and [image: other.png]");
  // A rename onto a name another picture coming back already had doesn't rename that one's marker too.
  const both = rejoin([pic("a.png")], [pic("a.png"), pic("a-2.png")], "[image: a.png] then [image: a-2.png]");
  assert.deepEqual(both.pictures.map((p) => p.name), ["a-2.png", "a-2-2.png"]);
  assert.equal(both.text, "[image: a-2.png] then [image: a-2-2.png]");
});

test("a form's fields come from its schema, and its answer leaves out what's empty and names required fields still missing", async () => {
  const { formFields, formContent } = await import("../src/next/forms.ts");
  const { fields, unsupported } = formFields({
    required: ["name", "size"],
    properties: {
      name: { type: "string", title: "Name" },
      size: { type: "integer" },
      color: { type: "string", oneOf: [{ const: "r", title: "Red" }, { const: "g", title: "Green" }] },
      tags: { type: "array", items: { enum: ["a", "b"] } },
      ok: { type: "boolean" },
      free: { type: "array", items: { type: "string" } },
    },
  });
  assert.deepEqual(fields.map((f) => [f.key, f.kind, f.required]), [["name", "text", true], ["size", "integer", true], ["color", "select", false], ["tags", "multi", false], ["ok", "check", false]]);
  assert.deepEqual(fields[2].options, [{ value: "r", label: "Red" }, { value: "g", label: "Green" }]);
  assert.deepEqual(unsupported, ["free"]);

  assert.deepEqual(formContent(fields, { name: "  ", tags: [] }), { content: { ok: false }, missing: ["Name", "size"] });
  assert.deepEqual(formContent(fields, { name: " Box ", size: "3", color: "g", tags: ["b"], ok: true }).content, { name: "Box", size: 3, color: "g", tags: ["b"], ok: true });
});

test("a form starts from its schema's defaults, so a confirm that defaults to yes sends yes", async () => {
  const { formFields, formContent, startValues } = await import("../src/next/forms.ts");
  const { fields } = formFields({ required: ["confirmed"], properties: { confirmed: { type: "boolean", default: true }, n: { type: "integer", default: 3 }, k: { type: "array", items: { enum: ["a", "b"] }, default: ["b"] } } });
  assert.deepEqual(startValues(fields), { confirmed: true, n: "3", k: ["b"] });
  assert.deepEqual(formContent(fields, startValues(fields)).content, { confirmed: true, n: 3, k: ["b"] });
});

test("moving to another model keeps the effort it has, else takes the model's default, and drops long context it lacks", async () => {
  const { switchTo, modelLabel } = await import("../src/next/models.ts");
  const opus = { id: "opus", name: "Claude Opus", efforts: ["low", "high", "max"], defaultEffort: "low", longContext: true };
  const gpt = { id: "gpt", name: "GPT", efforts: ["low", "medium"], longContext: false };
  const auto = { id: "auto", name: "Auto", efforts: [], longContext: false };
  assert.deepEqual(switchTo(opus, { effort: "max", context: "long_context" }), { model: "opus", effort: "max", context: "long_context" });
  assert.deepEqual(switchTo(opus, { effort: "medium" }), { model: "opus", effort: "low", context: undefined });
  assert.deepEqual(switchTo(gpt, { effort: "max", context: "long_context" }), { model: "gpt", effort: "medium", context: undefined });
  assert.deepEqual(switchTo(auto, { effort: "high" }), { model: "auto", effort: undefined, context: undefined });
  assert.deepEqual(modelLabel({ model: "opus", effort: "max", context: "long_context" }, opus), { short: "Opus · max · long", full: "Claude Opus, max effort, long context" });
});

test("a new conversation starts from the last pick fitted to its model, or the broker's defaults when that model is gone", async () => {
  const { startFrom } = await import("../src/next/models.ts");
  const opus = { id: "opus", name: "Opus", efforts: ["low", "high"], longContext: false };
  const defaults = { model: "sonnet", effort: "medium" };
  assert.deepEqual(startFrom({ models: [opus], defaults }, { model: "opus", effort: "max", context: "long_context" }), { model: "opus", effort: "high", context: undefined });
  assert.deepEqual(startFrom({ models: [opus], defaults }, { model: "retired" }), defaults);
  assert.deepEqual(startFrom({ models: [opus], defaults }, {}), defaults);
});

test("slash suggestions: names that start with what's typed come first, then those containing it, then a command's own choices or /model's models", async () => {
  const { suggest } = await import("../src/next/slash.ts");
  const cmd = (name: string, more: object = {}) => ({ name, aliases: [], description: name, ...more });
  const commands = [cmd("every", { hint: "<interval> <prompt>" }), cmd("exit", { aliases: ["quit"] }), cmd("review", { kind: "skill" }), cmd("model"), cmd("theme", { choices: [{ name: "dark", description: "" }, { name: "daylight", description: "" }] })];

  assert.deepEqual(suggest("/e", commands).suggestions.map((s) => s.label), ["/every", "/exit", "/review", "/model", "/theme"]);
  assert.deepEqual(suggest("/q", commands).suggestions.map((s) => s.label), ["/exit"]);
  assert.equal(suggest("/rev", commands).suggestions[0].tag, "skill");
  assert.deepEqual(suggest("/theme d", commands).suggestions.map((s) => s.fill), ["/theme dark ", "/theme daylight "]);
  assert.deepEqual(suggest("/theme dark", commands).suggestions, []);
  assert.deepEqual(suggest("/model son", commands, [{ id: "claude-sonnet-5", name: "Claude Sonnet 5" }, { id: "gpt-6", name: "GPT 6" }]).suggestions.map((s) => s.fill), ["/model claude-sonnet-5 "]);
  assert.equal(suggest("/every 15m check it", commands).usage?.name, "every");
  assert.deepEqual(suggest("/model claude-sonnet-5", commands, [{ id: "claude-sonnet-5", name: "Sonnet 5" }, { id: "claude-sonnet-5.5", name: "Sonnet 5.5" }]).suggestions, []);
  assert.deepEqual(suggest("hello /e", commands).suggestions, []);
});

test("the status button names the memory, or a restart held up by a question, or an update, and turns amber or red when it should", async () => {
  const { chip } = await import("../src/next/status.ts");
  const r = (more: object = {}) => ({ level: 1, availablePct: 60, usedMB: 38 * 1024, totalMB: 64 * 1024, ok: true, ownMB: 900, other: { count: 0, mb: 0 }, queued: [], ...more });
  assert.deepEqual(chip(r(), undefined, 0, false), { tone: "good", label: "38/64 GB", said: "Mac memory 38/64 GB in use" });
  assert.equal(chip(r({ queued: ["NAS move"] }), undefined, 0, false).tone, "warn");
  assert.equal(chip(r({ availablePct: 10 }), undefined, 0, false).tone, "bad");
  const restart = { reason: "Copilot CLI 1.0.129", waitingFor: ["a", "b"] };
  assert.deepEqual(chip(r(), restart, 1, true), { tone: "warn", label: "Restart waits", said: "Mac memory 38/64 GB in use, Copilot CLI 1.0.129 ready: restarts when 2 busy conversations finish · 1 needs your answer, an update is ready" });
  assert.equal(chip(r(), restart, 0, true).label, "Update");
  assert.deepEqual(chip(undefined, undefined, 0, false), { tone: "good", label: "", said: "nothing to report" });
});

test("a window learns of an update when the broker's files or its commit move past what it loaded, and not before", async () => {
  const state = await import("../src/next/state.ts");
  const snap = (ui: string, commit: string) => state.take({ type: "snapshot", ui, commit, sessions: [] });
  snap("u1", "c1");
  assert.equal(state.current().newerUi, undefined);
  snap("u1", "c1");
  assert.equal(state.current().newerUi, undefined);
  snap("u1", "c2");
  assert.equal(state.current().newerUi, "u1:c2");
  state.take({ type: "ui", version: "u1" });
  assert.equal(state.current().newerUi, "u1:c2");
});

test("a taken-back picture whose name has a bracket in it still gets its marker renamed", async () => {
  const { rejoin } = await import("../src/next/pictures.ts");
  const pic = (name: string) => ({ name, mimeType: "image/png", data: "" });
  assert.equal(rejoin([pic("scan].png")], [pic("scan].png")], "see [image: scan].png]").text, "see [image: scan]-2.png]");
});
