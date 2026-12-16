import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = mkdtempSync(join(tmpdir(), "sy-shells-"));
process.env.SWITCHYARD_STATE = state;
process.env.SWITCHYARD_SHELLS_IDLE_SECONDS = "5";
const { accept } = await import("../src/broker/ws.ts");
const { bridge, endShell, listShells, serverPid, stopShells } = await import("../src/broker/shells.ts");
const { keySequence, withCtrl } = await import("../src/ui/shell-keys.ts");

test("the phone key bar sends arrows the way the program in the shell asked for, and Ctrl with the next key", () => {
  assert.equal(keySequence("up", false), "\x1b[A");
  assert.equal(keySequence("up", true), "\x1bOA");
  assert.equal(withCtrl("c"), "\x03");
  assert.equal(withCtrl("["), "\x1b");
  assert.equal(withCtrl("ls"), "ls");
});

/** A broker in miniature: /api/shell joins a WebSocket to the shell server, as server.ts does. */
async function miniBroker() {
  const http = createServer();
  http.on("upgrade", (req, socket) => {
    const q = new URL(req.url!, "http://x").searchParams;
    let input: ((t: string) => void) | undefined;
    const early: string[] = [];
    const ws = accept(req, socket, (t) => (input ? input(t) : early.push(t)))!;
    void bridge(ws, { id: q.get("id") ?? undefined, cwd: state, cols: 80, rows: 24 }, (fn) => { input = fn; early.splice(0).forEach(fn); });
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return { http, url: (q = "") => `ws://127.0.0.1:${(http.address() as any).port}/api/shell${q}` };
}

/** A window: everything it receives, and a way to wait for some text in the output. */
function window(url: string) {
  const ws = new WebSocket(url);
  const got: any[] = [];
  let out = "";
  const waiters: { re: RegExp; done: () => void }[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    got.push(m);
    if (m.t === "o" || m.t === "screen") out += m.d;
    for (const w of [...waiters]) if (w.re.test(out)) { waiters.splice(waiters.indexOf(w), 1); w.done(); }
  };
  const until = (re: RegExp) => new Promise<void>((done, fail) => {
    if (re.test(out)) return done();
    const t = setTimeout(() => fail(new Error(`no ${re} in ${JSON.stringify(out.slice(-400))}; got ${JSON.stringify(got).slice(0, 400)}`)), 20_000);
    waiters.push({ re, done: () => { clearTimeout(t); done(); } });
  });
  const opened = new Promise<void>((r) => { ws.onopen = () => r(); });
  return { ws, got, until, opened, type: async (d: string) => { await opened; ws.send(JSON.stringify({ t: "i", d })); } };
}

test("a shell runs interactive commands, outlives the window, and a window that comes back gets its screen", { timeout: 90_000 }, async () => {
  const broker = await miniBroker();
  try {
    const a = window(broker.url());
    await a.type("printf 'one-%s\\n' two; read -q 'ok?Go on? ' && echo; echo answered-$ok\r");
    await a.until(/Go on\? $/m);
    await a.type("y");
    await a.until(/answered-y/);
    const hello = a.got.find((m) => m.t === "hello");
    assert.equal(hello.shell.cwd, state);
    a.ws.close();

    const [listed] = await listShells();
    assert.equal(listed.id, hello.shell.id);

    // Output made while no window watched still shows on the screen the next window gets.
    const b = window(broker.url(`?id=${hello.shell.id}`));
    await b.until(/one-two/);
    await b.type("echo again-$((40+2))\r");
    await b.until(/again-42/);
    assert.equal(b.got.filter((m) => m.t === "screen").length, 1);

    await endShell(hello.shell.id);
    await new Promise<void>((r) => { if (b.ws.readyState === WebSocket.CLOSED) r(); else b.ws.onclose = () => r(); });
    assert.ok(b.got.some((m) => m.t === "x"));
    assert.deepEqual(await listShells(), []);

    // Asking for a shell that has ended says so, rather than hanging.
    const c = window(broker.url(`?id=${hello.shell.id}`));
    await new Promise<void>((r) => { c.ws.onclose = () => r(); });
    assert.match(c.got.at(-1)?.error ?? "", /ended/);
  } finally {
    broker.http.close();
    const pid = serverPid();
    await stopShells();
    if (pid) assert.throws(() => process.kill(pid, 0));
    rmSync(state, { recursive: true, force: true });
  }
});
