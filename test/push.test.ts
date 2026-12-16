import { test } from "node:test";
import assert from "node:assert/strict";
import { attentionNotice, Push, type PushSettings } from "../src/broker/push.ts";

function push(over: { settings?: Partial<PushSettings>; idle?: () => number; topic?: string; base?: string } = {}) {
  const posts: { url: string; body: any }[] = [];
  const p = new Push({
    settings: () => ({ on: true, ...over.settings }),
    topic: async () => ("topic" in over ? over.topic : "t-123"),
    idleMs: async () => (over.idle ? over.idle() : 10 * 60_000),
    base: async () => ("base" in over ? over.base : "https://mac.tail1.ts.net:8443"),
    post: async (url, body) => { posts.push({ url, body: JSON.parse(body) }); return { ok: true, status: 200 }; },
  });
  return { p, posts };
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r)); };

test("a session's notice opens it over the tailnet, worded as on the Mac but without the question", async () => {
  const { p, posts } = push();
  const n = attentionNotice({ kind: "waiting", id: "s 1", title: "Sync photos", text: "Paste the token here?", silent: true }, "Pics");
  assert.equal(await p.send(n), true);
  assert.deepEqual(posts, [{ url: "https://ntfy.sh", body: { topic: "t-123", title: "Pics: needs you", message: "Sync photos", priority: 2, click: "https://mac.tail1.ts.net:8443/s/s%201" } }]);
});

test("nothing goes while it's off, the user is at the Mac, or there's no topic; a test goes anyway", async () => {
  const n = { title: "x", body: "y", priority: 3 as const };
  for (const over of [{ settings: { on: false } }, { idle: () => 60_000 }, { topic: undefined }]) {
    const { p, posts } = push(over);
    assert.equal(await p.send(n), false);
    assert.equal(posts.length, 0);
  }
  const { p, posts } = push({ settings: { on: false }, idle: () => 0, base: undefined });
  assert.equal(await p.send(n, { force: true }), true);
  assert.equal(posts[0].body.click, undefined);
});

test("a secret card goes once it has been open 20 s with the Mac untouched 20 s, and not if it closes first", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let idle = 0;
  const { p, posts } = push({ idle: () => idle });
  const a = { id: "a", ref: "op://Example/Search/API", sessionId: "s1", title: "Sync photos", expiresAt: 0 };
  const b = { id: "b", ref: "op://Example/Build/sec/token", title: "a command outside any session", expiresAt: 0 };
  p.secrets([a, b], (r) => r.id === "a");
  t.mock.timers.tick(19_999); await flush();
  assert.equal(posts.length, 0);
  t.mock.timers.tick(1); await flush();
  assert.equal(posts.length, 0, "the Mac was just used");
  p.secrets([b], () => false); // Touch ID filled a
  idle = 20_000;
  t.mock.timers.tick(5_000); await flush();
  assert.deepEqual(posts.map((x) => [x.body.message, x.body.priority, x.body.click]), [
    ["a command outside any session asks for Example › Build › sec › token", 2, "https://mac.tail1.ts.net:8443/"],
  ]);
  p.secrets([b], () => false);
  t.mock.timers.tick(60_000); await flush();
  assert.equal(posts.length, 1, "announced once");
});

test("a secret card closed during the lookups isn't pushed, and a failed push is tried again while it stays open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let release!: () => void;
  let on = true;
  const posts: string[] = [];
  const p = new Push({
    settings: () => ({ on }),
    topic: () => new Promise((r) => { release = () => r("t-123"); }),
    idleMs: async () => 60_000,
    base: async () => undefined,
    post: async (_url, body) => { posts.push(JSON.parse(body).message); return { ok: true, status: 200 }; },
  });
  const a = { id: "a", ref: "op://Private/A/x", title: "S", expiresAt: 0 };
  p.secrets([a], () => false);
  t.mock.timers.tick(20_000); await flush();
  p.secrets([], () => false); // Touch ID won while the Keychain was read
  release(); await flush();
  assert.deepEqual(posts, []);

  const b = { id: "b", ref: "op://Private/B/x", title: "S", expiresAt: 0 };
  on = false;
  p.secrets([b], () => false);
  t.mock.timers.tick(20_000); await flush();
  assert.deepEqual(posts, []);
  on = true;
  t.mock.timers.tick(5_000); await flush(); release(); await flush();
  assert.deepEqual(posts, ["S asks for Private › B › x"]);
  t.mock.timers.tick(60_000); await flush();
  assert.equal(posts.length, 1);
});
