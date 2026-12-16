import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { Improvements, parseReport } = await import("../src/broker/improvements.ts");
const { betterRow, rows } = await import("../src/next/list.ts");

const now = Date.parse("2026-12-17T14:00:00Z");
const at = (hours: number) => new Date(now - hours * 3600_000).toISOString();
const item = { what: "Conversations take their next step on their own", why: 'You asked "what\'s next?" 4 times', links: [{ label: "PR", url: "https://github.com/o/r/pull/7" }], undo: "https://github.com/o/r/pull/7" };

test("a report needs changes with a what and a why, and an undo it can revert", () => {
  assert.match(String(parseReport({ items: [] }, new Date(now))), /changed nothing/);
  assert.match(String(parseReport({ items: [{ what: "x" }] }, new Date(now))), /change 1 needs a what and a why/);
  assert.match(String(parseReport({ items: [{ ...item, links: [{ url: "javascript:alert(1)" }] }] }, new Date(now))), /http\(s\)/);
  assert.match(String(parseReport({ items: [{ ...item, undo: "https://github.com/o/r/issues/3" }] }, new Date(now))), /commit or pull request/);

  const r = parseReport({ run: "self-improve nightly", items: [item, { what: " Filed an issue ", why: "evidence", undo: "https://github.com/o/r/commit/abc1234" }, { what: "No undo", why: "w" }] }, new Date(now));
  assert.ok(typeof r !== "string");
  assert.equal(r.at, new Date(now).toISOString());
  assert.equal(r.run, "self-improve nightly");
  assert.deepEqual(r.items.map((i) => [i.what, i.undo]), [[item.what, item.undo], ["Filed an issue", "https://github.com/o/r/commit/abc1234"], ["No undo", undefined]]);
  assert.deepEqual(r.items[2].links, []);
});

test("reports persist, read ones go after 30 days, unread ones stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "sy-better-"));
  try {
    const seen: number[] = [];
    const store = new Improvements(dir, (rs) => seen.push(rs.length));
    store.add({ id: "old", at: at(48), items: [item] });
    store.add({ id: "new", at: at(2), items: [item, item] });
    assert.deepEqual(store.list().map((r) => r.id), ["new", "old"]);
    assert.equal(store.markRead("old", new Date(now)), true);
    assert.equal(store.markRead("missing"), false);
    store.setUndoSession("new", 1, "s1");
    assert.deepEqual(seen, [1, 2, 2, 2]);

    const again = new Improvements(dir, () => {});
    assert.equal(again.get("old")!.readAt, new Date(now).toISOString());
    assert.deepEqual(again.get("new")!.items.map((i) => i.undoSession), [undefined, "s1"]);

    writeFileSync(join(dir, "stale.json"), JSON.stringify({ id: "stale", at: at(24 * 40), readAt: at(24 * 31), items: [item] }));
    writeFileSync(join(dir, "ignored.json"), JSON.stringify({ id: "ignored", at: at(24 * 40), items: [item] }));
    assert.deepEqual(new Improvements(dir, () => {}).list(now).map((r) => r.id), ["new", "old", "ignored"]);
    assert.equal(existsSync(join(dir, "stale.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the got-better row shows under Finished while unread, in Done for a week once read, and not at all otherwise", () => {
  assert.equal(betterRow([], now), undefined);

  const unread = betterRow([{ id: "a", at: at(8), items: [item, item] }, { id: "b", at: at(30), items: [item] }, { id: "c", at: at(50), readAt: at(40), items: [item] }], now)!;
  assert.deepEqual([unread.row.group, unread.row.line, unread.row.unread, unread.row.href, unread.at], ["finished", "3 changes · 8h ago", true, "/next/better", at(8)]);

  const read = betterRow([{ id: "a", at: at(8), readAt: at(1), items: [item] }], now)!;
  assert.deepEqual([read.row.group, read.row.line, read.row.unread, read.at], ["done", "1 change · 8h ago", false, at(1)]);
  assert.equal(betterRow([{ id: "a", at: at(24 * 9), readAt: at(24 * 8), items: [item] }], now), undefined);

  const s = (id: string, more: Record<string, unknown>) => ({ id, title: id, status: "idle" as const, createdAt: at(10), lastActiveAt: at(1), ...more });
  const list = rows([s("fresh", { unread: true, lastActiveAt: at(1) }), s("older", { unread: true, lastActiveAt: at(20) })], now, [{ id: "a", at: at(8), items: [item] }]);
  assert.deepEqual(list.map((r) => [r.id, r.group]), [["fresh", "finished"], ["better", "finished"], ["older", "finished"]]);
});
