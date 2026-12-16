// HTTP API and UI. It listens on loopback only, and `tailscale serve` can bring the owner's other
// devices to it (see refuse). Requests must come from Switchyard's own origin, so a web page in
// another tab can't drive sessions.
import { createReadStream, existsSync, realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { accept } from "./ws.ts";
import { bridge, endShell, listShells } from "./shells.ts";
import { size } from "../shells/protocol.ts";
import { stripTypeScriptTypes } from "node:module";
import { basename, extname, join, normalize } from "node:path";
import { execFile } from "node:child_process";
import { describe, mergePrompt, parse as parseLink, refs, watching } from "./github.ts";
import { apply as cleanUp, defaultProtected, lookupBranchPr, lookupPr, plan as cleanupPlan, type Deps as CleanupDeps } from "./cleanup.ts";
import { insideFile, type AddOnFolders } from "./addons.ts";
import type { Automations } from "./automations.ts";
import { addPrompt } from "./customize.ts";
import type { Hub } from "./hub.ts";
import type { AgentMode } from "./permissions.ts";
import { CLI_PKG, COPILOT_REVIEW, FRAME_PORT, HOME, PORT, ROOT, SRC, STATE_DIR } from "./paths.ts";
import { promisify } from "node:util";
import type { Metrics } from "./metrics.ts";
import type { ResourceMonitor } from "./resources.ts";
import { SCRATCH_ID, type Store } from "./store.ts";
import type { Image } from "./models.ts";
import { focusedPlacement } from "./windows.ts";
import { isNextWindow, owningWindow, popOutOf } from "../ui/links.ts";
import { isRepo } from "./remote.ts";
import { tracksGoals } from "./goals.ts";
import { EDGE_APPS_DIR, installedApp, openEdgeWindow } from "./edge.ts";
import { changeImage, changesSince } from "./changes.ts";
import { actTarget, type NoticeBoard, noticeFile } from "./notices.ts";
import { IMAGE_TYPES } from "./choices.ts";
import { contentType as fileType, describe as describeFiles, lookup as lookupFile, type FileKind } from "./files.ts";
import { VIDEO_TYPES } from "./page.ts";
import { quietHoursPatch } from "./quiet-hours.ts";
import { servedPort, tailnet, type Tailnet } from "./tailnet.ts";
import { Frames, isLocal as isLocalUrl } from "./frames.ts";
import { SecretRequests, secretRoute, type SecretRequestView } from "./secret-requests.ts";
import { themeCss } from "./themes.ts";
import { Improvements, parseReport, undoPrompt } from "./improvements.ts";
import { copilotStatus, installed, markReviewed } from "./copilot-review.ts";
import { linkedCli } from "./updates.ts";

const UI_DIR = join(ROOT, "src/ui");
const WEB_LINK = /^https?:\/\/\S+$/;
// The new UI, built next to today's until it replaces it.
const NEXT_DIR = join(ROOT, "src/next");
// Switchyard's own commands, listed alongside the session's.
const EXIT_COMMAND = { name: "exit", aliases: ["close", "quit"], description: "Close this session: stop it, park it, and take it out of the list", kind: "client", choices: [], duringRun: true };
const RESTART_COMMAND = { name: "restart", aliases: [], description: "Restart Switchyard's broker; sessions keep running", kind: "client", choices: [], duringRun: true };
const CLOUD_COMMAND = { name: "cloud", aliases: [], description: "Start the session in a Copilot cloud sandbox on a repository instead of on this Mac", kind: "client", hint: "owner/repo <what it should do>", choices: [], duringRun: true };
const VENDOR: Record<string, string> = {
  "preact.mjs": "node_modules/preact/dist/preact.mjs",
  "preact-hooks.mjs": "node_modules/preact/hooks/dist/hooks.mjs",
  "htm-preact.mjs": "node_modules/htm/preact/index.mjs",
  "htm.mjs": "node_modules/htm/dist/htm.mjs",
  "marked.mjs": "node_modules/marked/lib/marked.esm.js",
  "purify.mjs": "node_modules/dompurify/dist/purify.es.mjs",
  // The Shell panel's terminal, served from here so it works when the Mac can't reach the internet.
  "xterm.mjs": "node_modules/@xterm/xterm/lib/xterm.mjs",
  "xterm.css": "node_modules/@xterm/xterm/css/xterm.css",
  "xterm-fit.mjs": "node_modules/@xterm/addon-fit/lib/addon-fit.mjs",
};
const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".ts": "text/javascript", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };

const PING = JSON.stringify({ type: "ping" });

/** The parts of an add-on a request can set: a title, an icon of an emoji or a letter or two, and a count for its badge. A string says what's wrong. */
export function addOnPatch(body: Record<string, unknown>): { title?: string; icon?: string; count?: number } | string {
  const out: { title?: string; icon?: string; count?: number } = {};
  if (body.title !== undefined) out.title = String(body.title).trim().slice(0, 60) || undefined;
  if (body.icon !== undefined) {
    const icon = String(body.icon).trim();
    if ([...new Intl.Segmenter().segment(icon)].length > 2) return "icon is one emoji, or a letter or two";
    out.icon = icon || undefined;
  }
  if (body.count !== undefined) {
    const n = Number(body.count);
    if (!Number.isInteger(n) || n < 0 || n > 9999) return "count is a whole number from 0 to 9999";
    out.count = n || undefined;
  }
  return out;
}
const cleanupDeps = (effortDir: string): CleanupDeps => ({ lookupPr, branchPr: lookupBranchPr, effortDir, src: SRC, protect: defaultProtected(effortDir) });

export class Server {
  /** Pages listening for events, over a WebSocket or (for pages loaded before it) an EventSource. */
  private clients = new Set<(text: string) => void>();
  private frames = new Frames([PORT, FRAME_PORT]);
  /** Windows with a live page connected, by id, counting connections (a reload briefly has two). */
  private openWindows = new Map<string, number>();
  /** Secrets a local command waits on someone to fill from a window (see secret-requests.ts). */
  private secrets = new SecretRequests((open) => { this.broadcast({ type: "secret-requests", open }); this.onSecretRequests?.(open); });
  /** What runs changed on their own, for the new UI's "Switchyard got better" row. */
  private improvements = new Improvements(join(STATE_DIR, "improvements"), (reports) => this.broadcast({ type: "improvements", reports }));
  /** Changes whose undo session is being started, so a second click from another window doesn't start another. */
  private undoing = new Set<string>();
  /** Called whenever the open secret requests change, after the windows are told. */
  onSecretRequests?: (open: SecretRequestView[]) => void;
  /** Sends a test push to the phone, whether or not pushing is on. */
  testPush?: () => Promise<boolean>;
  /** Stops new secret requests, for a restart that's waiting, and says whether a command still waits on a card. */
  drainSecrets = (): boolean => {
    this.secrets.closing = true;
    return this.secrets.list().length > 0;
  };

  private readonly hub: Hub;
  private readonly store: Store;
  private readonly resources: ResourceMonitor;
  private readonly onShutdown: () => void;
  private readonly onRestart: (opts: { now?: boolean; runtime?: boolean }, reason?: string) => string[] | Promise<string[]>;
  private readonly status: () => Record<string, unknown>;
  private readonly metrics: Metrics;
  /** The sidebar's notices: read again now with refresh(), or run a page's button with act(). */
  notices?: NoticeBoard;
  automations?: Automations;
  /** Add-ons from folders in addons.d. */
  addonFolders?: AddOnFolders;
  /** Called after the broker's settings change. */
  onSettings?: () => void;

  constructor(hub: Hub, store: Store, resources: ResourceMonitor, metrics: Metrics, onShutdown: () => void, onRestart: (opts: { now?: boolean; runtime?: boolean }, reason?: string) => string[] | Promise<string[]>, status: () => Record<string, unknown>) {
    this.hub = hub;
    this.store = store;
    this.resources = resources;
    this.metrics = metrics;
    this.onShutdown = onShutdown;
    this.onRestart = onRestart;
    this.status = status;
  }

