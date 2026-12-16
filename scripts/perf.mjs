// Measures the UI on one session with headless Edge against the running broker: opening the
// session from its effort's list, and the redraw for each streamed token (faked by feeding
// "items" messages into the page's own WebSocket). It also checks the thread stays pinned to the
// bottom, Rewind turns off while the session is busy, and a tool call failing shows on its group.
//
// Usage: node scripts/perf.mjs <session-id> [app.ts]
// With an app.ts, the page runs that file and the UI modules beside it instead of the broker's, so
// a change can be compared with what's live without restarting anything. Use a long session, and run each side a few times.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const [sessionId, appTs] = process.argv.slice(2);
if (!sessionId) { console.error("usage: node scripts/perf.mjs <session-id> [app.ts]"); process.exit(2); }
const BASE = `http://127.0.0.1:${process.env.SWITCHYARD_PORT ?? 7340}`;
const EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const profile = mkdtempSync(join(tmpdir(), "sy-perf-"));
const port = 9300 + Math.floor(Math.random() * 500);
const edge = spawn(EDGE, ["--headless=new", "--no-first-run", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--window-size=1500,900", "about:blank"], { stdio: "ignore", detached: true });

// Edge starts helper processes in its own process group; kill the group so nothing survives.
process.on("exit", () => { try { process.kill(-edge.pid, "SIGKILL"); } catch {} rmSync(profile, { recursive: true, force: true }); });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(1));
setTimeout(() => { console.error("perf run timed out"); process.exit(1); }, 60_000).unref();

let target;
for (let i = 0; i < 50 && !target; i++) {
  await new Promise((r) => setTimeout(r, 200));
  target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((t) => t.find((x) => x.type === "page"), () => undefined);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
const errors = [];
const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  if (m.method === "Fetch.requestPaused") {
    const file = join(dirname(appTs), basename(new URL(m.params.request.url).pathname));
    const body = Buffer.from(stripTypeScriptTypes(readFileSync(file, "utf8"))).toString("base64");
    cdp("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/javascript" }], body });
  }
});
const evaluate = async (expression) => {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await cdp("Runtime.enable");
await cdp("Page.enable");
// Keeps the page's event socket and the snapshot it received, so the run can feed it messages.
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{
  const W = WebSocket;
  window.WebSocket = class extends W {
    constructor(...a) {
      super(...a);
      if (!this.url.includes("/api/events")) return;
      window.__events = this;
      this.addEventListener("message", (e) => { if (e.data.startsWith('{"type":"snapshot"')) window.__snapshot = JSON.parse(e.data); });
    }
  };
}` });
if (appTs) await cdp("Fetch.enable", { patterns: [{ urlPattern: "*/ui/*.ts" }] });

// Start on the session's effort with no session open, so opening it can be timed from a click.
await cdp("Page.navigate", { url: `${BASE}/?window=perf-check` });
for (let i = 0; i < 50 && !(await evaluate("!!window.__snapshot")); i++) await sleep(100);
const session = await evaluate(`window.__snapshot.sessions.find((s) => s.id === ${JSON.stringify(sessionId)})`);
if (!session) { console.error(`no session ${sessionId} in the broker's snapshot`); process.exit(1); }
await evaluate(`localStorage.setItem("switchyard:perf-check", ${JSON.stringify(JSON.stringify({ effortId: session.effortId }))}); location.reload()`);
await sleep(2500);

const result = await evaluate(`(async () => {
  const session = ${JSON.stringify(session)};
  const { items } = await (await fetch("/api/sessions/" + session.id + "/items")).json();
  const lastText = items.filter((i) => i.kind === "assistant").pop();
  const lastTool = items.filter((i) => i.kind === "tool").pop();
  // A MessageChannel hop lets the page draw; nested setTimeout(0) calls get clamped to 4 ms.
  const yieldOnce = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const feed = (m) => window.__events.onmessage(new MessageEvent("message", { data: JSON.stringify(m) }));
  const median = (xs) => +xs.sort((a, b) => a - b)[xs.length >> 1].toFixed(2);

  const long = [];
  new PerformanceObserver((l) => long.push(...l.getEntries().map((e) => e.duration))).observe({ type: "longtask" });
  const row = [...document.querySelectorAll(".sess")].find((e) => e.getAttribute("title")?.split("\\n")[0] === session.title);
  if (!row) return { error: "the session's row isn't in its effort's list" };
  const t0 = performance.now();
  row.click();
  const counts = [];
  await new Promise((done) => {
    const tick = () => {
      counts.push([performance.now() - t0, document.querySelectorAll(".transcript .msg").length]);
      counts[counts.length - 1][0] > 1500 ? done() : requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const rows = counts[counts.length - 1][1];
  const tr = document.querySelector(".transcript");
  const gap = () => Math.round(tr.scrollHeight - tr.scrollTop - tr.clientHeight);
  const out = {
    rows,
    firstRowsMs: Math.round(counts.find(([, n]) => n > 0)?.[0] ?? -1),
    allRowsMs: Math.round(counts.find(([, n]) => n === rows)[0]),
    longestTaskMs: Math.round(Math.max(0, ...long)),
    pinnedAfterOpen: gap() === 0,
  };

  if (lastText) {
    const times = [];
    let text = lastText.text;
    for (let i = 0; i < 40; i++) {
      text += " token" + i;
      const t = performance.now();
      feed({ type: "items", sessionId: session.id, items: [{ id: lastText.id, text, streaming: true }] });
      await yieldOnce();
      tr.offsetHeight;
      times.push(performance.now() - t);
    }
    out.tokenMedianMs = median(times);
    out.tokenP90Ms = +times[Math.floor(times.length * 0.9)].toFixed(2);
    out.streamedShown = tr.textContent.includes("token39");
    // Following scrolls once the next frame lays the thread out, after its animation callbacks.
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    out.pinnedAfterTokens = gap() === 0;
  }

  // New rows, which in a full-length thread push the oldest off the top.
  for (let i = 0; i < 8; i++) {
    feed({ type: "items", sessionId: session.id, items: [{ id: "perf-row-" + i, kind: "assistant", text: "Row " + i + " " + "word ".repeat(40 * (i % 3 + 1)) }] });
    await settle();
  }
  out.pinnedAfterNewRows = gap() === 0 && !document.querySelector(".jump-dock");

  const rewinds = () => [...tr.querySelectorAll('.turn-btn[aria-label="Rewind to here"]')];
  if (rewinds().length) {
    feed({ type: "session", session: { ...session, status: "running" } }); await settle();
    const off = rewinds().every((b) => b.disabled);
    feed({ type: "session", session: { ...session, status: "idle" } }); await settle();
    out.rewindFollowsBusy = off && rewinds().every((b) => !b.disabled);
  }
  if (lastTool && lastTool.status !== "error") {
    feed({ type: "items", sessionId: session.id, items: [{ id: lastTool.id, status: "error" }] }); await settle();
    out.toolFailureShown = /\\d+ failed/.test([...tr.querySelectorAll("details.tools")].pop()?.querySelector("summary")?.textContent ?? "");
  }
  return out;
})()`);
console.log(appTs ? `with ${appTs}` : "live", JSON.stringify(result));
if (errors.length) console.log("page errors:", errors.join(" | "));
process.exit(0);
