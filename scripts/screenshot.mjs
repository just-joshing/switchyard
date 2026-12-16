// Screenshot switchyard's UI with headless Edge over the DevTools protocol. `--screenshot` can't
// be used: it waits for the page to go quiet, and the event stream never does.
// Usage: node scripts/screenshot.mjs <url> <out.png> [width] [height] [waitMs] [selector[::text]...]
// Each trailing selector is clicked in order before the screenshot; "key=<k>[+meta]" presses a key
// "type=<text>" types into the focused input, and "eval=<js>" runs a script in the page.
// With SWITCHYARD_UI=<dir>, the page runs the UI scripts and styles in that folder (a worktree's
// src/ui) against the running broker, so a change can be seen on real data before it lands. The new
// UI at /next comes from the src/next folder beside it.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, out, width = "1500", height = "900", waitMs = "2500", ...clicks] = process.argv.slice(2);
const EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const profile = mkdtempSync(join(tmpdir(), "sy-shot-"));
const port = 9300 + Math.floor(Math.random() * 500);
// A page the override below serves has no address space, so Local Network Access would block its
// event stream to the broker on loopback.
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-features=LocalNetworkAccessChecks", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--window-size=${width},${height}`, "about:blank"], { stdio: "ignore", detached: true });

// Edge starts helper processes in its own process group; kill the group so nothing survives.
const cleanup = () => {
  try { process.kill(-edge.pid, "SIGKILL"); } catch {}
  rmSync(profile, { recursive: true, force: true });
};
process.on("exit", cleanup);
setTimeout(() => { console.error("screenshot timed out"); process.exit(1); }, 30_000).unref();

let target;
for (let i = 0; i < 50 && !target; i++) {
  await new Promise((r) => setTimeout(r, 200));
  target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((t) => t.find((x) => x.type === "page"), () => undefined);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
const ui = process.env.SWITCHYARD_UI;
// The broker builds theme.css from the folder's themes; this builds it the same way from the worktree's.
const { themeCss } = ui ? await import(join(ui, "../broker/themes.ts")) : {};
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Fetch.requestPaused") {
    const path = new URL(m.params.request.url).pathname;
    // /next and its other screens are the new UI's page, and its other files sit beside it.
    const next = /^\/next(\/[sa]\/[^/]+|\/better|\/automations|\/settings)?$/.test(path) ? "index.html" : path.startsWith("/next/") ? path.slice(6) : undefined;
    const name = next ?? path.replace(/^.*?\/ui\//, "");
    const dir = next ? join(ui, "../next") : ui;
    const text = name === "theme.css" && !next ? themeCss(join(ui, name), join(ui, "themes")) : readFileSync(join(dir, name), "utf8");
    const type = name.endsWith(".css") ? "text/css" : name.endsWith(".html") ? "text/html" : "text/javascript";
    cdp("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: type }],
      body: Buffer.from(name.endsWith(".ts") ? stripTypeScriptTypes(text) : text).toString("base64") });
  }
});
const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await cdp("Emulation.setDeviceMetricsOverride", { width: Number(width), height: Number(height), deviceScaleFactor: 1, mobile: false });
if (ui) await cdp("Fetch.enable", { patterns: [{ urlPattern: "*/ui/*.ts" }, { urlPattern: "*/ui/*.css" }, { urlPattern: "*/next" }, { urlPattern: "*/next/*" }] });
await cdp("Page.navigate", { url });
await sleep(Number(waitMs));
for (const spec of clicks) {
  if (spec.startsWith("key=")) {
    const [key, mod] = spec.slice(4).split("+");
    await cdp("Runtime.evaluate", { expression: `window.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, metaKey: ${mod === "meta"} }))` });
    await sleep(800);
    continue;
  }
  if (spec.startsWith("eval=")) {
    const r = await cdp("Runtime.evaluate", { expression: spec.slice(5), awaitPromise: true });
    if (r.result?.exceptionDetails) console.error(`eval failed: ${r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text}`);
    await sleep(800);
    continue;
  }
  if (spec.startsWith("type=")) {
    await cdp("Input.insertText", { text: spec.slice(5) });
    await sleep(800);
    continue;
  }
  const [sel, text = ""] = spec.split("::");
  const r = await cdp("Runtime.evaluate", { expression: `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.includes(${JSON.stringify(text)})); el?.click(); return !!el; })()`, returnByValue: true });
  if (!r.result?.result?.value) console.error(`nothing matched ${spec}`);
  await sleep(1200);
}
const shot = await cdp("Page.captureScreenshot", { format: "png" });
writeFileSync(out, Buffer.from(shot.result.data, "base64"));
console.log(`wrote ${out}`);
ws.close();
process.exit(0);