  broadcast = (msg: Record<string, unknown>) => {
    const text = JSON.stringify(msg);
    for (const send of this.clients) send(text);
  };

  listen(): Promise<void> {
    const server = createServer((req, res) => this.handle(req, res).catch((e) => send(res, 500, { error: String(e?.message ?? e) })));
    server.on("upgrade", async (req, socket) => {
      socket.on("error", () => socket.destroy());
      const net = await tailnetFor(req);
      // A socket that closed during the lookup would never report closing to the event stream.
      if (socket.destroyed) return;
      const refusal = refuse(req, net);
      if (refusal) return socket.end(`HTTP/1.1 403 Forbidden\r\n\r\n${refusal}`);
      const url = URL.parse(req.url ?? "/", `http://${req.headers.host}`);
      // A shell gets the same checks as the event stream and every other request, above: there's
      // no separate way in.
      if (url?.pathname === "/api/shell") return this.socketShell(req, socket, url.searchParams);
      if (url?.pathname !== "/api/events") return socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
      this.socketEvents(req, socket, url.searchParams.get("window") ?? undefined);
    });
    this.listenFrames();
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(PORT, "127.0.0.1", () => resolve());
    });
  }

  /** The relay for live pages (see frames.ts). Without it, live pages only show on the Mac. */
  private listenFrames(): void {
    const server = createServer(async (req, res) => {
      try {
        const refusal = refuseFrame(req, await tailnet());
        if (refusal) return void res.writeHead(403, { "content-type": "text/plain" }).end(refusal);
        this.frames.relay(req, res);
      } catch (e: any) {
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
        res.end(String(e?.message ?? e));
      }
    });
    server.on("upgrade", async (req, socket, head) => {
      socket.on("error", () => socket.destroy());
      const net = await tailnet();
      if (socket.destroyed) return;
      const refusal = refuseFrame(req, net);
      if (refusal) return socket.end(`HTTP/1.1 403 Forbidden\r\n\r\n${refusal}`);
      try { this.frames.upgrade(req, socket, head); } catch { socket.destroy(); }
    });
    server.on("error", (e) => console.log(`switchyard: no relay for live pages on port ${FRAME_PORT}: ${e.message}`));
    server.listen(FRAME_PORT, "127.0.0.1");
  }

  /** The Switchyard windows open right now, by name. */
  openWindowNames(): string[] {
    return [...this.openWindows.keys()];
  }

  snapshot() {
    return { efforts: this.store.efforts(), sessions: this.hub.summaries(), external: this.hub.externalSessions(), windows: this.store.windows(), resources: this.resources.current, metrics: this.metrics.tallies(), openWindows: [...this.openWindows.keys()], settings: this.store.settings(), addons: this.hub.addons(), secretRequests: this.secrets.list(), improvements: this.improvements.list(), ...this.status() };
  }

  /** Whether a session in the effort is mid-turn, so its worktrees may be in use. */
  private working(effortId: string): boolean {
    const busy = (s: string) => s === "running" || s === "waiting" || s === "starting";
    return this.hub.summaries().some((s) => s.effortId === effortId && busy(s.status))
      || this.hub.externalSessions().some((x) => x.effortId === effortId && x.live && busy(x.status));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const refusal = refuse(req, await tailnetFor(req));
    if (refusal) return send(res, 403, { error: refusal });

    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "api" && parts[1] === "secret-requests") {
      return secretRoute(req, res, parts, this.secrets, { local: isLocal(req), title: (id) => [...this.hub.summaries(), ...this.hub.externalSessions()].find((s) => s.id === id)?.title });
    }
    const body = req.method === "GET" ? {} : await readJson(req);

    if (url.pathname === "/") return file(res, join(UI_DIR, "index.html"));
    // Shared links to a session or an effort; the page reads which from its path.
    if ((parts[0] === "s" || parts[0] === "e") && parts.length === 2) return file(res, join(UI_DIR, "index.html"));
    if (parts[0] === "ui") return this.ui(res, UI_DIR, parts.slice(1).join("/"));
    if (parts[0] === "next" && (parts.length === 1 || ((parts[1] === "s" || parts[1] === "a") && parts.length === 3) || (["better", "automations", "settings"].includes(parts[1]) && parts.length === 2))) return file(res, join(NEXT_DIR, "index.html"));
    if (parts[0] === "next") return this.ui(res, NEXT_DIR, parts.slice(1).join("/"));
    if (parts[0] === "addons" && parts[1]) return this.addonFile(res, parts[1], parts.slice(2).join("/"), url.searchParams.get("theme"));
    if (parts[0] === "vendor" && VENDOR[parts[1]]) return file(res, join(ROOT, VENDOR[parts[1]]));
    if (parts[0] !== "api") return send(res, 404, { error: "not found" });

    const [, a, raw, b, c] = parts;
    // Clients encode ids, and a topic window's name can hold any letter.
    let id = raw;
    try { id = raw && decodeURIComponent(raw); } catch {}
    const route = `${req.method} ${a}${b ? `/:id/${b}` : id ? "/:id" : ""}${c ? `/${c}` : ""}`;
    if (req.method === "DELETE" && a === "sessions" && b === "watches" && c) {
      return this.hub.watches.remove(id, c) ? send(res, 200, {}) : send(res, 404, { error: "no such watch" });
    }
    switch (route) {
      case "GET state": return send(res, 200, this.snapshot());
      case "GET choices/:id": { const b = this.hub.choices.board(url.searchParams.get("session") ?? "", id); return b ? send(res, 200, b) : send(res, 404, { error: "no such canvas" }); }
      case "GET choices/:id/image": {
        const path = this.hub.choices.imagePath(url.searchParams.get("session") ?? "", id, url.searchParams.get("option") ?? "", Number(url.searchParams.get("n") ?? 0));
        return path ? image(res, path) : send(res, 404, { error: "no such image" });
      }
      case "POST choices/:id/pick":
        if (body.answers && typeof body.answers === "object") {
          await this.hub.choices.answer(url.searchParams.get("session") ?? "", id, Object.fromEntries(Object.entries(body.answers).map(([k, v]) => [k, String(v)])), Number(body.rev ?? 0));
          return send(res, 200, {});
        }
        await this.hub.choices.pick(url.searchParams.get("session") ?? "", id, Array.isArray(body.optionIds) ? body.optionIds.map(String) : String(body.optionId), Number(body.rev ?? 0)); return send(res, 200, {});
      // Where another device can open one of this page's live local pages.
      case "GET pages/:id/frame": {
        const shown = url.searchParams.get("url") ?? "";
        const page = this.hub.pages.page(url.searchParams.get("session") ?? "", id);
        const target = URL.parse(shown);
        if (!page?.blocks.some((b) => b.kind === "url" && b.url === shown) || !target || !isLocalUrl(target)) return send(res, 404, { error: "That page has no such live page on this Mac" });
        const [net, port] = await Promise.all([tailnet(), servedPort(FRAME_PORT)]);
        if (!net || !port) return send(res, 409, { error: `Live pages need a second Tailscale Serve port on the Mac: tailscale serve --bg --https=8443 ${FRAME_PORT}` });
        return send(res, 200, { url: `https://${net.host}${port === 443 ? "" : `:${port}`}${this.frames.path(target)}` });
      }
      case "GET addons": return send(res, 200, { addons: this.hub.addons() });
      case "POST addons": {
        const sessionId = String(body.sessionId ?? ""), instanceId = String(body.instanceId ?? "");
        const page = this.hub.pages.page(sessionId, instanceId);
        if (!page) return send(res, 404, { error: "No Page with that sessionId and instanceId" });
        const patch = addOnPatch(body);
        if (typeof patch === "string") return send(res, 400, { error: patch });
        const addon = this.store.pin(sessionId, instanceId, patch, patch.title || page.title, this.addonFolders?.ids());
        this.hub.broadcastAddons();
        return send(res, 200, { addon });
      }
      case "PATCH addons/:id": {
        const patch = addOnPatch(body);
        if (typeof patch === "string") return send(res, 400, { error: patch });
        // A folder's add-on keeps its count in its state; its name and icon come from its addon.json.
        // Turning it off or on is kept for this Mac in Switchyard's state, not in its folder.
        if (this.addonFolders?.folder(id)) {
          const toggle = typeof body.disabled === "boolean";
          if (!toggle && patch.count === undefined && body.count === undefined) return send(res, 400, { error: "An add-on from a folder takes its name and icon from its addon.json; only count and disabled can change here" });
          if (toggle) this.addonFolders.setDisabled(id, body.disabled as boolean);
          if (patch.count !== undefined || body.count !== undefined) this.addonFolders.patchState(id, { count: patch.count ?? null });
          return send(res, 200, {});
        }
        const addon = this.store.updateAddOn(id, patch);
        if (!addon) return send(res, 404, { error: "no such add-on" });
        this.hub.broadcastAddons();
        return send(res, 200, { addon });
      }
      case "DELETE addons/:id":
        if (this.addonFolders?.folder(id)) return send(res, 409, { error: "This add-on comes from a folder in addons.d; remove the folder to take it off the bar" });
        if (!this.store.unpin(id)) return send(res, 404, { error: "no such add-on" });
        this.hub.broadcastAddons();
        return send(res, 200, {});
      case "GET addons/:id/state": {
        if (!this.addonFolders?.folder(id)) return send(res, 404, { error: "no such add-on" });
        return send(res, 200, { state: this.addonFolders.state(id) });
      }
      case "PATCH addons/:id/state": {
        if (!this.addonFolders?.folder(id)) return send(res, 404, { error: "no such add-on" });
        if (!body.patch || typeof body.patch !== "object" || Array.isArray(body.patch)) return send(res, 400, { error: "Send {patch: {...}}: each key replaces the one in the state, and null removes it" });
        try {
          const { state, rev } = this.addonFolders.patchState(id, body.patch);
          this.broadcast({ type: "addon-state", id, rev });
          return send(res, 200, { state });
        } catch (e: any) { return send(res, e?.status ?? 500, { error: String(e?.message ?? e) }); }
      }
      case "POST addons/:id/run": {
        if (!this.addonFolders || typeof body.action !== "string") return send(res, 400, { error: "Say which action" });
        try {
          const result = await this.addonFolders.run(id, body.action, body.data);
          this.broadcast({ type: "addon-state", id });
          return send(res, 200, { result });
        } catch (e: any) { return send(res, e?.status ?? 500, { error: String(e?.message ?? e) }); }
      }
      case "GET addons/:id/items": {
        if (!this.addonFolders?.folder(id)) return send(res, 404, { error: "no such add-on" });
        if (url.searchParams.get("fresh")) await this.addonFolders.refresh(id);
        return send(res, 200, { notices: this.addonFolders.itemsOf(id) });
      }
      case "POST addons/:id/act": {
        if (!this.addonFolders || typeof body.action !== "string") return send(res, 400, { error: "Say which button" });
        try {
          return send(res, 200, await this.addonFolders.act(id, body.action, actTarget(body)));
        } catch (e: any) { return send(res, e?.status ?? 500, { error: String(e?.message ?? e) }); }
      }
      case "GET pages/:id": { const p = this.hub.pages.page(url.searchParams.get("session") ?? "", id); return p ? send(res, 200, p) : send(res, 404, { error: "no such canvas" }); }
      case "GET pages/:id/image": {
        const path = this.hub.pages.imagePath(url.searchParams.get("session") ?? "", id, url.searchParams.get("block") ?? "", Number(url.searchParams.get("n") ?? 0));
        if (!path) return send(res, 404, { error: "no such image" });
        return VIDEO_TYPES[extname(path).toLowerCase()] ? video(req, res, path) : image(res, path);
      }
      case "POST pages/:id/submit":
        await this.hub.pages.submit(url.searchParams.get("session") ?? "", id, String(body.block ?? ""), body.values && typeof body.values === "object" ? body.values : {}, body.shown);
        return send(res, 200, {});
      case "POST pages/:id/send":
        await this.hub.pages.send(url.searchParams.get("session") ?? "", id, String(body.block ?? ""), String(body.text ?? ""));
        return send(res, 200, {});
      case "GET shells": return send(res, 200, { shells: await listShells() });
      case "DELETE shells/:id": await endShell(id); return send(res, 200, {});
      case "POST refs": return send(res, 200, { refs: await refs((Array.isArray(body.urls) ? body.urls : []).map(String).slice(0, 100)) });
      case "POST locate": return send(res, 200, { paths: await locate(body.files ?? [], body.folders ?? []) });
      case "GET events": return this.events(res, url.searchParams.get("window") ?? undefined);
      case "POST efforts": return send(res, 200, await this.createEffort(body));
      case "GET efforts/:id/board": {
        const effort = this.store.effort(id);
        if (!effort) return send(res, 404, { error: "no effort" });
        const fresh = url.searchParams.has("fresh");
        const links = await Promise.all(effort.links.map((l) => describe(l, fresh).then(({ body: _b, ...rest }) => rest)));
        return send(res, 200, { links });
      }
      case "PATCH efforts/:id": {
        if (body.archivedAt && this.store.effort(id)?.scratch) return send(res, 400, { error: "Scratch can't be archived" });
        if ((body.goal || body.area !== undefined) && !tracksGoals(this.store.effort(id) ?? { id })) return send(res, 400, { error: "Scratch and Automation runs don't keep a goal" });
        if (body.goal && (body.area ?? this.store.effort(id)?.area)) return send(res, 400, { error: 'An area has no goal. Use "Give it a goal" on its home first.' });
        // Links open in a browser from every window, so only web addresses are kept.
        if (body.links !== undefined && !(Array.isArray(body.links) && body.links.every((l: unknown) => typeof l === "string" && WEB_LINK.test(l)))) return send(res, 400, { error: "links are web addresses" });
        let effort = this.store.updateEffort(id, { ...pick(body, ["name", "links", "archivedAt"]), ...(body.under !== undefined ? { under: typeof body.under === "string" && body.under ? body.under : undefined } : {}), ...(body.area !== undefined ? { area: !!body.area || undefined } : {}) });
        if (body.goal && typeof body.goal === "object") {
          const g = body.goal;
          const status = ["active", "met", "dropped"].includes(g.status) ? g.status : undefined;
          try {
            const steps = Array.isArray(g.steps) ? g.steps.map((x: any) => ({ text: String(x?.text ?? ""), done: !!x?.done })) : undefined;
            const set = this.store.setGoal(id, { text: typeof g.text === "string" ? g.text : undefined, doneWhen: typeof g.doneWhen === "string" ? g.doneWhen : undefined, status, steps }, { by: "user", why: typeof g.why === "string" ? g.why : undefined });
            effort = set.effort;
            if (set.decision) this.broadcast({ type: "decisions", effortId: id });
          } catch (e: any) { return send(res, 400, { error: e.message }); }
        }
        if (body.archivedAt) await this.hub.parkEffort(id);
        this.broadcast({ type: "effort", effort });
        return send(res, 200, effort);
      }
      // Links a URL, or names one already linked. Sessions use it too, to name a doc or thread they've read.
      case "POST efforts/:id/links": {
        const effort = this.store.effort(id);
        const link = String(body.url ?? "").trim();
        if (!effort) return send(res, 404, { error: "no effort" });
        if (!WEB_LINK.test(link)) return send(res, 400, { error: "Give a URL to link" });
        const from = typeof body.sessionId === "string" && this.store.session(body.sessionId)?.effortId === id ? body.sessionId : undefined;
        if (this.store.keepLink(id, link, { title: typeof body.title === "string" ? body.title.slice(0, 200) : undefined, sessionId: from })) this.broadcast({ type: "effort", effort });
        return send(res, 200, effort);
      }
      // Newest first.
      case "GET efforts/:id/decisions": return send(res, 200, { decisions: this.store.decisions.of(id).reverse() });
      case "POST efforts/:id/decisions": {
        const effort = this.store.effort(id);
        const text = String(body.text ?? "").trim();
        if (!effort || !tracksGoals(effort)) return send(res, 400, { error: "That effort doesn't keep decisions" });
        if (!text) return send(res, 400, { error: "Say what was decided" });
        const d = this.store.decisions.add({ effortId: id, kind: "recorded", text, ...(String(body.why ?? "").trim() ? { why: String(body.why).trim() } : {}), by: "user" });
        this.broadcast({ type: "decisions", effortId: id });
        return send(res, 200, d);
      }
      // Marks a decision in an area as reaching every session there, or only its own thread.
      case "PATCH efforts/:id/decisions": {
        const decision = url.searchParams.get("id") ?? "";
        if (!this.store.decisions.of(id).some((d) => d.id === decision)) return send(res, 404, { error: "no such decision" });
        const d = this.store.decisions.setAreaWide(decision, !!body.areaWide);
        this.broadcast({ type: "decisions", effortId: id });
        return send(res, 200, d);
      }
      case "DELETE efforts/:id/decisions": {
        const decision = url.searchParams.get("id") ?? "";
        if (!this.store.decisions.of(id).some((d) => d.id === decision)) return send(res, 404, { error: "no such decision" });
        this.store.decisions.drop(decision);
        this.broadcast({ type: "decisions", effortId: id });
        return send(res, 200, {});
      }
      // The worktrees archiving would remove, and why each other one stays.
      case "GET efforts/:id/cleanup": {
        const effort = this.store.effort(id);
        if (!effort) return send(res, 404, { error: "no effort" });
        return send(res, 200, { candidates: await cleanupPlan(effort.links, this.working(id), cleanupDeps(effort.dir)) });
      }
      case "POST efforts/:id/cleanup": {
        const effort = this.store.effort(id);
        if (!effort) return send(res, 404, { error: "no effort" });
        if (!effort.archivedAt) return send(res, 400, { error: "Archive the effort before removing its worktrees" });
        const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
        return send(res, 200, await cleanUp(effort.links, paths, this.working(id), cleanupDeps(effort.dir)));
      }
      // Starts a session that drives one of the user's open PRs to merged.
      case "POST efforts/:id/merge": {
        const effort = this.store.effort(id);
        const url = String(body.url ?? "");
        if (!effort || !effort.links.includes(url) || parseLink(url)?.kind !== "pr") return send(res, 400, { error: "That PR isn't linked to this effort" });
        const pr = await describe(url, true);
        if (pr.error || pr.state !== "OPEN" || !pr.mine) return send(res, 400, { error: pr.error ?? (pr.state !== "OPEN" ? "That PR isn't open" : "Merge when ready is only for your own PRs") });
        const running = effort.merging?.[url] && this.hub.summaryOf(effort.merging[url]);
        if (running && (["running", "starting", "waiting"].includes(running.status) || watching(running.prWatch))) return send(res, 400, { error: "A session is already merging that PR" });
        const s = await this.hub.create(id, { prompt: mergePrompt(url), agentMode: "autopilot", name: `Merge ${pr.repo?.split("/")[1]}#${pr.number}` });
        this.broadcast({ type: "effort", effort: this.store.updateEffort(id, { merging: { ...effort.merging, [url]: s.id } }) });
        // A session that can't start one is told to watch the PR itself.
        const watch = await this.hub.watchPr(s.id, url).catch((e) => { console.error(`switchyard: couldn't start the PR watcher on ${url}: ${e.message}`); return undefined; });
        return send(res, 200, { ...s, ...(watch ? { prWatch: watch } : {}) });
      }
      case "GET efforts/:id/commands": return send(res, 200, [...await this.hub.effortCommands(id), CLOUD_COMMAND, RESTART_COMMAND]);
      case "POST efforts/:id/sessions": {
        // A slash command typed before the session exists. Ones that don't need a session run here.
        const command = body.command && { name: String(body.command.name ?? "").replace(/^\//, ""), input: String(body.command.input ?? "").trim() };
        if (command?.name.toLowerCase() === RESTART_COMMAND.name) return send(res, 200, { result: await this.restartCommand() });
        if (command && [EXIT_COMMAND.name, ...EXIT_COMMAND.aliases].includes(command.name.toLowerCase())) return send(res, 200, { result: { kind: "text", text: "There's no session here to close yet." } });
        if (command && /^models?$/i.test(command.name) && !command.input) return send(res, 200, { result: { kind: "text", text: "Pick a model with the model button under the message box, or type /model <name>." } });
        const startedBy = typeof body.from === "string" && this.hub.summaryOf(body.from) ? body.from : undefined;
        const agentMode = startMode(body.agentMode, body.from !== undefined, startedBy && this.hub.modeOf(startedBy));
        if (command?.name.toLowerCase() === CLOUD_COMMAND.name) {
          const c = cloudCommand(command.input, this.store.effort(id)?.links ?? []);
          if ("error" in c) return send(res, 200, { result: { kind: "text", text: c.error } });
          return send(res, 200, await this.hub.create(id, { cloud: c.repo, prompt: c.prompt, agentMode, model: body.model || undefined, effort: body.effort || undefined, context: body.context || undefined, startedBy }));
        }
        if (body.cloud !== undefined && !isRepo(body.cloud)) return send(res, 400, { error: "cloud names a repository as owner/repo" });
        return send(res, 200, await this.hub.create(id, { cloud: body.cloud, prompt: body.prompt, name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : undefined, images: images(body), agentMode, model: body.model || undefined, effort: body.effort || undefined, context: body.context || undefined, command, startedBy, startedIn: typeof body.window === "string" && body.window ? body.window : undefined }));
      }
      // Sends a message to the effort's lead, starting one if it has none, and returns the lead's id.
      case "POST efforts/:id/lead": {
        const prompt = String(body.prompt ?? "");
        if (!prompt.trim() && !images(body)?.length) return send(res, 400, { error: "Say something to the lead" });
        try {
          const leadId = await this.hub.messageEffort(id, prompt, { images: images(body), agentMode: isAgentMode(body.agentMode) ? body.agentMode : undefined,
            exclude: Array.isArray(body.exclude) ? body.exclude.map(String) : undefined, lead: typeof body.lead === "string" ? body.lead : undefined });
          return send(res, 200, { id: leadId });
        } catch (e: any) { return send(res, 400, { error: e.message }); }
      }
      case "GET sessions/:id/items": return send(res, 200, await this.hub.items(id, url.searchParams.get("since") ?? undefined));
      case "GET sessions/:id/made": return send(res, 200, await this.hub.made(id, url.searchParams.has("fresh")));
      case "GET search": return send(res, 200, await this.hub.search(url.searchParams.get("q") ?? ""));
      case "GET sessions/:id/reply": return send(res, 200, await this.hub.reply(id));
      case "GET sessions/:id/agent": return send(res, 200, await this.hub.agentItems(id, url.searchParams.get("agentId") ?? ""));
      case "GET sessions/:id/commands": return send(res, 200, [...await this.hub.commands(id), EXIT_COMMAND, RESTART_COMMAND]);
      case "POST sessions/:id/command": {
        const name = String(body.name).replace(/^\//, "").toLowerCase();
        if ([EXIT_COMMAND.name, ...EXIT_COMMAND.aliases].includes(name)) { await this.hub.close(id); return send(res, 200, { kind: "closed" }); }
        if (name === RESTART_COMMAND.name) return send(res, 200, await this.restartCommand());
        return send(res, 200, await this.hub.command(id, String(body.name ?? ""), String(body.input ?? ""), body.agentMode));
      }
      case "GET sessions/:id/image": {
        const img = await this.hub.image(id, url.searchParams.get("item") ?? "", Number(url.searchParams.get("n") ?? 0));
        if (!img) return send(res, 404, { error: "no such image" });
        // An attached SVG can carry script; the sandbox stops it running if the image is opened directly.
        res.writeHead(200, { "content-type": img.mimeType, "cache-control": "private, max-age=86400", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "x-content-type-options": "nosniff" });
        return void res.end(Buffer.from(img.data, "base64"));
      }
      case "POST sessions/:id/files": {
        const written = (Array.isArray(body.paths) ? body.paths : []).map(String);
        return send(res, 200, { files: await describeFiles(await this.hub.texts(id), written) });
      }
      case "GET sessions/:id/file": {
        const f = await lookupFile(await this.hub.texts(id), url.searchParams.get("path") ?? "");
        if (!f || f.kind === "folder") return send(res, 404, { error: "no such file in this session" });
        return f.kind === "video" ? video(req, res, f.abs) : localFile(res, f.abs, f.kind, f.size);
      }
      case "POST sessions/:id/open": {
        const f = await lookupFile(await this.hub.texts(id), String(body.path ?? ""));
        if (!f) return send(res, 404, { error: "no such file in this session" });
        await run("open", body.reveal ? ["-R", f.abs] : [f.abs]);
        return send(res, 200, {});
      }
      case "POST sessions/:id/send": await this.hub.send(id, body.prompt ?? "", body.delivery === "after" ? "after" : "next", body.agentMode, images(body)); return send(res, 200, {});
      case "POST sessions/:id/shell": return send(res, 200, await this.hub.shell(id, String(body.command ?? "")));
      case "POST sessions/:id/send-now": await this.hub.sendNow(id, String(body.queueId)); return send(res, 200, {});
      case "POST sessions/:id/unqueue": return send(res, 200, await this.hub.unqueue(id, String(body.queueId)));
      case "POST sessions/:id/withdraw": return send(res, 200, await this.hub.withdraw(id, String(body.messageId)));
      case "POST sessions/:id/rewind": return send(res, 200, await this.hub.rewind(id, String(body.eventId)));
      case "POST sessions/:id/name-check": return send(res, 200, await this.hub.checkName(id));
      case "POST sessions/:id/fork": return send(res, 200, await this.hub.fork(id, String(body.eventId)));
      case "POST sessions/:id/canvas-reopen": await this.hub.reopenCanvas(id, String(body.instanceId)); return send(res, 200, {});
      case "POST sessions/:id/canvas-close": await this.hub.closeCanvas(id, String(body.instanceId)); return send(res, 200, {});
      case "POST sessions/:id/abort": await this.hub.abort(id); return send(res, 200, {});
      case "POST sessions/:id/park": await this.hub.park(id, true); return send(res, 200, {});
      case "POST sessions/:id/resume": await this.hub.resume(id); return send(res, 200, {});
      case "POST conversations/:id/close": await this.hub.closeConversation(id); return send(res, 200, {});
      case "POST conversations/:id/keep": this.hub.keep(id, body.kept !== false); return send(res, 200, {});
      case "POST sessions/:id/seen": this.hub.seen(id); return send(res, 200, {});
      case "GET sessions/:id/watches": return send(res, 200, { watches: this.hub.watches.of(id) });
      case "POST sessions/:id/watches": return send(res, 200, await this.hub.addWatch(id, body));
      case "POST sessions/:id/answer": this.hub.answer(id, body.requestId, body.response ?? {}); return send(res, 200, {});
      case "GET models": return send(res, 200, await this.hub.models());
      case "POST sessions/:id/model": await this.hub.setModel(id, { model: body.model, effort: body.effort || undefined, context: body.context || undefined }); return send(res, 200, {});
      case "PATCH sessions/:id": {
        if (typeof body.title === "string") this.hub.rename(id, body.title);
        if (body.closed === true) await this.hub.close(id);
        if (body.closed === false) this.hub.reopen(id, true);
        if (body.effortId) await this.hub.moveSoon(id, String(body.effortId));
        if (typeof body.wake === "boolean") this.hub.setWake(id, body.wake);
        if (typeof body.topic === "string") this.hub.setTopic(id, body.topic);
        this.broadcast({ type: "session", session: this.hub.summaries().find((s) => s.id === id) });
        return send(res, 200, {});
      }
      case "POST sessions/:id/separate": await this.hub.separate(id); return send(res, 200, {});
      case "GET topics": return send(res, 200, { topics: this.hub.topics() });
      case "POST sessions/:id/adopt": return send(res, 200, this.hub.adopt(id, body.effortId));
      case "GET sessions/:id/mcp": return send(res, 200, await this.hub.mcp(id));
      case "POST sessions/:id/mcp": return send(res, 200, await this.hub.mcpLogin(id, body.serverName));
      case "GET improvements": return send(res, 200, { reports: this.improvements.list() });
      case "POST improvements": {
        const report = parseReport(body, new Date());
        if (typeof report === "string") return send(res, 400, { error: report });
        this.improvements.add(report);
        return send(res, 200, { id: report.id });
      }
      case "POST improvements/:id/read": return this.improvements.markRead(id) ? send(res, 200, {}) : send(res, 404, { error: "no such report" });
      // Starts a session that reverts one change, or returns the one already started for it.
      case "POST improvements/:id/undo": {
        const report = this.improvements.get(id);
        const index = body.item;
        const item = Number.isInteger(index) ? report?.items[index] : undefined;
        if (!item?.undo) return send(res, 404, { error: "no such change to undo" });
        if (item.undoSession && this.hub.summaryOf(item.undoSession)) return send(res, 200, { id: item.undoSession });
        const key = `${id}/${index}`;
        if (this.undoing.has(key)) return send(res, 409, { error: "Its undo is already starting" });
        this.undoing.add(key);
        try {
          const s = await this.hub.create(SCRATCH_ID, { prompt: undoPrompt(report!, item), name: `Undo: ${item.what}`.slice(0, 80), agentMode: "autopilot" });
          this.improvements.setUndoSession(id, index, s.id);
          return send(res, 200, { id: s.id });
        } finally {
          this.undoing.delete(key);
        }
      }
      // The Copilot CLI and SDK versions in play, and what the newest adds that hasn't been reviewed.
      case "GET copilot":
        try {
          return send(res, 200, copilotStatus({ pkg: CLI_PKG, reviewFile: COPILOT_REVIEW, sources: [join(ROOT, "src")], linked: linkedCli(), runtime: this.hub.runtimeCli(), since: url.searchParams.get("since") || undefined }));
        } catch (e: any) { return send(res, 400, { error: String(e?.message ?? e) }); }
      // Marks a version reviewed.
      case "POST copilot": {
        const cli = String(body.reviewed ?? "");
        if (!installed(CLI_PKG).includes(cli)) return send(res, 400, { error: `Copilot CLI ${cli || "(none given)"} isn't installed with its SDK` });
        const review = markReviewed(COPILOT_REVIEW, CLI_PKG, cli);
        return send(res, 200, { cli: review.cli, at: review.at });
      }
      case "GET changes": return send(res, 200, await changesSince(url.searchParams.get("since") ?? undefined));
      case "GET changes/:id/image": {
        const path = changeImage(id, url.searchParams.get("name") ?? "");
        return path ? image(res, path) : send(res, 404, { error: "no such image" });
      }
      case "PATCH settings": {
        const settings = this.store.updateSettings({
          ...(typeof body.keepAwake === "boolean" ? { keepAwake: body.keepAwake } : {}),
          ...(typeof body.memoryGate === "boolean" ? { memoryGate: body.memoryGate } : {}),
          ...(typeof body.checkBack === "boolean" ? { checkBack: body.checkBack } : {}),
          ...(typeof body.cleanUpWorktrees === "boolean" ? { cleanUpWorktrees: body.cleanUpWorktrees } : {}),
          ...(typeof body.freshContext === "boolean" ? { freshContext: body.freshContext } : {}),
          ...(body.quietHours ? { quietHours: quietHoursPatch(this.store.settings().quietHours, body.quietHours) } : {}),
          ...(typeof body.push?.on === "boolean" ? { push: { on: body.push.on } } : {}),
          ...(isBarOrder(body.barOrder) ? { barOrder: body.barOrder } : {}),
        });
        this.onSettings?.();
        this.broadcast({ type: "settings", settings });
        return send(res, 200, settings);
      }
      case "POST push-test": {
        const sent = await this.testPush?.();
        return sent ? send(res, 200, {}) : send(res, 502, { error: "Couldn't push: check the ntfy topic in the Keychain and the broker log" });
      }
      // A shared link opened outside a Switchyard window: show it in the window it belongs to.
      case "POST open-link": {
        const sessionId = typeof body.sessionId === "string" ? body.sessionId : undefined;
        const effortId = sessionId
          ? this.hub.summaryOf(sessionId)?.effortId ?? this.hub.externalSessions().find((x) => x.id === sessionId)?.effortId
          : typeof body.effortId === "string" && this.store.effort(body.effortId) ? body.effortId : undefined;
        if (sessionId ? !this.hub.summaryOf(sessionId) && !this.hub.externalSessions().some((x) => x.id === sessionId) : !effortId) return send(res, 404, { error: sessionId ? "Switchyard has no such session" : "Switchyard has no such effort" });
        const shown = sessionId ? this.hub.summaryOf(sessionId) : undefined;
        // The new UI shows Switchyard's own conversations and an effort only through its lead, so a
        // terminal session or an effort without a lead goes to today's windows.
        const inNext = sessionId ? !!shown : !!this.store.effort(effortId!)?.leadId;
        const open = [...this.openWindows.keys()].filter((w) => inNext || !isNextWindow(w));
        const target = owningWindow({ sessionId, effortId, topic: shown?.topic, startedIn: shown?.startedIn }, open, this.store.windows());
        if (target.open) {
          this.broadcast({ type: "show", window: target.window, effortId, sessionId });
          this.focusWindow(target.window);
        } else {
          const path = sessionId ? `s/${encodeURIComponent(sessionId)}` : `e/${encodeURIComponent(effortId!)}`;
          openEdgeWindow(`http://127.0.0.1:${PORT}/${path}?window=${encodeURIComponent(target.window)}`);
        }
        return send(res, 200, target);
      }
      case "POST windows/:id/seen": this.store.touchWindow(id); return send(res, 200, {});
      // A window that just gained focus: note where AeroSpace has it. A pop-out opening again goes back
      // to the workspace it was last on; the user places topic windows.
      case "POST windows/:id/here": {
        const focused = await run("aerospace", ["list-windows", "--focused", "--format", "%{workspace}|%{window-id}|%{app-bundle-id}"]).then((r) => r.stdout, () => "");
        const at = focusedPlacement(focused, installedApp(EDGE_APPS_DIR, `http://127.0.0.1:${PORT}`)?.bundleId);
        if (!at) return send(res, 200, {});
        const before = this.store.windows().find((w) => w.id === id);
        let workspace = at.workspace;
        if (popOutOf(id) && before?.workspace && before.aerospaceId !== at.aerospaceId && before.workspace !== at.workspace) {
          workspace = before.workspace;
          execFile("aerospace", ["move-node-to-workspace", "--window-id", at.aerospaceId, workspace], () => execFile("aerospace", ["focus", "--window-id", at.aerospaceId], () => {}));
        }
        if (before?.aerospaceId !== at.aerospaceId || before?.workspace !== workspace) {
          this.store.placeWindow(id, at.aerospaceId, workspace);
          this.broadcast({ type: "windows", windows: this.store.windows() });
        }
        return send(res, 200, { workspace });
      }
      // Brings the window forward, or opens it if it isn't open: a pop-out on what it's named after, a
      // topic window in the new UI.
      case "POST windows/:id/focus": {
        const opened = !this.openWindows.has(id);
        if (opened) openEdgeWindow(`http://127.0.0.1:${PORT}/${isNextWindow(id) ? "next" : ""}?window=${encodeURIComponent(id)}`);
        else this.focusWindow(id);
        return send(res, 200, { opened });
      }
      case "POST shutdown": send(res, 200, {}); this.onShutdown(); return;
      case "POST restart": return send(res, 200, { waitingFor: await this.onRestart({ now: !!body.now, runtime: !!body.runtime }) });
      case "POST notices": await this.notices?.refresh(); return send(res, 200, {});
      // A picture on a notice's page, from the files its script wrote.
      case "GET notices/:id/file": {
        const path = noticeFile(id, url.searchParams.get("name") ?? "");
        return path ? image(res, path) : send(res, 404, { error: "no such picture" });
      }
      // A button on a notice's page, run by the notice's own script.
      case "POST notices/:id/act": {
        if (!this.notices || typeof body.action !== "string") return send(res, 400, { error: "Say which button" });
        try {
          return send(res, 200, await this.notices.act(id, body.action, actTarget(body)));
        } catch (e: any) { return send(res, e?.status ?? 500, { error: String(e?.message ?? e) }); }
      }
      case "GET extensions": return send(res, 200, await this.hub.installed());
      // Switches a plugin on or off.
      case "POST extensions": await this.hub.setPlugin(String(body.id), !!body.enabled); return send(res, 200, {});
      case "GET catalog": return send(res, 200, await this.hub.catalog(url.searchParams.get("q") ?? "", url.searchParams.get("kind") || undefined, url.searchParams.get("category") || undefined));
      // Adds a catalogue result, by starting a session that installs it.
      case "POST catalog":
        // Without a source, the agent could only go by the catalogue's name, which anyone can copy.
        if (!String(body.candidate?.source ?? "").trim()) return send(res, 400, { error: "The catalogue gives no source for that one, so there's nothing safe to install from" });
        return send(res, 200, await this.hub.create(SCRATCH_ID, { prompt: addPrompt(body.candidate), agentMode: "autopilot" }));
      case "POST automations/:id/run": await this.automations?.runNow(id); return send(res, 200, {});
      case "PATCH automations/:id":
        if (typeof body.paused === "boolean") this.automations?.setPaused(id, body.paused);
        return send(res, 200, {});
      // Writing the definition is the agent's job, so the user's own setup decides where it lives.
      case "POST automations": {
        const what = String(body.text ?? "").trim();
        if (!what) return send(res, 400, { error: "Say what the automation should do" });
        const dir = this.automations?.dir ?? "";
        const prompt = `Set up a Switchyard automation: ${what}\n\nAn automation is a Markdown file that Switchyard reads from ${dir.replace(HOME, "~")}. The "Automations" section of ${join(ROOT, "README.md")} gives the format and triggers. Put it wherever your instructions say automations belong; with no such instruction, write it straight into that folder. Switchyard picks up new and changed files within 30 seconds, and its Automations page shows any mistake in one.`;
        return send(res, 200, await this.hub.create(SCRATCH_ID, { prompt, agentMode: "autopilot" }));
      }
    }
    return send(res, 404, { error: `no route ${route}` });
  }

  /**
   * New effort, optionally from issue or PR URLs: they name the effort (unless a name is given),
   * become its links, and with `start` seed its first session.
   */
  private async createEffort(body: { name?: string; urls?: string[]; start?: boolean; agentMode?: "autopilot" | "interactive" | "plan" }) {
    // Links open in a browser, so only web addresses are kept, as PATCH efforts/:id requires.
    const urls = (body.urls ?? []).map((u) => u.trim()).filter((u) => WEB_LINK.test(u));
    const infos = await Promise.all(urls.map((u) => describe(u)));
    const name = body.name?.trim() || infos.find((i) => i.title)?.title;
    let effort = this.store.createEffort(name);
    if (urls.length) effort = this.store.updateEffort(effort.id, { links: urls });
    this.broadcast({ type: "effort", effort });
    let session;
    if (body.start && infos.length) {
      const parts = infos.map((i) => `${i.url}${i.title ? `: ${i.title}` : ""}${i.body ? `\n\n${i.body.slice(0, 6000)}` : ""}`);
      const prompt = `Work on ${infos.length > 1 ? "these" : "this"}:\n\n${parts.join("\n\n---\n\n")}`;
      session = await this.hub.create(effort.id, { prompt, agentMode: body.agentMode ?? "autopilot" });
    }
    return { effort, session };
  }

  private async restartCommand() {
    const settling = await this.onRestart({}, "/restart");
    return { kind: "text", text: `Switchyard is restarting${settling.length ? ` once these settle: ${settling.join(", ")}` : ""}. Sessions keep running.` };
  }

  private focusWindow(window: string): void {
    const aerospaceId = this.store.windows().find((w) => w.id === window)?.aerospaceId;
    if (aerospaceId) execFile("aerospace", ["focus", "--window-id", aerospaceId], () => {});
  }

  private windowCount(window: string, by: number): void {
    const before = this.openWindows.has(window);
    const n = (this.openWindows.get(window) ?? 0) + by;
    n > 0 ? this.openWindows.set(window, n) : this.openWindows.delete(window);
    if (before !== this.openWindows.has(window)) this.broadcast({ type: "windows-open", open: [...this.openWindows.keys()] });
  }

  private events(res: ServerResponse, window?: string): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    if (window) this.windowCount(window, 1);
    res.write(`data: ${JSON.stringify({ type: "snapshot", ...this.snapshot() })}\n\n`);
    const deliver = (text: string) => res.write(`data: ${text}\n\n`);
    this.clients.add(deliver);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    res.on("close", () => { clearInterval(ping); this.clients.delete(deliver); if (window) this.windowCount(window, -1); });
  }

  // The page treats a quiet socket as dead, so a ping goes out more often than its timeout.
  private socketEvents(req: IncomingMessage, socket: import("node:stream").Duplex, window?: string): void {
    const ws = accept(req, socket);
    if (!ws) return;
    if (window) this.windowCount(window, 1);
    ws.send(JSON.stringify({ type: "snapshot", ...this.snapshot() }));
    this.clients.add(ws.send);
    const ping = setInterval(() => ws.send(PING), 20_000);
    ws.onClose(() => { clearInterval(ping); this.clients.delete(ws.send); if (window) this.windowCount(window, -1); });
  }

  /** The Shell panel's connection: a new login shell in the session's or effort's folder, or the running one `id` names. */
  private socketShell(req: IncomingMessage, socket: import("node:stream").Duplex, q: URLSearchParams): void {
    let input: ((text: string) => void) | undefined;
    const early: string[] = [];
    const ws = accept(req, socket, (text) => (input ? input(text) : early.push(text)));
    if (!ws) return;
    const want = size(q.get("cols"), q.get("rows")) ?? { cols: 80, rows: 24 };
    void bridge(ws, { id: q.get("id") ?? undefined, cwd: this.folder(q.get("session"), q.get("effort")), ...want }, (fn) => {
      input = fn;
      for (const text of early.splice(0)) fn(text);
    });
  }

  /** Where a new shell starts: the session's own folder if it has one, else its effort's, else home. */
  private folder(sessionId: string | null, effortId: string | null): string {
    const rec = sessionId ? this.store.session(sessionId) : undefined;
    if (rec?.cwd && existsSync(rec.cwd)) return rec.cwd;
    return this.store.effort(rec?.effortId ?? effortId ?? "")?.dir ?? HOME;
  }

  /**
   * A file from an add-on's folder, or from its files folder under files/. Everything is served with
   * a sandbox policy, so even opened on its own an add-on's page has an origin of its own and can't
   * call Switchyard's API; it reaches Switchyard only through the window showing it. Its index.html
   * gets the theme and the helper (addon-client.js) added to its head.
   */
  private async addonFile(res: ServerResponse, id: string, rel: string, theme: string | null): Promise<void> {
    const folder = this.addonFolders?.folder(id);
    if (!folder) return send(res, 404, { error: "no such add-on" });
    const path = rel.startsWith("files/") ? insideFile(this.addonFolders!.filesDir(id), rel.slice(6)) : insideFile(folder.dir, rel || "index.html");
    if (!path || /(^|\/)addon(\.json)?$/.test(rel)) return send(res, 404, { error: "not found" });
    const headers = { "content-type": TYPES[extname(path).toLowerCase()] ?? IMAGE_TYPES[extname(path).toLowerCase()] ?? VIDEO_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store",
      "content-security-policy": "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals" };
    if (path !== join(realpathSync(folder.dir), "index.html")) {
      res.writeHead(200, headers);
      return void res.end(await readFile(path));
    }
    const page = await readFile(path, "utf8");
    const head = `<meta name="darkreader-lock"><link rel="stylesheet" href="/ui/theme.css"><script>document.documentElement.dataset.theme = ${JSON.stringify(/^[\w-]{1,30}$/.test(theme ?? "") ? theme : "night")};</script><script src="/ui/addon-client.js"></script>`;
    res.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8" });
    res.end(/<head[^>]*>/i.test(page) ? page.replace(/<head[^>]*>/i, (m) => m + head) : head + page);
  }

  private async ui(res: ServerResponse, dir: string, rel: string): Promise<void> {
    const path = normalize(join(dir, rel));
    if (!path.startsWith(`${dir}/`)) return send(res, 403, { error: "bad path" });
    if (dir === UI_DIR && rel === "theme.css") {
      res.writeHead(200, { "content-type": TYPES[".css"], "cache-control": "no-store" });
      return void res.end(themeCss());
    }
    if (extname(path) !== ".ts") return file(res, path);
    const source = await readFile(path, "utf8").catch(() => undefined);
    if (source === undefined) return send(res, 404, { error: "not found" });
    res.writeHead(200, { "content-type": TYPES[".ts"], "cache-control": "no-store" });
    res.end(stripTypeScriptTypes(source));
  }
}

