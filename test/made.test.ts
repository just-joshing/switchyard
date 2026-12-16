import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

process.env.SWITCHYARD_STATE = mkdtempSync(join(tmpdir(), "sy-made-"));
const { boards, effortLinks, emptyScan, madeBy, madeCounts, scanEvent, scanFile, score, search } = await import("../src/broker/made.ts");

const PR = "https://github.com/acme/app/pull/12";
const ev = (type: string, data: object) => ({ type, timestamp: "2026-12-01T00:00:00Z", data });
const conv = (id: string, extra: object = {}) => ({ id, effortId: "e", title: id, createdAt: "2026-12-01T00:00:00Z", lastActiveAt: "2026-12-01T00:00:00Z", ...extra });

test("a history yields the PRs a session opened and the links the user handed it, and nothing else", () => {
  const s = emptyScan();
  scanEvent(s, ev("user.message", { content: `look at ${PR} and https://acme.slack.com/archives/C123/p456` }), "a");
  scanEvent(s, ev("user.message", { content: "https://github.com/acme/app/pull/99", source: "system" }), "a");
  scanEvent(s, ev("user.message", { content: "<peer_message>https://github.com/acme/app/pull/98</peer_message>" }), "a");
  scanEvent(s, ev("user.message", { content: "go on\n\n(Switchyard note, not shown to the user: this session moved. Docs: https://acme.slack.com/archives/C9)" }), "a");
  scanEvent(s, ev("user.message", { content: "(Switchyard: you're the new lead. https://github.com/acme/app/pull/97)" }), "a");
  scanEvent(s, ev("tool.execution_start", { toolCallId: "t1", toolName: "bash", arguments: { command: "git push && gh pr create --fill" } }), "a");
  scanEvent(s, ev("tool.execution_complete", { toolCallId: "t1", result: { content: "https://github.com/acme/app/pull/13\n" } }), "a");
  scanEvent(s, ev("tool.execution_start", { toolCallId: "t2", toolName: "bash", arguments: { command: "gh pr list" } }), "a");
  scanEvent(s, ev("tool.execution_complete", { toolCallId: "t2", result: { content: "https://github.com/acme/app/pull/14" } }), "a");
  scanEvent(s, ev("tool.execution_start", { toolCallId: "t5", toolName: "bash", arguments: { command: "gh stack submit" } }), "a");
  scanEvent(s, ev("tool.execution_complete", { toolCallId: "t5", result: { content: "https://github.com/acme/app/pull/15" } }), "a");
  scanEvent(s, ev("tool.execution_start", { toolCallId: "t3", toolName: "create", arguments: { path: join(homedir(), "Downloads/plan.md") } }), "a");
  scanEvent(s, ev("tool.execution_start", { toolCallId: "t4", toolName: "create", arguments: { path: join(homedir(), "src/acme/app/x.ts") } }), "a");
  assert.deepEqual(s.found.map((m) => `${m.kind} ${m.how} ${m.url}`), [
    `pr linked ${PR}`,
    "doc linked https://acme.slack.com/archives/C123/p456",
    "pr made https://github.com/acme/app/pull/13",
    "pr made https://github.com/acme/app/pull/15",
    `file made ${join(homedir(), "Downloads/plan.md")}`,
  ]);
  assert.deepEqual(s.creating, {});
});

