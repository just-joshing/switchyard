import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SWITCHYARD_STATE = mkdtempSync(join(tmpdir(), "sy-secrets-"));
const { PORT } = await import("../src/broker/paths.ts");
const { refuse } = await import("../src/broker/server.ts");
const { SecretRequests, secretRoute } = await import("../src/broker/secret-requests.ts");

const SECRET = "hunter2-correct-horse-9f3a";
const REF = "op://Example/Search/API";
const net = { host: "mac.tail1.ts.net", login: "me@github" };
const LOCAL = { host: `127.0.0.1:${PORT}`, "content-type": "application/json" };
const PHONE = { host: net.host, "x-forwarded-host": net.host, "tailscale-user-login": "me@github", origin: `https://${net.host}`, "sec-fetch-site": "same-origin", "content-type": "application/json" };

/** The broker's path for these requests: refuse(), then secretRoute(), with everything it says or broadcasts recorded. */
async function broker(ttl?: number) {
  const said: string[] = [];
  const requests = new SecretRequests((open) => said.push(JSON.stringify({ type: "secret-requests", open })), ttl);
  const server = createServer(async (req, res) => {
    const local = req.headers.host === `127.0.0.1:${PORT}` && !req.headers["x-forwarded-host"];
    const refusal = refuse(req, local ? undefined : net);
    if (refusal) return void res.writeHead(403).end(JSON.stringify({ error: refusal }));
    const parts = new URL(req.url!, "http://x").pathname.split("/").filter(Boolean);
    await secretRoute(req, res, parts, requests, { local, title: (id) => (id === "s1" ? "Sync photos" : undefined) });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const call = (method: string, path: string, headers: Record<string, string>, body?: string | Buffer[]) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, method, path, headers }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode!, text }));
      });
      req.on("error", reject);
      if (!Array.isArray(body)) return void req.end(body);
      req.flushHeaders();
      const [first, ...rest] = body;
      req.write(first, () => setTimeout(() => req.end(Buffer.concat(rest)), 20));
    });
  const opened = async () => {
    for (let i = 0; i < 100 && !requests.list().length; i++) await new Promise((r) => setTimeout(r, 5));
    return requests.list()[0];
  };
  return { said, requests, call, opened, close: () => server.close(), closeAll: () => server.closeAllConnections() };
}

/** Everything the process writes to its console while `fn` runs, as the broker's log would get it. */
async function logged(fn: () => Promise<void>): Promise<string> {
  const out: string[] = [];
  const keep = { log: console.log, error: console.error, warn: console.warn, write: process.stdout.write, ewrite: process.stderr.write };
  console.log = console.error = console.warn = (...a: unknown[]) => void out.push(a.map(String).join(" "));
  process.stdout.write = process.stderr.write = ((c: unknown) => (out.push(String(c)), true)) as typeof process.stdout.write;
  try { await fn(); } finally {
    Object.assign(console, { log: keep.log, error: keep.error, warn: keep.warn });
    process.stdout.write = keep.write; process.stderr.write = keep.ewrite;
  }
  return out.join("\n");
}

test("a secret filled from the phone reaches only the command that asked, once, and appears nowhere else", async () => {
  const b = await broker();
  const responses: string[] = [];
  const log = await logged(async () => {
    const asking = b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: REF, sessionId: "s1" }));
    const card = await b.opened();
    assert.deepEqual({ ref: card.ref, sessionId: card.sessionId, title: card.title }, { ref: REF, sessionId: "s1", title: "Sync photos" });

    // A malformed body that carries the value gets a fixed error, not JSON.parse's quote of the text.
    const bad = await b.call("POST", `/api/secret-requests/${card.id}`, PHONE, `{"ref":"${REF}","value":"${SECRET}"`);
    assert.equal(bad.status, 400);
    // The card is for one reference: a fill for another is refused and the request stays open.
    const other = await b.call("POST", `/api/secret-requests/${card.id}`, PHONE, JSON.stringify({ ref: "op://Example/Catalog/API", value: SECRET }));
    assert.equal(other.status, 404);

    const fill = await b.call("POST", `/api/secret-requests/${card.id}`, PHONE, JSON.stringify({ ref: REF, value: SECRET }));
    assert.equal(fill.status, 200);
    assert.deepEqual(JSON.parse((await asking).text), { value: SECRET });
    // The id is spent: a replay finds nothing, and the card is gone.
    const replay = await b.call("POST", `/api/secret-requests/${card.id}`, PHONE, JSON.stringify({ ref: REF, value: SECRET }));
    assert.equal(replay.status, 404);
    assert.deepEqual(b.requests.list(), []);
    responses.push(bad.text, other.text, fill.text, replay.text);
  });
  for (const where of [log, ...b.said, ...responses]) assert.ok(!where.includes(SECRET), `the value leaked into: ${where}`);
  assert.ok(b.said.some((m) => m.includes(REF)), "every window hears about the card");
  b.close();
});