/** A local image a canvas lists; the canvas has already checked the path is one it shows. */
async function image(res: ServerResponse, path: string): Promise<void> {
  const data = await readFile(path).catch(() => undefined);
  if (!data) return send(res, 404, { error: "image file is gone" });
  res.writeHead(200, { "content-type": IMAGE_TYPES[extname(path).toLowerCase()], "cache-control": "no-store" });
  res.end(data);
}

/**
 * A file a session's messages name. HTML and SVG run sandboxed, so a page can't act as Switchyard,
 * and anything the viewer can't show downloads instead of rendering.
 */
function localFile(res: ServerResponse, path: string, kind: FileKind, size: number): void {
  const ext = extname(path).toLowerCase();
  res.writeHead(200, {
    "content-type": fileType(path, kind), "content-length": size, "cache-control": "no-store", "x-content-type-options": "nosniff",
    ...(kind === "html" ? { "content-security-policy": "sandbox allow-scripts" } : {}),
    ...(ext === ".svg" ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}),
    ...(kind === "other" ? { "content-disposition": `attachment; filename="${basename(path).replace(/[^\w.-]/g, "_")}"` } : {}),
  });
  createReadStream(path).on("error", () => res.destroy()).pipe(res);
}

/** The bytes a Range header asks for, or undefined for the whole file. */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!m || (!m[1] && !m[2])) return undefined;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? "unsatisfiable" : { start, end };
}

