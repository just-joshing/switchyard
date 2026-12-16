// Screenshot switchyard's UI with headless Edge over the DevTools protocol. `--screenshot` can't
// be used: it waits for the page to go quiet, and the event stream never does.
// Usage: node scripts/screenshot.mjs <url> <out.png> [width] [height] [waitMs] [selector[::text]...]
// Each trailing selector is clicked in order before the screenshot; "key=<k>[+meta]" presses a key
// "type=<text>" types into the focused input, "eval=<js>" runs a script in the page, and
// "frame-eval=<js>" runs one in the add-on page the screen shows, which is a frame of its own origin.
// With SWITCHYARD_UI=<dir>, the page runs the UI scripts and styles in that folder (a worktree's
// src/ui) against the running broker, so a change can be seen on real data before it lands.
// SWITCHYARD_ADDON=<id>=<dir> does the same for one add-on: its page and files come from <dir> (a
// worktree's copy of its folder), while its state, files/ and scripts stay the broker's.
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
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));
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
const [addonId, addonDir] = process.env.SWITCHYARD_ADDON?.split(/=(.*)/) ?? [];
// The broker builds theme.css from the folder's themes; this builds it the same way from the worktree's.
const { themeCss } = ui ? await import(join(ui, "../broker/themes.ts")) : {};
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Target.attachedToTarget") frames.set(m.params.targetInfo.targetId, { session: m.params.sessionId, url: m.params.targetInfo.url });
  if (m.method === "Target.targetInfoChanged" && frames.has(m.params.targetInfo.targetId)) frames.get(m.params.targetInfo.targetId).url = m.params.targetInfo.url;
  if (m.method === "Target.detachedFromTarget") for (const [id, f] of frames) if (f.session === m.params.sessionId) frames.delete(id);
  if (m.method === "Fetch.requestPaused") {
    const path = new URL(m.params.request.url).pathname;
    if (addonId && path.startsWith(`/addons/${addonId}/`) && !path.startsWith(`/addons/${addonId}/files/`)) return addonFile(m.params, path.slice(`/addons/${addonId}/`.length));
    // A screenshot isn't one of the user's windows, so it doesn't tell the broker where AeroSpace has
    // it, and a conversation's link doesn't hand off to the user's own window.
    if (path.startsWith("/api/windows/") || path === "/api/open-link") return cdp("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/json" }], body: btoa("{}") });
    // The app's screens are its page. The patterns below can't tell a screen from any other path, so the rest go on to the broker.
    const screen = /^\/([sa]\/[^/]+|better|automations|settings)?$/.test(path);
    if (!screen && !path.startsWith("/ui/")) return cdp("Fetch.continueRequest", { requestId: m.params.requestId });
    const name = screen ? "index.html" : path.slice(4);
    const text = name === "theme.css" ? themeCss(join(ui, name), join(ui, "themes")) : readFileSync(join(ui, name), "utf8");
    const type = name.endsWith(".css") ? "text/css" : name.endsWith(".html") ? "text/html" : "text/javascript";
    cdp("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: type }],
      body: Buffer.from(name.endsWith(".ts") ? stripTypeScriptTypes(text) : text).toString("base64") });
  }
});
// The broker adds the theme, shared styles and helper to an add-on's page; take that from its copy of
// the page, from the darkreader-lock tag through addon-client.js, and add it to the worktree's.
async function addonFile({ requestId, request }, rel) {
  const name = decodeURIComponent(rel) || "index.html";
  const body = readFileSync(join(addonDir, name));
  const type = name.endsWith(".html") ? "text/html" : name.endsWith(".css") ? "text/css" : name.endsWith(".js") ? "text/javascript" : "application/octet-stream";
  let page = body.toString("utf8");
  if (name === "index.html") {
    const head = (await fetch(request.url).then((r) => r.text())).match(/<meta name="darkreader-lock">[\s\S]*?addon-client\.js"><\/script>/)?.[0] ?? "";
    page = /<head[^>]*>/i.test(page) ? page.replace(/<head[^>]*>/i, (h) => h + head) : head + page;
  }
  cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: type }],
    body: (name === "index.html" ? Buffer.from(page) : body).toString("base64") });
}
// An add-on's page has an origin of its own, so Edge runs it as a frame target of its own, attached
// here by URL so frame-eval can reach it.
const frames = new Map();
const addonSession = () => [...frames.values()].find((f) => /\/addons\/[^/]+\//.test(f.url))?.session;
const cdp = (method, params = {}, sessionId) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await cdp("Emulation.setDeviceMetricsOverride", { width: Number(width), height: Number(height), deviceScaleFactor: 1, mobile: false });
await cdp("Fetch.enable", { patterns: [{ urlPattern: "*/api/windows/*" }, { urlPattern: "*/api/open-link" }, ...(addonId ? [{ urlPattern: `*/addons/${addonId}/*` }] : []), ...(ui ? [{ urlPattern: "*/ui/*.ts" }, { urlPattern: "*/ui/*.css" }, { urlPattern: "*/ui/*.html*" }, { urlPattern: "http://*/*", resourceType: "Document" }] : [])] });
await cdp("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
await cdp("Page.navigate", { url });
await sleep(Number(waitMs));
for (const spec of clicks) {
  if (spec.startsWith("key=")) {
    const [key, mod] = spec.slice(4).split("+");
    await cdp("Runtime.evaluate", { expression: `window.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, metaKey: ${mod === "meta"} }))` });
    await sleep(800);
    continue;
  }
  if (spec.startsWith("eval=") || spec.startsWith("frame-eval=")) {
    const inFrame = spec.startsWith("frame-");
    const session = inFrame ? addonSession() : undefined;
    if (inFrame && !session) { console.error("no add-on frame to run frame-eval in"); continue; }
    const r = await cdp("Runtime.evaluate", { expression: spec.slice(spec.indexOf("=") + 1), awaitPromise: true }, session);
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