test("only a command on this Mac can ask, never a page or another device", async () => {
  const b = await broker();
  const body = JSON.stringify({ ref: REF });
  assert.equal((await b.call("POST", "/api/secret-requests", PHONE, body)).status, 403);
  assert.equal((await b.call("POST", "/api/secret-requests", { ...LOCAL, origin: `http://127.0.0.1:${PORT}` }, body)).status, 403);
  assert.equal((await b.call("POST", "/api/secret-requests", { ...PHONE, "tailscale-user-login": "guest@github" }, body)).status, 403);
  assert.equal((await b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: "Example/Search" }))).status, 400);
  assert.deepEqual(b.requests.list(), []);
  b.close();
});

test("a request expires, can be declined, and goes away when the asker does", async () => {
  const b = await broker(150);
  const expired = b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: REF }));
  const { id } = await b.opened();
  assert.equal((await expired).status, 408);
  assert.equal((await b.call("POST", `/api/secret-requests/${id}`, PHONE, JSON.stringify({ ref: REF, value: SECRET }))).status, 404);

  const declined = b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: REF }));
  const card = await b.opened();
  assert.equal((await b.call("DELETE", `/api/secret-requests/${card.id}`, PHONE)).status, 200);
  assert.equal((await declined).status, 410);

  b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: REF })).catch(() => {});
  await b.opened();
  b.close();
  b.closeAll();
  for (let i = 0; i < 100 && b.requests.list().length; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(b.requests.list(), [], "the card goes when the command that asked stops waiting");
});

test("a value whose character is split across two network chunks arrives intact", async (t) => {
  const b = await broker();
  t.after(() => { b.closeAll(); b.close(); });
  const value = "pässwörd-€";
  const asking = b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: REF }));
  const card = await b.opened();
  const raw = Buffer.from(JSON.stringify({ ref: REF, value }));
  const cut = raw.indexOf(Buffer.from("€")) + 1;
  assert.equal((await b.call("POST", `/api/secret-requests/${card.id}`, PHONE, [raw.subarray(0, cut), raw.subarray(cut)])).status, 200);
  assert.deepEqual(JSON.parse((await asking).text), { value });
});

test("once a restart waits on the open cards, new asks get a 503 and the open card can still be filled", async (t) => {
  const b = await broker();
  t.after(() => { b.closeAll(); b.close(); });
  const asking = b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: REF }));
  const card = await b.opened();
  b.requests.closing = true;
  assert.equal((await b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: "op://Example/Catalog/API" }))).status, 503);
  assert.equal((await b.call("POST", `/api/secret-requests/${card.id}`, PHONE, JSON.stringify({ ref: REF, value: SECRET }))).status, 200);
  assert.deepEqual(JSON.parse((await asking).text), { value: SECRET });
});

test("a card carries the names the asker looked up, and drops a label it can't show safely", async (t) => {
  const b = await broker();
  t.after(() => { b.closeAll(); b.close(); });
  const idRef = "op://Example/aaaaaaaaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbbbb";
  const label = { vault: "Private", item: "Mail", field: "Copilot app password" };
  for (const [sent, shown] of [
    [label, label],
    [{ ...label, field: "line\nbreak" }, undefined],
    [{ ...label, item: "Bank \u202egnp.exe" }, undefined],
    [{ ...label, item: "x".repeat(121) }, undefined],
    [{ vault: "Private", item: "Mail" }, undefined],
    ["Private › Mail", undefined],
  ] as const) {
    const asking = b.call("POST", "/api/secret-requests", LOCAL, JSON.stringify({ ref: idRef, label: sent }));
    const card = await b.opened();
    assert.deepEqual([card.ref, card.label], [idRef, shown]);
    await b.call("DELETE", `/api/secret-requests/${card.id}`, PHONE);
    await asking;
  }
});