/** A local video a page lists, streamed in ranges so the player can seek without loading it all. */
async function video(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const size = await stat(path).then((s) => s.size, () => undefined);
  if (size === undefined) return send(res, 404, { error: "video file is gone" });
  const type = VIDEO_TYPES[extname(path).toLowerCase()];
  const range = byteRange(req.headers.range, size);
  if (range === "unsatisfiable") { res.writeHead(416, { "content-range": `bytes */${size}` }); return void res.end(); }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  res.writeHead(range ? 206 : 200, {
    "content-type": type, "accept-ranges": "bytes", "content-length": end - start + 1, "cache-control": "no-store",
    ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
  });
  createReadStream(path, { start, end }).on("error", () => res.destroy()).pipe(res);
}

async function file(res: ServerResponse, path: string): Promise<void> {
  try {
    const data = await readFile(path);
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(data);
  } catch {
    send(res, 404, { error: "not found" });
  }
}

/** An agent's request (one with `from`) can't pick a mode: the new session runs in its starter's mode, else autopilot. Only the composer chooses. */
/**
 * Reads `/cloud [owner/repo] <task>`. Without a repository, it's the one the effort's linked issues
 * and PRs share, if they share one.
 */
export function cloudCommand(input: string, links: string[]): { repo: string; prompt?: string } | { error: string } {
  const [, first = "", rest = ""] = /^\s*(\S*)\s*([\s\S]*)$/.exec(input) ?? [];
  const named = first.replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
  if (isRepo(named)) return { repo: named, prompt: rest.trim() || undefined };
  const repos = [...new Set(links.map((u) => parseLink(u)?.repo).filter((r): r is string => !!r))];
  if (repos.length === 1) return { repo: repos[0], prompt: input.trim() || undefined };
  return { error: `Name the repository to run it on: /cloud owner/repo <what it should do>${repos.length ? `. This effort links ${repos.join(", ")}.` : "."}` };
}