test("a history is read from where the last read stopped, leaving a half-written line for next time", async () => {
  const file = join(process.env.SWITCHYARD_STATE!, "events.jsonl");
  const line = (n: number) => JSON.stringify(ev("user.message", { content: `https://github.com/acme/app/pull/${n}` }));
  writeFileSync(file, `${line(1)}\n${JSON.stringify(ev("hook.start", {}))}\n${line(2).slice(0, 20)}`);
  const s = emptyScan();
  await scanFile(file, s, "a");
  assert.deepEqual(s.found.map((m) => m.url), ["https://github.com/acme/app/pull/1"]);
  appendFileSync(file, `${line(2).slice(20)}\n`);
  await scanFile(file, s, "a");
  await scanFile(file, s, "a");
  assert.deepEqual(s.found.map((m) => m.url), ["https://github.com/acme/app/pull/1", "https://github.com/acme/app/pull/2"]);

  writeFileSync(file, `${line(3)}\n`);
  await scanFile(file, s, "a");
  assert.deepEqual(s.found.map((m) => m.url), ["https://github.com/acme/app/pull/3"], "a shorter file is a new history");

  // A stack's PRs come from a command without "create" in it.
  writeFileSync(file, [ev("tool.execution_start", { toolCallId: "t", toolName: "bash", arguments: { command: "gh stack submit" } }), ev("tool.execution_complete", { toolCallId: "t", result: { content: "https://github.com/acme/app/pull/4" } })].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const stack = emptyScan();
  await scanFile(file, stack, "a");
  assert.deepEqual(stack.found.map((m) => `${m.how} ${m.url}`), ["made https://github.com/acme/app/pull/4"]);
});

test("a conversation's list holds its helpers' work once, and the counts match it", () => {
  const sessions = [conv("lead"), conv("worker", { adoptedBy: "lead" }), conv("sub", { parentId: "worker" }), conv("other")];
  const made = [
    { kind: "pr" as const, url: PR, sessionId: "sub", how: "made" as const, at: "2026-12-02" },
    { kind: "pr" as const, url: PR, sessionId: "lead", how: "linked" as const, at: "2026-12-01" },
    { kind: "file" as const, url: "/f", sessionId: "worker", how: "made" as const, at: "2026-12-03" },
    { kind: "pr" as const, url: "https://github.com/acme/app/pull/5", sessionId: "other", how: "made" as const },
  ];
  assert.deepEqual(madeBy("lead", sessions, made).map((m) => `${m.sessionId} ${m.url}`), [`sub ${PR}`, "worker /f"]);
  assert.deepEqual(madeBy("worker", sessions, made).map((m) => m.sessionId), ["sub", "worker"]);
  assert.deepEqual(Object.fromEntries(madeCounts(sessions, made)), { lead: 2, worker: 2, sub: 1, other: 1 });
});

test("an effort's links go to the session they were shared in, else its lead or first conversation", () => {
  const sessions = [conv("b", { createdAt: "2026-12-02" }), conv("a"), conv("helper", { parentId: "b" })];
  const effort = { id: "e", links: [PR, "https://acme.slack.com/archives/C1", "https://github.com/acme/app/issues/3"], linkNotes: { "https://acme.slack.com/archives/C1": { title: "Launch", sessionId: "b", at: "2026-12-05" } } };
  const known = new Set(["https://github.com/acme/app/issues/3"]);
  assert.deepEqual(effortLinks(effort, sessions, known).map((m) => `${m.kind} ${m.sessionId} ${m.title ?? ""}`), ["pr a ", "doc b Launch"]);
  assert.deepEqual(effortLinks({ ...effort, leadId: "b" }, sessions, known)[0].sessionId, "b");
  assert.deepEqual(effortLinks({ ...effort, scratch: true }, sessions, known), []);
});

test("search puts an exact PR number or URL first, then title matches, open conversations before closed", () => {
  assert.equal(score("12", undefined, PR), 95);
  assert.equal(score("#12", undefined, PR), 95);
  assert.equal(score("app#12", undefined, PR), 95);
  assert.equal(score("acme/app#12", undefined, PR), 95);
  assert.equal(score("other#12", undefined, PR), 0);
  assert.equal(score(`${PR}#issuecomment-1`, undefined, PR), 100);
  assert.equal(score("fix login", "Fix login"), 90);
  assert.equal(score("fix", "Fix login redirect"), 80);
  assert.equal(score("login red", "Fix login redirect"), 70);
  assert.equal(score("ogin", "Fix login redirect"), 50);
  assert.equal(score("nothing", "Fix login redirect"), 0);

  const sessions = [conv("old", { title: "Login work", closedAt: "2026-12-05", lastActiveAt: "2026-12-05T00:00:00Z" }), conv("new", { title: "Login work too" }), conv("helper", { title: "worker", parentId: "new" })];
  const made = [{ kind: "pr" as const, url: PR, title: "Fix login", sessionId: "helper", how: "made" as const }];
  const hits = search("login", sessions, made);
  assert.deepEqual(hits.map((h) => `${h.kind} ${h.sessionId} ${h.conversation.id}`), ["conversation new new", "conversation old old", "pr helper new"]);
  assert.deepEqual(search("12", sessions, made).map((h) => h.url), [PR]);
});

test("a session's Pages and Choices boards come from Switchyard's canvas folders, with their titles", () => {
  const dir = mkdtempSync(join(tmpdir(), "sy-boards-"));
  mkdirSync(join(dir, "pages/s1"), { recursive: true });
  mkdirSync(join(dir, "canvases/s1"), { recursive: true });
  writeFileSync(join(dir, "pages/s1/plan.json"), JSON.stringify({ title: "The plan", blocks: [] }));
  writeFileSync(join(dir, "canvases/s1/pick.json"), JSON.stringify({ title: "Pick one", options: [] }));
  assert.deepEqual(boards("s1", dir).map((m) => `${m.kind} ${m.instanceId} ${m.title} ${m.url.split("/ui/")[1]}`), [
    "page plan The plan page.html?session=s1&id=plan",
    "choices pick Pick one choices.html?session=s1&id=pick",
  ]);
});