export function startMode(requested: unknown, fromAgent: boolean, starterMode: AgentMode | undefined): AgentMode {
  if (fromAgent) return starterMode ?? "autopilot";
  return isAgentMode(requested) ? requested : "autopilot";
}

const isBarOrder = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 500 && v.every((id) => typeof id === "string" && id.length > 0 && id.length <= 300);
const isAgentMode = (m: unknown): m is AgentMode => m === "interactive" || m === "plan" || m === "autopilot";

const isLocal = (req: Pick<IncomingMessage, "headers">) => {
  const { host, "x-forwarded-host": forwarded } = req.headers;
  return (host === `127.0.0.1:${PORT}` || host === `localhost:${PORT}`) && !forwarded;
};

/**
 * Why a request may not reach the API, or undefined if it may. The Host check stops DNS rebinding.
 * Changes, and every event stream, must come from Switchyard's own pages: browsers send Origin on
 * those, and a form (say, one inside rendered agent output) can't send a JSON content type.
 *
 * Besides loopback, the broker takes this Mac's tailnet name, which `tailscale serve` forwards to it
 * from the owner's other devices. Serve drops any Tailscale-User-Login the client sent and sets its
 * own, so a request under that name must carry the Mac owner's login. Funnel requests come from the
 * public internet and never have one. Serve passes on whatever Host the client sent, loopback too,
 * but always adds X-Forwarded-Host, so a request carrying that is never taken as the Mac's own.
 */
export function refuse(req: Pick<IncomingMessage, "method" | "headers">, tailnet?: Tailnet): string | undefined {
  const host = req.headers.host ?? "";
  const local = isLocal(req);
  const remote = !local && !!tailnet;
  if (!local && !tailnet) return "bad host";
  const stranger = remote && strangerOf(req, tailnet!);
  if (stranger) return stranger;
  const upgrade = !!req.headers.upgrade;
  if (req.method === "GET" && !upgrade) return;
  const origin = req.headers.origin;
  const site = req.headers["sec-fetch-site"];
  if ((origin && origin !== `${remote ? "https" : "http"}://${host}`) || (site && site !== "same-origin")) return "cross-origin request refused";
  const type = req.headers["content-type"];
  if (!upgrade && type && !/^application\/json\b/i.test(type)) return "requests must be JSON";
}

/** Why a request that isn't the Mac's own is turned away: not the Mac's tailnet name, or not its owner. */
function strangerOf(req: Pick<IncomingMessage, "headers">, tailnet: Tailnet): string | undefined {
  if ((req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase() !== tailnet.host) return "bad host";
  if (req.headers["tailscale-funnel-request"] || req.headers["tailscale-user-login"] !== tailnet.login) return "only the Mac's own Tailscale account may use Switchyard from another device";
}

/**
 * The relay takes only requests that came through Tailscale Serve from the Mac's owner. What a
 * relayed site accepts beyond that (forms, uploads) is up to the site, as it is on the Mac.
 */
export function refuseFrame(req: Pick<IncomingMessage, "method" | "headers">, tailnet?: Tailnet): string | undefined {
  if (!tailnet || isLocal(req)) return "bad host";
  const stranger = strangerOf(req, tailnet);
  if (stranger) return stranger;
  if (req.headers.upgrade && req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) return "cross-origin request refused";
}

/** The Mac's tailnet identity, looked up only for a request that isn't the Mac's own. */
const tailnetFor = (req: IncomingMessage) => (isLocal(req) ? undefined : tailnet());

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const run = promisify(execFile);

/**
 * Finds where dropped or picked files really are. The browser only knows each file's name, size and
 * modified time, so this asks Spotlight for files with that name (plus a direct look in the usual
 * folders, for anything not indexed yet) and keeps the one whose size and time match. A folder
 * carries only its name, so it counts as found only when exactly one folder has that name.
 * Anything not found for certain comes back null.
 */
async function locate(files: { name: string; size: number; modified: number }[], folders: string[]): Promise<(string | null)[]> {
  const candidates = async (name: string): Promise<string[]> => {
    const found = await run("mdfind", ["-name", name], { maxBuffer: 4 << 20 }).then((r) => r.stdout.split("\n"), () => []);
    const usual = ["Desktop", "Downloads", "Documents", ""].map((d) => join(HOME, d, name));
    return [...new Set([...usual, ...found])].filter((p) => p && basename(p) === name);
  };
  const one = (matches: string[]) => (matches.length === 1 ? matches[0] : null);
  const fileHits = files.map(async (f) => {
    const hits: string[] = [];
    for (const p of await candidates(f.name)) {
      const s = await stat(p).catch(() => undefined);
      if (s?.isFile() && s.size === f.size && Math.abs(s.mtimeMs - f.modified) < 2000) hits.push(p);
    }
    return one(hits);
  });
  const folderHits = folders.map(async (name) => {
    const hits: string[] = [];
    for (const p of await candidates(name)) if ((await stat(p).catch(() => undefined))?.isDirectory()) hits.push(p);
    return one(hits);
  });
  return Promise.all([...fileHits, ...folderHits]);
}

/** Images from a request body, keeping only well-formed image entries. */
function images(body: any): Image[] {
  return (Array.isArray(body.images) ? body.images : [])
    .filter((i: any) => typeof i?.data === "string" && /^image\//.test(i?.mimeType ?? ""))
    .map((i: any) => ({ name: String(i.name ?? "image"), mimeType: i.mimeType, data: i.data }));
}

function pick<T extends Record<string, unknown>>(obj: T, keys: string[]): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => keys.includes(k))) as Partial<T>;
}
